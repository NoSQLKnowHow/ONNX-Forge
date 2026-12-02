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
        self._path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=self._path.name + ".", suffix=".tmp", dir=self._path.parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump(data, fh, indent=2, sort_keys=True)
                fh.flush()
                os.fsync(fh.fileno())
            if self._private:
                os.chmod(tmp, 0o600)
            os.replace(tmp, self._path)
        except BaseException:
            with contextlib.suppress(OSError):
                os.unlink(tmp)
            raise

    def update(self, mutator: Callable[[Any], Any]) -> Any:
        """Read-modify-write under one lock. The mutator edits the data in place or returns new data."""
        with self._lock:
            data = self._read_unlocked()
            result = mutator(data)
            self._write_unlocked(data if result is None else result)
            return data if result is None else result
