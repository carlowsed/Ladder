from collections import deque
import html
import math
import os
import re
import secrets
import smtplib
import sqlite3
import sys
import tempfile
import threading
import time
import traceback
from datetime import date, datetime
from email.message import EmailMessage
from email.utils import formataddr, parseaddr
from pathlib import Path
from urllib.parse import urlparse

from flask import Flask, flash, jsonify, redirect, request, send_from_directory, session, url_for
from werkzeug.exceptions import HTTPException
from werkzeug.security import check_password_hash, generate_password_hash

try:
    import supabase
except ImportError:  # pragma: no cover - supabase is optional for SQLite-only use.
    supabase = None

try:
    from .ml_engine import (
        analytics as compute_ml_analytics,
        load_model as load_saved_model,
        predict_priority,
        predict_tasks,
    )
except ImportError:  # Supports `python backend/web_app.py`.
    from ml_engine import (
        analytics as compute_ml_analytics,
        load_model as load_saved_model,
        predict_priority,
        predict_tasks,
    )

try:
    from dotenv import load_dotenv
    load_dotenv(Path(__file__).resolve().parent.parent / ".env", override=True)
except ImportError:
    pass


BACKEND_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BACKEND_DIR.parent


def _resolve_database_path():
    """Use a writable location on Vercel, whose deployment filesystem is read-only."""
    override = (
        os.getenv("TASKHUB_DATABASE_PATH") or os.getenv("DATABASE_PATH") or ""
    ).strip()
    if override:
        return override
    if os.getenv("VERCEL", "").strip().lower() in {"1", "true", "yes"}:
        return str(Path(tempfile.gettempdir()) / "task_tracker.db")
    return str(PROJECT_ROOT / "task_tracker.db")


DEFAULT_DATABASE = _resolve_database_path()
REACT_DIST_DIR = PROJECT_ROOT / "dist"
DEFAULT_TASK_LIST_NAMES = ("Work", "Personal", "Study", "Other")

# Optional patch point for tests or alternative Supabase client factories.
create_client = None

MAX_TASKS_PER_REQUEST = 200
MAX_TITLE_LENGTH = 200
MAX_DESCRIPTION_LENGTH = 5000
MAX_CATEGORY_LENGTH = 100
MAX_PRIORITY_LENGTH = 30
MAX_DEADLINE_LENGTH = 40
MAX_FEEDBACK_LENGTH = 5000
MAX_AVATAR_LENGTH = 1_500_000
MAX_PASSWORD_LENGTH = 1024
MAX_USERNAME_LENGTH = 80
MAX_EMAIL_LENGTH = 254

PASSWORD_REQUIREMENTS_MESSAGE = (
    "Password must be at least 8 characters and include an uppercase letter, "
    "a lowercase letter, a number, and a special character."
)

API_RATE_LIMIT_MAX = 30
API_RATE_LIMIT_WINDOW_SECONDS = 60
DIGEST_RATE_LIMIT_MAX = 1
DIGEST_RATE_LIMIT_WINDOW_SECONDS = 60

SECURITY_HEADERS = {
    "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": (
        "default-src 'self'; "
        "script-src 'self'; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' data: https://fonts.gstatic.com; "
        "img-src 'self' data: blob: https://*.supabase.co; "
        "connect-src 'self' https://*.supabase.co wss://*.supabase.co; "
        "frame-ancestors 'none'; "
        "base-uri 'self'; "
        "form-action 'self'; "
        "object-src 'none'"
    ),
}


class RateLimiter:
    """Small in-memory sliding-window limiter keyed by user or IP."""

    def __init__(self):
        self._events = {}
        self._lock = threading.Lock()

    def check(self, key, limit, window_seconds):
        now = time.time()
        cutoff = now - window_seconds
        with self._lock:
            events = self._events.setdefault(key, deque())
            while events and events[0] <= cutoff:
                events.popleft()
            if len(events) >= limit:
                retry_after = max(1, int(math.ceil(events[0] + window_seconds - now)))
                return retry_after
            events.append(now)
        return None


def _is_production_environment():
    vercel = os.getenv("VERCEL", "").strip().lower()
    flask_env = os.getenv("FLASK_ENV", "").strip().lower()
    return vercel in {"1", "true", "yes"} or flask_env == "production"


def _debug_enabled():
    if _is_production_environment():
        return False
    return os.getenv("FLASK_DEBUG", "").strip().lower() in {"1", "true", "yes"}


def _supabase_url():
    return (
        os.getenv("SUPABASE_URL")
        or os.getenv("VITE_SUPABASE_URL")
        or ""
    ).strip() or None


def _supabase_anon_key():
    for name in (
        "SUPABASE_ANON_KEY",
        "SUPABASE_PUBLISHABLE_KEY",
        "SUPABASE_KEY",
        "VITE_SUPABASE_ANON_KEY",
        "VITE_SUPABASE_PUBLISHABLE_KEY",
        "VITE_SUPABASE_KEY",
    ):
        value = (os.getenv(name) or "").strip()
        if value:
            return value
    return None


def _supabase_service_key():
    for name in ("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SERVICE_KEY"):
        value = (os.getenv(name) or "").strip()
        if value:
            return value
    return None


def _get_supabase_client(token=None):
    candidate = globals().get("supabase")
    if candidate is not None:
        auth = getattr(candidate, "auth", None)
        if auth is not None and callable(getattr(auth, "get_user", None)):
            return candidate
    supabase_url = _supabase_url()
    supabase_key = _supabase_service_key() or _supabase_anon_key()
    if not supabase_url or not supabase_key:
        return None
    factory = globals().get("create_client")
    if factory is None and supabase is not None:
        factory = getattr(supabase, "create_client", None)
    if factory is None:
        return None
    try:
        client = factory(supabase_url, supabase_key)
    except Exception:
        return None
    if token:
        try:
            client.postgrest.auth(token)
        except Exception:
            pass
    return client


def _normalize_supabase_user(response):
    user = getattr(response, "user", None)
    if user is None and isinstance(response, dict):
        if "user" in response:
            user = response.get("user")
        elif isinstance(response.get("data"), dict) and "user" in response["data"]:
            user = response["data"].get("user")
        elif "email" in response:
            user = response
    if user is None:
        data = getattr(response, "data", None)
        if isinstance(data, dict) and "user" in data:
            user = data.get("user")
        elif data is not None and hasattr(data, "user"):
            user = data.user
    if user is None:
        return None
    if isinstance(user, dict):
        email = user.get("email")
        user_id = user.get("id")
    else:
        email = getattr(user, "email", None)
        user_id = getattr(user, "id", None)
    if not email or not isinstance(email, str) or "@" not in email.strip():
        return None
    return {
        "id": str(user_id) if user_id else email.strip(),
        "email": email.strip(),
    }


def _request_bearer_token():
    """Return a well-formed bearer token from the request, or None."""
    header = request.headers.get("Authorization", "")
    if not isinstance(header, str):
        return None
    value = header.strip()
    if not value.lower().startswith("bearer "):
        return None
    token = value[7:].strip()
    return token or None


def validate_password_strength(password):
    """Return an error message when a password does not meet the policy."""
    value = str(password or "")
    if not value:
        return "Password is required."
    if len(value) > MAX_PASSWORD_LENGTH:
        return "Password is too long."
    if len(value) < 8:
        return PASSWORD_REQUIREMENTS_MESSAGE
    if not re.search(r"[A-Z]", value):
        return PASSWORD_REQUIREMENTS_MESSAGE
    if not re.search(r"[a-z]", value):
        return PASSWORD_REQUIREMENTS_MESSAGE
    if not re.search(r"[0-9]", value):
        return PASSWORD_REQUIREMENTS_MESSAGE
    if not re.search(r"[^A-Za-z0-9\s]", value):
        return PASSWORD_REQUIREMENTS_MESSAGE
    return None


