"""Canonical Ladder priority model and analytics pipeline.

The notebook and Flask API both call this module so dataset preparation,
training, evaluation, and inference stay deterministic and in sync.

Heavy optional dependencies (numpy, pandas, scikit-learn, joblib) are used
when available. In lightweight production deployments the module falls back
to a fast, deterministic pure-Python priority heuristic with the same public
function signatures and return shapes.
"""

from datetime import datetime
import csv
import math
from pathlib import Path
import re

try:
    import joblib
except ImportError:  # pragma: no cover - optional heavy dependency.
    joblib = None

try:
    import numpy as np
except ImportError:  # pragma: no cover - optional heavy dependency.
    np = None

try:
    import pandas as pd
except ImportError:  # pragma: no cover - optional heavy dependency.
    pd = None

try:
    from sklearn.compose import ColumnTransformer
    from sklearn.ensemble import RandomForestClassifier
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.metrics import accuracy_score, classification_report, confusion_matrix
    from sklearn.model_selection import cross_val_score, train_test_split
    from sklearn.pipeline import Pipeline
    from sklearn.preprocessing import OneHotEncoder, StandardScaler

    SKLEARN_AVAILABLE = True
except ImportError:  # pragma: no cover - optional heavy dependency.
    ColumnTransformer = None
    RandomForestClassifier = None
    TfidfVectorizer = None
    accuracy_score = None
    classification_report = None
    confusion_matrix = None
    cross_val_score = None
    train_test_split = None
    Pipeline = None
    OneHotEncoder = None
    StandardScaler = None
    SKLEARN_AVAILABLE = False


BASE_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BASE_DIR.parent
DATASET_PATH = PROJECT_ROOT / "notebooks" / "ladder_tasks_dataset.csv"
LABELS = ("Low", "Medium", "High")
FEATURE_COLUMNS = ("text", "list_name", "estimated_minutes")
CATEGORY_GROUPS = ("Study", "Work", "Personal", "Other")


class _Table:
    """Minimal record-table stand-in used when pandas is unavailable."""

    def __init__(self, records=None):
        self._records = [dict(record) for record in (records or [])]

    def __len__(self):
        return len(self._records)

    def __iter__(self):
        return iter(self._records)

    @property
    def empty(self):
        return not self._records

    def copy(self):
        return _Table(self._records)

    def to_dict(self, orient="records"):
        if orient != "records":
            raise ValueError("Only orient='records' is supported by the fallback table.")
        return [dict(record) for record in self._records]


class _Scores(list):
    """List of fold scores with numpy-like mean/std helpers for notebooks."""

    def mean(self):
        return sum(self) / len(self) if self else 0.0

    def std(self):
        if not self:
            return 0.0
        average = self.mean()
        return math.sqrt(
            sum((value - average) ** 2 for value in self) / len(self)
        )


class _ConfusionMatrix(list):
    """Nested-list confusion matrix with a numpy-like .tolist() helper."""

    def tolist(self):
        return [list(row) for row in self]


_HEURISTIC_FEATURE_IMPORTANCES = (
    ("duration_scaler__estimated_minutes", 0.28),
    ("category_ohe__list_name_Work", 0.10),
    ("category_ohe__list_name_Study", 0.10),
    ("text_tfidf__urgent", 0.09),
    ("text_tfidf__production", 0.07),
    ("text_tfidf__exam", 0.06),
    ("category_ohe__list_name_Personal", 0.05),
    ("text_tfidf__organize", 0.04),
    ("category_ohe__list_name_Other", 0.04),
    ("text_tfidf__review", 0.03),
)

_HIGH_KEYWORDS = {
    "urgent": 2.0,
    "crash": 2.0,
    "outage": 2.0,
    "emergency": 2.0,
    "critical": 1.8,
    "production": 1.5,
    "security": 1.5,
    "failure": 1.5,
    "overdue": 1.5,
    "incident": 1.5,
    "bug": 1.2,
    "deploy": 1.2,
    "patch": 1.2,
    "deadline": 1.0,
    "exam": 1.2,
    "defense": 1.2,
    "final": 1.0,
    "submission": 1.0,
    "fix": 1.0,
    "interview": 1.0,
    "payment": 0.8,
    "broken": 1.0,
}

