"""Serving the built UI, reading Oracle's preconfigured list, and the `python -m onnx_forge` entry point."""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import signal
import stat
import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from onnx_forge import __main__ as entry
from onnx_forge.app import create_app
from onnx_forge.config import MIN_TOKEN_LENGTH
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


def test_assets_are_compressed_and_kept_by_the_browser_but_answers_are_not(tmp_path, ui):
    (ui / "assets" / "app.js").write_text("const words = 'forge';\n" * 500)
    with ui_client(tmp_path, ui) as c:
        js = c.get("/assets/app.js", headers={"Accept-Encoding": "gzip"})
        assert js.headers["content-encoding"] == "gzip" and js.text.count("forge") == 500
        assert js.headers["cache-control"] == "public, max-age=31536000, immutable"  # the build puts a content hash in the name
        assert js.headers["x-content-type-options"] == "nosniff"
        again = c.get("/assets/app.js", headers={"If-None-Match": js.headers["etag"]})
        assert again.status_code == 304
        assert "content-encoding" not in c.get("/assets/app.js", headers={"Accept-Encoding": "identity"}).headers
        missing = c.get("/assets/missing.js")
        assert missing.status_code == 404 and "immutable" not in missing.headers.get("cache-control", "")
        api = c.get("/api/conversions", headers={"Authorization": f"Bearer {TOKEN}", "Accept-Encoding": "gzip"})
        assert api.headers["cache-control"] == "no-store" and "content-encoding" not in api.headers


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
    started_with: list[dict[str, Any]] = []

    async def fake_exec(*args: Any, **kwargs: Any) -> FakeProc:
        started.append(args)
        started_with.append(kwargs)
        if isinstance(proc, Exception):
            raise proc
        return proc

    monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)
    cache = PreconfiguredCache(make_config(tmp_path, ONNX_FORGE_CONVERTER=converter))
    asyncio.run(cache.refresh())
    run_refresh.started_with = started_with  # type: ignore[attr-defined]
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


def test_the_list_check_gets_no_secrets(tmp_path, monkeypatch):
    # Same rule as the converter (issue #17): inherit the environment OML4Py may need, never secrets.
    for key, value in {
        "ONNX_FORGE_TOKEN": "t" * 40,
        "HF_TOKEN": "hf_x",
        "DB_PASSWORD": "pw",  # pragma: allowlist secret
        "ORACLE_WALLET_DIR": "/w",
        "SOME_ORDINARY_SETTING": "kept",
    }.items():
        monkeypatch.setenv(key, value)
    run_refresh(tmp_path, monkeypatch, FakeProc())
    env = run_refresh.started_with[0]["env"]  # type: ignore[attr-defined]
    for secret in ("ONNX_FORGE_TOKEN", "HF_TOKEN", "DB_PASSWORD", "ORACLE_WALLET_DIR"):
        assert secret not in env, secret
    assert env["SOME_ORDINARY_SETTING"] == "kept"
    assert Path(env["PYTHONPATH"], "onnx_forge", "preconfigured.py").is_file()  # the worker module can be found


def alive(pid: int) -> bool:
    try:
        state = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0]
    except (FileNotFoundError, ProcessLookupError, IndexError):  # the second: it exited between open and read
        return False
    return state != "Z"  # a zombie has exited; only its exit status is left


