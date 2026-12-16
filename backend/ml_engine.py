"""Canonical Ladder priority model and analytics pipeline.

The notebook and Flask API both call this module so dataset preparation,
training, evaluation, and inference stay deterministic and in sync.
"""

from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import RandomForestClassifier
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics import accuracy_score, classification_report, confusion_matrix
from sklearn.model_selection import cross_val_score, train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler


BASE_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BASE_DIR.parent
DATASET_PATH = PROJECT_ROOT / "notebooks" / "ladder_tasks_dataset.csv"
LABELS = ("Low", "Medium", "High")
FEATURE_COLUMNS = ("text", "list_name", "estimated_minutes")
CATEGORY_GROUPS = ("Study", "Work", "Personal", "Other")


def load_dataset():
    """Load the notebook's canonical CSV, falling back to Supabase if absent."""
    if DATASET_PATH.exists():
        return pd.read_csv(DATASET_PATH)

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
        return pd.DataFrame(response.data or [])
    except Exception as error:
        raise RuntimeError(
            f"Could not load {DATASET_PATH.name} or connect to Supabase."
        ) from error


def prepare_dataset(dataset):
    """Apply the notebook's exact feature engineering and label filtering."""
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


def _as_completed(value):
    if isinstance(value, bool):
        return value
    if value is None or pd.isna(value):
        return False
    if isinstance(value, (int, float)):
        return value != 0
    return str(value).strip().casefold() in {
        "1", "true", "yes", "y", "completed", "complete", "done"
    }


def _dataset_date(row):
    for column in ("deadline", "due_date", "dueDate"):
        value = row.get(column)
        if value is None or pd.isna(value) or not str(value).strip():
            continue
        try:
            return pd.to_datetime(value, errors="raise").date().isoformat()
        except (TypeError, ValueError):
            continue
    return None


def _dataset_hours(row):
    for column in ("estimated_minutes", "duration_minutes", "minutes"):
        value = row.get(column)
        if value is None or pd.isna(value) or value == "":
            continue
        try:
            minutes = float(value)
            if minutes >= 0:
                return minutes / 60
        except (TypeError, ValueError):
            continue
    for column in ("estimated_hours", "hours", "duration"):
        value = row.get(column)
        if value is None or pd.isna(value) or value == "":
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
    for source in frame.to_dict(orient="records"):
        row = dict(source)
        status_value = row.get("status")
        if status_value is None or (isinstance(status_value, float) and pd.isna(status_value)):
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


def train_and_evaluate(dataset=None):
    """Train/evaluate the canonical model and return notebook-ready artifacts."""
    frame = prepare_dataset(load_dataset() if dataset is None else dataset)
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


def estimate_task_minutes(task):
    raw_minutes = task.get("estimated_minutes")
    parsed_minutes = None
    if raw_minutes not in (None, "") and not isinstance(raw_minutes, bool):
        try:
            parsed_minutes = float(raw_minutes)
            if parsed_minutes > 0:
                return parsed_minutes
        except (TypeError, ValueError):
            pass

    raw_hours = task.get("estimated_hours")
    parsed_hours = None
    if raw_hours not in (None, "") and not isinstance(raw_hours, bool):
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
    if not normalized:
        return normalized, np.array([]), np.empty((0, len(model.classes_)))
    features = pd.DataFrame(
        [
            {
                "text": item["text"],
                "list_name": item["list_name"],
                "estimated_minutes": item["estimated_minutes"],
            }
            for item in normalized
        ],
        columns=FEATURE_COLUMNS,
    )
    return normalized, model.predict(features), model.predict_proba(features)


def analytics(model_results, raw_tasks):
    """Dashboard analytics from live tasks; canonical data is the empty fallback."""
    model = model_results["pipeline"]
    tasks = raw_tasks or load_dataset().to_dict(orient="records")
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
    return {
        "model_info": {
            "model_type": type(model.named_steps["classifier"]).__name__,
            "features": list(FEATURE_COLUMNS),
            "test_accuracy": f'{model_results["accuracy"]:.1%}',
            "classification_report": model_results["classification_report"],
            "confusion_matrix": model_results["confusion_matrix"].tolist(),
            "feature_importances": model_results["feature_importances"],
            "cross_validation_accuracy": float(np.mean(model_results["cv_scores"])),
        },
        "total_tasks": len(normalized),
        "predicted_distribution": {
            "predicted": predicted_counts,
            "actual": actual_counts,
        },
        "avg_confidence": round(float(np.mean(confidences)), 1) if confidences else 0.0,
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
