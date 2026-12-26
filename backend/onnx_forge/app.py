"""FastAPI application: JSON API plus the built React UI, all on one port."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import secrets
import time
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from importlib import resources
from typing import Any, Literal

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.responses import FileResponse, StreamingResponse
from starlette.middleware.gzip import GZipMiddleware
from starlette.responses import Response
from starlette.staticfiles import StaticFiles

from . import SOURCE_URL, __version__
from .checked_store import CheckedModels
from .config import RETENTION_COUNT, AppConfig
from .db_errors import explain as explain_db_error
from .db_errors import field_to_check
from .eligibility import HFLike, ModelTypes, TokenizerRules, evaluate
from .errors import ApiError, install_error_handlers
from .hf import HFClient, HFError
from .importer import DbImportError, import_to_database
from .jobs import JobManager, now_iso
from .models import ConversionRequest, EligibilityRequest, HFTestRequest, ImportRequest, SettingsPatch
from .names import safe_download_name, valid_model_id
from .preconfigured import PreconfiguredCache
from .security import SecurityMiddleware, make_auth_dependency
from .settings_store import SettingsError, SettingsService
from .wallet import WalletError, decode_wallet

log = logging.getLogger("onnx_forge")
TICKET_TTL_S = 60

# Returns a client to use as `async with make_hf(settings) as client:`, which closes it afterwards.
HFFactory = Callable[[dict[str, Any]], AbstractAsyncContextManager[HFLike]]


def _brief(job: dict[str, Any]) -> dict[str, Any]:
    """A job for the list, without its load guide and scripts: most of its size, and only its own page shows them."""
    result = job.get("result")
    if not result:
        return job
    return {**job, "result": {k: v for k, v in result.items() if k not in ("guide", "scripts")}}


class _Assets(StaticFiles):
    """The UI's scripts, styles and fonts. Their names change with their contents, so a browser may keep them for good."""

    def file_response(self, *args: Any, **kwargs: Any) -> Response:
        response = super().file_response(*args, **kwargs)
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


def _default_hf_factory(settings: dict[str, Any]) -> HFClient:
    return HFClient(token=settings.get("hf_token", ""), proxy=settings.get("proxy_url", ""))


