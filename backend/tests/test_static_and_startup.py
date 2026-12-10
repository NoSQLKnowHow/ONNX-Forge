"""Serving the built UI, reading Oracle's preconfigured list, and the `python -m onnx_forge` entry point."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from onnx_forge import __main__ as entry
from onnx_forge.app import create_app
from onnx_forge.convert import events
from onnx_forge.preconfigured import PreconfiguredCache

from .conftest import REPOS, TOKEN, FakeHF, make_config

# ---------- the React UI ----------


@pytest.fixture
def ui(tmp_path: Path) -> Path:
    static = tmp_path / "static"
    (static / "assets").mkdir(parents=True)
    (static / "index.html").write_text("<!doctype html><title>ONNX Forge</title>")
    (static / "assets" / "app.js").write_text("console.log('app')")
    (static / "favicon.svg").write_text("<svg xmlns='http://www.w3.org/2000/svg'/>")
    return static


def ui_client(tmp_path: Path, static: Path | None) -> TestClient:
    over = {"ONNX_FORGE_STATIC_DIR": str(static)} if static else {}
    return TestClient(create_app(make_config(tmp_path, **over), hf_factory=lambda _s: FakeHF(REPOS)), base_url="http://localhost")


def test_every_app_route_serves_the_page_uncached(tmp_path, ui):
    with ui_client(tmp_path, ui) as c:
        for path in ("/", "/models", "/history", "/conversions/" + "a" * 32, "/settings"):
            r = c.get(path)
            assert r.status_code == 200, path
            assert r.text.startswith("<!doctype html>"), path
            assert r.headers["content-type"].startswith("text/html")
            assert r.headers["cache-control"] == "no-store"  # a new release must never load a stale page


def test_assets_and_the_icon_are_served_as_files(tmp_path, ui):
    with ui_client(tmp_path, ui) as c:
        js = c.get("/assets/app.js")
        assert js.status_code == 200 and js.text == "console.log('app')"
        icon = c.get("/favicon.svg")
        assert icon.status_code == 200 and icon.headers["content-type"].startswith("image/svg+xml")


def test_unknown_api_and_asset_paths_are_404_not_the_page(tmp_path, ui):
    # Otherwise a typo in an API path, or a missing script, would come back as HTML with status 200.
    with ui_client(tmp_path, ui) as c:
        for path in ("/api/no-such-thing", "/assets/missing.js"):
            r = c.get(path, headers={"Authorization": f"Bearer {TOKEN}"})
            assert r.status_code == 404, path
            assert not r.text.startswith("<!doctype html>"), path


def test_a_missing_icon_is_404(tmp_path, ui):
    (ui / "favicon.svg").unlink()
    with ui_client(tmp_path, ui) as c:
        assert c.get("/favicon.svg").status_code == 404


def test_without_a_built_ui_only_the_api_answers(tmp_path):
    with ui_client(tmp_path, None) as c:
        assert c.get("/").status_code == 404
        assert c.get("/api/health").json()["status"] == "ok"


# ---------- Oracle's preconfigured list ----------


class FakeProc:
    def __init__(self, out: bytes = b"", hang: bool = False) -> None:
        self.out, self.hang, self.killed = out, hang, False

    async def communicate(self) -> tuple[bytes, bytes]:
        if self.hang:
            await asyncio.sleep(3600)
        return self.out, b""

    def kill(self) -> None:
        self.killed = True


def run_refresh(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, proc: FakeProc | Exception, converter: str = "oml") -> Any:
    started: list[tuple[Any, ...]] = []

    async def fake_exec(*args: Any, **_: Any) -> FakeProc:
        started.append(args)
        if isinstance(proc, Exception):
            raise proc
        return proc

    monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)
    cache = PreconfiguredCache(make_config(tmp_path, ONNX_FORGE_CONVERTER=converter))
    asyncio.run(cache.refresh())
    return cache, started


def test_the_list_is_read_from_the_worker_and_matched_case_blind(tmp_path, monkeypatch):
    out = "\n".join(
        [
            "some library chatter",
            events.encode({"type": "log", "level": "INFO", "message": "listing"}),
            events.encode({"type": "result", "preconfigured": ["BAAI/bge-base-en-v1.5", "intfloat/E5-Small"]}),
        ]
    ).encode()
    cache, started = run_refresh(tmp_path, monkeypatch, FakeProc(out))
    assert "--list-preconfigured" in started[0]
    assert cache.is_preconfigured("baai/BGE-base-en-v1.5") is True
    assert cache.is_preconfigured("intfloat/e5-small") is True
    assert cache.is_preconfigured("someone/else") is False


def test_the_mock_converter_never_starts_the_worker(tmp_path, monkeypatch):
    cache, started = run_refresh(tmp_path, monkeypatch, FakeProc(), converter="mock")
    assert started == []
    assert cache.is_preconfigured("BAAI/bge-base-en-v1.5") is None  # unknown, never guessed


@pytest.mark.parametrize("out", [b"", b"not json\n", events.encode({"type": "error", "code": "x"}).encode()])
def test_no_usable_answer_leaves_the_list_unknown(tmp_path, monkeypatch, out):
    cache, _ = run_refresh(tmp_path, monkeypatch, FakeProc(out))
    assert cache.models is None


def test_a_worker_that_cannot_start_leaves_the_list_unknown(tmp_path, monkeypatch):
    cache, _ = run_refresh(tmp_path, monkeypatch, OSError("no python"))
    assert cache.models is None


def test_a_hung_worker_is_killed(tmp_path, monkeypatch):
    proc = FakeProc(hang=True)

    async def no_wait(aw: Any, timeout: float) -> Any:
        aw.close()  # the communicate() coroutine is never awaited
        raise TimeoutError

    monkeypatch.setattr(asyncio, "wait_for", no_wait)
    cache, _ = run_refresh(tmp_path, monkeypatch, proc)
    assert proc.killed and cache.models is None


# ---------- python -m onnx_forge ----------


def test_root_is_refused():
    with pytest.raises(entry.RunningAsRoot):
        entry.ensure_not_root(lambda: 0)
    entry.ensure_not_root(lambda: 1000)


@pytest.fixture
def started(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    runs: list[dict[str, Any]] = []
    monkeypatch.setattr(entry, "ensure_not_root", lambda: None)  # these tests may run as root in CI containers
    monkeypatch.setattr(entry.uvicorn, "run", lambda app, **kw: runs.append({"app": app, **kw}))
    old = os.umask(0o022)
    yield runs
    os.umask(old)


def set_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, **env: str) -> None:
    for key in [k for k in os.environ if k.startswith("ONNX_FORGE_")]:
        monkeypatch.delenv(key)
    monkeypatch.setenv("ONNX_FORGE_DATA_DIR", str(tmp_path / "data"))
    for key, value in env.items():
        monkeypatch.setenv(key, value)


def test_main_prints_a_sign_in_link_and_listens_on_one_port(tmp_path, monkeypatch, capsys, started):
    set_env(monkeypatch, tmp_path, ONNX_FORGE_CONVERTER="mock", ONNX_FORGE_PORT="7999")
    assert entry.main() == 0
    out = capsys.readouterr().out
    assert "WARNING: mock converter" in out
    assert "http://127.0.0.1:7999/#token=" in out  # a generated token goes after #, so it never reaches the server
    (run,) = started
    assert run["port"] == 7999 and run["workers"] == 1
    assert run["access_log"] is False  # download tickets travel in the URL
    assert os.umask(0o077) == 0o077  # everything written under /data is private


def test_main_does_not_print_a_token_it_was_given(tmp_path, monkeypatch, capsys, started):
    set_env(monkeypatch, tmp_path, ONNX_FORGE_TOKEN=TOKEN)
    assert entry.main() == 0
    out = capsys.readouterr().out
    assert TOKEN not in out and "#token=" not in out
    assert "taken from ONNX_FORGE_TOKEN" in out


def test_main_stops_with_status_2_on_bad_settings(tmp_path, monkeypatch, capsys, started):
    set_env(monkeypatch, tmp_path, ONNX_FORGE_PORT="not-a-port")
    assert entry.main() == 2
    assert capsys.readouterr().err.startswith("onnx-forge: ")
    assert started == []


def test_main_stops_with_status_2_as_root(tmp_path, monkeypatch, capsys, started):
    def refuse() -> None:
        raise entry.RunningAsRoot("ONNX Forge refuses to run as root.")

    monkeypatch.setattr(entry, "ensure_not_root", refuse)
    set_env(monkeypatch, tmp_path)
    assert entry.main() == 2
    assert "refuses to run as root" in capsys.readouterr().err
    assert started == []