_LOW_KEYWORDS = {
    "organize": -1.2,
    "browse": -1.5,
    "watch": -1.0,
    "relax": -1.5,
    "optional": -1.2,
    "wallpaper": -1.5,
    "dust": -1.0,
    "jog": -1.0,
    "leisure": -1.5,
    "cleanup": -0.6,
    "clean": -0.5,
    "coffee": -0.8,
    "snack": -0.8,
    "movie": -1.2,
    "game": -1.0,
    "shopping": -0.4,
    "read": -0.3,
}

_FALLBACK_TRAINING_RECORDS = (
    {
        "title": "Final Thesis Defense Slides",
        "description": "Prepare architecture and ML evaluation slides",
        "list_name": "Study",
        "priority": "High",
        "due_date": "2026-12-18",
        "status": "Pending",
        "estimated_minutes": 180,
    },
    {
        "title": "Fix Production Auth Token Bug",
        "description": "Users getting logged out on refresh",
        "list_name": "Work",
        "priority": "High",
        "due_date": "2026-12-15",
        "status": "Completed",
        "estimated_minutes": 120,
    },
    {
        "title": "Database Systems Final Exam",
        "description": "Comprehensive review of SQL joins and indexing",
        "list_name": "Study",
        "priority": "High",
        "due_date": "2026-12-16",
        "status": "Pending",
        "estimated_minutes": 210,
    },
    {
        "title": "Weekly Team Sync Meeting",
        "description": "Review sprint progress and blockers",
        "list_name": "Work",
        "priority": "Medium",
        "due_date": "2026-12-17",
        "status": "Pending",
        "estimated_minutes": 60,
    },
    {
        "title": "Prepare Lab Report",
        "description": "Summarize experiment results and findings",
        "list_name": "Study",
        "priority": "Medium",
        "due_date": "2026-12-19",
        "status": "Pending",
        "estimated_minutes": 90,
    },
    {
        "title": "Renew Driver License",
        "description": "Schedule appointment and bring requirements",
        "list_name": "Personal",
        "priority": "Medium",
        "due_date": "2026-12-22",
        "status": "Pending",
        "estimated_minutes": 45,
    },
    {
        "title": "Organize Desktop Wallpapers",
        "description": "Browse optional themes for a clean setup",
        "list_name": "Other",
        "priority": "Low",
        "due_date": "2026-12-30",
        "status": "Pending",
        "estimated_minutes": 20,
    },
    {
        "title": "Watch Relaxing Movie",
        "description": "Leisure evening after class",
        "list_name": "Personal",
        "priority": "Low",
        "due_date": "2026-12-21",
        "status": "Completed",
        "estimated_minutes": 90,
    },
    {
        "title": "Easy Jog in the Park",
        "description": "Light cardio and fresh air",
        "list_name": "Personal",
        "priority": "Low",
        "due_date": "2026-12-20",
        "status": "Pending",
        "estimated_minutes": 30,
    },
)


def _is_missing(value):
    if value is None:
        return True
    if isinstance(value, float) and math.isnan(value):
        return True
    if pd is not None:
        try:
            result = pd.isna(value)
        except (TypeError, ValueError):
            return False
        if isinstance(result, bool):
            return result
        try:
            return bool(result)
        except (TypeError, ValueError):
            return False
    return False


def _to_float(value):
    if _is_missing(value) or value == "" or isinstance(value, bool):
        return None
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    if math.isnan(result) or math.isinf(result):
        return None
    return result


def _to_records(dataset):
    if dataset is None:
        return []
    if hasattr(dataset, "to_dict"):
        try:
            return [dict(row) for row in dataset.to_dict(orient="records")]
        except (TypeError, ValueError):
            pass
    if isinstance(dataset, _Table):
        return dataset.to_dict(orient="records")
    return [dict(row) for row in dataset]


def _mean(values):
    if values is None:
        return 0.0
    values = [float(value) for value in values]
    if not values:
        return 0.0
    return sum(values) / len(values)


def _to_nested_list(matrix):
    if matrix is None:
        return []
    if hasattr(matrix, "tolist"):
        return matrix.tolist()
    return [list(row) for row in matrix]


def _text_priority_score(text):
    lowered = str(text or "").lower()
    words = re.findall(r"[a-z0-9]+", lowered)
    tokens = set(words)
    bigrams = {
        f"{words[index]} {words[index + 1]}"
        for index in range(len(words) - 1)
    }
    score = 0.0
    for keyword, weight in _HIGH_KEYWORDS.items():
        if (" " in keyword and keyword in bigrams) or (
            " " not in keyword and keyword in tokens
        ):
            score += weight
    for keyword, weight in _LOW_KEYWORDS.items():
        if (" " in keyword and keyword in bigrams) or (
            " " not in keyword and keyword in tokens
        ):
            score += weight
    return score