def create_app(config: AppConfig, hf_factory: HFFactory | None = None) -> FastAPI:
    config.ensure_dirs()
    rules = TokenizerRules.load()
    model_types = ModelTypes.load()  # fail at startup, not at the first check, if the file is broken
    settings = SettingsService(config)
    jobs = JobManager(config)
    preconfigured = PreconfiguredCache(config)
    checked = CheckedModels(config)
    make_hf = hf_factory or _default_hf_factory
    tickets: dict[str, tuple[str, float]] = {}
    import_lock = asyncio.Lock()

    @asynccontextmanager
    async def hf_session(s: dict[str, Any]) -> AsyncIterator[HFLike]:
        """A Hugging Face client that is always closed, with its errors turned into API errors."""
        try:
            async with make_hf(s) as client:
                yield client
        except HFError as exc:
            raise ApiError(exc.status, exc.code, exc.message) from exc

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        jobs.recover()
        task = asyncio.get_running_loop().create_task(preconfigured.refresh())
        try:
            yield
        finally:
            task.cancel()
            await jobs.shutdown()

    app = FastAPI(
        title="ONNX Forge", version=__version__, lifespan=lifespan,
        docs_url=None, redoc_url=None, openapi_url=None,
    )  # fmt: skip
    install_error_handlers(app)
    app.add_middleware(SecurityMiddleware, allowed_hosts=config.allowed_hosts)

    public = APIRouter(prefix="/api")
    api = APIRouter(prefix="/api", dependencies=[Depends(make_auth_dependency(config.token))])

    async def _evaluate(model_id: str) -> dict[str, Any]:
        async with hf_session(settings.raw()) as client:
            report = await evaluate(model_id, client, rules, model_types)
        report["preconfigured"] = preconfigured.is_preconfigured(model_id)
        checked.remember(report)
        return report

    # ---------- public ----------
    @public.get("/health")
    async def health() -> dict[str, Any]:
        return {"status": "ok", "version": __version__}

    @public.get("/download/{ticket}")
    async def download(ticket: str) -> FileResponse:
        entry = tickets.pop(ticket, None)  # single use
        if entry is None or entry[1] < time.monotonic():
            raise ApiError(404, "ticket_invalid", "That download link has expired. Start the download again.")
        path = jobs.bundle_path(entry[0])
        return FileResponse(path, media_type="application/zip", filename=safe_download_name(path.name))

    # ---------- protected ----------
    @api.get("/session")
    async def session() -> dict[str, Any]:
        return {
            "ok": True,
            "version": __version__,
            "converter": config.converter,
            "mock": config.converter == "mock",
            "preconfigured_known": preconfigured.models is not None,
            "source_url": SOURCE_URL,
            "running_job": jobs.running_id(),
            "retention_count": RETENTION_COUNT,
        }

    @api.get("/settings")
    async def get_settings() -> dict[str, Any]:
        return settings.public()

    @api.patch("/settings")
    async def patch_settings(body: SettingsPatch) -> dict[str, Any]:
        try:
            saved = settings.update(body.model_dump(exclude_unset=True, exclude_none=False))
        except SettingsError as exc:
            raise ApiError(422, "invalid_settings", str(exc)) from exc
        if body.cache_limit_gb is not None and jobs.running_id() is None:
            with contextlib.suppress(ApiError):  # a conversion just started: it applies the limit when it ends
                await jobs.cache_task("apply")
        return saved

    @api.get("/cache")
    async def cache_usage() -> dict[str, Any]:
        return await asyncio.to_thread(jobs.cache_usage)

    @api.delete("/cache")
    async def clear_cache() -> dict[str, Any]:
        return await jobs.cache_task("clear")

    @api.post("/settings/test-hf")
    async def test_hf(body: HFTestRequest | None = None) -> dict[str, Any]:
        """Check a token typed in Settings (not saved), else the saved one. With no token, check reachability only."""
        s = settings.raw()
        typed = body.hf_token if body else None
        token = typed or s["hf_token"]
        async with hf_session({**s, "hf_token": token}) as client:
            if not token:
                # A public, tiny model proves reachability; there is no token to validate.
                await client.model_info("BAAI/bge-small-en-v1.5")
                return {
                    "ok": True,
                    "account": None,
                    "message": "Hugging Face is reachable. No token is saved, which is fine for public models.",
                }
            who = await client.whoami()
        which = "token you entered" if typed else "saved token"
        account = f" for account {who['name']}" if who["name"] else ""
        role = {"read": "read-only", "write": "write", "fineGrained": "fine-grained"}.get(who["role"] or "", "")
        message = f"Hugging Face accepted the {which}{account}" + (f" ({role} access)." if role else ".")
        if who["role"] == "write":
            message += " A read-only token is enough for ONNX Forge."
        if typed:
            message += " It is not saved until you press Save."
        return {"ok": True, "account": who["name"], "message": message}

    @api.get("/featured")
    async def featured() -> dict[str, Any]:
        data = json.loads(resources.files("onnx_forge").joinpath("data/featured_models.json").read_text("utf-8"))
        return {"models": data["models"]}

    @api.post("/eligibility")
    async def eligibility(body: EligibilityRequest) -> dict[str, Any]:
        return await _evaluate(body.model_id)

    @api.get("/checked")
    async def list_checked() -> dict[str, Any]:
        """Models checked before, newest first, so the Models screen can list them again."""
        return {"models": checked.list()}

    @api.delete("/checked")
    async def forget_not_eligible(verdict: Literal["not_eligible"]) -> dict[str, Any]:
        """Remove every Not eligible model from the list. The verdict is required, so nothing clears it all by mistake."""
        return {"removed": checked.forget_not_eligible()}

    @api.delete("/checked/{model_id:path}", status_code=204, response_model=None)
    async def forget_checked(model_id: str) -> None:
        if not valid_model_id(model_id):
            raise ApiError(422, "invalid_model_id", "That is not a valid Hugging Face model id.")
        checked.forget(model_id)  # removing one that isn't listed is not an error

    @api.post("/conversions", status_code=202)
    async def start_conversion(body: ConversionRequest) -> dict[str, Any]:
        if jobs.running_id() is not None:
            raise ApiError(409, "conversion_running", "A conversion is already running. Wait for it or cancel it.")
        report = await _evaluate(body.model_id)  # never trust the browser's earlier verdict
        if report["verdict"] == "not_eligible":
            raise ApiError(
                422, "not_eligible", "This model is not eligible for conversion.",
                {"checks": [c for c in report["checks"] if c["status"] == "block"]},
            )  # fmt: skip
        if report["requires_opt_in"] and not body.trust_remote_code:
            raise ApiError(
                422, "custom_code_opt_in_required",
                "This model needs custom code. Tick the opt-in to allow it for this conversion.",
            )  # fmt: skip
        if not report["requires_opt_in"] and body.trust_remote_code:
            body = body.model_copy(update={"trust_remote_code": False})  # never grant what is not needed
        return jobs.start(body, report)

    @api.get("/conversions")
    async def list_conversions() -> dict[str, Any]:
        return {"jobs": [_brief(job) for job in jobs.list_jobs()], "running_job": jobs.running_id()}

    @api.get("/conversions/{job_id}")
    async def get_conversion(job_id: str) -> dict[str, Any]:
        jobs.job_dir(job_id)  # validates the id shape
        return jobs.get(job_id)

    @api.post("/conversions/{job_id}/cancel")
    async def cancel(job_id: str) -> dict[str, Any]:
        jobs.job_dir(job_id)
        await jobs.cancel(job_id)
        return {"ok": True}

    @api.delete("/conversions/{job_id}", status_code=204, response_model=None)
    async def delete_conversion(job_id: str) -> None:
        jobs.job_dir(job_id)
        jobs.delete(job_id)

    @api.get("/conversions/{job_id}/events")
    async def events_stream(job_id: str, request: Request, after: int = 0) -> StreamingResponse:
        jobs.job_dir(job_id)
        jobs.get(job_id)

        async def gen() -> AsyncIterator[str]:
            seq, offset = max(after, 0), 0
            last_beat = time.monotonic()
            while True:
                fresh, offset = jobs.tail_events(job_id, offset)  # only the bytes appended since the last poll
                for ev in fresh:
                    if ev.get("seq", 0) <= seq:
                        continue  # already delivered before a reconnect
                    seq = ev["seq"]
                    yield f"id: {seq}\ndata: {json.dumps(ev)}\n\n"
                    if ev["type"] == "done":
                        return
                if await request.is_disconnected():
                    return
                if not fresh and jobs.get(job_id)["status"] not in {"queued", "running"}:
                    return
                if time.monotonic() - last_beat > 15:
                    last_beat = time.monotonic()
                    yield ": keep-alive\n\n"
                await asyncio.sleep(0.3)

        return StreamingResponse(
            gen(), media_type="text/event-stream",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )  # fmt: skip

    @api.post("/conversions/{job_id}/download-ticket")
    async def download_ticket(job_id: str) -> dict[str, Any]:
        jobs.job_dir(job_id)
        jobs.bundle_path(job_id)  # 404 if there is nothing to download
        now = time.monotonic()
        for key in [k for k, (_, exp) in tickets.items() if exp < now]:
            del tickets[key]
        ticket = secrets.token_urlsafe(24)
        tickets[ticket] = (job_id, now + TICKET_TTL_S)
        return {"ticket": ticket, "expires_in": TICKET_TTL_S}

    @api.post("/conversions/{job_id}/import")
    async def import_db(job_id: str, body: ImportRequest) -> dict[str, Any]:
        jobs.job_dir(job_id)
        cfg = settings.raw()["db_import"]
        job = jobs.get(job_id)
        if job["mock"]:
            raise ApiError(409, "mock_job", "This bundle came from the mock converter and cannot be imported.")
        bundle = jobs.bundle_path(job_id)
        if import_lock.locked():
            raise ApiError(409, "import_running", "A database import is already running.")
        async with import_lock:
            result = job["result"]
            try:
                done = await asyncio.to_thread(
                    import_to_database,
                    cfg=cfg, password=body.password, wallet_password=body.wallet_password,
                    wallet_zip=decode_wallet(body.wallet_zip) if body.wallet_zip else None,
                    bundle_zip=bundle, artifact_name=result["artifact_name"], target_name=job["request"]["target_name"],
                    expected_dims=result.get("dimensions") if result.get("dimensions_source") == "smoke_test" else None,
                    smoke_text=job["request"]["smoke_text"], tmp_dir=config.tmp_dir,
                )  # fmt: skip
            except (DbImportError, WalletError) as exc:
                message = str(exc)
                jobs.record_db_import(job_id, {"status": "failed", "at": now_iso(), "message": message})
                details = {"field": "wallet"} if isinstance(exc, WalletError) else {}
                raise ApiError(400, "db_import_failed", message, details) from exc
            except Exception as exc:  # noqa: BLE001 - driver errors vary; explain them, keep the raw text as details
                message, technical = explain_db_error(exc, user=cfg.get("user", ""), dsn=cfg.get("dsn", ""))
                jobs.record_db_import(job_id, {"status": "failed", "at": now_iso(), "message": message})
                raise ApiError(502, "database_error", message, {"technical": technical, "field": field_to_check(exc)}) from exc
        jobs.record_db_import(job_id, {"status": "completed", "at": now_iso(), **done})
        return {"ok": True, **done}

    app.include_router(public)
    app.include_router(api)

    # ---------- the React UI ----------
    static = config.static_dir
    if static and (static / "index.html").is_file():
        if (static / "assets").is_dir():
            # Compressed, because the usual way in is an SSH tunnel. Only these public files, never the API's answers.
            app.mount("/assets", GZipMiddleware(_Assets(directory=static / "assets")), name="assets")
        index = static / "index.html"
        favicon = static / "favicon.svg"

        @app.get("/favicon.svg", include_in_schema=False)
        async def _favicon() -> FileResponse:
            if not favicon.is_file():
                raise ApiError(404, "not_found", "Not found.")
            return FileResponse(favicon, media_type="image/svg+xml")

        @app.get("/{full_path:path}", include_in_schema=False)
        async def _spa(full_path: str) -> FileResponse:
            if full_path.startswith("api/") or full_path.startswith("assets/"):
                raise ApiError(404, "not_found", "Not found.")
            return FileResponse(index, media_type="text/html", headers={"Cache-Control": "no-store"})

    log.info("ONNX Forge %s ready (converter=%s)", __version__, config.converter)
    return app
