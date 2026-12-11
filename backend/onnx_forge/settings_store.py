"""User settings persisted to /data/settings.json (mode 0600). Secrets are masked in API output."""

from __future__ import annotations

from typing import Any
from urllib.parse import urlsplit

from .config import AppConfig
from .storage import JsonStore

THEMES = ("system", "light", "dark")  # "system" follows the browser's light or dark preference
DEFAULT_CACHE_LIMIT_GB = 10
MAX_CACHE_LIMIT_GB = 100_000


def default_settings() -> dict[str, Any]:
    return {
        "theme": "system",
        "hf_token": "",  # nosec B105 - empty means "no token set"
        "proxy_url": "",
        "cache_limit_gb": DEFAULT_CACHE_LIMIT_GB,  # 0 means no limit
        "db_import": {"dsn": "", "user": "", "wallet_dir": ""},
    }


class SettingsError(ValueError):
    pass


def validate_proxy_url(value: str) -> str:
    value = value.strip()
    if not value:
        return ""
    parts = urlsplit(value)
    if parts.scheme not in {"http", "https"} or not parts.hostname:
        raise SettingsError("proxy_url must be an http:// or https:// URL")
    if len(value) > 300:
        raise SettingsError("proxy_url is too long")
    return value


def validate_cache_limit(value: Any) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= MAX_CACHE_LIMIT_GB:
        raise SettingsError(f"cache_limit_gb must be a whole number from 0 to {MAX_CACHE_LIMIT_GB}")
    return value


class SettingsService:
    def __init__(self, config: AppConfig) -> None:
        self._store = JsonStore(config.settings_path, default_settings, private=True)

    def raw(self) -> dict[str, Any]:
        merged = default_settings()
        stored = self._store.read()
        for key, value in stored.items():
            if key == "db_import" and isinstance(value, dict):
                merged["db_import"].update(value)
            elif key in merged:
                merged[key] = value
        return merged

    def public(self) -> dict[str, Any]:
        s = self.raw()
        token = s["hf_token"]
        return {
            "theme": s["theme"],
            "proxy_url": s["proxy_url"],
            "cache_limit_gb": s["cache_limit_gb"],
            "hf_token_set": bool(token),
            "hf_token_hint": f"…{token[-4:]}" if len(token) >= 8 else ("set" if token else ""),
            "db_import": {k: s["db_import"].get(k, "") for k in ("dsn", "user", "wallet_dir")},  # drops the old "enabled"
        }

    def update(self, patch: dict[str, Any]) -> dict[str, Any]:
        def mutate(data: dict[str, Any]) -> dict[str, Any]:
            cur = default_settings()
            cur.update({k: v for k, v in data.items() if k in cur and k != "db_import"})
            if isinstance(data.get("db_import"), dict):
                cur["db_import"].update(data["db_import"])
            if "theme" in patch:
                if patch["theme"] not in THEMES:
                    raise SettingsError("theme must be 'system', 'light' or 'dark'")
                cur["theme"] = patch["theme"]
            if "proxy_url" in patch:
                cur["proxy_url"] = validate_proxy_url(str(patch["proxy_url"]))
            if "hf_token" in patch:
                token = str(patch["hf_token"]).strip()
                if len(token) > 200 or any(c.isspace() for c in token):
                    raise SettingsError("hf_token is not valid")
                cur["hf_token"] = token  # empty string clears it
            if "cache_limit_gb" in patch:
                cur["cache_limit_gb"] = validate_cache_limit(patch["cache_limit_gb"])
            if "db_import" in patch:
                cur["db_import"] = _merge_db_import(cur["db_import"], patch["db_import"])
            return cur

        self._store.update(mutate)
        return self.public()


def _merge_db_import(current: dict[str, Any], patch: Any) -> dict[str, Any]:
    if not isinstance(patch, dict):
        raise SettingsError("db_import must be an object")
    out = dict(current)
    names = {"dsn": "The database name or connect string", "user": "The database user", "wallet_dir": "The wallet folder"}
    for key, limit in (("dsn", 128), ("user", 128), ("wallet_dir", 300)):
        if key in patch:
            val = str(patch[key]).strip()
            if len(val) > limit or any(ord(c) < 32 for c in val):
                raise SettingsError(f"{names[key]} is longer than {limit} characters or contains a line break.")
            out[key] = val
    return out
