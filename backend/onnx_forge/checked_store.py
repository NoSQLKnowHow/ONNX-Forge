"""The models a user has checked, remembered on the server so the Models screen keeps its list.

Only for display: starting a conversion always checks the model again, so a stored result is never trusted.
"""

from __future__ import annotations

from typing import Any

from .config import AppConfig
from .jobs import now_iso
from .storage import JsonStore

CHECKED_LIMIT = 50  # the newest checks kept; older ones drop off the end


class CheckedModels:
    def __init__(self, config: AppConfig) -> None:
        self._store = JsonStore(config.data_dir / "checked-models.json", lambda: {"models": []})

    @staticmethod
    def _valid(data: Any) -> list[dict[str, Any]]:
        models = data.get("models") if isinstance(data, dict) else None
        return [m for m in models or [] if isinstance(m, dict) and isinstance(m.get("model_id"), str)]

    def list(self) -> list[dict[str, Any]]:
        """Newest first."""
        return self._valid(self._store.read())

    def remember(self, report: dict[str, Any]) -> None:
        entry = {**report, "checked_at": now_iso()}

        def put(data: Any) -> dict[str, Any]:
            rest = [m for m in self._valid(data) if m["model_id"] != report["model_id"]]
            return {"models": [entry, *rest][:CHECKED_LIMIT]}

        self._store.update(put)

    def forget(self, model_id: str) -> bool:
        """Remove one model. Returns whether it was in the list."""
        found = False

        def drop(data: Any) -> dict[str, Any]:
            nonlocal found
            models = self._valid(data)
            kept = [m for m in models if m["model_id"] != model_id]
            found = len(kept) != len(models)
            return {"models": kept}

        self._store.update(drop)
        return found

    def forget_not_eligible(self) -> int:
        """Remove every model whose check said Not eligible. Returns how many were removed."""
        removed = 0

        def drop(data: Any) -> dict[str, Any]:
            nonlocal removed
            models = self._valid(data)
            kept = [m for m in models if m.get("verdict") != "not_eligible"]
            removed = len(models) - len(kept)
            return {"models": kept}

        self._store.update(drop)
        return removed
