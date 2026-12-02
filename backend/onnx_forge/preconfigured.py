"""The list of models OML4Py ships as known-good, read from OML4Py at runtime (never hardcoded)."""

from __future__ import annotations

import asyncio
import contextlib
import sys
from pathlib import Path

from .config import AppConfig
from .convert import events


class PreconfiguredCache:
    def __init__(self, config: AppConfig) -> None:
        self._config = config
        self.models: frozenset[str] | None = None  # None means "unknown", not "none"

    def is_preconfigured(self, model_id: str) -> bool | None:
        if self.models is None:
            return None
        return model_id.lower() in self.models

    async def refresh(self) -> None:
        if self._config.converter != "oml":
            return
        pkg_root = str(Path(__file__).resolve().parent.parent)
        env = {"PATH": "/usr/local/bin:/usr/bin:/bin", "PYTHONPATH": pkg_root, "HOME": str(self._config.tmp_dir)}
        try:
            proc = await asyncio.create_subprocess_exec(
                sys.executable, "-m", "onnx_forge.convert.worker", "-", "--list-preconfigured",
                stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
                cwd=str(self._config.tmp_dir), env={**__import__("os").environ, **env}, start_new_session=True,
            )  # fmt: skip
            out, _ = await asyncio.wait_for(proc.communicate(), 180)
        except (OSError, TimeoutError):
            with contextlib.suppress(Exception):
                proc.kill()  # type: ignore[possibly-undefined]
            return
        for line in out.decode("utf-8", "replace").splitlines():
            ev = events.parse(line)
            if ev and ev["type"] == "result" and isinstance(ev.get("preconfigured"), list):
                self.models = frozenset(str(m).lower() for m in ev["preconfigured"])