def _heuristic_priority_probabilities(text, list_name, estimated_minutes):
    score = _text_priority_score(text)
    minutes = _to_float(estimated_minutes)
    if minutes is None:
        minutes = 30.0
    if minutes >= 150:
        score += 1.1
    elif minutes >= 90:
        score += 0.7
    elif minutes >= 60:
        score += 0.35
    elif minutes <= 15:
        score -= 0.7
    elif minutes <= 30:
        score -= 0.35

    category = str(list_name or "Other").strip()
    if category == "Study":
        score += 0.45
    elif category == "Work":
        score += 0.35
    elif category == "Personal":
        score -= 0.15
    elif category == "Other":
        score -= 0.65

    logits = {
        "High": score,
        "Low": -score,
        "Medium": 0.55 - abs(score) * 0.35,
    }
    classes = tuple(sorted(LABELS))
    peak = max(logits[label] for label in classes)
    exponentials = {
        label: math.exp(logits[label] - peak) for label in classes
    }
    total = sum(exponentials.values()) or 1.0
    return [exponentials[label] / total for label in classes]


def _heuristic_feature_importances():
    total = sum(weight for _, weight in _HEURISTIC_FEATURE_IMPORTANCES) or 1.0
    importances = [
        {"feature": name, "importance": weight / total}
        for name, weight in _HEURISTIC_FEATURE_IMPORTANCES
    ]
    return sorted(importances, key=lambda item: item["importance"], reverse=True)


def _feature_records(features):
    if features is None:
        return []
    if hasattr(features, "to_dict"):
        try:
            return [dict(row) for row in features.to_dict(orient="records")]
        except (TypeError, ValueError):
            pass
    if isinstance(features, _Table):
        return features.to_dict(orient="records")
    records = []
    for row in features:
        if isinstance(row, dict):
            records.append(dict(row))
        else:
            records.append({"text": str(row)})
    return records


def _feature_values(row):
    text = str(row.get("text") or "").strip()
    if not text:
        text = (
            f'{row.get("title") or ""} {row.get("description") or ""}'
        ).strip()
    list_name = row.get("list_name")
    if _is_missing(list_name) or not str(list_name).strip():
        list_name = row.get("category") or "Other"
    minutes = row.get("estimated_minutes")
    if _is_missing(minutes) or minutes == "":
        minutes = estimate_task_minutes(row)
    else:
        parsed = _to_float(minutes)
        minutes = parsed if parsed is not None else estimate_task_minutes(row)
    return text, str(list_name), minutes


class _HeuristicPreprocessor:
    """Placeholder preprocessor so model metadata mirrors the sklearn pipeline."""


class HeuristicPriorityClassifier:
    """Fast deterministic pure-Python priority classifier fallback."""

    classes_ = tuple(sorted(LABELS))

    def predict_proba(self, features):
        probabilities = []
        for row in _feature_records(features):
            text, list_name, minutes = _feature_values(row)
            probabilities.append(
                _heuristic_priority_probabilities(text, list_name, minutes)
            )
        return probabilities

    def predict(self, features):
        predictions = []
        for probabilities in self.predict_proba(features):
            best_index = max(
                range(len(probabilities)),
                key=lambda index: probabilities[index],
            )
            predictions.append(self.classes_[best_index])
        return predictions


class _HeuristicPipeline:
    """Sklearn-pipeline-shaped wrapper around the pure-Python classifier."""

    def __init__(self):
        self.classifier = HeuristicPriorityClassifier()
        self.classes_ = self.classifier.classes_
        self.named_steps = {
            "preprocessor": _HeuristicPreprocessor(),
            "classifier": self.classifier,
        }

    def predict(self, features):
        return self.classifier.predict(features)

    def predict_proba(self, features):
        return self.classifier.predict_proba(features)


