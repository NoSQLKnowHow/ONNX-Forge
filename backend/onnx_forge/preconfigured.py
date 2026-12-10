"""The list of models OML4Py ships as known-good, read from OML4Py at runtime (never hardcoded)."""

from __future__ import annotations

import asyncio
import sys

from .config import AppConfig
from .convert import events
from .jobs import CANCEL_GRACE_S, child_env, stop_process_group

LIST_TIMEOUT_S = 180  # seconds; unchanged from before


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
        try:
            proc = await asyncio.create_subprocess_exec(
                sys.executable, "-m", "onnx_forge.convert.worker", "-", "--list-preconfigured",
                stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
                cwd=str(self._config.tmp_dir), env=child_env(self._config, self._config.tmp_dir), start_new_session=True,
            )  # fmt: skip
        except OSError:
            return
        try:
            out, _ = await asyncio.wait_for(proc.communicate(), LIST_TIMEOUT_S)
        except TimeoutError:
            await stop_process_group(proc, CANCEL_GRACE_S)
            return
        for line in out.decode("utf-8", "replace").splitlines():
            ev = events.parse(line)
            if ev and ev["type"] == "result" and isinstance(ev.get("preconfigured"), list):
                self.models = frozenset(str(m).lower() for m in ev["preconfigured"])
