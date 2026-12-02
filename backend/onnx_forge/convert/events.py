"""Event protocol between the worker subprocess and the app (one JSON object per line)."""

from __future__ import annotations

import json
import re
from typing import Any

STEPS = (
    ("eligibility", "Eligibility check"),
    ("dry_run", "Load model and tokenizer (dry run)"),
    ("export", "Convert and export ONNX artifact"),
    ("validate", "Validate output"),
    ("package", "Package bundle"),
)
STEP_KEYS = tuple(k for k, _ in STEPS)
LEVELS = ("INFO", "OK", "WARN", "ERROR")
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")
MAX_LINE = 2000


def clean_line(text: str) -> str:
    """Strip control characters and cap the length, so library output cannot forge log entries."""
    return _CONTROL.sub("", text).replace("\r", "")[:MAX_LINE]


def encode(event: dict[str, Any]) -> str:
    return json.dumps(event, separators=(",", ":"), ensure_ascii=True)


def parse(line: str) -> dict[str, Any] | None:
    try:
        obj = json.loads(line)
    except ValueError:
        return None
    if not isinstance(obj, dict) or obj.get("type") not in {"step", "log", "result", "error"}:
        return None
    return obj