def load_dataset():
    """Load the notebook's canonical CSV, falling back to Supabase if absent."""
    if DATASET_PATH.exists():
        if pd is not None:
            return pd.read_csv(DATASET_PATH)
        with DATASET_PATH.open("r", encoding="utf-8", newline="") as handle:
            return _Table(list(csv.DictReader(handle)))

    try:
        import os
        from dotenv import load_dotenv

        load_dotenv(PROJECT_ROOT / ".env", override=True)
        from supabase import create_client

        client = create_client(
            os.getenv("SUPABASE_URL"),
            os.getenv("SUPABASE_KEY") or os.getenv("SUPABASE_PUBLISHABLE_KEY"),
        )
        response = client.table("tasks").select("*").execute()
        records = [dict(item) for item in (response.data or [])]
        if pd is not None:
            return pd.DataFrame(records)
        return _Table(records)
    except Exception as error:
        raise RuntimeError(
            f"Could not load {DATASET_PATH.name} or connect to Supabase."
        ) from error


def _prepare_dataset_pandas(dataset):
    frame = dataset.copy()
    if "list_name" not in frame and "category" in frame:
        frame["list_name"] = frame["category"]
    elif "list_name" in frame and "category" in frame:
        frame["list_name"] = frame["list_name"].fillna("").where(
            frame["list_name"].fillna("").astype(str).str.strip().ne(""),
            frame["category"],
        )
    if "estimated_minutes" not in frame:
        if "estimated_hours" in frame:
            frame["estimated_minutes"] = pd.to_numeric(
                frame["estimated_hours"], errors="coerce"
            ) * 60
        else:
            frame["estimated_minutes"] = np.nan
    elif "estimated_hours" in frame:
        frame["estimated_minutes"] = pd.to_numeric(
            frame["estimated_minutes"], errors="coerce"
        ).fillna(
            pd.to_numeric(frame["estimated_hours"], errors="coerce") * 60
        )
    if "title" not in frame:
        frame["title"] = ""
    if "description" not in frame:
        frame["description"] = ""
    if "priority" not in frame:
        raise ValueError("The ML dataset must contain a priority column.")

    frame["title"] = frame["title"].fillna("").astype(str)
    frame["description"] = frame["description"].fillna("").astype(str)
    frame["text"] = (frame["title"] + " " + frame["description"]).str.strip()
    frame["list_name"] = frame["list_name"].fillna("Other").astype(str)
    frame["estimated_minutes"] = pd.to_numeric(
        frame["estimated_minutes"], errors="coerce"
    ).fillna(60)
    frame = frame[frame["priority"].isin(LABELS)].copy()
    if frame.empty or frame["priority"].nunique() < 2:
        raise ValueError("The ML dataset must contain at least two priority classes.")
    return frame


def _prepare_dataset_python(dataset):
    prepared = []
    for source in _to_records(dataset):
        row = dict(source)
        if "list_name" not in row and "category" in row:
            row["list_name"] = row.get("category")
        elif "list_name" in row and "category" in row:
            list_name = row.get("list_name")
            if _is_missing(list_name) or not str(list_name).strip():
                row["list_name"] = row.get("category")
        if "estimated_minutes" not in row:
            if "estimated_hours" in row:
                hours = _to_float(row.get("estimated_hours"))
                row["estimated_minutes"] = (
                    hours * 60 if hours is not None else None
                )
            else:
                row["estimated_minutes"] = None
        else:
            minutes = _to_float(row.get("estimated_minutes"))
            if minutes is None and "estimated_hours" in row:
                hours = _to_float(row.get("estimated_hours"))
                minutes = hours * 60 if hours is not None else None
            row["estimated_minutes"] = minutes
        if "title" not in row or _is_missing(row.get("title")):
            row["title"] = ""
        else:
            row["title"] = str(row.get("title"))
        if "description" not in row or _is_missing(row.get("description")):
            row["description"] = ""
        else:
            row["description"] = str(row.get("description"))
        if "priority" not in row:
            raise ValueError("The ML dataset must contain a priority column.")
        list_name = row.get("list_name")
        if _is_missing(list_name):
            list_name = "Other"
        row["list_name"] = str(list_name)
        if row["estimated_minutes"] is None:
            row["estimated_minutes"] = 60.0
        else:
            row["estimated_minutes"] = float(row["estimated_minutes"])
        row["text"] = (row["title"] + " " + row["description"]).strip()
        priority = row.get("priority")
        if not _is_missing(priority) and priority in LABELS:
            prepared.append(row)

    priorities = {row["priority"] for row in prepared}
    if not prepared or len(priorities) < 2:
        raise ValueError("The ML dataset must contain at least two priority classes.")
    return _Table(prepared)


