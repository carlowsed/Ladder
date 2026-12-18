"""Canonical Ladder task priority ML pipeline and analytics module.

The notebook trains a real scikit-learn ``Pipeline`` (TF-IDF text features,
one-hot encoded list names, and a scaled duration feature feeding a balanced
Random Forest) and exports the fitted pipeline to ``backend/model.onnx`` plus
its evaluation metadata to ``backend/model_metadata.json``. The Flask API loads
that saved ONNX model with ONNX Runtime once at module import and reuses it for
inference instead of retraining per request.
"""

import json
import math
import os
from datetime import date, datetime
from pathlib import Path

import numpy as np


BASE_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BASE_DIR.parent
DATASET_PATH = PROJECT_ROOT / "notebooks" / "ladder_tasks_dataset.csv"
MODEL_PATH = BASE_DIR / "model.onnx"
MODEL_JOBLIB_PATH = BASE_DIR / "model.joblib"
MODEL_METADATA_PATH = BASE_DIR / "model_metadata.json"
ONNX_INPUT_NAMES = ("text", "list_name", "estimated_minutes")
ONNX_OUTPUT_NAMES = ("label", "probabilities")
LABELS = ("Low", "Medium", "High")
FEATURE_COLUMNS = ("text", "list_name", "estimated_minutes")
CATEGORY_GROUPS = ("Study", "Work", "Personal", "Other")
NOTEBOOK_DATA_SOURCE = "notebook_csv"
LIVE_DATA_SOURCE = "live_tasks"


def _is_missing(value):
    if value is None:
        return True
    if isinstance(value, float) and math.isnan(value):
        return True
    if type(value).__name__ in {"NAType", "NaTType"}:
        return True
    if isinstance(value, np.generic):
        try:
            return bool(np.isnan(value))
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


def _parse_datetime(value):
    """Parse ISO timestamps (including ``Z`` and offsets) without raising."""
    if _is_missing(value) or isinstance(value, bool):
        return None
    if isinstance(value, datetime):
        return value
    if isinstance(value, date):
        return datetime(value.year, value.month, value.day)
    text = str(value).strip()
    if not text:
        return None
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    try:
        return datetime.fromisoformat(text)
    except ValueError:
        pass
    for candidate, fmt in (
        (text[:10], "%Y-%m-%d"),
        (text[:10], "%Y/%m/%d"),
        (text, "%Y-%m-%dT%H:%M:%S"),
    ):
        try:
            return datetime.strptime(candidate, fmt)
        except ValueError:
            continue
    return None


def _supabase_credentials():
    """Read Supabase settings, accepting both server and Vite-prefixed env names."""
    url = (os.getenv("SUPABASE_URL") or os.getenv("VITE_SUPABASE_URL") or "").strip()
    key = ""
    for name in (
        "SUPABASE_ANON_KEY",
        "SUPABASE_PUBLISHABLE_KEY",
        "SUPABASE_KEY",
        "VITE_SUPABASE_ANON_KEY",
        "VITE_SUPABASE_PUBLISHABLE_KEY",
        "VITE_SUPABASE_KEY",
    ):
        candidate = (os.getenv(name) or "").strip()
        if candidate:
            key = candidate
            break
    return url, key


def _to_records(dataset):
    if dataset is None:
        return []
    if hasattr(dataset, "to_dict"):
        try:
            return [dict(row) for row in dataset.to_dict(orient="records")]
        except (TypeError, ValueError):
            pass
    return [dict(row) for row in dataset]


def _mean(values):
    if values is None:
        return 0.0
    values = [float(value) for value in values]
    if not values:
        return 0.0
    return math.fsum(values) / len(values)


def _to_nested_list(matrix):
    if matrix is None:
        return []
    if hasattr(matrix, "tolist"):
        return matrix.tolist()
    return [list(row) for row in matrix]


def _json_safe(value):
    if isinstance(value, dict):
        return {str(key): _json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(item) for item in value]
    if isinstance(value, np.ndarray):
        return _json_safe(value.tolist())
    if isinstance(value, np.generic):
        return _json_safe(value.item())
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
        return None
    return value


def load_dataset():
    """Load the notebook's canonical CSV, falling back to Supabase if absent."""
    if DATASET_PATH.exists():
        import pandas as pd

        return pd.read_csv(DATASET_PATH)

    try:
        from dotenv import load_dotenv

        load_dotenv(PROJECT_ROOT / ".env", override=True)
        from supabase import create_client

        url, key = _supabase_credentials()
        if not url or not key:
            raise RuntimeError("Supabase credentials are not configured.")
        client = create_client(url, key)
        response = client.table("tasks").select("*").execute()

        import pandas as pd

        return pd.DataFrame(response.data or [])
    except Exception as error:
        raise RuntimeError(
            f"Could not load {DATASET_PATH.name} or connect to Supabase."
        ) from error


