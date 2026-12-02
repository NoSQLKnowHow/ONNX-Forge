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


def sanitize_target_name(model_id: str, *, int8: bool = False) -> str:
    """Derive a valid Oracle model name from the part of a Hugging Face id after the slash (demo convention: _INT8 suffix)."""
    suffix = "_INT8" if int8 else ""
    base = re.sub(r"[^A-Za-z0-9]+", "_", model_id.rsplit("/", 1)[-1]).strip("_").upper()
    if not base or not base[0].isalpha():
        base = f"M_{base}".rstrip("_")
    base = base[: 128 - len(suffix)].rstrip("_")
    name = f"{base}{suffix}"
    if not valid_target_name(name):  # defensive: should be unreachable
        raise ValueError("could not derive a valid Oracle model name")
    return name


def safe_download_name(name: str) -> str:
    """File name for Content-Disposition: letters, digits, dot, dash, underscore only."""
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", name)
    return cleaned[:180] or "download"
