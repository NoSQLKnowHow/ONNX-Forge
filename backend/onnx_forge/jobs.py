"""Conversion jobs: one worker subprocess per job, one job at a time, cancel by killing the process group."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import re
import shutil
import signal
import sys
import threading
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from . import bundle as bundle_mod
from . import cache as cache_mod
from .config import RETENTION_COUNT, AppConfig
from .convert import events
from .errors import ApiError
from .models import ConversionRequest
from .storage import JsonStore, write_json_atomic

_SECRET_KEY = re.compile(r"(TOKEN|PASSWORD|PASSWD|SECRET|CREDENTIAL|API_?KEY|WALLET|TNS_ADMIN)", re.I)
MAX_LIB_LINES = 500
log = logging.getLogger("onnx_forge")
CANCEL_GRACE_S = 5
# How a step that is still running is closed when its job ends that way.
STEP_END_FOR = {"cancelled": "cancelled", "failed": "error"}


def now_iso() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def timeout_message(limit_s: int) -> str:
    """Say how long the job ran, the usual reason, and which setting to raise."""
    limit = f"{limit_s // 60} minutes" if limit_s % 60 == 0 else f"{limit_s} seconds"
    return (
        f"The conversion ran longer than {limit} and was stopped. A first download of a large model over a slow "
        f"connection can take longer; raise ONNX_FORGE_JOB_TIMEOUT (now {limit_s} seconds) if needed."
    )


def child_env(config: AppConfig, home: Path, base: dict[str, str] | None = None) -> dict[str, str]:
    """Environment for any subprocess that runs OML4Py code: what it may need, never secrets.

    Inherit the environment minus the access token, DB passwords and wallet paths, and point the
    libraries at the app's own folders.
    """
    src = os.environ if base is None else base
    env = {k: v for k, v in src.items() if not _SECRET_KEY.search(k)}
    env.update(
        {
            "PYTHONUNBUFFERED": "1",
            "PYTHONPATH": str(Path(__file__).resolve().parent.parent),
            "HOME": str(home),
            "HF_HOME": str(config.cache_dir / "hf"),
            "TMPDIR": str(config.tmp_dir),
            "ONNX_FORGE_CONVERTER": config.converter,
            "ONNX_FORGE_MOCK_DELAY": str(config.mock_step_delay_s),
            "HF_HUB_DISABLE_TELEMETRY": "1",
            "TOKENIZERS_PARALLELISM": "false",
        }
    )
    return env


def worker_env(
    config: AppConfig,
    hf_token: str,
    req: dict[str, Any],
    job_dir: Path,
    base: dict[str, str] | None = None,
    *,
    proxy_url: str = "",
) -> dict[str, str]:
    """Environment for the converter subprocess: child_env(), plus what a conversion needs.

    The Hugging Face token is passed only when set AND no custom model code will run (spec 5.5).
    A proxy saved in Settings overrides any inherited proxy variables, so the model download takes the
    same route as the eligibility check.
    """
    env = child_env(config, job_dir / "home", base)
    if hf_token and not req.get("trust_remote_code"):
        env["HF_TOKEN"] = hf_token
    if proxy_url:
        for name in ("HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"):
            env[name] = proxy_url
    return env


async def stop_process_group(proc: asyncio.subprocess.Process, grace_s: float) -> None:
    """Stop a subprocess started with start_new_session=True, and everything it started.

    SIGTERM to the whole process group, then SIGKILL if it is still running after grace_s.
    """
    if proc.returncode is not None:
        return
    with contextlib.suppress(ProcessLookupError, PermissionError):
        os.killpg(proc.pid, signal.SIGTERM)
    try:
        await asyncio.wait_for(proc.wait(), grace_s)
    except TimeoutError:
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(proc.pid, signal.SIGKILL)
        await proc.wait()


class JobManager:
    def __init__(self, config: AppConfig) -> None:
        self.config = config
        self._lock = threading.RLock()  # records are also read from the packaging thread
        self._task: asyncio.Task[None] | None = None
        self._proc: asyncio.subprocess.Process | None = None
        self._current: str | None = None
        self._maintenance = False  # the download cache is being cleaned; no conversion may start
        self._cancel = False
        self._seq: dict[str, int] = {}
        self._migrate_legacy_store()

    # ---------- job records: one small JSON file per job, jobs/<id>/job.json ----------
    def _record(self, job_id: str) -> Path:
        return self.job_dir(job_id) / "job.json"

    @staticmethod
    def _load(path: Path) -> dict[str, Any] | None:
        try:
            with path.open("r", encoding="utf-8") as fh:
                job = json.load(fh)
        except (FileNotFoundError, ValueError):
            return None
        return job if isinstance(job, dict) else None

    def _save(self, job: dict[str, Any]) -> None:
        write_json_atomic(self._record(job["id"]), job, pretty=False)

    def _migrate_legacy_store(self) -> None:
        """Up to 0.1.0 every job lived in one jobs.json. Split it into per-job records once and keep the old file."""
        legacy = self.config.jobs_path
        if not legacy.is_file():
            return
        for job in JsonStore(legacy, lambda: {"jobs": []}).read().get("jobs", []):
            if (
                isinstance(job, dict)
                and re.fullmatch(r"[0-9a-f]{32}", str(job.get("id")))
                and not self._record(job["id"]).exists()
            ):
                self._save(job)
        with contextlib.suppress(FileNotFoundError):  # a corrupt file was already moved aside by JsonStore
            legacy.replace(legacy.with_name(legacy.name + ".migrated"))

    # ---------- reads ----------
    def list_jobs(self) -> list[dict[str, Any]]:
        with self._lock:
            jobs = [job for path in self.config.jobs_dir.glob("*/job.json") if (job := self._load(path))]
        return sorted(jobs, key=lambda j: j["created_at"], reverse=True)

    def get(self, job_id: str) -> dict[str, Any]:
        with self._lock:
            job = self._load(self._record(job_id))  # _record() also rejects malformed ids
        if job is None:
            raise ApiError(404, "job_not_found", "No such conversion.")
        return job

    def running_id(self) -> str | None:
        return self._current

    def job_dir(self, job_id: str) -> Path:
        if not re.fullmatch(r"[0-9a-f]{32}", job_id):
            raise ApiError(404, "job_not_found", "No such conversion.")
        return self.config.jobs_dir / job_id

    def read_events(self, job_id: str, after_seq: int = 0) -> list[dict[str, Any]]:
        return [ev for ev in self.tail_events(job_id)[0] if ev.get("seq", 0) > after_seq]

    def tail_events(self, job_id: str, offset: int = 0) -> tuple[list[dict[str, Any]], int]:
        """Events appended after byte `offset`, and the offset to continue from. Reads only the new part of the log;
        a line still being written is left for the next call."""
        try:
            with (self.job_dir(job_id) / "log.jsonl").open("rb") as fh:
                fh.seek(offset)
                chunk = fh.read()
        except FileNotFoundError:
            return [], offset
        end = chunk.rfind(b"\n") + 1
        out: list[dict[str, Any]] = []
        for line in chunk[:end].splitlines():
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            if isinstance(ev, dict):
                out.append(ev)
        return out, offset + end

    # ---------- writes ----------
    def _update(self, job_id: str, mutate) -> dict[str, Any]:
        with self._lock:
            job = self.get(job_id)
            mutate(job)
            self._save(job)
            return job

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
        """Run once at startup, before any conversion can start, so nothing here can be in use.

        A restart kills any running worker: mark such jobs failed so History stays honest, and remove what they
        left behind. Also remove half-written and unreferenced bundles, empty the worker's temp folder and bring
        the download cache under its limit.
        """
        interrupted = {"code": "interrupted", "message": "ONNX Forge restarted while this job was running."}
        stale: list[Path] = []
        for job in self.list_jobs():
            if job["status"] in {"queued", "running"}:
                ended = now_iso()

                def fail(j: dict[str, Any], ended: str = ended) -> None:
                    j.update(status="failed", finished_at=ended, error=interrupted)
                    for step in j["steps"]:
                        if step["status"] == "running":
                            step.update(status="error", ended_at=ended)

                self._update(job["id"], fail)
                stale += [self.job_dir(job["id"]) / sub for sub in ("work", "home", "cwd")]
        referenced = {
            name
            for job in self.list_jobs()
            if not job.get("bundle_deleted") and (name := (job.get("result") or {}).get("bundle_name"))
        }
        stale += [
            p
            for p in self.config.outputs_dir.glob("*")
            if p.is_file() and (p.name.endswith(".zip.part") or (p.suffix == ".zip" and p.name not in referenced))
        ]
        stale += list(self.config.tmp_dir.iterdir()) if self.config.tmp_dir.is_dir() else []

        freed, removed = 0, 0
        for path in stale:  # housekeeping must never stop ONNX Forge from starting
            try:
                if path.exists() or path.is_symlink():
                    freed += cache_mod.remove(path)
                    removed += 1
            except OSError as exc:
                log.warning("Startup cleanup could not remove %s: %s", path, exc)
        try:
            pruned = self.enforce_cache_cap()
            freed += int(pruned["freed_bytes"])
            removed += len(pruned["removed"])
        except OSError as exc:
            log.warning("Could not apply the download cache limit at startup: %s", exc)
        if removed:
            log.info("Startup cleanup removed %d leftover item(s), %.1f MB.", removed, freed / 1024**2)

    # ---------- the download cache ----------
    def cache_limit_bytes(self) -> int:
        from .settings_store import (  # local import avoids a cycle
            DEFAULT_CACHE_LIMIT_GB,
            SettingsError,
            SettingsService,
            validate_cache_limit,
        )

        try:  # a hand-edited settings.json must not stop conversions
            limit = validate_cache_limit(SettingsService(self.config).raw()["cache_limit_gb"])
        except SettingsError:
            limit = DEFAULT_CACHE_LIMIT_GB
        return limit * cache_mod.GB

    def enforce_cache_cap(self) -> dict[str, Any]:
        """Keep the download cache under the limit in Settings. Call only when no conversion runs."""
        last_used: dict[str, str] = {}
        for job in self.list_jobs():
            model_id = (job.get("request") or {}).get("model_id")
            if model_id:
                when = job.get("finished_at") or job.get("created_at") or ""
                folder = cache_mod.model_folder(model_id)
                last_used[folder] = max(last_used.get(folder, ""), when)
        return cache_mod.enforce_cap(self.config.cache_dir / "hf", self.cache_limit_bytes(), last_used)

    def cache_usage(self) -> dict[str, Any]:
        return {**cache_mod.usage(self.config.cache_dir / "hf"), "limit_bytes": self.cache_limit_bytes()}

    async def cache_task(self, action: Literal["clear", "apply"]) -> dict[str, Any]:
        """Clear the cache or apply a new limit. Holds the job slot so no conversion can download meanwhile."""
        if self._current is not None:
            raise ApiError(409, "conversion_running", "A conversion is running. Try again when it has finished.")
        if self._maintenance:
            raise ApiError(409, "cache_busy", "The download cache is already being cleaned. Try again in a moment.")
        self._maintenance = True
        try:
            if action == "clear":
                freed = await asyncio.to_thread(cache_mod.clear, self.config.cache_dir / "hf")
                return {"freed_bytes": freed, **self.cache_usage()}
            pruned = await asyncio.to_thread(self.enforce_cache_cap)
            return {"freed_bytes": pruned["freed_bytes"], **self.cache_usage()}
        finally:
            self._maintenance = False

    def start(self, req: ConversionRequest, eligibility: dict[str, Any]) -> dict[str, Any]:
        if self._current is not None:
            raise ApiError(409, "conversion_running", "A conversion is already running. Wait for it or cancel it.")
        if self._maintenance:
            raise ApiError(409, "cache_busy", "The download cache is being cleaned. Try again in a moment.")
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
        self._save(job)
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
        if self._proc is not None:
            await stop_process_group(self._proc, CANCEL_GRACE_S)

    def delete(self, job_id: str) -> None:
        job = self.get(job_id)
        if job["status"] in {"queued", "running"}:
            raise ApiError(409, "conversion_running", "Cancel the running conversion first.")
        bundle = (job.get("result") or {}).get("bundle_name")
        if bundle:
            with contextlib.suppress(OSError):
                (self.config.outputs_dir / bundle).unlink()
        shutil.rmtree(self.job_dir(job_id), ignore_errors=True)  # the record lives in this folder too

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
                    if status in {"done", "error", "cancelled"}:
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
            await self._tidy_cache(job_id)
            self._finish(job_id, "cancelled", None, None)
            return
        except Exception as exc:  # noqa: BLE001 - any unexpected failure must end the job cleanly
            failure = {"code": "internal_error", "message": f"{type(exc).__name__}: {str(exc)[:300]}"}

        await self._tidy_cache(job_id)
        if failure:
            self._log(job_id, "ERROR", failure["message"])
            self._finish(job_id, "failed", failure, None)
        else:
            self._finish(job_id, "completed", None, result)

    async def _tidy_cache(self, job_id: str) -> None:
        """After the worker has exited and before the job releases its slot: apply the download cache limit.
        A failure here must never change how the job ends."""
        try:
            pruned = await asyncio.to_thread(self.enforce_cache_cap)
        except (Exception, asyncio.CancelledError) as exc:  # noqa: BLE001 - housekeeping only
            log.warning("Could not apply the download cache limit: %s", exc)
            return
        if pruned["removed"]:
            self._log(
                job_id,
                "INFO",
                f"Download cache was over its {self.cache_limit_bytes() / cache_mod.GB:g} GB limit: removed "
                f"{len(pruned['removed'])} least recently used item(s), {pruned['freed_bytes'] / cache_mod.GB:.1f} GB.",
            )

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
        # A step still running when the job ends was stopped there: say how, so no step stays "running" forever.
        close_as = STEP_END_FOR.get(status)
        if close_as:
            for step in self.get(job_id)["steps"]:
                if step["status"] == "running":
                    self._step(job_id, step["key"], close_as)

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
        kept = [j for j in self.list_jobs() if j["status"] == "completed" and not j["bundle_deleted"]]
        for old in kept[RETENTION_COUNT:]:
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
