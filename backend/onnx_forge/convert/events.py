"""Event protocol between the worker subprocess and the app (one JSON object per line)."""

from __future__ import annotations

import json
import re
from collections import deque
from typing import Any

STEPS = (
    ("eligibility", "Eligibility check"),
    ("dry_run", "Build pipeline and check the tokenizer (dry run)"),
    ("export", "Download, convert and export the ONNX artifact"),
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


# OML4Py prints these two warnings on every import. They are harmless for ONNX conversion (it does not use AutoML or MLX),
# so they are summarised once instead of cluttering every job log.
_BENIGN_LIBRARY_LINES = (
    "oml.automl import failed",
    "oml.mlx import failed",
)
_MISSING_PACKAGES = re.compile(
    r"requires the following packages that were not found in your environment:\s*([A-Za-z0-9_.,\s-]+?)\.\s*Run\b"
)


def is_benign_library_line(text: str) -> bool:
    return any(marker in text for marker in _BENIGN_LIBRARY_LINES)


def explain_failure(library_lines: list[str], error: dict[str, str]) -> dict[str, str]:
    """Turn an unhelpful library error into a specific one, using what the converter printed before it failed.

    OML4Py wraps many causes in "Could not download model". The real cause is in the lines it printed just before.
    """
    for line in reversed(library_lines):
        match = _MISSING_PACKAGES.search(line)
        if match:
            packages = ", ".join(p.strip() for p in match.group(1).split(",") if p.strip())
            return {
                "code": "missing_package",
                "message": (
                    f"This model's own code needs the Python package(s) {packages}, which are not installed in this image. "
                    "Add them to backend/requirements.in, regenerate the lock file (see the top of that file) "
                    "and rebuild the image."
                ),
            }
    return error


class LibraryLog:
    """Decides what to show of the converter's own output, and keeps the tail to explain a failure afterwards."""

    def __init__(self, max_lines: int = 500, tail: int = 300) -> None:
        self.max_lines = max_lines
        self._shown = 0
        self._noted_benign = False
        self.recent: deque[str] = deque(maxlen=tail)

    def feed(self, text: str) -> list[tuple[str, str]]:
        """Return the (level, message) log entries to write for one line of converter output."""
        if is_benign_library_line(text) or text.startswith("warn('oml."):
            if self._noted_benign:
                return []
            self._noted_benign = True
            return [
                (
                    "INFO",
                    "OML4Py reports that oml.automl and oml.mlx cannot be imported. They are not used for ONNX conversion.",
                )
            ]
        self.recent.append(text)
        self._shown += 1
        if self._shown <= self.max_lines:
            return [("INFO", f"[converter] {text}")]
        if self._shown == self.max_lines + 1:
            return [("WARN", "Further converter output is hidden to keep the log readable.")]
        return []

    def explain(self, error: dict[str, str]) -> dict[str, str]:
        return explain_failure(list(self.recent), error)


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