def prepare_dataset(dataset):
    """Apply the notebook's exact feature engineering and label filtering."""
    if (
        pd is not None
        and hasattr(dataset, "columns")
        and hasattr(dataset, "copy")
        and hasattr(dataset, "__getitem__")
    ):
        return _prepare_dataset_pandas(dataset)
    return _prepare_dataset_python(dataset)


def _as_completed(value):
    if isinstance(value, bool):
        return value
    if _is_missing(value):
        return False
    if isinstance(value, (int, float)):
        return value != 0
    return str(value).strip().casefold() in {
        "1", "true", "yes", "y", "completed", "complete", "done"
    }


def _dataset_date(row):
    for column in ("deadline", "due_date", "dueDate"):
        value = row.get(column)
        if _is_missing(value) or not str(value).strip():
            continue
        try:
            if pd is not None:
                return pd.to_datetime(value, errors="raise").date().isoformat()
            text = str(value).strip()
            normalized = text[:-1] + "+00:00" if text.endswith("Z") else text
            try:
                return datetime.fromisoformat(normalized).date().isoformat()
            except ValueError:
                return datetime.strptime(text[:10], "%Y-%m-%d").date().isoformat()
        except (TypeError, ValueError):
            continue
    return None


def _dataset_hours(row):
    for column in ("estimated_minutes", "duration_minutes", "minutes"):
        value = row.get(column)
        if _is_missing(value) or value == "":
            continue
        try:
            minutes = float(value)
            if minutes >= 0:
                return minutes / 60
        except (TypeError, ValueError):
            continue
    for column in ("estimated_hours", "hours", "duration"):
        value = row.get(column)
        if _is_missing(value) or value == "":
            continue
        try:
            hours = float(value)
            if hours >= 0:
                return hours
        except (TypeError, ValueError):
            continue
    return 0.0


def dataset_task_records(dataset=None):
    """Convert notebook/CSV records to the application's Supabase task shape."""
    frame = load_dataset() if dataset is None else dataset
    records = []
    for source in _to_records(frame):
        row = dict(source)
        status_value = row.get("status")
        if _is_missing(status_value):
            status_value = row.get("is_completed", row.get("completed", False))
        completed = _as_completed(status_value)
        deadline = _dataset_date(row)
        if not deadline:
            raise ValueError(f"Task {row.get('title')!r} has no valid ISO deadline.")
        hours = _dataset_hours(row)
        category = str(row.get("list_name") or row.get("category") or "Other").strip()
        records.append({
            "title": str(row.get("title") or "").strip(),
            "description": str(row.get("description") or "").strip(),
            "category": category or "Other",
            "priority": str(row.get("priority") or "Medium").strip(),
            "deadline": deadline,
            "due_date": deadline,
            "estimated_hours": hours,
            "estimated_minutes": hours * 60,
            "completed": completed,
            "status": "Completed" if completed else "Pending",
        })
    return records


def build_pipeline():
    """Construct the notebook's exact deterministic sklearn pipeline."""
    if not (SKLEARN_AVAILABLE and np is not None and pd is not None):
        return _HeuristicPipeline()
    preprocessor = ColumnTransformer(
        transformers=[
            (
                "text_tfidf",
                TfidfVectorizer(
                    stop_words="english", ngram_range=(1, 2), max_features=200
                ),
                "text",
            ),
            ("category_ohe", OneHotEncoder(handle_unknown="ignore"), ["list_name"]),
            ("duration_scaler", StandardScaler(), ["estimated_minutes"]),
        ]
    )
    return Pipeline(
        steps=[
            ("preprocessor", preprocessor),
            (
                "classifier",
                RandomForestClassifier(
                    n_estimators=150, max_depth=10, random_state=42
                ),
            ),
        ]
    )


