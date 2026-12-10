"""Small JSON file store with atomic writes. State is tiny; no database is needed."""

from __future__ import annotations

import contextlib
import json
import os
import tempfile
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any


class JsonStore:
    """One JSON document on disk. Reads and writes are serialised by a lock and written atomically."""

    def __init__(self, path: Path, default: Callable[[], Any], *, private: bool = False) -> None:
        self._path = path
        self._default = default
        self._private = private
        self._lock = threading.RLock()

    def read(self) -> Any:
        with self._lock:
            return self._read_unlocked()

    def _read_unlocked(self) -> Any:
        try:
            with self._path.open("r", encoding="utf-8") as fh:
                return json.load(fh)
        except FileNotFoundError:
            return self._default()
        except json.JSONDecodeError:
            # A corrupt file must not brick the app. Keep it for inspection and start fresh.
            backup = self._path.with_suffix(self._path.suffix + ".corrupt")
            with contextlib.suppress(OSError):
                os.replace(self._path, backup)
            return self._default()

    def write(self, data: Any) -> None:
        with self._lock:
            self._write_unlocked(data)

    def _write_unlocked(self, data: Any) -> None:
        write_json_atomic(self._path, data, private=self._private)

    def update(self, mutator: Callable[[Any], Any]) -> Any:
        """Read-modify-write under one lock. The mutator edits the data in place or returns new data."""
        with self._lock:
            data = self._read_unlocked()
            result = mutator(data)
            self._write_unlocked(data if result is None else result)
            return data if result is None else result


def write_json_atomic(path: Path, data: Any, *, private: bool = False, pretty: bool = True) -> None:
    """Write JSON so a reader never sees a half-written file: temp file in the same folder, fsync, rename."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            if pretty:
                json.dump(data, fh, indent=2, sort_keys=True)
            else:
                json.dump(data, fh, separators=(",", ":"))
            fh.flush()
            os.fsync(fh.fileno())
        if private:
            os.chmod(tmp, 0o600)
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise
