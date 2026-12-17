import os
import sqlite3
import tempfile
import unittest
from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import patch
from werkzeug.security import check_password_hash

from backend.ml_engine import (
    DATASET_PATH,
    analytics as shared_analytics,
    dataset_task_records,
    load_dataset,
    train_and_evaluate,
)
import backend.web_app as web_app
from backend.web_app import create_app


class FakeSupabaseAuth:
    def __init__(self, users):
        self.users = users

    def get_user(self, token):
        if token not in self.users:
            raise ValueError("invalid token")
        user_id, email = self.users[token]
        return SimpleNamespace(user=SimpleNamespace(id=user_id, email=email))


class FakeSupabaseClient:
    def __init__(self, users):
        self.auth = FakeSupabaseAuth(users)


def fake_supabase_factory(users):
    return lambda url, key: FakeSupabaseClient(users)


class LadderWebTests(unittest.TestCase):
    def setUp(self):
        self.db_file = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
        self.db_file.close()
        self.app = create_app({"TESTING": True, "DATABASE": self.db_file.name})
        self.client = self.app.test_client()

    def test_root_serves_built_ladder_app_and_favicon(self):
        page = self.client.get("/")
        favicon = self.client.get("/favicon.svg")

        self.assertEqual(page.status_code, 200)
        self.assertIn("Ladder", page.get_data(as_text=True))
        self.assertEqual(favicon.status_code, 200)
        self.assertIn("<svg", favicon.get_data(as_text=True))
        self.assertIsNone(self.app.static_folder)
        self.assertIsNone(self.app.template_folder)
        self.assertEqual(self.client.get("/static/style.css").status_code, 404)
        self.assertEqual(page.headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(page.headers["X-Frame-Options"], "DENY")
        self.assertEqual(page.headers["Referrer-Policy"], "strict-origin-when-cross-origin")
        self.assertEqual(page.headers["Permissions-Policy"], "camera=(), microphone=(), geolocation=()")
        self.assertIn("max-age=63072000", page.headers["Strict-Transport-Security"])
        self.assertIn("frame-ancestors 'none'", page.headers["Content-Security-Policy"])
        self.assertIn("'unsafe-inline'", page.headers["Content-Security-Policy"])
        self.assertIn("https://*.supabase.co", page.headers["Content-Security-Policy"])

    def test_ml_dataset_is_loaded_from_notebooks_directory(self):
        self.assertEqual(
            DATASET_PATH,
            web_app.PROJECT_ROOT / "notebooks" / "ladder_tasks_dataset.csv",
        )
        self.assertTrue(DATASET_PATH.is_file())

    def tearDown(self):
        os.unlink(self.db_file.name)

    def signup(self, username="alice", password="Str0ng!pass"):
        return self.client.post(
            "/signup",
            data={
                "username": username,
                "email": "alice@example.com",
                "password": password,
                "confirm": password,
            },
            follow_redirects=True,
        )

    def test_login_screen_matches_welcome_copy(self):
        response = self.client.get("/")
        self.assertEqual(response.status_code, 200)
        self.assertIn(b'<div id="root"></div>', response.data)
        self.assertIn(b"/assets/", response.data)

    def test_signup_auto_logs_in_and_creates_task(self):
        response = self.signup()
        response = self.client.get("/api/me")
        self.assertEqual(response.get_json()["user"]["username"], "alice")

        response = self.client.post(
            "/api/tasks",
            json={
                "title": "Finish report",
                "description": "Send the final copy",
                "deadline": "2026-12-20",
                "priority": "High",
                "category": "Work",
            },
        )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.get_json()["task"]["title"], "Finish report")

    def test_search_filter_status_and_edit_delete_actions(self):
        self.signup()
        self.client.post(
            "/tasks",
            data={
                "title": "Study Python",
                "description": "Practice web forms",
                "deadline": "2026-12-21",
                "priority": "Medium",
                "category": "Study",
            },
        )

        response = self.client.get("/api/tasks?search=Python")
        self.assertEqual(response.get_json()["tasks"][0]["title"], "Study Python")

        response = self.client.get("/api/tasks?filter=Study")
        self.assertEqual(response.get_json()["tasks"][0]["title"], "Study Python")

        response = self.client.patch(
            "/api/tasks/1",
            json={
                "title": "Study Flask",
                "description": "Practice web forms",
                "deadline": "2026-12-22",
                "priority": "High",
                "category": "Study",
                "status": "completed",
            },
        )
        self.assertEqual(response.get_json()["task"]["title"], "Study Flask")

        response = self.client.delete("/api/tasks/1")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.get("/api/tasks").get_json()["tasks"], [])

    def test_invalid_login_and_password_mismatch(self):
        response = self.client.post(
            "/api/login",
            json={"username": "missing", "password": "wrong"},
        )
        self.assertEqual(response.status_code, 401)
        self.assertIn("Invalid username or password!", response.get_json()["error"])

        response = self.client.post(
            "/api/signup",
            json={
                "username": "bob",
                "email": "",
                "password": "secret1",
                "confirm": "different",
            },
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("Passwords do not match!", response.get_json()["error"])

    def test_react_api_session_and_task_crud(self):
        response = self.client.post(
            "/api/signup",
            json={
                "username": "react-user",
                "email": "",
                "password": "Str0ng!pass",
                "confirm": "Str0ng!pass",
            },
        )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.get_json()["user"]["username"], "react-user")

        response = self.client.post(
            "/api/tasks",
            json={
                "title": "React task",
                "description": "Built with React",
                "deadline": "2026-12-25",
                "priority": "High",
                "category": "Work",
            },
        )
        self.assertEqual(response.status_code, 201)
        task_id = response.get_json()["task"]["id"]

        response = self.client.get("/api/tasks")
        self.assertIn("React task", response.get_json()["tasks"][0]["title"])

        response = self.client.patch(
            f"/api/tasks/{task_id}",
            json={"status": "completed"},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["task"]["status"], "completed")

        response = self.client.delete(f"/api/tasks/{task_id}")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.get("/api/tasks").get_json()["tasks"], [])

    def test_react_api_requires_login_and_rejects_bad_credentials(self):
        response = self.client.get("/api/me")
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.get_json()["user"])

        response = self.client.post(
            "/api/login",
            json={"username": "missing", "password": "wrong"},
        )
        self.assertEqual(response.status_code, 401)

    def test_settings_profile_password_sessions_and_delete_account_endpoints(self):
        self.client.post(
            "/api/register",
            json={
                "username": "settings-user",
                "email": "settings@example.com",
                "password": "Str0ng!pass",
                "confirm": "Str0ng!pass",
            },
        )

        profile = self.client.patch(
            "/api/profile",
            json={"full_name": "Don Carlos", "username": "don-carlos"},
        )
        self.assertEqual(profile.status_code, 200)
        self.assertEqual(profile.get_json()["user"]["full_name"], "Don Carlos")
        self.assertEqual(profile.get_json()["user"]["email"], "settings@example.com")

        bad_password = self.client.post(
            "/api/change-password",
            json={"current_password": "wrong", "new_password": "N3w!Secret"},
        )
        self.assertEqual(bad_password.status_code, 400)
        changed = self.client.post(
            "/api/change-password",
            json={"current_password": "Str0ng!pass", "new_password": "N3w!Secret"},
        )
        self.assertEqual(changed.status_code, 200)

        self.client.post(
            "/api/logout-other-sessions",
            json={},
        )
        self.assertEqual(self.client.get("/api/me").status_code, 200)

        rejected_delete = self.client.delete("/api/account", json={"confirmation": "no"})
        self.assertEqual(rejected_delete.status_code, 400)
        deleted = self.client.delete("/api/account", json={"confirmation": "DELETE"})
        self.assertEqual(deleted.status_code, 200)
        self.assertIsNone(self.client.get("/api/me").get_json()["user"])

    def test_profile_update_accepts_put_persists_avatar_and_returns_complete_user(self):
        self.client.post(
            "/api/register",
            json={
                "username": "23-50827@g.batstate-u.edu.ph",
                "email": "",
                "password": "Str0ng!pass",
                "confirm": "Str0ng!pass",
            },
        )

        response = self.client.put(
            "/api/profile",
            json={
                "full_name": "Carlos Reyes",
                "username": "23-50827",
                "avatar": "data:image/png;base64,abc",
            },
        )
        self.assertEqual(response.status_code, 200)
        user = response.get_json()["user"]
        self.assertEqual(user["full_name"], "Carlos Reyes")
        self.assertEqual(user["username"], "23-50827")
        self.assertEqual(user["email"], "23-50827@g.batstate-u.edu.ph")
        self.assertEqual(user["avatar"], "data:image/png;base64,abc")

        current = self.client.get("/api/me").get_json()["user"]
        self.assertEqual(current["avatar"], "data:image/png;base64,abc")

    def test_ml_analytics_uses_frontend_supabase_task_payload(self):
        response = self.client.post(
            "/api/ml-analytics",
            json={
                "tasks": [{
                    "id": "supabase-task-1",
                    "title": "Prepare project plan",
                    "description": "Draft the first version",
                    "category": "Work",
                    "priority": "High",
                    "estimated_hours": 1.5,
                    "completed": False,
                }]
            },
        )
        self.assertEqual(response.status_code, 200)
        analytics = response.get_json()
        self.assertEqual(analytics["total_tasks"], 1)
        self.assertEqual(analytics["top_urgent_predictions"][0]["id"], "supabase-task-1")
        self.assertEqual(analytics["top_urgent_predictions"][0]["estimated_minutes"], 90)

    def test_ml_analytics_handles_missing_fields_and_iso_timestamps(self):
        response = self.client.post(
            "/api/ml-analytics",
            json={
                "tasks": [
                    {
                        "id": 1,
                        "title": "Missing values",
                        "description": None,
                        "priority": None,
                        "status": None,
                        "due_date": None,
                        "created_at": "",
                        "estimated_minutes": None,
                    },
                    {
                        "id": 2,
                        "title": "Zulu timestamp",
                        "priority": "high",
                        "due_date": "2026-12-17T10:00:00Z",
                        "created_at": "2026-12-01T08:30:00+08:00",
                    },
                    {
                        "id": 3,
                        "title": "Unparseable dates",
                        "due_date": "not-a-date",
                        "created_at": 12345,
                    },
                ]
            },
        )
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(payload["total_tasks"], 3)
        self.assertNotIn("error", payload)
        by_id = {item["id"]: item for item in payload["top_urgent_predictions"]}
        self.assertEqual(by_id[2]["due_date"], "2026-12-17")
        self.assertIsNone(by_id[1]["due_date"])
        self.assertIsNone(by_id[3]["due_date"])

    def test_ml_analytics_returns_empty_defaults_with_zero_tasks(self):
        response = self.client.get("/api/ml-analytics")
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(payload["total_tasks"], 0)
        self.assertEqual(payload["avg_confidence"], 0.0)
        self.assertEqual(payload["top_urgent_predictions"], [])
        self.assertEqual(
            payload["predicted_distribution"],
            {
                "predicted": {"High": 0, "Medium": 0, "Low": 0},
                "actual": {"High": 0, "Medium": 0, "Low": 0},
            },
        )
        self.assertEqual(
            payload["category_priority_matrix"]["Other"],
            {"High": 0, "Medium": 0, "Low": 0},
        )

    def test_ml_analytics_ignores_malformed_authorization_headers(self):
        for header in ("Bearer", "Bearer ", "Basic abc", ""):
            response = self.client.get(
                "/api/ml-analytics",
                headers={"Authorization": header},
            )
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.get_json()["total_tasks"], 0)

    def test_ml_analytics_wraps_runtime_errors_as_json(self):
        with patch.object(
            web_app, "compute_ml_analytics", side_effect=ZeroDivisionError("boom")
        ), patch.object(web_app.traceback, "print_exc"):
            response = self.client.post(
                "/api/ml-analytics", json={"tasks": [{"title": "Task"}]}
            )
        self.assertEqual(response.status_code, 500)
        self.assertEqual(
            response.get_json(), {"error": "boom", "type": "ZeroDivisionError"}
        )

    def test_ml_analytics_fetches_supabase_with_vite_env_fallbacks(self):
        rows = [
            {
                "id": 1,
                "user_id": "user-1",
                "title": "Mine",
                "priority": "High",
                "status": "pending",
            },
            {
                "id": 2,
                "user_id": "user-2",
                "title": "Theirs",
                "priority": "Low",
                "status": "pending",
            },
        ]

        class FakeQuery:
            def __init__(self, data):
                self.data = data

            def select(self, *_args):
                return self

            def execute(self):
                return SimpleNamespace(data=self.data)

        class FakeClient:
            def __init__(self, data):
                self.data = data
                self.auth = FakeSupabaseAuth({"token-1": ("user-1", "person@example.com")})
                self.postgrest = SimpleNamespace(auth=lambda _token: None)

            def table(self, _name):
                return FakeQuery(self.data)

        live_app = create_app({"TESTING": False, "DATABASE": self.db_file.name})
        live_client = live_app.test_client()
        with patch.dict(
            "os.environ",
            {
                "VITE_SUPABASE_URL": "https://example.supabase.co",
                "VITE_SUPABASE_ANON_KEY": "anon-key",
            },
        ), patch.object(
            web_app, "create_client", lambda _url, _key: FakeClient(rows)
        ):
            response = live_client.get(
                "/api/ml-analytics",
                headers={"Authorization": "Bearer token-1"},
            )

        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(payload["total_tasks"], 1)
        self.assertEqual(payload["top_urgent_predictions"][0]["title"], "Mine")

    def test_lists_and_scheduled_tasks_round_trip(self):
        self.signup()
        defaults = self.client.get("/api/lists").get_json()["lists"]
        self.assertEqual(
            [item["name"] for item in defaults],
            ["Work", "Personal", "Study", "Other"],
        )

        created_list = self.client.post("/api/lists", json={"name": "Marketing"})
        self.assertEqual(created_list.status_code, 201)
        task_list = created_list.get_json()["list"]
        self.assertFalse(task_list["is_default"])
        renamed_list = self.client.patch(
            f"/api/lists/{task_list['id']}",
            json={"name": "Campaigns"},
        )
        self.assertEqual(renamed_list.status_code, 200)
        self.assertEqual(renamed_list.get_json()["list"]["name"], "Campaigns")

        created_task = self.client.post(
            "/api/tasks",
            json={
                "title": "Plan campaign",
                "deadline": "2026-12-17",
                "priority": "High",
                "category": "Work",
                "list_id": task_list["id"],
                "start_time": "09:30",
                "end_time": "10:30",
            },
        )
        self.assertEqual(created_task.status_code, 201)
        task = created_task.get_json()["task"]
        self.assertEqual(task["list_id"], task_list["id"])
        self.assertEqual(task["start_time"], "09:30")
        self.assertEqual(task["end_time"], "10:30")

        updated = self.client.patch(
            f"/api/tasks/{task['id']}",
            json={"deadline": "2026-12-18", "start_time": "11:00", "end_time": "12:00"},
        )
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.get_json()["task"]["deadline"], "2026-12-18")
        self.assertEqual(updated.get_json()["task"]["start_time"], "11:00")
        self.assertEqual(updated.get_json()["task"]["end_time"], "12:00")
        self.assertEqual(self.client.get("/api/tasks").get_json()["tasks"][0]["list_id"], task_list["id"])

    def test_task_schedule_requires_a_valid_time_range_and_owned_list(self):
        self.signup()
        work_list = self.client.get("/api/lists").get_json()["lists"][0]

        response = self.client.post(
            "/api/tasks",
            json={
                "title": "Invalid schedule",
                "deadline": "2026-12-17",
                "list_id": work_list["id"],
                "start_time": "10:30",
                "end_time": "09:30",
            },
        )
        self.assertEqual(response.status_code, 400)

        response = self.client.post(
            "/api/tasks",
            json={
                "title": "Malformed list ID",
                "deadline": "2026-12-17",
                "list_id": {"id": 1},
            },
        )
        self.assertEqual(response.status_code, 400)

        response = self.client.post(
            "/api/tasks",
            json={
                "title": "Unowned list",
                "deadline": "2026-12-17",
                "list_id": 9999,
            },
        )
        self.assertEqual(response.status_code, 400)

    def test_tasks_without_a_named_list_use_the_hidden_other_default(self):
        self.signup()
        lists = self.client.get("/api/lists").get_json()["lists"]
        other_list = next(item for item in lists if item["name"] == "Other")

        response = self.client.post(
            "/api/tasks",
            json={
                "title": "Sort misc notes",
                "deadline": "2026-12-17",
                "category": "Miscellaneous",
                "list_id": None,
            },
        )

        self.assertEqual(response.status_code, 201)
        task = response.get_json()["task"]
        self.assertEqual(task["category"], "Miscellaneous")
        self.assertEqual(task["list_id"], other_list["id"])

    def test_custom_lists_cannot_be_deleted_until_empty(self):
        self.signup()
        default_list = self.client.get("/api/lists").get_json()["lists"][0]
        self.assertEqual(
            self.client.delete(f"/api/lists/{default_list['id']}").status_code,
            409,
        )

        task_list = self.client.post("/api/lists", json={"name": "Trips"}).get_json()["list"]
        self.client.post(
            "/api/tasks",
            json={
                "title": "Book hotel",
                "deadline": "2026-12-19",
                "list_id": task_list["id"],
            },
        )
        self.assertEqual(
            self.client.delete(f"/api/lists/{task_list['id']}").status_code,
            409,
        )

        self.client.delete("/api/tasks/1")
        self.assertEqual(self.client.delete(f"/api/lists/{task_list['id']}").status_code, 200)

    def test_existing_database_is_migrated_without_losing_tasks(self):
        legacy_db = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
        legacy_db.close()
        try:
            connection = sqlite3.connect(legacy_db.name)
            connection.executescript(
                """
                CREATE TABLE users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    username TEXT UNIQUE NOT NULL,
                    password TEXT NOT NULL,
                    email TEXT,
                    created_date TEXT DEFAULT CURRENT_TIMESTAMP
                );
                CREATE TABLE tasks (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    title TEXT NOT NULL,
                    description TEXT,
                    deadline TEXT NOT NULL,
                    priority TEXT NOT NULL,
                    category TEXT NOT NULL DEFAULT 'Work',
                    status TEXT DEFAULT 'pending',
                    created_date TEXT DEFAULT CURRENT_TIMESTAMP
                );
                INSERT INTO users (id, username, password) VALUES (1, 'legacy', 'hash');
                INSERT INTO tasks (id, user_id, title, deadline, priority, category)
                VALUES (1, 1, 'Preserved task', '2026-12-20', 'Medium', 'Work');
                """
            )
            connection.close()

            migrated_app = create_app({"TESTING": True, "DATABASE": legacy_db.name})
            migrated_client = migrated_app.test_client()
            with migrated_client.session_transaction() as browser_session:
                browser_session["user_id"] = 1

            lists = migrated_client.get("/api/lists").get_json()["lists"]
            tasks = migrated_client.get("/api/tasks").get_json()["tasks"]
            self.assertEqual(len(lists), 4)
            self.assertEqual(tasks[0]["title"], "Preserved task")
            self.assertIsNotNone(tasks[0]["list_id"])
            self.assertIsNone(tasks[0]["start_time"])
        finally:
            os.unlink(legacy_db.name)

    def test_predict_priority_endpoint(self):
        response = self.client.post(
            "/api/predict-priority",
            json={
                "title": "Fix production server crash",
                "description": "Urgent outage on login service",
                "list_name": "Work",
                "estimated_minutes": 60,
            },
        )
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertIn(payload["priority"], ("Low", "Medium", "High"))
        self.assertIsInstance(payload["confidence"], float)
        self.assertGreater(payload["confidence"], 0)
        self.assertLessEqual(payload["confidence"], 100)

        empty_response = self.client.post(
            "/api/predict-priority",
            json={"title": "", "description": "", "list_name": "Work", "estimated_minutes": 30},
        )
        self.assertEqual(empty_response.status_code, 400)

        bad_minutes = self.client.post(
            "/api/predict-priority",
            json={"title": "Test", "description": "", "list_name": "Work", "estimated_minutes": -5},
        )
        self.assertEqual(bad_minutes.status_code, 400)

    def test_shared_ml_pipeline_metrics_match_notebook_and_apis(self):
        notebook_results = train_and_evaluate()
        empty_task_fallback = shared_analytics(notebook_results, [])
        api_response = self.client.post("/api/ml-analytics", json={"tasks": []})
        self.assertEqual(api_response.status_code, 200)
        api_result = api_response.get_json()

        self.assertEqual(
            api_result["model_info"]["test_accuracy"],
            f'{notebook_results["accuracy"]:.1%}',
        )
        self.assertEqual(
            api_result["model_info"]["classification_report"],
            notebook_results["classification_report"],
        )
        self.assertEqual(
            api_result["model_info"]["confusion_matrix"],
            notebook_results["confusion_matrix"].tolist(),
        )
        self.assertEqual(
            api_result["model_info"]["feature_importances"],
            notebook_results["feature_importances"],
        )
        self.assertEqual(api_result, empty_task_fallback)
        self.assertEqual(api_result["total_tasks"], 0)
        self.assertEqual(api_result["avg_confidence"], 0.0)
        self.assertEqual(api_result["top_urgent_predictions"], [])
        self.assertEqual(
            api_result["predicted_distribution"]["predicted"],
            {"High": 0, "Medium": 0, "Low": 0},
        )
        self.assertEqual(
            api_result["category_breakdown"]["Work"],
            {"count": 0, "avg_estimated_minutes": 0.0},
        )

        predict_response = self.client.get(
            "/api/predict-priority", json={"tasks": []}
        )
        self.assertEqual(predict_response.status_code, 200)
        self.assertEqual(
            predict_response.get_json()["model_info"]["test_accuracy"],
            api_result["model_info"]["test_accuracy"],
        )

        notebook_tasks = dataset_task_records(load_dataset())
        live_expected = shared_analytics(notebook_results, notebook_tasks)
        live_response = self.client.post(
            "/api/ml-analytics", json={"tasks": notebook_tasks}
        )
        self.assertEqual(live_response.status_code, 200)
        live_result = live_response.get_json()
        self.assertEqual(live_result, live_expected)
        self.assertEqual(live_result["avg_confidence"], live_expected["avg_confidence"])
        self.assertEqual(
            live_result["category_breakdown"], live_expected["category_breakdown"]
        )
        self.assertEqual(
            live_result["category_priority_matrix"],
            live_expected["category_priority_matrix"],
        )
        self.assertEqual(
            live_result["predicted_distribution"],
            live_expected["predicted_distribution"],
        )
        self.assertEqual(
            live_result["top_urgent_predictions"],
            live_expected["top_urgent_predictions"],
        )

    def test_notebook_dataset_maps_to_complete_supabase_task_records(self):
        records = dataset_task_records(load_dataset())
        self.assertEqual(len(records), 60)
        self.assertEqual(sum(record["completed"] for record in records), 33)
        self.assertTrue(all(record["deadline"] for record in records))
        self.assertTrue(all(record["estimated_hours"] > 0 for record in records))
        self.assertAlmostEqual(
            sum(record["estimated_hours"] for record in records),
            76 + (1 / 3),
        )

    def test_flask_fallback_task_api_preserves_notebook_fields(self):
        self.signup()
        response = self.client.post(
            "/api/tasks",
            json={
                "title": "Seeded completed task",
                "description": "",
                "due_date": "2026-12-31",
                "priority": "High",
                "category": "Study",
                "status": "Completed",
                "estimated_minutes": 90,
            },
        )
        self.assertEqual(response.status_code, 201)
        task = response.get_json()["task"]
        self.assertEqual(task["deadline"], "2026-12-31")
        self.assertEqual(task["status"], "completed")
        self.assertEqual(task["estimated_hours"], 1.5)

        fetched = self.client.get("/api/tasks").get_json()["tasks"][0]
        self.assertEqual(fetched["deadline"], "2026-12-31")
        self.assertEqual(fetched["status"], "completed")
        self.assertEqual(fetched["estimated_hours"], 1.5)

    def test_manual_digest_sends_three_separate_monochrome_emails(self):
        messages = []
        smtp_logins = []

        class FakeSMTP:
            def __init__(self, host, port, timeout=None):
                self.host = host
                self.port = port

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def ehlo(self):
                return None

            def starttls(self, context=None):
                return None

            def login(self, username, password):
                smtp_logins.append((username, password))

            def send_message(self, message):
                messages.append(message)

        yesterday = (date.today() - timedelta(days=1)).isoformat()
        tomorrow = (date.today() + timedelta(days=1)).isoformat()
        with patch.dict("os.environ", {
            "SMTP_HOST": "smtp.example.com",
            "SMTP_PORT": "587",
            "SMTP_USER": "sender@example.com",
            "SMTP_PASS": "test pass word",
            "SMTP_FROM": "sender@example.com",
            "SUPABASE_URL": "https://example.supabase.co",
            "SUPABASE_PUBLISHABLE_KEY": "test-publishable-key",
        }), patch.object(web_app.smtplib, "SMTP", FakeSMTP), patch.object(
            web_app,
            "create_client",
            fake_supabase_factory({
                "alice-token": ("user-alice", "alice@example.com"),
                "bob-token": ("user-bob", "bob@example.com"),
            }),
        ):
            response = self.client.post(
                "/api/notifications/send-digest",
                headers={"Authorization": "Bearer alice-token"},
                json={
                    "email": "spoofed@example.com",
                    "weekly_goal": 4,
                    "tasks": [
                        {
                            "title": "Future task",
                            "description": "Still in progress",
                            "category": "Work",
                            "priority": "Medium",
                            "deadline": tomorrow,
                            "completed": False,
                        },
                        {
                            "title": "Overdue task",
                            "description": "Needs attention",
                            "category": "Study",
                            "priority": "High",
                            "deadline": yesterday,
                            "completed": False,
                            "estimated_hours": 1.5,
                        },
                        {
                            "title": "Finished task",
                            "description": "Done this week",
                            "category": "Personal",
                            "priority": "Low",
                            "deadline": yesterday,
                            "status": "Completed",
                        },
                    ],
                },
            )
            default_email_response = self.client.post(
                "/api/notifications/send-digest",
                headers={"Authorization": "Bearer bob-token"},
                json={"email": "", "weekly_goal": 15, "tasks": []},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json(), {
            "status": "sent",
            "emails_sent": 3,
            "counts": {"pending": 1, "overdue": 1, "completed": 1},
        })
        self.assertEqual(default_email_response.status_code, 200)
        self.assertEqual(len(messages), 6)
        self.assertTrue(all(message["From"].startswith("Ladder <") for message in messages))
        self.assertTrue(all(message["To"] == "alice@example.com" for message in messages[:3]))
        self.assertTrue(all(message["To"] == "bob@example.com" for message in messages[3:]))
        self.assertEqual(
            smtp_logins,
            [
                ("sender@example.com", "testpassword"),
                ("sender@example.com", "testpassword"),
            ],
        )
        self.assertEqual(
            [message["Subject"] for message in messages[:3]],
            [
                "[Ladder] Pending Tasks Summary — 1 Pending",
                "[Ladder] Overdue Tasks Alert — 1 Overdue",
                "[Ladder] Weekly Completion Goal — 1 of 4 Completed",
            ],
        )
        html_bodies = [
            message.get_body(preferencelist=("html",)).get_content()
            for message in messages
        ]
        self.assertIn("Future task", html_bodies[0])
        self.assertIn("ML Urgency Score", html_bodies[1])
        self.assertIn("Needs attention", html_bodies[1])
        self.assertIn("25%", html_bodies[2])

    def test_digest_requires_valid_supabase_bearer_and_ignores_payload_email(self):
        missing = self.client.post(
            "/api/notifications/send-digest",
            json={"email": "attacker@example.com", "tasks": []},
        )
        self.assertEqual(missing.status_code, 401)

        with patch.dict("os.environ", {
            "SUPABASE_URL": "https://example.supabase.co",
            "SUPABASE_PUBLISHABLE_KEY": "test-publishable-key",
        }), patch.object(web_app, "create_client", fake_supabase_factory({
            "valid-token": ("user-1", "verified@example.com"),
        })):
            invalid = self.client.post(
                "/api/notifications/send-digest",
                headers={"Authorization": "Bearer invalid-token"},
                json={"tasks": []},
            )
        self.assertEqual(invalid.status_code, 401)
        self.assertNotIn("invalid token", invalid.get_data(as_text=True))

        messages = []

        class FakeSMTP:
            def __init__(self, host, port):
                self.host = host
                self.port = port

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def starttls(self):
                return None

            def login(self, username, password):
                return None

            def send_message(self, message):
                messages.append(message)

        with patch.dict("os.environ", {
            "SMTP_HOST": "smtp.example.com",
            "SMTP_PORT": "587",
            "SMTP_USER": "sender@example.com",
            "SMTP_PASS": "test-password",
            "SUPABASE_URL": "https://example.supabase.co",
            "SUPABASE_PUBLISHABLE_KEY": "test-publishable-key",
        }), patch.object(web_app.smtplib, "SMTP", FakeSMTP), patch.object(
            web_app,
            "create_client",
            fake_supabase_factory({"valid-token": ("user-1", "verified@example.com")}),
        ):
            response = self.client.post(
                "/api/notifications/send-digest",
                headers={"Authorization": "Bearer valid-token"},
                json={"email": "attacker@example.com", "tasks": [], "weekly_goal": 15},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json(), {
            "status": "sent",
            "emails_sent": 3,
            "counts": {"pending": 0, "overdue": 0, "completed": 0},
        })
        self.assertEqual(len(messages), 3)
        self.assertTrue(all(message["To"] == "verified@example.com" for message in messages))

    def test_manual_digest_returns_safe_http_500_without_raw_exception(self):
        class FailingSMTP:
            def __init__(self, host, port):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def starttls(self):
                return None

            def login(self, username, password):
                return None

            def send_message(self, message):
                raise RuntimeError("Gmail delivery failed for secret-password")

        with patch.dict("os.environ", {
            "SMTP_HOST": "smtp.example.com",
            "SMTP_PORT": "587",
            "SMTP_USER": "sender@example.com",
            "SMTP_PASS": "super-secret-env-value",
            "SUPABASE_URL": "https://example.supabase.co",
            "SUPABASE_PUBLISHABLE_KEY": "test-publishable-key",
        }), patch.object(web_app.smtplib, "SMTP", FailingSMTP), patch.object(
            web_app,
            "create_client",
            fake_supabase_factory({"valid-token": ("user-1", "person@example.com")}),
        ):
            response = self.client.post(
                "/api/notifications/send-digest",
                headers={"Authorization": "Bearer valid-token"},
                json={"email": "person@example.com", "tasks": [], "weekly_goal": 15},
            )

        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.get_json(), {
            "status": "error",
            "message": "The email digests could not be sent. Please try again later.",
        })
        body = response.get_data(as_text=True)
        self.assertNotIn("Gmail delivery failed", body)
        self.assertNotIn("secret-password", body)
        self.assertNotIn("super-secret-env-value", body)
        self.assertNotIn("Traceback", body)

    def test_digest_rate_limit_escapes_html_and_caps_payload(self):
        messages = []

        class FakeSMTP:
            def __init__(self, host, port, timeout=None):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def starttls(self, context=None):
                return None

            def login(self, username, password):
                return None

            def send_message(self, message):
                messages.append(message)

        env = {
            "SMTP_HOST": "smtp.example.com",
            "SMTP_PORT": "587",
            "SMTP_USER": "sender@example.com",
            "SMTP_PASS": "test-password",
            "SUPABASE_URL": "https://example.supabase.co",
            "SUPABASE_PUBLISHABLE_KEY": "test-publishable-key",
        }
        users = {"valid-token": ("user-1", "person@example.com")}
        headers = {"Authorization": "Bearer valid-token"}
        tomorrow = (date.today() + timedelta(days=1)).isoformat()

        with patch.dict("os.environ", env), patch.object(
            web_app, "create_client", fake_supabase_factory(users)
        ):
            too_many = self.client.post(
                "/api/notifications/send-digest",
                headers=headers,
                json={"tasks": [{"title": "Task"} for _ in range(201)]},
            )
            self.assertEqual(too_many.status_code, 400)

            oversized = self.client.post(
                "/api/notifications/send-digest",
                headers=headers,
                json={"tasks": [{"title": "x" * 201}]},
            )
            self.assertEqual(oversized.status_code, 400)

            ml_too_many = self.client.post(
                "/api/ml-analytics",
                json={"tasks": [{"title": "Task"} for _ in range(201)]},
            )
            self.assertEqual(ml_too_many.status_code, 400)

            ml_oversized = self.client.post(
                "/api/ml-analytics",
                json={"tasks": [{"title": "x" * 201}]},
            )
            self.assertEqual(ml_oversized.status_code, 400)

            with patch.object(web_app.smtplib, "SMTP", FakeSMTP):
                first = self.client.post(
                    "/api/notifications/send-digest",
                    headers=headers,
                    json={
                        "weekly_goal": 15,
                        "tasks": [{
                            "title": '<script>alert("x")</script>',
                            "description": "<img src=x onerror=alert(1)>",
                            "category": "<b>Work</b>",
                            "priority": "<i>High</i>",
                            "deadline": tomorrow,
                            "completed": False,
                        }],
                    },
                )
                second = self.client.post(
                    "/api/notifications/send-digest",
                    headers=headers,
                    json={"tasks": []},
                )

        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 429)
        self.assertIn("Retry-After", second.headers)
        html_body = messages[0].get_body(preferencelist=("html",)).get_content()
        self.assertNotIn("<script>alert", html_body)
        self.assertNotIn("<img src=x", html_body)
        self.assertNotIn("<b>Work</b>", html_body)
        self.assertNotIn("<i>High</i>", html_body)
        self.assertIn("&lt;script&gt;alert", html_body)
        self.assertIn("&lt;img src=x onerror=alert(1)&gt;", html_body)
        self.assertIn("&lt;b&gt;Work&lt;/b&gt;", html_body)
        self.assertIn("&lt;i&gt;High&lt;/i&gt;", html_body)

    def test_ml_analytics_endpoint(self):
        self.signup()
        self.client.post(
            "/api/tasks",
            json={
                "title": "Fix production outage",
                "description": "Urgent server failure",
                "deadline": "2026-12-20",
                "priority": "High",
                "category": "Work",
                "start_time": "09:00",
                "end_time": "10:30",
            },
        )
        self.client.post(
            "/api/tasks",
            json={
                "title": "Organize study notes",
                "description": "Review chapter 2",
                "deadline": "2026-12-21",
                "priority": "Low",
                "category": "Study",
            },
        )

        response = self.client.get("/api/ml-analytics")
        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(payload["model_info"]["model_type"], "RandomForestClassifier")
        self.assertEqual(
            payload["model_info"]["features"],
            ["text", "list_name", "estimated_minutes"],
        )
        self.assertEqual(payload["total_tasks"], 2)
        self.assertIn("predicted", payload["predicted_distribution"])
        self.assertIn("actual", payload["predicted_distribution"])
        self.assertGreater(payload["avg_confidence"], 0)
        self.assertEqual(payload["category_breakdown"]["Work"]["count"], 1)
        self.assertEqual(payload["category_breakdown"]["Work"]["avg_estimated_minutes"], 90.0)
        self.assertEqual(payload["category_breakdown"]["Study"]["count"], 1)
        self.assertEqual(len(payload["top_urgent_predictions"]), 2)

        post_response = self.client.post(
            "/api/ml-analytics",
            json={
                "tasks": [
                    {
                        "id": 10,
                        "title": "Deploy hotfix",
                        "description": "Critical bug",
                        "list_name": "Work",
                        "priority": "Medium",
                        "status": "pending",
                        "estimated_minutes": 45,
                    }
                ]
            },
        )
        self.assertEqual(post_response.status_code, 200)
        self.assertEqual(post_response.get_json()["total_tasks"], 1)

    def test_registration_requires_strong_password_and_hashes_with_werkzeug(self):
        weak = self.client.post(
            "/api/register",
            json={
                "username": "weak-user",
                "email": "weak@example.com",
                "password": "password",
                "confirm": "password",
            },
        )
        self.assertEqual(weak.status_code, 400)
        self.assertIn("Password must be", weak.get_json()["error"])

        created = self.client.post(
            "/api/register",
            json={
                "username": "strong-user",
                "email": "strong@example.com",
                "password": "Str0ng!pass",
                "confirm": "Str0ng!pass",
            },
        )
        self.assertEqual(created.status_code, 201)
        connection = sqlite3.connect(self.db_file.name)
        stored = connection.execute(
            "SELECT password FROM users WHERE username = ?",
            ("strong-user",),
        ).fetchone()[0]
        connection.close()
        self.assertNotEqual(stored, "Str0ng!pass")
        self.assertTrue(stored.startswith(("scrypt:", "pbkdf2:")))
        self.assertTrue(check_password_hash(stored, "Str0ng!pass"))

        self.client.post("/api/logout", json={})
        wrong = self.client.post(
            "/api/login",
            json={"username": "strong-user", "password": "Wr0ng!pass"},
        )
        self.assertEqual(wrong.status_code, 401)
        right = self.client.post(
            "/api/login",
            json={"username": "strong-user", "password": "Str0ng!pass"},
        )
        self.assertEqual(right.status_code, 200)

    def test_secret_key_from_env_and_debug_disabled_in_production(self):
        with patch.dict("os.environ", {"FLASK_SECRET_KEY": "unit-test-secret-key"}):
            env_app = create_app({"TESTING": True, "DATABASE": self.db_file.name})
        self.assertEqual(env_app.config["SECRET_KEY"], "unit-test-secret-key")
        self.assertNotEqual(env_app.config["SECRET_KEY"], "task-tracker-local-development")

        with patch.dict("os.environ", {"VERCEL": "1", "FLASK_DEBUG": "1"}):
            vercel_app = create_app({
                "TESTING": True,
                "DATABASE": self.db_file.name,
                "DEBUG": True,
            })
            self.assertFalse(web_app._debug_enabled())
        self.assertFalse(vercel_app.config["DEBUG"])

        with patch.dict("os.environ", {"FLASK_ENV": "production", "FLASK_DEBUG": "1"}):
            self.assertFalse(web_app._debug_enabled())

    def test_origin_and_referer_validation(self):
        bad_origin = self.client.post(
            "/api/logout",
            headers={"Origin": "https://evil.example"},
            json={},
        )
        self.assertEqual(bad_origin.status_code, 403)
        bad_referer = self.client.post(
            "/api/logout",
            headers={"Referer": "https://evil.example/page"},
            json={},
        )
        self.assertEqual(bad_referer.status_code, 403)
        bad_referer_with_good_origin = self.client.post(
            "/api/logout",
            headers={
                "Origin": "http://localhost",
                "Referer": "https://evil.example/page",
            },
            json={},
        )
        self.assertEqual(bad_referer_with_good_origin.status_code, 403)
        good = self.client.post(
            "/api/logout",
            headers={"Origin": "http://localhost", "Referer": "http://localhost/"},
            json={},
        )
        self.assertEqual(good.status_code, 200)

    def test_api_rate_limit_is_30_requests_per_minute(self):
        for _ in range(30):
            response = self.client.get("/api/me")
            self.assertEqual(response.status_code, 200)
        limited = self.client.get("/api/me")
        self.assertEqual(limited.status_code, 429)
        self.assertIn("Retry-After", limited.headers)
        self.assertIn("error", limited.get_json())

    def test_unexpected_api_errors_do_not_leak_tracebacks_or_env_values(self):
        def boom():
            raise RuntimeError("database password=super-secret-value")

        self.app.add_url_rule("/api/boom", "boom", boom)
        response = self.client.get("/api/boom")
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.get_json(), {
            "error": "An internal server error occurred.",
        })
        body = response.get_data(as_text=True)
        self.assertNotIn("super-secret-value", body)
        self.assertNotIn("Traceback", body)


if __name__ == "__main__":
    unittest.main()
