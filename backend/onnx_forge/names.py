"""Strict validation and sanitising of every name that reaches a URL, a file name or SQL."""

from __future__ import annotations

import re

# Hugging Face repo ids: optional "org/" prefix, then name. No "..", no leading dot or dash.
_SEG = r"[A-Za-z0-9][A-Za-z0-9._-]{0,95}"
MODEL_ID_RE = re.compile(rf"^(?:{_SEG}/)?{_SEG}$")
# Oracle identifier as used by the demo repo: simple, uppercase, unquoted.
TARGET_NAME_RE = re.compile(r"^[A-Z][A-Z0-9_$#]{0,127}$")
REVISION_RE = re.compile(r"^[0-9a-f]{7,64}$")
LANG_RE = re.compile(r"^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$")


def valid_model_id(value: str) -> bool:
    return bool(MODEL_ID_RE.fullmatch(value)) and ".." not in value


def valid_target_name(value: str) -> bool:
    return bool(TARGET_NAME_RE.fullmatch(value))


def safe_download_name(name: str) -> str:
    """File name for Content-Disposition: letters, digits, dot, dash, underscore only."""
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", name)
    return cleaned[:180] or "download"