def _validate_task_payload(tasks):
    if (
        not isinstance(tasks, list)
        or len(tasks) > MAX_TASKS_PER_REQUEST
        or not all(isinstance(task, dict) for task in tasks)
    ):
        raise ValueError(
            f"Tasks must be a list of no more than {MAX_TASKS_PER_REQUEST} task records."
        )
    for task in tasks:
        for field, max_length in (
            ("title", MAX_TITLE_LENGTH),
            ("description", MAX_DESCRIPTION_LENGTH),
            ("category", MAX_CATEGORY_LENGTH),
            ("priority", MAX_PRIORITY_LENGTH),
            ("deadline", MAX_DEADLINE_LENGTH),
            ("due_date", MAX_DEADLINE_LENGTH),
            ("list_name", MAX_CATEGORY_LENGTH),
            ("listName", MAX_CATEGORY_LENGTH),
        ):
            value = task.get(field)
            if value is not None and len(str(value)) > max_length:
                raise ValueError(f"{field} is too long.")


def _validate_task_fields(title, description, priority, category, deadline):
    for field, value, max_length in (
        ("title", title, MAX_TITLE_LENGTH),
        ("description", description, MAX_DESCRIPTION_LENGTH),
        ("priority", priority, MAX_PRIORITY_LENGTH),
        ("category", category, MAX_CATEGORY_LENGTH),
        ("deadline", deadline, MAX_DEADLINE_LENGTH),
    ):
        if value is not None and len(str(value)) > max_length:
            raise ValueError(f"{field} is too long.")


def _fetch_supabase_tasks(token=None, user_id=None):
    """Fetch tasks from Supabase, tolerating missing credentials or bad tokens."""
    if not user_id:
        return None
    client = _get_supabase_client(token=token)
    if client is None:
        return None
    try:
        query = client.table("tasks").select("*")
        filter_owner = getattr(query, "eq", None)
        if callable(filter_owner):
            query = filter_owner("user_id", user_id)
        resp = query.execute()
    except Exception:
        return None
    rows = getattr(resp, "data", None) if resp is not None else None
    if rows is None and isinstance(resp, dict):
        rows = resp.get("data")
    if rows is None:
        return None
    try:
        records = [dict(row) for row in rows]
    except (TypeError, ValueError):
        return None
    if any("user_id" in row for row in records):
        return [
            row for row in records
            if str(row.get("user_id")) == str(user_id)
        ]
    return records


def _fetch_sqlite_tasks(database, user_id=None):
    if user_id is None:
        return []
    try:
        conn = get_db(database)
    except sqlite3.Error:
        return []
    query = """
        SELECT t.id, t.title, t.description, t.deadline, t.priority,
               t.category, t.status, t.estimated_hours, t.start_time, t.end_time,
               CASE
                   WHEN l.name IS NOT NULL AND NOT (l.is_default = 1 AND l.name = 'Other')
                   THEN l.name
                   ELSE COALESCE(NULLIF(TRIM(t.category), ''), l.name, 'Other')
               END AS list_name
        FROM tasks t
        LEFT JOIN task_lists l ON l.id = t.list_id
    """
    params = ()
    if user_id is not None:
        query += " WHERE t.user_id = ?"
        params = (user_id,)
    try:
        rows = conn.execute(query, params).fetchall()
    except sqlite3.Error:
        return []
    finally:
        conn.close()
    return [dict(row) for row in rows]


try:
    # Load the pipeline exported by the notebook once at module import.
    MODEL_RESULTS = load_saved_model()
    PRIORITY_MODEL = MODEL_RESULTS["pipeline"]
except Exception as error:
    print(
        "Could not load the saved priority model "
        f"(run notebooks/task_priority_pipeline.ipynb to export it): {error}"
    )
    MODEL_RESULTS = None
    PRIORITY_MODEL = None


def get_db(database):
    conn = sqlite3.connect(database)
    conn.row_factory = sqlite3.Row
    return conn


def hash_password(password):
    return generate_password_hash(password)


def verify_password(stored_hash, password):
    if not stored_hash or not isinstance(stored_hash, str):
        return False
    try:
        return check_password_hash(stored_hash, password)
    except (TypeError, ValueError):
        return False


def hash_api_key(api_key):
    return generate_password_hash(api_key)


def verify_api_key(stored_hash, api_key):
    return verify_password(stored_hash, api_key)


def ensure_default_task_lists(conn, user_id):
    for name in DEFAULT_TASK_LIST_NAMES:
        conn.execute(
            """
            INSERT OR IGNORE INTO task_lists (user_id, name, is_default)
            VALUES (?, ?, 1)
            """,
            (user_id, name),
        )
        task_list = conn.execute(
            "SELECT id FROM task_lists WHERE user_id = ? AND name = ?",
            (user_id, name),
        ).fetchone()
        if task_list:
            conn.execute(
                """
                UPDATE tasks SET list_id = ?
                WHERE user_id = ? AND category = ? AND list_id IS NULL
                """,
                (task_list["id"], user_id, name),
            )
    fallback_list_id = default_task_list_id(conn, user_id, "Other")
    if fallback_list_id:
        conn.execute(
            "UPDATE tasks SET list_id = ? WHERE user_id = ? AND list_id IS NULL",
            (fallback_list_id, user_id),
        )


def default_task_list_id(conn, user_id, category):
    name = category if category in DEFAULT_TASK_LIST_NAMES else "Other"
    task_list = conn.execute(
        "SELECT id FROM task_lists WHERE user_id = ? AND name = ? AND is_default = 1",
        (user_id, name),
    ).fetchone()
    return task_list["id"] if task_list else None


def owned_task_list_id(conn, user_id, value):
    if isinstance(value, bool) or not isinstance(value, (int, str)):
        return None
    try:
        list_id = int(value)
    except ValueError:
        return None
    if list_id < 1 or str(list_id) != str(value).strip():
        return None
    task_list = conn.execute(
        "SELECT id FROM task_lists WHERE id = ? AND user_id = ?",
        (list_id, user_id),
    ).fetchone()
    return task_list["id"] if task_list else None


def parse_task_time(value):
    if value in (None, ""):
        return None
    if not isinstance(value, str):
        raise ValueError("Task times must use HH:MM format.")
    try:
        parsed = datetime.strptime(value, "%H:%M")
    except ValueError as error:
        raise ValueError("Task times must use HH:MM format.") from error
    if parsed.strftime("%H:%M") != value:
        raise ValueError("Task times must use HH:MM format.")
    return value


def _task_completed(data, default_status="pending"):
    if "completed" in data:
        value = data["completed"]
    elif "is_completed" in data:
        value = data["is_completed"]
    else:
        value = data.get("status", default_status)
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    return str(value or "").strip().casefold() in {
        "1", "true", "yes", "y", "completed", "complete", "done"
    }


def _requested_estimated_hours(data, default=0):
    for key in ("estimated_hours", "estimatedHours", "hours", "duration"):
        if key in data and data[key] not in (None, ""):
            raw, divisor = data[key], 1
            break
    else:
        for key in ("estimated_minutes", "duration_minutes", "minutes"):
            if key in data and data[key] not in (None, ""):
                raw, divisor = data[key], 60
                break
        else:
            return float(default or 0)
    if isinstance(raw, bool):
        raise ValueError("Estimated hours must be a non-negative number.")
    try:
        value = float(raw) / divisor
    except (TypeError, ValueError) as error:
        raise ValueError("Estimated hours must be a non-negative number.") from error
    if not math.isfinite(value) or value < 0:
        raise ValueError("Estimated hours must be a non-negative number.")
    return value


def _email_task_completed(task):
    value = task.get("completed")
    if value is None:
        value = task.get("is_completed", task.get("status", False))
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    return str(value or "").strip().casefold() in {
        "1", "true", "yes", "y", "completed", "complete", "done"
    }