def prepare_dataset(dataset):
    """Apply the canonical feature engineering and label filtering."""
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

    import pandas as pd

    return pd.DataFrame(prepared)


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
        parsed = _parse_datetime(row.get(column))
        if parsed is not None:
            return parsed.date().isoformat()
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
    """Construct the notebook's real scikit-learn priority pipeline."""
    from sklearn.compose import ColumnTransformer
    from sklearn.ensemble import RandomForestClassifier
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.pipeline import Pipeline
    from sklearn.preprocessing import OneHotEncoder, StandardScaler

    preprocessor = ColumnTransformer(
        transformers=[
            ("text_tfidf", TfidfVectorizer(), "text"),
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
                    n_estimators=200,
                    random_state=42,
                    class_weight="balanced",
                ),
            ),
        ]
    )


def train_and_evaluate(dataset=None):
    """Train the sklearn pipeline on a stratified split and return real metrics."""
    from sklearn.metrics import (
        accuracy_score,
        classification_report,
        confusion_matrix,
    )
    from sklearn.model_selection import (
        StratifiedKFold,
        cross_val_score,
        train_test_split,
    )

    frame = prepare_dataset(load_dataset() if dataset is None else dataset)
    features = frame[list(FEATURE_COLUMNS)]
    labels = frame["priority"]

    x_train, x_test, y_train, y_test = train_test_split(
        features,
        labels,
        test_size=0.2,
        random_state=42,
        stratify=labels,
    )

    pipeline = build_pipeline()
    cv = StratifiedKFold(n_splits=5, shuffle=True, random_state=42)
    cv_scores = cross_val_score(
        pipeline,
        x_train,
        y_train,
        cv=cv,
        scoring="accuracy",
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
    classifier = pipeline.named_steps["classifier"]
    feature_names = preprocessor.get_feature_names_out()
    feature_importances = sorted(
        (
            {"feature": str(name), "importance": float(importance)}
            for name, importance in zip(
                feature_names, classifier.feature_importances_
            )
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
        "feature_importances": feature_importances,
    }


def _pipeline_details(pipeline):
    if hasattr(pipeline, "named_steps"):
        classifier = pipeline.named_steps.get("classifier", pipeline)
    else:
        classifier = getattr(pipeline, "_final_estimator", pipeline)
    classes = getattr(
        pipeline,
        "classes_",
        getattr(classifier, "classes_", LABELS),
    )
    return type(classifier).__name__, [str(label) for label in classes]


def _evaluation_metadata(results):
    model_type, classes = _pipeline_details(results.get("pipeline"))
    return {
        "accuracy": float(results["accuracy"]),
        "classification_report": _json_safe(results["classification_report"]),
        "confusion_matrix": _json_safe(results["confusion_matrix"]),
        "feature_importances": _json_safe(results["feature_importances"]),
        "cv_scores": _json_safe(results["cv_scores"]),
        "model_type": model_type,
        "classes": classes,
    }


def save_evaluation_metadata(results, metadata_path=MODEL_METADATA_PATH):
    """Persist the notebook's real evaluation metrics for the Flask dashboard."""
    path = Path(metadata_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(_evaluation_metadata(results), indent=2),
        encoding="utf-8",
    )
    return path


_MODEL_CACHE = None


def _feature_records_from_input(dataset):
    if hasattr(dataset, "to_dict"):
        try:
            return [dict(row) for row in dataset.to_dict(orient="records")]
        except (TypeError, ValueError):
            pass
    return [dict(row) for row in dataset]


class OnnxPriorityModel:
    """Small ONNX Runtime wrapper exposing predict/predict_proba like sklearn."""

    def __init__(self, model_path=MODEL_PATH, classes=LABELS):
        import onnxruntime as ort

        self.model_path = str(model_path)
        self._session = ort.InferenceSession(
            self.model_path, providers=["CPUExecutionProvider"]
        )
        self.classes_ = np.array([str(label) for label in classes], dtype=object)
        available_inputs = {item.name for item in self._session.get_inputs()}
        missing = [
            name for name in ONNX_INPUT_NAMES if name not in available_inputs
        ]
        if missing:
            raise ValueError(
                "ONNX model is missing required inputs: " + ", ".join(missing)
            )
        available_outputs = {item.name for item in self._session.get_outputs()}
        missing_outputs = [
            name for name in ONNX_OUTPUT_NAMES if name not in available_outputs
        ]
        if missing_outputs:
            raise ValueError(
                "ONNX model is missing required outputs: "
                + ", ".join(missing_outputs)
            )

    def predict_records(self, feature_records):
        if not feature_records:
            return (
                np.array([], dtype=object),
                np.empty((0, len(self.classes_)), dtype=float),
            )
        feed = {
            "text": np.asarray(
                [[str(row["text"])] for row in feature_records],
                dtype=object,
            ),
            "list_name": np.asarray(
                [[str(row["list_name"])] for row in feature_records],
                dtype=object,
            ),
            "estimated_minutes": np.asarray(
                [[float(row["estimated_minutes"])] for row in feature_records],
                dtype=np.float64,
            ),
        }
        labels, probabilities = self._session.run(
            list(ONNX_OUTPUT_NAMES),
            feed,
        )
        return (
            np.array([str(label) for label in labels], dtype=object),
            np.asarray(probabilities, dtype=float),
        )

    def predict(self, dataset):
        predictions, _ = self.predict_records(
            _feature_records_from_input(dataset)
        )
        return predictions

    def predict_proba(self, dataset):
        _, probabilities = self.predict_records(
            _feature_records_from_input(dataset)
        )
        return probabilities


def save_onnx_model(
    results,
    model_path=MODEL_PATH,
    metadata_path=MODEL_METADATA_PATH,
):
    """Convert the fitted sklearn pipeline to ONNX and save evaluation metadata."""
    global _MODEL_CACHE
    from skl2onnx import convert_sklearn
    from skl2onnx.common.data_types import (
        DoubleTensorType,
        StringTensorType,
    )

    pipeline = results["pipeline"]
    classifier = (
        pipeline.named_steps.get("classifier", pipeline)
        if hasattr(pipeline, "named_steps")
        else pipeline
    )
    onnx_model = convert_sklearn(
        pipeline,
        initial_types=[
            ("text", StringTensorType([None, 1])),
            ("list_name", StringTensorType([None, 1])),
            ("estimated_minutes", DoubleTensorType([None, 1])),
        ],
        target_opset=17,
        options={id(classifier): {"zipmap": False}},
    )
    model_file = Path(model_path)
    model_file.parent.mkdir(parents=True, exist_ok=True)
    model_file.write_bytes(onnx_model.SerializeToString())
    save_evaluation_metadata(results, metadata_path)
    _MODEL_CACHE = None
    return model_file


def save_model(
    results,
    model_path=MODEL_PATH,
    metadata_path=MODEL_METADATA_PATH,
):
    """Backward-compatible alias for exporting the deployable ONNX model."""
    return save_onnx_model(
        results,
        model_path=model_path,
        metadata_path=metadata_path,
    )


def load_model(
    model_path=MODEL_PATH,
    metadata_path=MODEL_METADATA_PATH,
    use_cache=True,
):
    """Load the exported ONNX model and metrics, caching the bundle in memory."""
    global _MODEL_CACHE
    if use_cache and _MODEL_CACHE is not None:
        return _MODEL_CACHE
    metadata = json.loads(Path(metadata_path).read_text(encoding="utf-8"))
    classes = metadata.get("classes") or list(LABELS)
    pipeline = OnnxPriorityModel(model_path, classes=classes)
    results = dict(metadata)
    results["pipeline"] = pipeline
    if use_cache:
        _MODEL_CACHE = results
    return results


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
    if not tasks:
        return normalized
    for item in tasks:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or "").strip()
        description = str(item.get("description") or "").strip()
        list_name = str(
            item.get("list_name")
            or item.get("listName")
            or item.get("category")
            or "Other"
        ).strip() or "Other"
        status = item.get("status")
        if _is_missing(status) or not str(status).strip():
            status = "completed" if _as_completed(item.get("completed")) else "pending"
        else:
            status = "completed" if _as_completed(status) else "pending"
        priority = item.get("priority")
        if _is_missing(priority) or not str(priority).strip():
            priority = "Medium"
        else:
            priority = str(priority).strip().title()
        due = None
        for column in ("due_date", "dueDate", "deadline"):
            due = _parse_datetime(item.get(column))
            if due is not None:
                break
        created = None
        for column in ("created_at", "createdAt", "created_date"):
            created = _parse_datetime(item.get(column))
            if created is not None:
                break
        normalized.append(
            {
                "id": item.get("id"),
                "title": title or "Untitled task",
                "text": f"{title} {description}".strip() or "Task",
                "list_name": list_name,
                "estimated_minutes": estimate_task_minutes(item),
                "actual_priority": priority,
                "status": str(status).strip().lower() or "pending",
                "due_date": due.date().isoformat() if due else None,
                "created_at": created.isoformat() if created else None,
            }
        )
    return normalized


def _predict_sklearn_pipeline(model, feature_records):
    """Run a fitted sklearn pipeline without requiring pandas at runtime."""
    preprocessor = model.named_steps["preprocessor"]
    classifier = model.named_steps["classifier"]
    texts = [str(row["text"]) for row in feature_records]
    list_names = np.array(
        [str(row["list_name"]) for row in feature_records],
        dtype=object,
    ).reshape(-1, 1)
    minutes = np.array(
        [[float(row["estimated_minutes"])] for row in feature_records],
        dtype=float,
    )

    import warnings

    from scipy import sparse

    blocks = []
    with warnings.catch_warnings():
        warnings.filterwarnings(
            "ignore",
            message="X does not have valid feature names",
            category=UserWarning,
        )
        for name, transformer, _columns in preprocessor.transformers_:
            if name == "text_tfidf":
                block = transformer.transform(texts)
            elif name == "category_ohe":
                block = transformer.transform(list_names)
            elif name == "duration_scaler":
                block = transformer.transform(minutes)
            else:
                raise ValueError(f"Unsupported preprocessor block: {name}")
            blocks.append(block)

    combined = sparse.hstack(
        [
            block if sparse.issparse(block) else sparse.csr_matrix(block)
            for block in blocks
        ],
        format="csr",
        dtype=np.float64,
    )
    return classifier.predict(combined), classifier.predict_proba(combined)


def predict_tasks(model, tasks):
    normalized = normalize_tasks(tasks)
    if not normalized:
        return (
            normalized,
            np.array([]),
            np.empty((0, len(getattr(model, "classes_", LABELS)))),
        )
    feature_records = [
        {
            "text": item["text"],
            "list_name": item["list_name"],
            "estimated_minutes": item["estimated_minutes"],
        }
        for item in normalized
    ]
    if isinstance(model, OnnxPriorityModel):
        predictions, probabilities = model.predict_records(feature_records)
        return normalized, predictions, probabilities
    if (
        hasattr(model, "named_steps")
        and "preprocessor" in model.named_steps
        and "classifier" in model.named_steps
    ):
        predictions, probabilities = _predict_sklearn_pipeline(
            model, feature_records
        )
        return normalized, predictions, probabilities

    import pandas as pd

    feature_frame = pd.DataFrame(
        feature_records,
        columns=list(FEATURE_COLUMNS),
    )
    return (
        normalized,
        model.predict(feature_frame),
        model.predict_proba(feature_frame),
    )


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


def analytics(model_results, raw_tasks=None):
    """Dashboard analytics from live tasks; zero tasks return empty defaults.

    The model's test/CV/feature-importance metrics were computed by the notebook
    on ``notebooks/ladder_tasks_dataset.csv``. ``data_source`` records whether
    the task-level counts in this response come from those notebook CSV rows or
    from live Supabase/Flask tasks so the two datasets are never confused.
    """
    model_results = model_results if isinstance(model_results, dict) else {}
    model = model_results.get("pipeline")
    if model is None:
        raise ValueError("The priority prediction model is not available.")
    if raw_tasks is None:
        tasks = _canonical_tasks(model_results)
        data_source = NOTEBOOK_DATA_SOURCE
    else:
        tasks = list(raw_tasks) if isinstance(raw_tasks, (list, tuple)) else []
        data_source = LIVE_DATA_SOURCE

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
    classes = [str(label) for label in getattr(model, "classes_", LABELS)]
    high_index = classes.index("High") if "High" in classes else None

    for idx, row in enumerate(normalized):
        predicted = str(predictions[idx])
        probs = probabilities[idx]
        if predicted in classes:
            confidence = round(float(probs[classes.index(predicted)]) * 100, 1)
        else:
            confidence = 0.0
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
                    "due_date": row.get("due_date"),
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
    model_type = model_results.get("model_type")
    if not model_type:
        if hasattr(model, "named_steps"):
            classifier = model.named_steps.get("classifier", model)
        else:
            classifier = getattr(model, "_final_estimator", model)
        model_type = type(classifier).__name__
    accuracy = model_results.get("accuracy") or 0.0
    cv_scores = model_results.get("cv_scores")
    if cv_scores is None:
        cv_scores = []
    return {
        "data_source": data_source,
        "model_info": {
            "model_type": model_type,
            "features": list(FEATURE_COLUMNS),
            "test_accuracy": f"{float(accuracy):.1%}",
            "classification_report": model_results.get("classification_report") or {},
            "confusion_matrix": _to_nested_list(
                model_results.get("confusion_matrix")
            ),
            "feature_importances": model_results.get("feature_importances") or [],
            "cross_validation_accuracy": float(_mean(cv_scores)),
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
    if not predictions:
        return {"priority": "Medium", "confidence": 0.0}
    predicted = str(predictions[0])
    classes = [str(label) for label in getattr(model, "classes_", LABELS)]
    if predicted not in classes:
        return {"priority": "Medium", "confidence": 0.0}
    confidence = round(
        float(probabilities[0][classes.index(predicted)]) * 100, 1
    )
    return {"priority": predicted, "confidence": confidence}
