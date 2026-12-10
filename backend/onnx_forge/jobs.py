"""Conversion jobs: one worker subprocess per job, one job at a time, cancel by killing the process group."""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import re
import shutil
import signal
import sys
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from . import bundle as bundle_mod
from .config import RETENTION_COUNT, AppConfig
from .convert import events
from .errors import ApiError
from .models import ConversionRequest
from .storage import JsonStore

_SECRET_KEY = re.compile(r"(TOKEN|PASSWORD|PASSWD|SECRET|CREDENTIAL|API_?KEY|WALLET|TNS_ADMIN)", re.I)
MAX_LIB_LINES = 500
CANCEL_GRACE_S = 5


def now_iso() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def timeout_message(limit_s: int) -> str:
    """Say how long the job ran, the usual reason, and which setting to raise."""
    limit = f"{limit_s // 60} minutes" if limit_s % 60 == 0 else f"{limit_s} seconds"
    return (
        f"The conversion ran longer than {limit} and was stopped. A first download of a large model over a slow "
        f"connection can take longer; raise ONNX_FORGE_JOB_TIMEOUT (now {limit_s} seconds) if needed."
    )


def worker_env(
    config: AppConfig,
    hf_token: str,
    req: dict[str, Any],
    job_dir: Path,
    base: dict[str, str] | None = None,
    *,
    proxy_url: str = "",
) -> dict[str, str]:
    """Environment for the converter subprocess.

    Inherit what OML4Py may need, but never secrets: the access token, DB passwords or wallet paths.
    The Hugging Face token is passed only when set AND no custom model code will run (spec 5.5).
    A proxy saved in Settings overrides any inherited proxy variables, so the model download takes the
    same route as the eligibility check.
    """
    src = os.environ if base is None else base
    env = {k: v for k, v in src.items() if not _SECRET_KEY.search(k)}
    pkg_root = str(Path(__file__).resolve().parent.parent)
    env.update(
        {
            "PYTHONUNBUFFERED": "1",
            "PYTHONPATH": pkg_root,
            "HOME": str(job_dir / "home"),
            "HF_HOME": str(config.cache_dir / "hf"),
            "TMPDIR": str(config.tmp_dir),
            "ONNX_FORGE_CONVERTER": config.converter,
            "ONNX_FORGE_MOCK_DELAY": str(config.mock_step_delay_s),
            "HF_HUB_DISABLE_TELEMETRY": "1",
            "TOKENIZERS_PARALLELISM": "false",
        }
    )
    if hf_token and not req.get("trust_remote_code"):
        env["HF_TOKEN"] = hf_token
    if proxy_url:
        for name in ("HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"):
            env[name] = proxy_url
    return env