def _email_task_deadline(task):
    value = task.get("deadline") or task.get("due_date") or task.get("dueDate")
    if not value:
        return None
    candidate = str(value).strip()[:10]
    try:
        return date.fromisoformat(candidate).isoformat()
    except ValueError:
        return None


def _email_escape(value):
    return html.escape(str(value if value is not None else ""), quote=True)


def _email_table(headers, rows):
    header_html = "".join(
        f'<th style="padding:10px 12px;text-align:left;border-bottom:1px solid #bbb;'
        f'font-size:11px;text-transform:uppercase;letter-spacing:.06em">{_email_escape(header)}</th>'
        for header in headers
    )
    body_html = "".join(
        "<tr>" + "".join(
            f'<td style="padding:10px 12px;border-bottom:1px solid #e5e5e5;'
            f'vertical-align:top;font-size:13px">{_email_escape(value) or "—"}</td>'
            for value in row
        ) + "</tr>"
        for row in rows
    )
    if not body_html:
        body_html = (
            f'<tr><td colspan="{len(headers)}" style="padding:18px 12px;color:#666;'
            'text-align:center">No tasks to show.</td></tr>'
        )
    return (
        '<table role="presentation" style="width:100%;border-collapse:collapse;'
        'border:1px solid #ddd;color:#111;background:#fff">'
        f"<thead><tr>{header_html}</tr></thead><tbody>{body_html}</tbody></table>"
    )


def _digest_html(title, summary, content):
    return f"""<!doctype html>
<html><body style="margin:0;padding:32px 12px;background:#f3f3f3;color:#111;
font-family:Arial,Helvetica,sans-serif">
<main style="max-width:760px;margin:0 auto;padding:28px;background:#fff;
border:1px solid #ddd;border-radius:8px">
<div style="font-size:11px;font-weight:700;letter-spacing:.12em;color:#555">LADDER</div>
<h1 style="margin:14px 0 8px;font-size:23px;line-height:1.25">{_email_escape(title)}</h1>
<p style="margin:0 0 22px;color:#555">{_email_escape(summary)}</p>
{content}
<p style="margin:24px 0 0;color:#777;font-size:11px">Sent by Ladder after your manual request.</p>
</main></body></html>"""


def _make_digest_message(recipient, subject, html_body):
    message = EmailMessage()
    message["Subject"] = subject
    sender = os.getenv("SMTP_FROM") or "Ladder <laddertask@gmail.com>"
    sender_name, sender_address = parseaddr(sender)
    message["From"] = (
        formataddr((sender_name or "Ladder", sender_address))
        if sender_address
        else sender
    )
    message["To"] = recipient
    message.set_content("This email contains an HTML Ladder digest.")
    message.add_alternative(html_body, subtype="html")
    return message


def _verify_supabase_bearer(token):
    if not token or not isinstance(token, str):
        return None
    client = _get_supabase_client()
    if client is None:
        return None
    try:
        response = client.auth.get_user(token)
    except Exception:
        return None
    return _normalize_supabase_user(response)


def _request_client_ip():
    if os.getenv("VERCEL"):
        forwarded = request.headers.get("X-Forwarded-For", "")
        if forwarded:
            return forwarded.split(",")[0].strip()
    return request.remote_addr or "unknown"


def _allowed_origins():
    origins = set()
    host = (request.host or "").strip().lower()
    if host:
        origins.add(f"http://{host}")
        origins.add(f"https://{host}")
        bare_host = host.split(":")[0]
        if bare_host and bare_host != host:
            origins.add(f"http://{bare_host}")
            origins.add(f"https://{bare_host}")
    for env_name in ("APP_ORIGIN", "PUBLIC_APP_URL", "FRONTEND_URL", "VERCEL_URL"):
        value = os.getenv(env_name, "").strip()
        if not value:
            continue
        if "://" not in value:
            value = f"https://{value}"
        parsed = urlparse(value)
        if parsed.scheme in ("http", "https") and parsed.netloc:
            origins.add(f"{parsed.scheme}://{parsed.netloc}".lower())
    allowed_origins_env = os.getenv("ALLOWED_ORIGINS", "")
    for value in allowed_origins_env.split(","):
        parsed = urlparse(value.strip())
        if parsed.scheme in ("http", "https") and parsed.netloc:
            origins.add(f"{parsed.scheme}://{parsed.netloc}".lower())
    if not _is_production_environment() and host.split(":")[0] in ("localhost", "127.0.0.1"):
        origins.update({
            "http://localhost:5173",
            "http://127.0.0.1:5173",
        })
    return origins


def _normalized_origin(value):
    if not value or not isinstance(value, str):
        return None
    try:
        parsed = urlparse(value.strip())
    except ValueError:
        return None
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return None
    return f"{parsed.scheme}://{parsed.netloc}".lower()


def validate_task_schedule(start_time, end_time):
    if (start_time is None) != (end_time is None):
        raise ValueError("Add both a start and end time, or leave both blank.")
    if start_time and start_time >= end_time:
        raise ValueError("The end time must be later than the start time.")


def init_database(database):
    conn = get_db(database)
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            password TEXT NOT NULL,
            email TEXT,
            full_name TEXT,
            avatar TEXT,
            session_version INTEGER NOT NULL DEFAULT 0,
            created_date TEXT DEFAULT CURRENT_TIMESTAMP
        )
        """
    )
    user_columns = {row["name"] for row in conn.execute("PRAGMA table_info(users)").fetchall()}
    for column, definition in (
        ("email", "TEXT"),
        ("full_name", "TEXT"),
        ("avatar", "TEXT"),
        ("session_version", "INTEGER NOT NULL DEFAULT 0"),
    ):
        if column not in user_columns:
            conn.execute(f"ALTER TABLE users ADD COLUMN {column} {definition}")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS task_lists (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            is_default INTEGER NOT NULL DEFAULT 0,
            created_date TEXT DEFAULT CURRENT_TIMESTAMP,
            UNIQUE (user_id, name),
            FOREIGN KEY (user_id) REFERENCES users (id)
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            title TEXT NOT NULL,
            description TEXT,
            deadline TEXT NOT NULL,
            priority TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'Work',
            status TEXT DEFAULT 'pending',
            created_date TEXT DEFAULT CURRENT_TIMESTAMP,
            estimated_hours REAL NOT NULL DEFAULT 0,
            start_time TEXT,
            end_time TEXT,
            list_id INTEGER REFERENCES task_lists(id),
            FOREIGN KEY (user_id) REFERENCES users (id)
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS support_feedback (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            message TEXT NOT NULL,
            created_date TEXT DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users (id)
        )
        """
    )
    task_columns = {
        row["name"] for row in conn.execute("PRAGMA table_info(tasks)").fetchall()
    }
    for column, definition in (
        ("start_time", "TEXT"),
        ("end_time", "TEXT"),
        ("estimated_hours", "REAL NOT NULL DEFAULT 0"),
        ("list_id", "INTEGER REFERENCES task_lists(id)"),
    ):
        if column not in task_columns:
            conn.execute(f"ALTER TABLE tasks ADD COLUMN {column} {definition}")

    users = conn.execute("SELECT id FROM users").fetchall()
    for user in users:
        ensure_default_task_lists(conn, user["id"])
    conn.commit()
    conn.close()