@pytest.mark.skipif(not Path("/proc/self/stat").exists(), reason="reads process state from /proc (Linux)")
@pytest.mark.parametrize("ignores_sigterm", [False, True], ids=["stops-on-sigterm", "ignores-sigterm"])
def test_a_hung_list_check_is_stopped_with_everything_it_started(tmp_path, monkeypatch, ignores_sigterm):
    # A real process that starts a child of its own and then hangs. Stopping only the direct child (the
    # old behaviour) would leave the grandchild running. The second case ignores SIGTERM (the ignore is
    # inherited by the child), so only the SIGKILL that follows the grace period can stop it.
    real_exec, real_wait_for = asyncio.create_subprocess_exec, asyncio.wait_for
    pid_file = tmp_path / "grandchild.pid"

    async def hanging_tree(*_args: Any, **kwargs: Any) -> Any:
        script = ("trap '' TERM; " if ignores_sigterm else "") + f"sleep 300 & echo $! > {pid_file}; wait"
        return await real_exec("/bin/sh", "-c", script, **{**kwargs, "stdin": asyncio.subprocess.DEVNULL})

    async def quick_wait_for(aw: Any, timeout: float) -> Any:
        return await real_wait_for(aw, min(timeout, 1.0))

    monkeypatch.setattr(asyncio, "create_subprocess_exec", hanging_tree)
    monkeypatch.setattr(asyncio, "wait_for", quick_wait_for)
    config = make_config(tmp_path, ONNX_FORGE_CONVERTER="oml")
    config.tmp_dir.mkdir(parents=True)  # the app creates it at startup; the check runs there
    cache = PreconfiguredCache(config)
    asyncio.run(cache.refresh())
    grandchild = int(pid_file.read_text())
    try:
        for _ in range(50):
            if not alive(grandchild):
                break
            time.sleep(0.05)
        assert not alive(grandchild), "the hung check's own child is still running"
        assert cache.models is None
    finally:
        with contextlib.suppress(ProcessLookupError):
            os.kill(grandchild, signal.SIGKILL)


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
    assert entry.main([]) == 0
    out = capsys.readouterr().out
    assert "WARNING: mock converter" in out
    assert "http://127.0.0.1:7999/#token=" in out  # a generated token goes after #, so it never reaches the server
    (run,) = started
    assert run["port"] == 7999 and run["workers"] == 1
    assert run["access_log"] is False  # download tickets travel in the URL
    assert os.umask(0o077) == 0o077  # everything written under /data is private


def test_main_does_not_print_a_token_it_was_given(tmp_path, monkeypatch, capsys, started):
    set_env(monkeypatch, tmp_path, ONNX_FORGE_TOKEN=TOKEN)
    assert entry.main([]) == 0
    out = capsys.readouterr().out
    assert TOKEN not in out and "#token=" not in out
    assert "taken from ONNX_FORGE_TOKEN" in out


def test_main_stops_with_status_2_on_bad_settings(tmp_path, monkeypatch, capsys, started):
    set_env(monkeypatch, tmp_path, ONNX_FORGE_PORT="not-a-port")
    assert entry.main([]) == 2
    assert capsys.readouterr().err.startswith("onnx-forge: ")
    assert started == []


def test_main_stops_with_status_2_as_root(tmp_path, monkeypatch, capsys, started):
    def refuse() -> None:
        raise entry.RunningAsRoot("ONNX Forge refuses to run as root.")

    monkeypatch.setattr(entry, "ensure_not_root", refuse)
    set_env(monkeypatch, tmp_path)
    assert entry.main([]) == 2
    assert "refuses to run as root" in capsys.readouterr().err
    assert started == []


# ---------- the stored access token, `link` and `new-token` ----------


