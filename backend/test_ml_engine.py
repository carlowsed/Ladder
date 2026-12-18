"""Pytest checks for the real scikit-learn priority pipeline."""

import math
import sys
from functools import lru_cache
from pathlib import Path

from sklearn.compose import ColumnTransformer
from sklearn.ensemble import RandomForestClassifier
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from backend.ml_engine import (  # noqa: E402
    FEATURE_COLUMNS,
    LABELS,
    analytics,
    build_pipeline,
    predict_priority,
    predict_tasks,
    train_and_evaluate,
)


@lru_cache(maxsize=1)
def _results():
    return train_and_evaluate()


def test_pipeline_is_sklearn_pipeline_with_random_forest():
    pipeline = build_pipeline()
    assert isinstance(pipeline, Pipeline)
    assert isinstance(pipeline.named_steps["preprocessor"], ColumnTransformer)
    classifier = pipeline.named_steps["classifier"]
    assert isinstance(classifier, RandomForestClassifier)
    assert classifier.n_estimators == 200
    assert classifier.random_state == 42
    assert classifier.class_weight == "balanced"

    transformers = {
        name: transformer
        for name, transformer, _columns in pipeline.named_steps[
            "preprocessor"
        ].transformers
    }
    assert isinstance(transformers["text_tfidf"], TfidfVectorizer)
    assert isinstance(transformers["category_ohe"], OneHotEncoder)
    assert transformers["category_ohe"].handle_unknown == "ignore"
    assert isinstance(transformers["duration_scaler"], StandardScaler)

    trained = _results()["pipeline"]
    assert isinstance(trained, Pipeline)
    assert isinstance(trained.named_steps["classifier"], RandomForestClassifier)


def test_accuracy_and_cross_validation_are_real():
    results = _results()
    accuracy = results["accuracy"]
    assert isinstance(accuracy, float)
    assert 0.0 <= accuracy <= 1.0

    cv_scores = results["cv_scores"]
    assert len(cv_scores) == 5
    assert hasattr(cv_scores, "mean") and hasattr(cv_scores, "std")
    assert 0.0 <= float(cv_scores.mean()) <= 1.0
    assert float(cv_scores.std()) >= 0.0


def test_feature_importances_come_from_fitted_classifier():
    results = _results()
    importances = results["feature_importances"]
    assert importances
    assert all(set(item) == {"feature", "importance"} for item in importances)
    values = [item["importance"] for item in importances]
    assert values == sorted(values, reverse=True)
    assert math.isclose(sum(values), 1.0, rel_tol=1e-6, abs_tol=1e-6)


def test_predict_tasks_probabilities_sum_to_one():
    model = _results()["pipeline"]
    normalized, predictions, probabilities = predict_tasks(
        model,
        [
            {
                "title": "Fix production server outage",
                "description": "Urgent crash affecting login",
                "list_name": "Work",
                "estimated_minutes": 120,
            },
            {
                "title": "Organize desktop wallpapers",
                "description": "Optional weekend cleanup",
                "list_name": "Other",
                "estimated_minutes": 20,
            },
        ],
    )
    assert len(normalized) == 2
    assert len(predictions) == 2
    assert len(probabilities) == 2
    for row_probabilities in probabilities:
        assert len(row_probabilities) == len(model.classes_)
        assert all(0.0 <= float(prob) <= 1.0 for prob in row_probabilities)
        assert math.isclose(
            sum(float(prob) for prob in row_probabilities),
            1.0,
            rel_tol=1e-6,
            abs_tol=1e-6,
        )


def test_predict_priority_returns_priority_and_confidence():
    model = _results()["pipeline"]
    result = predict_priority(
        model,
        {
            "title": "Final capstone defense",
            "description": "Present to the panel",
            "list_name": "Study",
            "estimated_minutes": 180,
        },
    )
    assert set(result) == {"priority", "confidence"}
    assert result["priority"] in LABELS
    assert isinstance(result["confidence"], float)
    assert 0.0 < result["confidence"] <= 100.0


def test_analytics_has_expected_schema_and_real_model_info():
    results = _results()
    payload = analytics(results, [])
    assert {
        "data_source",
        "model_info",
        "total_tasks",
        "predicted_distribution",
        "avg_confidence",
        "category_breakdown",
        "confusion_matrix",
        "category_priority_matrix",
        "top_urgent_predictions",
    }.issubset(payload)
    model_info = payload["model_info"]
    assert {
        "model_type",
        "features",
        "test_accuracy",
        "classification_report",
        "confusion_matrix",
        "feature_importances",
        "cross_validation_accuracy",
    }.issubset(model_info)
    assert model_info["model_type"] == "RandomForestClassifier"
    assert model_info["features"] == list(FEATURE_COLUMNS)
    assert payload["data_source"] == "live_tasks"
    assert payload["total_tasks"] == 0

    notebook_payload = analytics(results)
    assert notebook_payload["data_source"] == "notebook_csv"
    assert notebook_payload["total_tasks"] == len(results["dataset"])
