"""Vercel Python serverless entrypoint for the Ladder Flask API."""

import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from backend.web_app import app  # noqa: E402

__all__ = ["app"]
