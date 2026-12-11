"""Runtime configuration, read once from environment variables."""

from __future__ import annotations

import os
import secrets
from dataclasses import dataclass
from pathlib import Path

MIN_TOKEN_LENGTH = 24
DEFAULT_PORT = 7860
DEFAULT_JOB_TIMEOUT_S = 1800  # 30 minutes: ample for embedding models, short enough to notice a hung job
MIN_JOB_TIMEOUT_S = 60
RETENTION_COUNT = 5  # bundles kept on disk (owner decision D18: fixed, no UI)


class ConfigError(ValueError):
    """Raised when the environment holds an invalid setting."""


@dataclass(frozen=True)
class AppConfig:
    data_dir: Path
    host: str
    port: int
    token: str
    token_from_env: bool
    allowed_hosts: frozenset[str]
    converter: str  # "oml" (real OML4Py) or "mock" (UI/API testing only)
    static_dir: Path | None
    log_level: str
    job_timeout_s: int
    mock_step_delay_s: float

    @classmethod
    def from_env(cls, env: dict[str, str] | None = None) -> AppConfig:
        e = os.environ if env is None else env
        token = e.get("ONNX_FORGE_TOKEN", "").strip()
        from_env = bool(token)
        if from_env and len(token) < MIN_TOKEN_LENGTH:
            raise ConfigError(f"ONNX_FORGE_TOKEN must be at least {MIN_TOKEN_LENGTH} characters")
        if not token:
            token = secrets.token_urlsafe(32)

        converter = e.get("ONNX_FORGE_CONVERTER", "oml").strip().lower()
        if converter not in {"oml", "mock"}:
            raise ConfigError("ONNX_FORGE_CONVERTER must be 'oml' or 'mock'")

        try:
            port = int(e.get("ONNX_FORGE_PORT", DEFAULT_PORT))
            job_timeout = int(e.get("ONNX_FORGE_JOB_TIMEOUT", DEFAULT_JOB_TIMEOUT_S))
            delay = float(e.get("ONNX_FORGE_MOCK_DELAY", 0.4))
        except ValueError as exc:
            raise ConfigError(f"invalid numeric setting: {exc}") from exc
        if not 1 <= port <= 65535:
            raise ConfigError("ONNX_FORGE_PORT out of range")
        if job_timeout < MIN_JOB_TIMEOUT_S:
            raise ConfigError(f"ONNX_FORGE_JOB_TIMEOUT must be at least {MIN_JOB_TIMEOUT_S} seconds (got {job_timeout})")

        extra_hosts = {h.strip().lower() for h in e.get("ONNX_FORGE_ALLOWED_HOSTS", "").split(",") if h.strip()}
        static = e.get("ONNX_FORGE_STATIC_DIR", "").strip()
        return cls(
            # Absolute, because the converter runs in each job's own folder: a relative path would point elsewhere there.
            data_dir=Path(e.get("ONNX_FORGE_DATA_DIR", "/data")).absolute(),
            host=e.get("ONNX_FORGE_HOST", "127.0.0.1"),  # the image sets 0.0.0.0; the host publishes on loopback only
            port=port,
            token=token,
            token_from_env=from_env,
            allowed_hosts=frozenset({"localhost", "127.0.0.1", "::1"} | extra_hosts),
            converter=converter,
            static_dir=Path(static).absolute() if static else None,
            log_level=e.get("ONNX_FORGE_LOG_LEVEL", "INFO").upper(),
            job_timeout_s=job_timeout,
            mock_step_delay_s=delay,
        )

    # Derived paths. Everything the app writes lives under data_dir.
    @property
    def settings_path(self) -> Path:
        return self.data_dir / "settings.json"

    @property
    def jobs_path(self) -> Path:  # legacy single-file store; migrated to jobs/<id>/job.json on start
        return self.data_dir / "jobs.json"

    @property
    def jobs_dir(self) -> Path:
        return self.data_dir / "jobs"

    @property
    def outputs_dir(self) -> Path:
        return self.data_dir / "outputs"

    @property
    def cache_dir(self) -> Path:
        return self.data_dir / "cache"

    @property
    def tmp_dir(self) -> Path:
        return self.data_dir / "tmp"

    def ensure_dirs(self) -> None:
        for d in (self.data_dir, self.jobs_dir, self.outputs_dir, self.cache_dir, self.tmp_dir):
            d.mkdir(parents=True, exist_ok=True, mode=0o700)