def create_app(config=None):
    app = Flask(
        __name__,
        template_folder=None,
        static_folder=None,
    )
    app.config["DATABASE"] = DEFAULT_DATABASE
    app.config["SESSION_COOKIE_HTTPONLY"] = True
    app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
    if config:
        app.config.update(config)

    production = _is_production_environment()
    if production:
        app.config["DEBUG"] = False
    if not app.config.get("SECRET_KEY"):
        secret_key = os.getenv("FLASK_SECRET_KEY", "").strip()
        app.config["SECRET_KEY"] = secret_key or secrets.token_hex(32)
    if production:
        app.config["SESSION_COOKIE_SECURE"] = True

    try:
        init_database(app.config["DATABASE"])
    except Exception:
        # Vercel's filesystem is read-only outside /tmp; never fail module import.
        print("Could not initialize the local SQLite database:", file=sys.stderr)
        traceback.print_exc()

    api_rate_limiter = RateLimiter()
    digest_rate_limiter = RateLimiter()
    app.extensions["ladder_rate_limiters"] = {
        "api": api_rate_limiter,
        "digest": digest_rate_limiter,
    }

    @app.before_request
    def enforce_origin_and_rate_limits():
        if request.path.startswith("/api/") or request.method not in ("GET", "HEAD", "OPTIONS"):
            allowed_origins = _allowed_origins()
            for header_name in ("Origin", "Referer"):
                header_value = request.headers.get(header_name)
                if header_value is None:
                    continue
                if _normalized_origin(header_value) in allowed_origins:
                    continue
                parsed_origin = urlparse(header_value.strip())
                is_local_dev_origin = (
                    not _is_production_environment()
                    and parsed_origin.scheme in ("http", "https")
                    and parsed_origin.hostname in ("localhost", "127.0.0.1")
                )
                if not is_local_dev_origin:
                    return jsonify({"error": "Origin not allowed."}), 403

        if request.path.startswith("/api/") and request.method != "OPTIONS":
            user_id = session.get("user_id")
            identity = (
                f"user:{user_id}" if user_id else f"ip:{_request_client_ip()}"
            )
            retry_after = api_rate_limiter.check(
                identity,
                API_RATE_LIMIT_MAX,
                API_RATE_LIMIT_WINDOW_SECONDS,
            )
            if retry_after is not None:
                response = jsonify({
                    "error": "Too many requests. Please slow down and try again later."
                })
                response.status_code = 429
                response.headers["Retry-After"] = str(retry_after)
                return response
        return None

    @app.after_request
    def add_security_headers(response):
        for header_name, header_value in SECURITY_HEADERS.items():
            response.headers[header_name] = header_value
        return response

    @app.errorhandler(HTTPException)
    def handle_http_exception(error):
        if request.path.startswith("/api/"):
            status_code = error.code or 500
            if status_code >= 500:
                return jsonify({"error": "An internal server error occurred."}), status_code
            return jsonify({
                "error": error.description or "Request failed."
            }), status_code
        return error

    @app.errorhandler(Exception)
    def handle_unexpected_exception(error):
        app.logger.error(
            "Unhandled error while processing %s %s: %s",
            request.method,
            request.path,
            type(error).__name__,
        )
        return jsonify({"error": "An internal server error occurred."}), 500

    def current_user():
        user_id = session.get("user_id")
        if not user_id:
            return None
        conn = get_db(app.config["DATABASE"])
        user = conn.execute(
            "SELECT id, username, email, full_name, avatar, session_version FROM users WHERE id = ?", (user_id,)
        ).fetchone()
        conn.close()
        if user and int(session.get("auth_version", 0)) != int(user["session_version"]):
            session.clear()
            return None
        return user

    @app.route("/", methods=["GET"])
    def index():
        return send_from_directory(str(REACT_DIST_DIR), "index.html")

    @app.route("/login", methods=["POST"])
    def login():
        username = request.form.get("username", "").strip()
        password = request.form.get("password", "").strip()
        if not username or not password:
            flash("Please enter username and password!", "error")
            return redirect(url_for("index"))

        conn = get_db(app.config["DATABASE"])
        user = conn.execute(
            "SELECT id, username, password, session_version FROM users WHERE username = ?",
            (username,),
        ).fetchone()
        conn.close()

        if not user or not verify_password(user["password"], password):
            flash("Invalid username or password!", "error")
            return redirect(url_for("index"))

        session["user_id"] = user["id"]
        session["auth_version"] = user["session_version"]
        return redirect(url_for("index"))

    @app.route("/signup", methods=["GET", "POST"])
    def signup():
        if request.method == "GET":
            return send_from_directory(str(REACT_DIST_DIR), "index.html")

        username = request.form.get("username", "").strip()
        email = request.form.get("email", "").strip()
        password = request.form.get("password", "").strip()
        confirm = request.form.get("confirm", "").strip()

        if not username or not password or not confirm:
            flash("Username and passwords are required!", "error")
            return redirect(url_for("signup"))
        if password != confirm:
            flash("Passwords do not match!", "error")
            return redirect(url_for("signup"))
        policy_error = validate_password_strength(password)
        if policy_error:
            flash(policy_error, "error")
            return redirect(url_for("signup"))
        if len(username) > MAX_USERNAME_LENGTH or len(email) > MAX_EMAIL_LENGTH:
            flash("Username or email is too long!", "error")
            return redirect(url_for("signup"))

        conn = get_db(app.config["DATABASE"])
        try:
            cursor = conn.execute(
                "INSERT INTO users (username, email, password) VALUES (?, ?, ?)",
                (username, email, hash_password(password)),
            )
            user_id = cursor.lastrowid
            ensure_default_task_lists(conn, user_id)
            conn.commit()
        except sqlite3.IntegrityError:
            conn.close()
            flash("Username already exists!", "error")
            return redirect(url_for("signup"))
        except Exception as exc:
            conn.close()
            app.logger.error("Signup failed: %s", type(exc).__name__)
            flash("An error occurred while creating your account.", "error")
            return redirect(url_for("signup"))
        conn.close()

        session["user_id"] = user_id
        session["auth_version"] = 0
        flash("Account created successfully! You are now logged in.", "success")
        return redirect(url_for("index"))

    @app.route("/logout", methods=["POST"])
    def logout():
        session.clear()
        return redirect(url_for("index"))

    @app.route("/tasks", methods=["POST"])
    def add_task():
        user = current_user()
        if not user:
            return redirect(url_for("index"))

        title = request.form.get("title", "").strip()
        description = request.form.get("description", "").strip()
        deadline = request.form.get("deadline", "").strip()
        priority = request.form.get("priority", "Medium")
        category = request.form.get("category", "Work")

        if not title or not deadline:
            flash("Title and Deadline are required!", "error")
            return redirect(url_for("index"))
        try:
            datetime.strptime(deadline, "%Y-%m-%d")
        except ValueError:
            flash("Invalid date format! Please use YYYY-MM-DD", "error")
            return redirect(url_for("index"))

        conn = get_db(app.config["DATABASE"])
        ensure_default_task_lists(conn, user["id"])
        task_list_id = default_task_list_id(conn, user["id"], category)
        conn.execute(
            """
            INSERT INTO tasks (user_id, title, description, deadline, priority, category, list_id)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (user["id"], title, description, deadline, priority, category, task_list_id),
        )
        conn.commit()
        conn.close()
        flash("Task added successfully!", "success")
        return redirect(url_for("index"))

    @app.route("/tasks/<int:task_id>/complete", methods=["POST"])
    def mark_complete(task_id):
        return set_task_status(task_id, "completed")

    @app.route("/tasks/<int:task_id>/pending", methods=["POST"])
    def mark_pending(task_id):
        return set_task_status(task_id, "pending")

    def set_task_status(task_id, status):
        user = current_user()
        if not user:
            return redirect(url_for("index"))
        conn = get_db(app.config["DATABASE"])
        conn.execute(
            "UPDATE tasks SET status = ? WHERE user_id = ? AND id = ?",
            (status, user["id"], task_id),
        )
        conn.commit()
        conn.close()
        flash(
            "Task marked as complete!"
            if status == "completed"
            else "Task marked as pending!",
            "success",
        )
        return redirect(url_for("index"))

    @app.route("/tasks/<int:task_id>/delete", methods=["POST"])
    def delete_task(task_id):
        user = current_user()
        if not user:
            return redirect(url_for("index"))
        conn = get_db(app.config["DATABASE"])
        conn.execute(
            "DELETE FROM tasks WHERE user_id = ? AND id = ?",
            (user["id"], task_id),
        )
        conn.commit()
        conn.close()
        flash("Task deleted successfully!", "success")
        return redirect(url_for("index"))

    @app.route("/api/me", methods=["GET"])
    def api_me():
        user = current_user()
        return jsonify(
            {
                "user": {
                    "id": user["id"],
                    "username": user["username"],
                    "email": user["email"] or (
                        user["username"] if "@" in user["username"] else ""
                    ),
                    "full_name": user["full_name"],
                    "avatar": user["avatar"],
                } if user else None
            }
        )

    @app.route("/api/login", methods=["POST"])
    def api_login():
        data = request.get_json(silent=True) or {}
        username = str(data.get("username", "")).strip()
        password = str(data.get("password", "")).strip()
        if not username or not password:
            return jsonify({"error": "Please enter username and password!"}), 400

        conn = get_db(app.config["DATABASE"])
        user = conn.execute(
            "SELECT id, username, email, full_name, avatar, session_version, password FROM users WHERE username = ?",
            (username,),
        ).fetchone()
        conn.close()
        if not user or not verify_password(user["password"], password):
            return jsonify({"error": "Invalid username or password!"}), 401

        session["user_id"] = user["id"]
        session["auth_version"] = user["session_version"]
        return jsonify({
            "user": {
                "id": user["id"],
                "username": user["username"],
                "email": user["email"] or (
                    user["username"] if "@" in user["username"] else ""
                ),
                "full_name": user["full_name"],
                "avatar": user["avatar"],
            }
        })

    @app.route("/api/register", methods=["POST"])
    @app.route("/api/signup", methods=["POST"])
    def api_signup():
        data = request.get_json(silent=True) or {}
        username = str(data.get("username", "")).strip()
        email = str(data.get("email", "")).strip()
        password = str(data.get("password", "")).strip()
        confirm = str(data.get("confirm", "")).strip()

        if not username or not password or not confirm:
            return jsonify({"error": "Username and passwords are required!"}), 400
        if password != confirm:
            return jsonify({"error": "Passwords do not match!"}), 400
        policy_error = validate_password_strength(password)
        if policy_error:
            return jsonify({"error": policy_error}), 400
        if len(username) > MAX_USERNAME_LENGTH or len(email) > MAX_EMAIL_LENGTH:
            return jsonify({"error": "Username or email is too long."}), 400

        conn = get_db(app.config["DATABASE"])
        try:
            cursor = conn.execute(
                "INSERT INTO users (username, email, password) VALUES (?, ?, ?)",
                (username, email, hash_password(password)),
            )
            user_id = cursor.lastrowid
            ensure_default_task_lists(conn, user_id)
            conn.commit()
        except sqlite3.IntegrityError:
            conn.close()
            return jsonify({"error": "Username already exists!"}), 409
        conn.close()

        session["user_id"] = user_id
        session["auth_version"] = 0
        return (
            jsonify({
                "user": {
                    "id": user_id,
                    "username": username,
                    "email": email or (username if "@" in username else ""),
                    "full_name": None,
                    "avatar": None,
                }
            }),
            201,
        )

    @app.route("/api/logout", methods=["POST"])
    def api_logout():
        session.clear()
        return jsonify({"ok": True})

    @app.route("/api/profile", methods=["PATCH", "POST", "PUT"])
    @app.route("/api/me", methods=["PATCH", "POST", "PUT"])
    def api_profile():
        user = current_user()
        if not user:
            return jsonify({"error": "Authentication required"}), 401
        data = request.get_json(silent=True) or {}
        full_name = str(data.get("full_name", user["full_name"] or "")).strip()
        username = str(data.get("username", user["username"])).strip()
        avatar = data.get("avatar", user["avatar"])
        if avatar is not None and not isinstance(avatar, str):
            return jsonify({"error": "Avatar must be an image data URL or empty."}), 400
        if avatar and len(avatar) > 1_500_000:
            return jsonify({"error": "Avatar image must be smaller than 1 MB."}), 400
        if not full_name or len(full_name) > 100:
            return jsonify({"error": "Full name must be between 1 and 100 characters."}), 400
        if not username or len(username) > 80:
            return jsonify({"error": "Username must be between 1 and 80 characters."}), 400
        conn = get_db(app.config["DATABASE"])
        duplicate = conn.execute(
            "SELECT id FROM users WHERE lower(username) = lower(?) AND id != ?",
            (username, user["id"]),
        ).fetchone()
        if duplicate:
            conn.close()
            return jsonify({"error": "That username is already in use."}), 409
        email = user["email"] or (
            user["username"] if "@" in user["username"] else ""
        )
        conn.execute(
            "UPDATE users SET full_name = ?, username = ?, email = ?, avatar = ? WHERE id = ?",
            (full_name, username, email, avatar, user["id"]),
        )
        conn.commit()
        conn.close()
        return jsonify({
            "user": {
                "id": user["id"],
                "username": username,
                "email": email,
                "full_name": full_name,
                "avatar": avatar,
            }
        })

    @app.route("/api/change-password", methods=["POST"])
    def api_change_password():
        user = current_user()
        if not user:
            return jsonify({"error": "Authentication required"}), 401
        data = request.get_json(silent=True) or {}
        current_password = str(data.get("current_password", ""))
        new_password = str(data.get("new_password", ""))
        policy_error = validate_password_strength(new_password)
        if policy_error:
            return jsonify({"error": policy_error}), 400
        conn = get_db(app.config["DATABASE"])
        stored = conn.execute("SELECT password FROM users WHERE id = ?", (user["id"],)).fetchone()
        if not stored or not verify_password(stored["password"], current_password):
            conn.close()
            return jsonify({"error": "Current password is incorrect."}), 400
        conn.execute("UPDATE users SET password = ? WHERE id = ?", (hash_password(new_password), user["id"]))
        conn.commit()
        conn.close()
        return jsonify({"ok": True})

    @app.route("/api/logout-other-sessions", methods=["POST"])
    def api_logout_other_sessions():
        user = current_user()
        if not user:
            return jsonify({"error": "Authentication required"}), 401
        conn = get_db(app.config["DATABASE"])
        conn.execute("UPDATE users SET session_version = session_version + 1 WHERE id = ?", (user["id"],))
        version = conn.execute("SELECT session_version FROM users WHERE id = ?", (user["id"],)).fetchone()[0]
        conn.commit()
        conn.close()
        session["auth_version"] = version
        return jsonify({"ok": True, "revoked_other_sessions": True})

    @app.route("/api/account", methods=["DELETE"])
    def api_delete_account():
        user = current_user()
        if not user:
            return jsonify({"error": "Authentication required"}), 401
        data = request.get_json(silent=True) or {}
        if data.get("confirmation") != "DELETE":
            return jsonify({"error": "Type DELETE to confirm account removal."}), 400
        conn = get_db(app.config["DATABASE"])
        conn.execute("DELETE FROM support_feedback WHERE user_id = ?", (user["id"],))
        conn.execute("DELETE FROM tasks WHERE user_id = ?", (user["id"],))
        conn.execute("DELETE FROM task_lists WHERE user_id = ?", (user["id"],))
        conn.execute("DELETE FROM users WHERE id = ?", (user["id"],))
        conn.commit()
        conn.close()
        session.clear()
        return jsonify({"ok": True})

    @app.route("/api/support", methods=["POST"])
    def api_support_feedback():
        user = current_user()
        if not user:
            return jsonify({"error": "Authentication required"}), 401
        data = request.get_json(silent=True) or {}
        message = str(data.get("message", "")).strip()
        if not message or len(message) > 5000:
            return jsonify({"error": "Feedback must be between 1 and 5000 characters."}), 400
        conn = get_db(app.config["DATABASE"])
        conn.execute("INSERT INTO support_feedback (user_id, message) VALUES (?, ?)", (user["id"], message))
        conn.commit()
        conn.close()
        return jsonify({"ok": True}), 201

    @app.route("/api/lists", methods=["GET", "POST"])
    def api_lists():
        user = current_user()
        if not user:
            return jsonify({"error": "Authentication required"}), 401

        conn = get_db(app.config["DATABASE"])
        if request.method == "GET":
            lists = conn.execute(
                """
                SELECT id, name, is_default FROM task_lists
                WHERE user_id = ?
                ORDER BY is_default DESC, id
                """,
                (user["id"],),
            ).fetchall()
            conn.close()
            return jsonify({
                "lists": [
                    {"id": item["id"], "name": item["name"], "is_default": bool(item["is_default"])}
                    for item in lists
                ]
            })

        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            data = {}
        name = data.get("name")
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 50:
            conn.close()
            return jsonify({"error": "List names must be between 1 and 50 characters."}), 400
        name = name.strip()
        duplicate = conn.execute(
            "SELECT id FROM task_lists WHERE user_id = ? AND lower(name) = lower(?)",
            (user["id"], name),
        ).fetchone()
        if duplicate:
            conn.close()
            return jsonify({"error": "A list with that name already exists."}), 409

        cursor = conn.execute(
            "INSERT INTO task_lists (user_id, name) VALUES (?, ?)",
            (user["id"], name),
        )
        conn.commit()
        task_list = {
            "id": cursor.lastrowid,
            "name": name,
            "is_default": False,
        }
        conn.close()
        return jsonify({"list": task_list}), 201

    @app.route("/api/lists/<int:list_id>", methods=["PATCH", "DELETE"])
    def api_list(list_id):
        user = current_user()
        if not user:
            return jsonify({"error": "Authentication required"}), 401

        conn = get_db(app.config["DATABASE"])
        task_list = conn.execute(
            "SELECT id, name, is_default FROM task_lists WHERE id = ? AND user_id = ?",
            (list_id, user["id"]),
        ).fetchone()
        if not task_list:
            conn.close()
            return jsonify({"error": "List not found"}), 404

        if request.method == "DELETE":
            if task_list["is_default"]:
                conn.close()
                return jsonify({"error": "Default lists cannot be deleted."}), 409
            task_count = conn.execute(
                "SELECT COUNT(*) FROM tasks WHERE list_id = ? AND user_id = ?",
                (list_id, user["id"]),
            ).fetchone()[0]
            if task_count:
                conn.close()
                return jsonify({"error": "Move or delete this list's tasks before deleting it."}), 409
            conn.execute(
                "DELETE FROM task_lists WHERE id = ? AND user_id = ?",
                (list_id, user["id"]),
            )
            conn.commit()
            conn.close()
            return jsonify({"ok": True})

        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            data = {}
        name = data.get("name")
        if task_list["is_default"]:
            conn.close()
            return jsonify({"error": "Default lists cannot be renamed."}), 409
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 50:
            conn.close()
            return jsonify({"error": "List names must be between 1 and 50 characters."}), 400
        name = name.strip()
        duplicate = conn.execute(
            """
            SELECT id FROM task_lists
            WHERE user_id = ? AND lower(name) = lower(?) AND id != ?
            """,
            (user["id"], name, list_id),
        ).fetchone()
        if duplicate:
            conn.close()
            return jsonify({"error": "A list with that name already exists."}), 409
        conn.execute(
            "UPDATE task_lists SET name = ? WHERE id = ? AND user_id = ?",
            (name, list_id, user["id"]),
        )
        conn.commit()
        conn.close()
        return jsonify({"list": {"id": list_id, "name": name, "is_default": False}})

    @app.route("/api/notifications/send-digest", methods=["POST"])
    def api_send_notification_digest():
        token = _request_bearer_token()
        if not token:
            return jsonify({"error": "Authentication required."}), 401

        verified_user = _verify_supabase_bearer(token)
        if not verified_user or not verified_user.get("email"):
            return jsonify({"error": "Invalid or expired authentication token."}), 401
        recipient = str(verified_user["email"]).strip()
        verified_user_id = str(verified_user.get("id") or recipient)
        parsed_address = parseaddr(recipient)[1]
        if (
            not parsed_address
            or parsed_address != recipient
            or "@" not in recipient
            or any(character in recipient for character in "\r\n")
        ):
            return jsonify({"error": "The authenticated account has no valid email address."}), 400

        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            return jsonify({"error": "A JSON request body is required."}), 400

        smtp_user = os.getenv("SMTP_USER", "").strip()
        tasks = data.get("tasks", [])
        try:
            _validate_task_payload(tasks)
        except ValueError as error:
            return jsonify({"error": str(error)}), 400
        weekly_goal_value = data.get("weekly_goal", 15)
        if isinstance(weekly_goal_value, bool):
            return jsonify({"error": "Weekly goal must be a whole number between 1 and 1000."}), 400
        try:
            weekly_goal = int(weekly_goal_value)
        except (TypeError, ValueError):
            return jsonify({"error": "Weekly goal must be a whole number between 1 and 1000."}), 400
        if weekly_goal < 1 or weekly_goal > 1000 or str(weekly_goal_value).strip() not in (
            str(weekly_goal), f"{weekly_goal}.0"
        ):
            return jsonify({"error": "Weekly goal must be a whole number between 1 and 1000."}), 400

        today = date.today().isoformat()
        completed_tasks = []
        overdue_tasks = []
        pending_tasks = []
        for task in tasks:
            task_completed = _email_task_completed(task)
            deadline = _email_task_deadline(task)
            normalized = {
                **task,
                "title": str(task.get("title") or "Untitled task")[:300],
                "description": str(task.get("description") or "")[:5000],
                "category": str(task.get("category") or task.get("list_name") or "Other")[:100],
                "priority": str(task.get("priority") or "Medium")[:30],
                "deadline": deadline or "",
                "completed": task_completed,
                "status": "Completed" if task_completed else "Pending",
            }
            if task_completed:
                completed_tasks.append(normalized)
            elif deadline and deadline < today:
                overdue_tasks.append(normalized)
            else:
                pending_tasks.append(normalized)

        if PRIORITY_MODEL is None:
            return jsonify({"error": "Task urgency model is not available."}), 503
        if overdue_tasks:
            _, _, probabilities = predict_tasks(PRIORITY_MODEL, overdue_tasks)
            classes = [str(label) for label in PRIORITY_MODEL.classes_]
            high_index = classes.index("High") if "High" in classes else None
            for task, row_probabilities in zip(overdue_tasks, probabilities):
                task["_urgency_score"] = (
                    round(float(row_probabilities[high_index]) * 100)
                    if high_index is not None else 0
                )
        else:
            probabilities = []

        pending_count = len(pending_tasks)
        overdue_count = len(overdue_tasks)
        completed_count = len(completed_tasks)
        pending_rows = [
            (task["title"], task["description"], task["category"], task["priority"], task["deadline"])
            for task in pending_tasks
        ]
        overdue_rows = [
            (
                task["title"],
                task["description"],
                task["deadline"],
                f'{task.get("_urgency_score", 0)}%',
            )
            for task in sorted(overdue_tasks, key=lambda item: item.get("_urgency_score", 0), reverse=True)
        ]
        completed_rows = [
            (task["title"], task["description"])
            for task in completed_tasks
        ]
        progress_percentage = min(100, round(completed_count / weekly_goal * 100))
        if progress_percentage >= 100:
            motivation = "Outstanding work—you reached your weekly completion goal. Keep that momentum going."
        elif progress_percentage >= 75:
            motivation = "You are close to your weekly goal. A few more focused wins will get you there."
        elif progress_percentage > 0:
            motivation = "You have already made progress this week. Keep taking the next task one step at a time."
        else:
            motivation = "A fresh week is a fresh start. Choose one manageable task and build momentum from there."

        messages = [
            _make_digest_message(
                recipient,
                f"[Ladder] Pending Tasks Summary — {pending_count} Pending",
                _digest_html(
                    "Pending Tasks Summary",
                    f"{pending_count} pending task(s) that are not overdue.",
                    _email_table(
                        ("Title", "Description", "Category", "Priority", "Deadline"),
                        pending_rows,
                    ),
                ),
            ),
            _make_digest_message(
                recipient,
                f"[Ladder] Overdue Tasks Alert — {overdue_count} Overdue",
                _digest_html(
                    "Overdue Tasks Alert",
                    f"{overdue_count} overdue task(s) need attention.",
                    _email_table(
                        ("Title", "Description", "Deadline", "ML Urgency Score"),
                        overdue_rows,
                    ),
                ),
            ),
            _make_digest_message(
                recipient,
                f"[Ladder] Weekly Completion Goal — {completed_count} of {weekly_goal} Completed",
                _digest_html(
                    "Weekly Completion Goal",
                    motivation,
                    (
                        f'<p style="margin:18px 0 8px;font-size:14px;font-weight:700">'
                        f'{completed_count} of {weekly_goal} tasks completed</p>'
                        '<div role="img" aria-label="Weekly goal progress" '
                        'style="height:12px;background:#e5e5e5;border:1px solid #ccc;border-radius:8px">'
                        f'<div style="height:100%;width:{progress_percentage}%;background:#111;'
                        'border-radius:8px"></div></div>'
                        '<h2 style="margin:24px 0 10px;font-size:16px">Completed tasks</h2>'
                        + _email_table(("Title", "Description"), completed_rows)
                    ),
                ),
            ),
        ]

        retry_after = digest_rate_limiter.check(
            f"digest:{verified_user_id}",
            DIGEST_RATE_LIMIT_MAX,
            DIGEST_RATE_LIMIT_WINDOW_SECONDS,
        )
        if retry_after is not None:
            response = jsonify({
                "status": "error",
                "error": "A digest was already sent recently. Please wait before trying again.",
                "message": "A digest was already sent recently. Please wait before trying again.",
            })
            response.status_code = 429
            response.headers["Retry-After"] = str(retry_after)
            return response

        smtp_host = os.getenv("SMTP_HOST")
        smtp_pass = os.getenv("SMTP_PASS", "").replace(" ", "")
        smtp_from = os.getenv("SMTP_FROM") or "Ladder <laddertask@gmail.com>"
        try:
            smtp_port = int(os.getenv("SMTP_PORT", "587"))
        except ValueError:
            smtp_port = 0
        if not smtp_host or not smtp_port or not smtp_user or not smtp_pass or not smtp_from:
            return jsonify({
                "status": "error",
                "message": "Email delivery is not configured on the server."
            }), 500

        try:
            with smtplib.SMTP(smtp_host, smtp_port) as smtp:
                smtp.starttls()
                smtp.login(smtp_user, smtp_pass)
                for message in messages:
                    smtp.send_message(message)
        except Exception as error:
            app.logger.warning("Ladder digest email delivery failed: %s", type(error).__name__)
            return jsonify({
                "status": "error",
                "message": "The email digests could not be sent. Please try again later."
            }), 500

        return jsonify({
            "status": "sent",
            "emails_sent": 3,
            "counts": {
                "pending": pending_count,
                "overdue": overdue_count,
                "completed": completed_count,
            },
        })


    @app.route("/api/tasks", methods=["GET", "POST"])
    def api_tasks():
        user = current_user()
        if not user:
            return jsonify({"error": "Authentication required"}), 401

        conn = get_db(app.config["DATABASE"])
        if request.method == "GET":
            search = request.args.get("search", "").strip()
            filter_value = request.args.get("filter", "All")
            query = (
                "SELECT id, title, description, deadline, priority, category, status, estimated_hours, "
                "list_id, start_time, end_time "
                "FROM tasks WHERE user_id = ?"
            )
            params = [user["id"]]
            if search:
                query += " AND (title LIKE ? OR description LIKE ?)"
                params.extend((f"%{search}%", f"%{search}%"))
            if filter_value == "Pending":
                query += " AND status = 'pending'"
            elif filter_value == "Completed":
                query += " AND status = 'completed'"
            elif filter_value == "High Priority":
                query += " AND priority = 'High'"
            elif filter_value in ("Work", "Personal", "Study", "Other"):
                query += " AND category = ?"
                params.append(filter_value)
            query += " ORDER BY deadline"
            tasks = [dict(row) for row in conn.execute(query, params).fetchall()]
            conn.close()
            return jsonify({"tasks": tasks})

        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            data = {}
        title = str(data.get("title", "")).strip()
        description = str(data.get("description", "")).strip()
        deadline = str(data.get("deadline", data.get("due_date", ""))).strip()
        priority = str(data.get("priority", "Medium"))
        category = str(data.get("category", "Work")).strip() or "Other"
        try:
            estimated_hours = _requested_estimated_hours(data)
        except ValueError as error:
            conn.close()
            return jsonify({"error": str(error)}), 400
        completed = _task_completed(data)
        try:
            start_time = parse_task_time(data.get("start_time"))
            end_time = parse_task_time(data.get("end_time"))
            validate_task_schedule(start_time, end_time)
        except ValueError as error:
            conn.close()
            return jsonify({"error": str(error)}), 400
        if not title or not deadline:
            conn.close()
            return jsonify({"error": "Title and Deadline are required!"}), 400
        try:
            _validate_task_fields(title, description, priority, category, deadline)
        except ValueError as error:
            conn.close()
            return jsonify({"error": str(error)}), 400
        try:
            datetime.strptime(deadline, "%Y-%m-%d")
        except ValueError:
            conn.close()
            return jsonify({"error": "Invalid date format! Please use YYYY-MM-DD"}), 400

        if "list_id" in data and data["list_id"] not in (None, ""):
            list_id = owned_task_list_id(conn, user["id"], data["list_id"])
            if list_id is None:
                conn.close()
                return jsonify({"error": "Task list not found."}), 400
        else:
            list_id = default_task_list_id(conn, user["id"], "Other")

        cursor = conn.execute(
            """
            INSERT INTO tasks (
                user_id, title, description, deadline, priority, category,
                list_id, start_time, end_time, estimated_hours, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user["id"], title, description, deadline, priority, category,
                list_id, start_time, end_time, estimated_hours,
                "completed" if completed else "pending"
            ),
        )
        conn.commit()
        task = conn.execute(
            """
            SELECT id, title, description, deadline, priority, category, status,
                   list_id, start_time, end_time, estimated_hours
            FROM tasks WHERE id = ?
            """,
            (cursor.lastrowid,),
        ).fetchone()
        conn.close()
        return jsonify({"task": dict(task)}), 201

    @app.route("/api/tasks/<int:task_id>", methods=["GET", "PATCH", "DELETE"])
    def api_task(task_id):
        user = current_user()
        if not user:
            return jsonify({"error": "Authentication required"}), 401

        conn = get_db(app.config["DATABASE"])
        existing = conn.execute(
            "SELECT * FROM tasks WHERE id = ? AND user_id = ?",
            (task_id, user["id"]),
        ).fetchone()
        if not existing:
            conn.close()
            return jsonify({"error": "Task not found"}), 404

        if request.method == "DELETE":
            conn.execute(
                "DELETE FROM tasks WHERE id = ? AND user_id = ?",
                (task_id, user["id"]),
            )
            conn.commit()
            conn.close()
            return jsonify({"ok": True})

        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            data = {}
        if request.method == "GET":
            conn.close()
            return jsonify({"task": dict(existing)})

        title = str(data.get("title", existing["title"])).strip()
        description = str(data.get("description", existing["description"] or "")).strip()
        deadline = str(data.get("deadline", data.get("due_date", existing["deadline"]))).strip()
        priority = str(data.get("priority", existing["priority"]))
        category = str(data.get("category", existing["category"])).strip() or "Other"
        status = "completed" if _task_completed(data, existing["status"]) else "pending"
        try:
            estimated_hours = _requested_estimated_hours(data, existing["estimated_hours"])
        except ValueError as error:
            conn.close()
            return jsonify({"error": str(error)}), 400
        try:
            start_time = parse_task_time(data.get("start_time", existing["start_time"]))
            end_time = parse_task_time(data.get("end_time", existing["end_time"]))
            validate_task_schedule(start_time, end_time)
        except ValueError as error:
            conn.close()
            return jsonify({"error": str(error)}), 400
        if not title or not deadline:
            conn.close()
            return jsonify({"error": "Title and Deadline are required!"}), 400
        try:
            _validate_task_fields(title, description, priority, category, deadline)
        except ValueError as error:
            conn.close()
            return jsonify({"error": str(error)}), 400
        try:
            datetime.strptime(deadline, "%Y-%m-%d")
        except ValueError:
            conn.close()
            return jsonify({"error": "Invalid date format! Please use YYYY-MM-DD"}), 400

        if "list_id" in data:
            if data["list_id"] in (None, ""):
                list_id = default_task_list_id(conn, user["id"], "Other")
            else:
                list_id = owned_task_list_id(conn, user["id"], data["list_id"])
                if list_id is None:
                    conn.close()
                    return jsonify({"error": "Task list not found."}), 400
        else:
            list_id = existing["list_id"] or default_task_list_id(conn, user["id"], "Other")

        conn.execute(
            """
            UPDATE tasks
            SET title = ?, description = ?, deadline = ?, priority = ?,
                category = ?, status = ?, list_id = ?, start_time = ?, end_time = ?,
                estimated_hours = ?
            WHERE id = ? AND user_id = ?
            """,
            (
                title, description, deadline, priority, category, status,
                list_id, start_time, end_time, estimated_hours, task_id, user["id"]
            ),
        )
        conn.commit()
        updated = conn.execute(
            """
            SELECT id, title, description, deadline, priority, category, status,
                   list_id, start_time, end_time, estimated_hours
            """
            "FROM tasks WHERE id = ? AND user_id = ?",
            (task_id, user["id"]),
        ).fetchone()
        conn.close()
        return jsonify({"task": dict(updated)})

    @app.route("/api/predict-priority", methods=["GET", "POST"])
    def api_predict_priority():
        try:
            if MODEL_RESULTS is None:
                return jsonify({"error": "Priority prediction model is not available."}), 503

            data = request.get_json(silent=True) or {}
            if not isinstance(data, dict):
                return jsonify({"error": "A JSON object is required."}), 400
            if isinstance(data.get("tasks"), list):
                try:
                    _validate_task_payload(data["tasks"])
                except ValueError as error:
                    return jsonify({"error": str(error)}), 400
                return jsonify(compute_ml_analytics(MODEL_RESULTS, data["tasks"]))
            if request.method == "GET" and request.args.get("tasks"):
                return jsonify(compute_ml_analytics(MODEL_RESULTS, []))

            title = str(data.get("title") or "").strip()
            description = str(data.get("description") or "").strip()
            list_name = str(data.get("list_name") or "Work").strip() or "Work"
            if len(title) > MAX_TITLE_LENGTH:
                return jsonify({"error": "title is too long."}), 400
            if len(description) > MAX_DESCRIPTION_LENGTH:
                return jsonify({"error": "description is too long."}), 400
            if len(list_name) > MAX_CATEGORY_LENGTH:
                return jsonify({"error": "list_name is too long."}), 400

            raw_minutes = data.get("estimated_minutes", 30)
            if raw_minutes in (None, ""):
                estimated_minutes = 30.0
            elif isinstance(raw_minutes, bool):
                return jsonify({"error": "Estimated minutes must be a number."}), 400
            else:
                try:
                    estimated_minutes = float(raw_minutes)
                except (TypeError, ValueError):
                    return jsonify({"error": "Estimated minutes must be a number."}), 400
                if estimated_minutes < 0:
                    return jsonify({"error": "Estimated minutes cannot be negative."}), 400

            if not title and not description:
                return jsonify({"error": "Enter a task title or description to predict priority."}), 400

            return jsonify(predict_priority(PRIORITY_MODEL, {
                "title": title,
                "description": description,
                "list_name": list_name,
                "estimated_minutes": estimated_minutes,
            }))
        except Exception as error:
            traceback.print_exc()
            return jsonify({"error": str(error), "type": type(error).__name__}), 500

    @app.route("/api/ml-analytics", methods=["GET", "POST"])
    def api_ml_analytics():
        try:
            if MODEL_RESULTS is None:
                return jsonify({"error": "Priority prediction model is not available."}), 503

            if request.method == "POST":
                data = request.get_json(silent=True) or {}
                if not isinstance(data, dict):
                    return jsonify({"error": "A JSON object is required."}), 400
                if isinstance(data.get("tasks"), list):
                    try:
                        _validate_task_payload(data["tasks"])
                    except ValueError as error:
                        return jsonify({"error": str(error)}), 400
                    return jsonify(compute_ml_analytics(MODEL_RESULTS, data["tasks"]))
                if "tasks" in data:
                    return jsonify({"error": "Tasks must be a list."}), 400

            token = _request_bearer_token()
            verified_user = _verify_supabase_bearer(token) if token else None

            tasks = None
            if verified_user and verified_user.get("id"):
                tasks = _fetch_supabase_tasks(
                    token=token,
                    user_id=verified_user["id"],
                )

            if tasks is None:
                user = current_user()
                tasks = _fetch_sqlite_tasks(
                    app.config["DATABASE"],
                    user_id=user["id"] if user else None,
                )

            return jsonify(compute_ml_analytics(MODEL_RESULTS, tasks or []))
        except Exception as error:
            traceback.print_exc()
            return jsonify({"error": str(error), "type": type(error).__name__}), 500

    @app.route("/favicon.svg", methods=["GET"])
    def react_favicon():
        return send_from_directory(str(REACT_DIST_DIR), "favicon.svg")

    @app.route("/assets/<path:filename>", methods=["GET"])
    def react_assets(filename):
        return send_from_directory(str(REACT_DIST_DIR / "assets"), filename)

    @app.route("/tasks/<int:task_id>/edit", methods=["GET", "POST"])
    def edit_task(task_id):
        user = current_user()
        if not user:
            return redirect(url_for("index"))

        conn = get_db(app.config["DATABASE"])
        task = conn.execute(
            """
            SELECT id, title, description, deadline, priority, category, status
            FROM tasks WHERE id = ? AND user_id = ?
            """,
            (task_id, user["id"]),
        ).fetchone()

        if not task:
            conn.close()
            flash("Task not found!", "error")
            return redirect(url_for("index"))

        if request.method == "GET":
            conn.close()
            return send_from_directory(str(REACT_DIST_DIR), "index.html")

        title = request.form.get("title", "").strip()
        description = request.form.get("description", "").strip()
        deadline = request.form.get("deadline", "").strip()
        priority = request.form.get("priority", "Medium")
        category = request.form.get("category", "Work")
        status = request.form.get("status", "pending")

        if not title or not deadline:
            conn.close()
            flash("Title and Deadline are required!", "error")
            return redirect(url_for("edit_task", task_id=task_id))
        try:
            datetime.strptime(deadline, "%Y-%m-%d")
        except ValueError:
            conn.close()
            flash("Invalid date format! Please use YYYY-MM-DD", "error")
            return redirect(url_for("edit_task", task_id=task_id))

        conn.execute(
            """
            UPDATE tasks
            SET title = ?, description = ?, deadline = ?, priority = ?,
                category = ?, status = ?
            WHERE user_id = ? AND id = ?
            """,
            (
                title,
                description,
                deadline,
                priority,
                category,
                status,
                user["id"],
                task_id,
            ),
        )
        conn.commit()
        conn.close()
        flash("Task updated successfully!", "success")
        return redirect(url_for("index"))

    return app


app = create_app()


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.getenv("PORT", "5000")), debug=_debug_enabled())


