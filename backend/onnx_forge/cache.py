"""The Hugging Face download cache (/data/cache/hf): measure it, keep it under a size cap, clear it.

Layout (huggingface_hub): models live in hub/models--<org>--<name>/. Anything else under the cache root (for
example the xet chunk cache) can be rebuilt by the next download. Never call these while a conversion runs:
it may be downloading into the cache. JobManager makes sure of that.
"""

from __future__ import annotations

import os
import shutil
from pathlib import Path
from typing import Any

GB = 1024**3  # the UI's formatBytes() uses 1024-based units, so "10 GB" means the same on both sides
MODEL_PREFIX = "models--"


def model_folder(model_id: str) -> str:
    """The cache folder name huggingface_hub uses for a model id: org/name -> models--org--name."""
    return MODEL_PREFIX + model_id.replace("/", "--")


def tree_size(path: Path) -> int:
    """Bytes in regular files under path. Symlinks are not followed, so snapshot links are not counted twice."""
    total = 0
    try:
        entries = list(os.scandir(path))
    except (FileNotFoundError, NotADirectoryError, PermissionError):
        return 0
    for entry in entries:
        try:
            if entry.is_dir(follow_symlinks=False):
                total += tree_size(Path(entry.path))
            elif entry.is_file(follow_symlinks=False):
                total += entry.stat(follow_symlinks=False).st_size
        except OSError:
            continue
    return total


def remove(path: Path) -> int:
    """Delete a file, link or folder (never what a link points to). Never raises: returns the bytes actually freed,
    so whatever could not be deleted (a permission problem, say) is simply left and not counted."""
    is_dir = path.is_dir() and not path.is_symlink()
    size = tree_size(path) if is_dir else _file_size(path)
    try:
        if is_dir:
            shutil.rmtree(path, ignore_errors=True)
        else:
            path.unlink(missing_ok=True)
    except OSError:
        return 0
    if not (path.exists() or path.is_symlink()):
        return size
    return size - (tree_size(path) if is_dir else _file_size(path))


def _file_size(path: Path) -> int:
    try:
        return path.lstat().st_size
    except OSError:
        return 0


def _models(root: Path) -> list[Path]:
    hub = root / "hub"
    try:
        return [p for p in hub.iterdir() if p.is_dir() and not p.is_symlink() and p.name.startswith(MODEL_PREFIX)]
    except FileNotFoundError:
        return []


def usage(root: Path) -> dict[str, int]:
    return {"bytes": tree_size(root), "models": len(_models(root))}


def enforce_cap(root: Path, limit_bytes: int, last_used: dict[str, str]) -> dict[str, Any]:
    """Bring the cache under limit_bytes. Returns what was removed.

    Always: delete unfinished downloads (*.incomplete). Over the limit: first data outside the model folders
    (rebuilt by the next download), then whole model folders, least recently used first. `last_used` maps a
    model folder name to an ISO time (from job history); a folder with no entry counts as oldest. The most
    recently used model is never removed, so the model you just converted stays even if it alone is over the cap.
    limit_bytes == 0 means no cap.
    """
    removed: list[str] = []
    freed = 0
    for part in root.rglob("*.incomplete"):
        freed += remove(part)
    if limit_bytes <= 0:
        return {"removed": removed, "freed_bytes": freed, "bytes": tree_size(root)}

    total = tree_size(root)
    if total > limit_bytes:
        for entry in sorted(root.iterdir()) if root.is_dir() else []:
            if total <= limit_bytes:
                break
            if entry.name == "hub":
                continue
            size = remove(entry)
            total, freed = total - size, freed + size
            removed.append(entry.name)
        hub = root / "hub"
        for entry in sorted(hub.iterdir()) if hub.is_dir() else []:  # e.g. .locks; not a model
            if total <= limit_bytes:
                break
            if entry.name.startswith(MODEL_PREFIX):
                continue
            size = remove(entry)
            total, freed = total - size, freed + size
            removed.append(f"hub/{entry.name}")

    models = sorted(_models(root), key=lambda p: (last_used.get(p.name, ""), p.stat().st_mtime))
    for folder in models[:-1]:  # never the most recently used
        if total <= limit_bytes:
            break
        size = remove(folder)
        total, freed = total - size, freed + size
        removed.append(folder.name)
    return {"removed": removed, "freed_bytes": freed, "bytes": total}


def clear(root: Path) -> int:
    """Delete everything in the cache. Returns the bytes freed."""
    freed = 0
    for entry in list(root.iterdir()) if root.is_dir() else []:
        freed += remove(entry)
    return freed