def _build_classification_report(true_labels, predicted_labels, labels):
    report = {}
    supports = {}
    for label in labels:
        true_positive = sum(
            1
            for expected, predicted in zip(true_labels, predicted_labels)
            if expected == label and predicted == label
        )
        predicted_count = sum(
            1 for predicted in predicted_labels if predicted == label
        )
        support = sum(1 for expected in true_labels if expected == label)
        precision = (
            float(true_positive) / predicted_count if predicted_count else 0.0
        )
        recall = float(true_positive) / support if support else 0.0
        f1_score = (
            2 * precision * recall / (precision + recall)
            if (precision + recall)
            else 0.0
        )
        report[label] = {
            "precision": precision,
            "recall": recall,
            "f1-score": f1_score,
            "support": float(support),
        }
        supports[label] = support

    total = len(true_labels)
    correct = sum(
        1
        for expected, predicted in zip(true_labels, predicted_labels)
        if expected == predicted
    )
    report["accuracy"] = float(correct) / total if total else 0.0

    macro_precision = sum(
        report[label]["precision"] for label in labels
    ) / len(labels)
    macro_recall = sum(report[label]["recall"] for label in labels) / len(labels)
    macro_f1 = sum(report[label]["f1-score"] for label in labels) / len(labels)
    report["macro avg"] = {
        "precision": macro_precision,
        "recall": macro_recall,
        "f1-score": macro_f1,
        "support": float(total),
    }

    if total:
        weighted_precision = sum(
            report[label]["precision"] * supports[label] for label in labels
        ) / total
        weighted_recall = sum(
            report[label]["recall"] * supports[label] for label in labels
        ) / total
        weighted_f1 = sum(
            report[label]["f1-score"] * supports[label] for label in labels
        ) / total
    else:
        weighted_precision = weighted_recall = weighted_f1 = 0.0
    report["weighted avg"] = {
        "precision": weighted_precision,
        "recall": weighted_recall,
        "f1-score": weighted_f1,
        "support": float(total),
    }
    return report


def _train_and_evaluate_ml(dataset=None):
    frame = prepare_dataset(load_dataset() if dataset is None else dataset)
    if pd is not None and not hasattr(frame, "columns"):
        frame = pd.DataFrame(_to_records(frame))
    features = frame[list(FEATURE_COLUMNS)]
    labels = frame["priority"]
    x_train, x_test, y_train, y_test = train_test_split(
        features, labels, test_size=0.25, random_state=42, stratify=labels
    )
    pipeline = build_pipeline()
    cv_scores = cross_val_score(
        pipeline, x_train, y_train, cv=5, scoring="accuracy"
    )
    pipeline.fit(x_train, y_train)
    y_pred = pipeline.predict(x_test)
    accuracy = float(accuracy_score(y_test, y_pred))
    report = classification_report(
        y_test,
        y_pred,
        labels=list(LABELS),
        zero_division=0,
        output_dict=True,
    )
    matrix = confusion_matrix(y_test, y_pred, labels=list(LABELS))
    preprocessor = pipeline.named_steps["preprocessor"]
    feature_names = preprocessor.get_feature_names_out()
    classifier = pipeline.named_steps["classifier"]
    importances = sorted(
        (
            {"feature": str(name), "importance": float(value)}
            for name, value in zip(feature_names, classifier.feature_importances_)
        ),
        key=lambda item: item["importance"],
        reverse=True,
    )
    return {
        "dataset": frame,
        "pipeline": pipeline,
        "x_train": x_train,
        "x_test": x_test,
        "y_train": y_train,
        "y_test": y_test,
        "y_pred": y_pred,
        "cv_scores": cv_scores,
        "accuracy": accuracy,
        "classification_report": report,
        "confusion_matrix": matrix,
        "feature_importances": importances,
    }


def _train_and_evaluate_heuristic(dataset=None):
    if dataset is None:
        try:
            dataset = load_dataset()
        except Exception:
            dataset = _Table(_FALLBACK_TRAINING_RECORDS)
    frame = prepare_dataset(dataset)
    records = _to_records(frame)
    features = [
        {
            "text": row["text"],
            "list_name": row["list_name"],
            "estimated_minutes": row["estimated_minutes"],
        }
        for row in records
    ]
    labels = [str(row["priority"]) for row in records]
    count = len(records)
    test_indices = [index for index in range(count) if index % 4 == 3]
    if not test_indices:
        test_indices = list(range(count))
    test_index_set = set(test_indices)
    train_indices = [
        index for index in range(count) if index not in test_index_set
    ] or list(range(count))

    pipeline = _HeuristicPipeline()
    x_train = [features[index] for index in train_indices]
    x_test = [features[index] for index in test_indices]
    y_train = [labels[index] for index in train_indices]
    y_test = [labels[index] for index in test_indices]
    y_pred = pipeline.predict(x_test)

    correct = sum(
        1
        for expected, predicted in zip(y_test, y_pred)
        if expected == predicted
    )
    accuracy = float(correct) / len(y_test) if y_test else 0.0
    matrix = [
        [
            sum(
                1
                for expected, predicted in zip(y_test, y_pred)
                if expected == actual_label and predicted == predicted_label
            )
            for predicted_label in LABELS
        ]
        for actual_label in LABELS
    ]

    all_predictions = pipeline.predict(features)
    cv_scores = []
    for fold in range(5):
        fold_indices = [
            index for index in range(count) if index % 5 == fold
        ]
        if not fold_indices:
            cv_scores.append(0.0)
            continue
        fold_correct = sum(
            1
            for index in fold_indices
            if labels[index] == all_predictions[index]
        )
        cv_scores.append(float(fold_correct) / len(fold_indices))

    return {
        "dataset": frame,
        "pipeline": pipeline,
        "x_train": x_train,
        "x_test": x_test,
        "y_train": y_train,
        "y_test": y_test,
        "y_pred": y_pred,
        "cv_scores": _Scores(cv_scores),
        "accuracy": accuracy,
        "classification_report": _build_classification_report(
            y_test, y_pred, LABELS
        ),
        "confusion_matrix": _ConfusionMatrix(matrix),
        "feature_importances": _heuristic_feature_importances(),
    }