@pytest.fixture
def served_tokens(monkeypatch: pytest.MonkeyPatch, started: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Like `started`, but each run's "app" is the config the server would have been built with."""
    monkeypatch.setattr(entry, "create_app", lambda config: config)
    return started


def link_in(out: str) -> str:
    (line,) = [x for x in out.splitlines() if "#token=" in x]
    return line.split("#token=", 1)[1].strip()


def test_the_token_is_stored_privately_and_survives_a_restart(tmp_path, monkeypatch, capsys, served_tokens):
    set_env(monkeypatch, tmp_path)
    assert entry.main([]) == 0
    first = link_in(capsys.readouterr().out)
    stored = tmp_path / "data" / entry.SIGN_IN_FILE
    assert stat.S_IMODE(stored.stat().st_mode) == 0o600
    assert json.loads(stored.read_text())["token"] == first
    assert len(first) >= MIN_TOKEN_LENGTH

    assert entry.main([]) == 0  # a restart keeps the same link
    assert link_in(capsys.readouterr().out) == first
    assert [run["app"].token for run in served_tokens] == [first, first]


def test_link_prints_the_current_link_without_starting_the_server(tmp_path, monkeypatch, capsys, started):
    set_env(monkeypatch, tmp_path, ONNX_FORGE_PORT="7999")
    assert entry.main([]) == 0
    server_token = link_in(capsys.readouterr().out)
    assert entry.main(["link"]) == 0
    out = capsys.readouterr().out
    assert f"http://127.0.0.1:7999/#token={server_token}" in out
    assert "python -m onnx_forge link" in out  # the log says how to get the link again
    assert len(started) == 1  # only the first call started a server


def test_link_before_the_first_start_creates_the_token_the_server_then_uses(tmp_path, monkeypatch, capsys, served_tokens):
    set_env(monkeypatch, tmp_path)
    assert entry.main(["link"]) == 0
    token = link_in(capsys.readouterr().out)
    assert served_tokens == []
    assert entry.main([]) == 0
    assert served_tokens[0]["app"].token == token


def test_new_token_replaces_the_stored_one(tmp_path, monkeypatch, capsys, started):
    set_env(monkeypatch, tmp_path)
    assert entry.main(["link"]) == 0
    old = link_in(capsys.readouterr().out)
    assert entry.main(["new-token"]) == 0
    out = capsys.readouterr().out
    new = link_in(out)
    assert new != old and "Restart ONNX Forge" in out
    assert entry.main(["link"]) == 0
    assert link_in(capsys.readouterr().out) == new
    assert started == []


@pytest.mark.parametrize("content", ["", "not json", "[]", '{"token": "short"}', '{"other": 1}'])
def test_a_damaged_token_file_is_replaced(tmp_path, monkeypatch, capsys, started, content):
    set_env(monkeypatch, tmp_path)
    stored = tmp_path / "data" / entry.SIGN_IN_FILE
    stored.parent.mkdir(parents=True)
    stored.write_text(content)
    assert entry.main(["link"]) == 0
    token = link_in(capsys.readouterr().out)
    assert len(token) >= MIN_TOKEN_LENGTH
    assert json.loads(stored.read_text())["token"] == token


def test_an_environment_token_wins_and_nothing_is_stored(tmp_path, monkeypatch, capsys, started):
    set_env(monkeypatch, tmp_path, ONNX_FORGE_TOKEN=TOKEN)
    assert entry.main(["link"]) == 0
    out = capsys.readouterr().out
    assert TOKEN not in out and "taken from ONNX_FORGE_TOKEN" in out
    assert entry.main(["new-token"]) == 2
    assert "ONNX_FORGE_TOKEN" in capsys.readouterr().err
    assert not (tmp_path / "data" / entry.SIGN_IN_FILE).exists()


@pytest.mark.parametrize("argv", [["serve"], ["link", "extra"], ["--help"]])
def test_unknown_arguments_stop_with_status_2(tmp_path, monkeypatch, capsys, started, argv):
    set_env(monkeypatch, tmp_path)
    assert entry.main(argv) == 2
    assert "usage:" in capsys.readouterr().err
    assert started == []
    assert not (tmp_path / "data").exists()


def test_the_helpers_refuse_root_too(tmp_path, monkeypatch, capsys, started):
    def refuse() -> None:
        raise entry.RunningAsRoot("ONNX Forge refuses to run as root.")

    monkeypatch.setattr(entry, "ensure_not_root", refuse)
    set_env(monkeypatch, tmp_path)
    assert entry.main(["link"]) == 2
    assert not (tmp_path / "data").exists()  # a root-owned token file would lock the real app out