class JobManager:
    def __init__(self, config: AppConfig) -> None:
        self.config = config
        self._store = JsonStore(config.jobs_path, lambda: {"jobs": []})
        self._task: asyncio.Task[None] | None = None
        self._proc: asyncio.subprocess.Process | None = None
        self._current: str | None = None
        self._cancel = False
        self._seq: dict[str, int] = {}

    # ---------- reads ----------
    def list_jobs(self) -> list[dict[str, Any]]:
        jobs = self._store.read().get("jobs", [])
        return sorted(jobs, key=lambda j: j["created_at"], reverse=True)

    def get(self, job_id: str) -> dict[str, Any]:
        for j in self._store.read().get("jobs", []):
            if j["id"] == job_id:
                return j
        raise ApiError(404, "job_not_found", "No such conversion.")

    def running_id(self) -> str | None:
        return self._current

    def job_dir(self, job_id: str) -> Path:
        if not re.fullmatch(r"[0-9a-f]{32}", job_id):
            raise ApiError(404, "job_not_found", "No such conversion.")
        return self.config.jobs_dir / job_id

    def read_events(self, job_id: str, after_seq: int = 0) -> list[dict[str, Any]]:
        path = self.job_dir(job_id) / "log.jsonl"
        out: list[dict[str, Any]] = []
        try:
            with path.open("r", encoding="utf-8") as fh:
                for line in fh:
                    try:
                        ev = json.loads(line)
                    except ValueError:
                        continue
                    if ev.get("seq", 0) > after_seq:
                        out.append(ev)
        except FileNotFoundError:
            pass
        return out

    # ---------- writes ----------
    def _update(self, job_id: str, mutate) -> dict[str, Any]:
        found: dict[str, Any] = {}

        def m(data: dict[str, Any]) -> None:
            for j in data["jobs"]:
                if j["id"] == job_id:
                    mutate(j)
                    found.update(j)

        self._store.update(m)
        return found

    def _emit(self, job_id: str, event: dict[str, Any]) -> None:
        path = self.job_dir(job_id) / "log.jsonl"
        seq = self._next_seq(job_id)
        record = {"seq": seq, "ts": now_iso(), **event}
        with path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(record, separators=(",", ":")) + "\n")

    def _next_seq(self, job_id: str) -> int:
        self._seq[job_id] = self._seq.get(job_id, 0) + 1
        return self._seq[job_id]

    def recover(self) -> None:
        """A restart kills any running worker. Mark such jobs failed so History stays honest."""

        def m(data: dict[str, Any]) -> None:
            for j in data["jobs"]:
                if j["status"] in {"queued", "running"}:
                    j["status"] = "failed"
                    j["finished_at"] = now_iso()
                    j["error"] = {"code": "interrupted", "message": "ONNX Forge restarted while this job was running."}

        self._store.update(m)

    def start(self, req: ConversionRequest, eligibility: dict[str, Any]) -> dict[str, Any]:
        if self._current is not None:
            raise ApiError(409, "conversion_running", "A conversion is already running. Wait for it or cancel it.")
        job_id = uuid.uuid4().hex
        job_dir = self.job_dir(job_id)
        (job_dir / "work").mkdir(parents=True, mode=0o700)
        (job_dir / "home").mkdir(mode=0o700)
        (job_dir / "cwd").mkdir(mode=0o700)
        req_dict = req.model_dump()
        # The worker also gets the exact revision the eligibility check reviewed, so its tokenizer check uses that same code.
        (job_dir / "request.json").write_text(json.dumps({**req_dict, "revision": eligibility["revision"]}), encoding="utf-8")
        job = {
            "id": job_id,
            "created_at": now_iso(),
            "started_at": None,
            "finished_at": None,
            "status": "queued",
            "request": req_dict,
            "eligibility": eligibility,
            "mock": self.config.converter == "mock",
            "steps": [
                {"key": k, "label": label, "status": "pending", "started_at": None, "ended_at": None} for k, label in events.STEPS
            ],
            "error": None,
            "result": None,
            "bundle_deleted": False,
            "db_import": None,
        }
        self._store.update(lambda d: d["jobs"].append(job))
        self._current = job_id
        self._cancel = False
        self._task = asyncio.get_running_loop().create_task(self._run(job_id))
        return job

    async def cancel(self, job_id: str) -> None:
        if self._current != job_id:
            raise ApiError(409, "not_running", "That conversion is not running.")
        self._cancel = True
        await self._kill()

    async def _kill(self) -> None:
        proc = self._proc
        if proc is None or proc.returncode is not None:
            return
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(proc.pid, signal.SIGTERM)
        try:
            await asyncio.wait_for(proc.wait(), CANCEL_GRACE_S)
        except TimeoutError:
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.killpg(proc.pid, signal.SIGKILL)
            await proc.wait()

    def delete(self, job_id: str) -> None:
        job = self.get(job_id)
        if job["status"] in {"queued", "running"}:
            raise ApiError(409, "conversion_running", "Cancel the running conversion first.")
        bundle = (job.get("result") or {}).get("bundle_name")
        if bundle:
            with contextlib.suppress(OSError):
                (self.config.outputs_dir / bundle).unlink()
        shutil.rmtree(self.job_dir(job_id), ignore_errors=True)
        self._store.update(lambda d: d.update(jobs=[j for j in d["jobs"] if j["id"] != job_id]))

    def record_db_import(self, job_id: str, info: dict[str, Any]) -> None:
        self._update(job_id, lambda j: j.update(db_import=info))

    def bundle_path(self, job_id: str) -> Path:
        job = self.get(job_id)
        name = (job.get("result") or {}).get("bundle_name")
        if job["status"] != "completed" or not name or job["bundle_deleted"]:
            raise ApiError(404, "no_bundle", "This conversion has no bundle on disk.")
        path = self.config.outputs_dir / name
        if not path.is_file() or path.resolve().parent != self.config.outputs_dir.resolve():
            raise ApiError(404, "no_bundle", "This conversion has no bundle on disk.")
        return path

    # ---------- the run ----------
    def _step(self, job_id: str, key: str, status: str, note: str = "") -> None:
        ts = now_iso()

        def m(j: dict[str, Any]) -> None:
            for s in j["steps"]:
                if s["key"] == key:
                    s["status"] = status
                    if status == "running":
                        s["started_at"] = ts
                    if status in {"done", "error"}:
                        s["ended_at"] = ts

        self._update(job_id, m)
        self._emit(job_id, {"type": "step", "key": key, "status": status, "note": note})

    def _log(self, job_id: str, level: str, msg: str) -> None:
        self._emit(job_id, {"type": "log", "level": level, "msg": events.clean_line(msg)})

    async def _run(self, job_id: str) -> None:
        job = self.get(job_id)
        req = job["request"]
        job_dir = self.job_dir(job_id)
        failure: dict[str, str] | None = None
        result: dict[str, Any] | None = None
        try:
            self._update(job_id, lambda j: j.update(status="running", started_at=now_iso()))
            self._step(job_id, "eligibility", "running")
            self._log(
                job_id, "OK", f"{req['model_id']} passed the eligibility check at revision {job['eligibility']['revision'][:10]}."
            )
            self._step(job_id, "eligibility", "done")
            if job["mock"]:
                self._log(job_id, "WARN", "MOCK converter: output is a placeholder, not a real model.")
            if req["trust_remote_code"]:
                self._log(
                    job_id, "WARN", "Custom model code was allowed for this job. Approval prompts are answered automatically."
                )

            if self._cancel:  # cancelled before the worker started: never start it
                raise asyncio.CancelledError
            outcome = await self._run_worker(job_id, req, job_dir)
            if self._cancel:
                raise asyncio.CancelledError
            if outcome.get("error"):
                failure = outcome["error"]
            else:
                result = outcome["result"]
                self._step(job_id, "package", "running")
                built = await asyncio.to_thread(self._package, job_id, result)
                if self._cancel:  # cancelled while packaging: the bundle must not survive
                    (self.config.outputs_dir / built["bundle_name"]).unlink(missing_ok=True)
                    raise asyncio.CancelledError
                result = {**result, **built}
                self._step(job_id, "package", "done")
                self._log(job_id, "OK", f"Bundle ready: {built['bundle_name']}")
        except asyncio.CancelledError:
            self._finish(job_id, "cancelled", None, None)
            return
        except Exception as exc:  # noqa: BLE001 - any unexpected failure must end the job cleanly
            failure = {"code": "internal_error", "message": f"{type(exc).__name__}: {str(exc)[:300]}"}

        if failure:
            for s in self.get(job_id)["steps"]:
                if s["status"] == "running":
                    self._step(job_id, s["key"], "error")
            self._log(job_id, "ERROR", failure["message"])
            self._finish(job_id, "failed", failure, None)
        else:
            self._finish(job_id, "completed", None, result)

    async def _run_worker(self, job_id: str, req: dict[str, Any], job_dir: Path) -> dict[str, Any]:
        from .settings_store import SettingsService  # local import avoids a cycle

        settings = SettingsService(self.config).raw()
        env = worker_env(self.config, settings.get("hf_token", ""), req, job_dir, proxy_url=settings.get("proxy_url", ""))
        stdin = asyncio.subprocess.PIPE if req["trust_remote_code"] else asyncio.subprocess.DEVNULL
        try:
            self._proc = await asyncio.create_subprocess_exec(
                sys.executable, "-m", "onnx_forge.convert.worker", str(job_dir),
                stdin=stdin, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                cwd=str(job_dir / "cwd"), env=env, start_new_session=True, limit=1 << 20,
            )  # fmt: skip
        except OSError as exc:
            return {"error": {"code": "worker_failed", "message": f"Could not start the converter: {exc}"}}
        proc = self._proc
        if self._cancel:  # cancelled while the worker was starting: _kill() had no process to stop then
            await self._kill()
        if req["trust_remote_code"] and proc.stdin:
            proc.stdin.write(b"y\n" * 10)  # answers OML4Py/transformers custom-code prompts. UNVERIFIED mechanism.
            with contextlib.suppress(Exception):
                await proc.stdin.drain()

        outcome: dict[str, Any] = {}
        lib = events.LibraryLog(MAX_LIB_LINES)

        async def read_events() -> None:
            if proc.stdout is None:
                return
            async for raw in proc.stdout:
                ev = events.parse(raw.decode("utf-8", "replace"))
                if ev is None:
                    continue
                if ev["type"] == "step" and ev.get("key") in events.STEP_KEYS:
                    status = {"start": "running", "done": "done", "error": "error"}.get(ev.get("status"), "running")
                    self._step(job_id, ev["key"], status, str(ev.get("note", "")))
                elif ev["type"] == "log":
                    self._log(job_id, str(ev.get("level", "INFO")), str(ev.get("msg", "")))
                elif ev["type"] == "result":
                    outcome["result"] = {k: v for k, v in ev.items() if k != "type"}
                elif ev["type"] == "error":
                    outcome["error"] = {
                        "code": str(ev.get("code", "conversion_failed")),
                        "message": events.clean_line(str(ev.get("message", ""))),
                    }

        async def read_lib() -> None:
            if proc.stderr is None:
                return
            async for raw in proc.stderr:
                text = events.clean_line(raw.decode("utf-8", "replace")).strip()
                if text:
                    for level, message in lib.feed(text):
                        self._log(job_id, level, message)

        readers = asyncio.gather(read_events(), read_lib())
        try:
            await asyncio.wait_for(proc.wait(), self.config.job_timeout_s)
        except TimeoutError:
            await self._kill()
            outcome = {
                "error": {
                    "code": "timeout",
                    "message": timeout_message(self.config.job_timeout_s),
                }
            }
        except asyncio.CancelledError:
            await self._kill()
            raise
        with contextlib.suppress(Exception):
            await asyncio.wait_for(readers, 10)
        if self._cancel:
            return outcome
        if "error" in outcome:
            outcome["error"] = lib.explain(outcome["error"])
        if "error" not in outcome and "result" not in outcome:
            code = proc.returncode
            outcome = {"error": {"code": "worker_failed", "message": f"The converter stopped unexpectedly (exit code {code})."}}
        return outcome

    def _package(self, job_id: str, result: dict[str, Any]) -> dict[str, Any]:
        job = self.get(job_id)
        req = job["request"]
        artifact = self.job_dir(job_id) / "work" / result["artifact"]
        stamp = datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
        out_zip = self.config.outputs_dir / f"{req['target_name']}_{stamp}.zip"
        return bundle_mod.build_bundle(job, artifact, result, out_zip)

    def _finish(self, job_id: str, status: str, error: dict[str, str] | None, result: dict[str, Any] | None) -> None:
        def m(j: dict[str, Any]) -> None:
            j.update(status=status, finished_at=now_iso(), error=error, result=result)

        self._update(job_id, m)
        self._emit(job_id, {"type": "done", "status": status, "error": error})
        # The artifact now lives inside the bundle; drop the working copy and the scratch dirs.
        for sub in ("work", "home", "cwd"):
            shutil.rmtree(self.job_dir(job_id) / sub, ignore_errors=True)
        self._current = None
        self._proc = None
        if status == "completed":
            self._apply_retention()

    def _apply_retention(self) -> None:
        keep = {j["id"] for j in self.list_jobs() if j["status"] == "completed" and not j["bundle_deleted"]}
        ordered = [j for j in self.list_jobs() if j["id"] in keep]
        for old in ordered[RETENTION_COUNT:]:
            name = (old.get("result") or {}).get("bundle_name")
            if name:
                with contextlib.suppress(OSError):
                    (self.config.outputs_dir / name).unlink()
            self._update(old["id"], lambda j: j.update(bundle_deleted=True))

    async def shutdown(self) -> None:
        self._cancel = True
        await self._kill()
        if self._task:
            self._task.cancel()
            with contextlib.suppress(BaseException):
                await self._task