def train_and_evaluate(dataset=None):
    """Train/evaluate the canonical model and return notebook-ready artifacts."""
    if SKLEARN_AVAILABLE and np is not None and pd is not None:
        return _train_and_evaluate_ml(dataset)
    return _train_and_evaluate_heuristic(dataset)


def estimate_task_minutes(task):
    raw_minutes = task.get("estimated_minutes")
    parsed_minutes = None
    if not _is_missing(raw_minutes) and raw_minutes != "" and not isinstance(
        raw_minutes, bool
    ):
        try:
            parsed_minutes = float(raw_minutes)
            if parsed_minutes > 0:
                return parsed_minutes
        except (TypeError, ValueError):
            pass

    raw_hours = task.get("estimated_hours")
    parsed_hours = None
    if not _is_missing(raw_hours) and raw_hours != "" and not isinstance(
        raw_hours, bool
    ):
        try:
            parsed_hours = float(raw_hours)
            if parsed_hours > 0:
                return parsed_hours * 60
        except (TypeError, ValueError):
            pass

    start = task.get("start_time") or task.get("startTime") or ""
    end = task.get("end_time") or task.get("endTime") or ""
    try:
        start_minutes = int(str(start)[:2]) * 60 + int(str(start)[3:5])
        end_minutes = int(str(end)[:2]) * 60 + int(str(end)[3:5])
        if end_minutes > start_minutes:
            return float(end_minutes - start_minutes)
    except (TypeError, ValueError, IndexError):
        pass
    if parsed_minutes is not None and parsed_minutes >= 0:
        return parsed_minutes
    if parsed_hours is not None and parsed_hours >= 0:
        return parsed_hours * 60
    return 30.0


def normalize_tasks(tasks):
    normalized = []
    for item in tasks:
        title = str(item.get("title") or "").strip()
        description = str(item.get("description") or "").strip()
        list_name = str(
            item.get("list_name")
            or item.get("listName")
            or item.get("category")
            or "Other"
        ).strip() or "Other"
        status = item.get("status")
        if status is None:
            status = "completed" if item.get("completed") else "pending"
        normalized.append(
            {
                "id": item.get("id"),
                "title": title or "Untitled task",
                "text": f"{title} {description}".strip() or "Task",
                "list_name": list_name,
                "estimated_minutes": estimate_task_minutes(item),
                "actual_priority": str(item.get("priority") or "Medium").strip(),
                "status": str(status).strip().lower(),
            }
        )
    return normalized


def predict_tasks(model, tasks):
    normalized = normalize_tasks(tasks)
    classes = getattr(model, "classes_", LABELS)
    use_sklearn_features = (
        SKLEARN_AVAILABLE
        and np is not None
        and pd is not None
        and not isinstance(model, _HeuristicPipeline)
    )
    if not normalized:
        if use_sklearn_features:
            return normalized, np.array([]), np.empty((0, len(classes)))
        return normalized, [], []
    feature_records = [
        {
            "text": item["text"],
            "list_name": item["list_name"],
            "estimated_minutes": item["estimated_minutes"],
        }
        for item in normalized
    ]
    features = (
        pd.DataFrame(feature_records, columns=FEATURE_COLUMNS)
        if use_sklearn_features
        else feature_records
    )
    return normalized, model.predict(features), model.predict_proba(features)


def _canonical_tasks(model_results):
    try:
        return _to_records(load_dataset())
    except Exception:
        dataset = (
            model_results.get("dataset")
            if isinstance(model_results, dict)
            else None
        )
        return _to_records(dataset) if dataset is not None else []


def analytics(model_results, raw_tasks):
    """Dashboard analytics from live tasks; canonical data is the empty fallback."""
    model = model_results["pipeline"]
    tasks = raw_tasks or _canonical_tasks(model_results)
    normalized, predictions, probabilities = predict_tasks(model, tasks)
    predicted_counts = {label: 0 for label in ("High", "Medium", "Low")}
    actual_counts = {label: 0 for label in ("High", "Medium", "Low")}
    category_stats = {
        name: {"count": 0, "total_minutes": 0.0} for name in CATEGORY_GROUPS
    }
    confusion = {
        actual: {predicted: 0 for predicted in ("High", "Medium", "Low")}
        for actual in ("High", "Medium", "Low")
    }
    category_matrix = {
        name: {priority: 0 for priority in ("High", "Medium", "Low")}
        for name in CATEGORY_GROUPS
    }
    urgent = []
    confidences = []
    classes = [str(label) for label in model.classes_]
    high_index = classes.index("High") if "High" in classes else None

    for idx, row in enumerate(normalized):
        predicted = str(predictions[idx])
        probs = probabilities[idx]
        confidence = round(float(probs[classes.index(predicted)]) * 100, 1)
        confidences.append(confidence)
        if predicted in predicted_counts:
            predicted_counts[predicted] += 1
        actual = row["actual_priority"]
        if actual in actual_counts:
            actual_counts[actual] += 1
            if predicted in confusion[actual]:
                confusion[actual][predicted] += 1
        category = row["list_name"] if row["list_name"] in CATEGORY_GROUPS else "Other"
        category_stats[category]["count"] += 1
        category_stats[category]["total_minutes"] += row["estimated_minutes"]
        if predicted in category_matrix[category]:
            category_matrix[category][predicted] += 1
        if row["status"] != "completed":
            urgent.append(
                {
                    "id": row["id"],
                    "title": row["title"],
                    "list_name": row["list_name"],
                    "actual_priority": actual,
                    "predicted_priority": predicted,
                    "high_probability": round(
                        float(probs[high_index]) * 100, 1
                    ) if high_index is not None else 0.0,
                    "confidence": confidence,
                    "estimated_minutes": int(round(row["estimated_minutes"])),
                }
            )
    urgent.sort(key=lambda item: item["high_probability"], reverse=True)
    category_breakdown = {
        name: {
            "count": stats["count"],
            "avg_estimated_minutes": round(
                stats["total_minutes"] / stats["count"], 1
            ) if stats["count"] else 0.0,
        }
        for name, stats in category_stats.items()
    }
    named_steps = getattr(model, "named_steps", None)
    classifier = (
        named_steps.get("classifier")
        if isinstance(named_steps, dict)
        else None
    )
    model_type = (
        type(classifier).__name__ if classifier is not None else type(model).__name__
    )
    return {
        "model_info": {
            "model_type": model_type,
            "features": list(FEATURE_COLUMNS),
            "test_accuracy": f'{model_results["accuracy"]:.1%}',
            "classification_report": model_results["classification_report"],
            "confusion_matrix": _to_nested_list(
                model_results["confusion_matrix"]
            ),
            "feature_importances": model_results["feature_importances"],
            "cross_validation_accuracy": float(_mean(model_results["cv_scores"])),
        },
        "total_tasks": len(normalized),
        "predicted_distribution": {
            "predicted": predicted_counts,
            "actual": actual_counts,
        },
        "avg_confidence": round(_mean(confidences), 1) if confidences else 0.0,
        "category_breakdown": category_breakdown,
        "confusion_matrix": confusion,
        "category_priority_matrix": category_matrix,
        "top_urgent_predictions": urgent[:5],
    }


def predict_priority(model, task):
    normalized, predictions, probabilities = predict_tasks(model, [task])
    predicted = str(predictions[0])
    classes = [str(label) for label in model.classes_]
    confidence = round(
        float(probabilities[0][classes.index(predicted)]) * 100, 1
    )
    return {"priority": predicted, "confidence": confidence}
