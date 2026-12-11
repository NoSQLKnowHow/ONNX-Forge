from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from onnx_forge.__main__ import RunningAsRoot, ensure_not_root
from onnx_forge.app import create_app
from onnx_forge.config import DEFAULT_JOB_TIMEOUT_S, AppConfig, ConfigError
from onnx_forge.security import CSP, bearer_from_header, check_token, host_name

from .conftest import REPOS, TOKEN, FakeHF, make_config


def test_root_is_refused():
    with pytest.raises(RunningAsRoot):
        ensure_not_root(lambda: 0)
    ensure_not_root(lambda: 10001)  # an unprivileged user is fine


def test_token_checks():
    assert check_token("abc", "abc")
    assert not check_token("abd", "abc")
    assert not check_token("", "abc")
    assert not check_token(None, "abc")
    assert bearer_from_header("Bearer xyz") == "xyz"
    assert bearer_from_header("bearer xyz") == "xyz"
    assert bearer_from_header("Basic xyz") is None
    assert bearer_from_header(None) is None


@pytest.mark.parametrize(
    ("raw", "name"),
    [("localhost:7860", "localhost"), ("127.0.0.1", "127.0.0.1"), ("[::1]:7860", "::1"), ("EVIL.com:80", "evil.com")],
)
def test_host_name(raw, name):
    assert host_name(raw) == name


def test_short_env_token_rejected():
    with pytest.raises(ConfigError):
        AppConfig.from_env({"ONNX_FORGE_TOKEN": "short"})


def test_random_token_when_none_given():
    a = AppConfig.from_env({})
    b = AppConfig.from_env({})
    assert len(a.token) >= 32
    assert a.token != b.token
    assert not a.token_from_env


def test_unknown_converter_rejected():
    with pytest.raises(ConfigError):
        AppConfig.from_env({"ONNX_FORGE_CONVERTER": "magic"})


def test_relative_folders_become_absolute(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    cfg = AppConfig.from_env({"ONNX_FORGE_DATA_DIR": "./data", "ONNX_FORGE_STATIC_DIR": "../frontend/dist"})
    assert cfg.data_dir.is_absolute() and cfg.data_dir == tmp_path / "data"
    assert cfg.static_dir is not None and cfg.static_dir.is_absolute()
    assert AppConfig.from_env({}).data_dir == Path("/data")  # the container's default is unchanged


def test_job_timeout_defaults_to_30_minutes():
    assert DEFAULT_JOB_TIMEOUT_S == 1800
    assert AppConfig.from_env({}).job_timeout_s == 1800


@pytest.mark.parametrize("value", ["60", "1800", "7200"])
def test_job_timeout_accepts_60_seconds_and_up(value):
    assert AppConfig.from_env({"ONNX_FORGE_JOB_TIMEOUT": value}).job_timeout_s == int(value)


@pytest.mark.parametrize("value", ["59", "0", "-5"])
def test_job_timeout_below_60_seconds_is_refused(value):
    """Issue #34: 0 or a negative value made every conversion time out the moment it started."""
    with pytest.raises(ConfigError, match="at least 60 seconds"):
        AppConfig.from_env({"ONNX_FORGE_JOB_TIMEOUT": value})


def test_api_requires_token(client):
    anon = TestClient(client.app, base_url="http://localhost")
    for method, path in [
        ("get", "/api/session"),
        ("get", "/api/settings"),
        ("get", "/api/conversions"),
        ("post", "/api/eligibility"),
    ]:
        r = getattr(anon, method)(path)
        assert r.status_code == 401, path
        assert r.json()["error"]["code"] == "unauthorized"
    wrong = TestClient(client.app, base_url="http://localhost", headers={"Authorization": "Bearer nope"})
    assert wrong.get("/api/session").status_code == 401


def test_health_is_public_and_minimal(client):
    r = TestClient(client.app, base_url="http://localhost").get("/api/health")
    assert r.status_code == 200
    assert set(r.json()) == {"status", "version"}


def test_bad_host_header_refused(client):
    r = client.get("/api/session", headers={"Host": "evil.example"})
    assert r.status_code == 421


def test_allowed_extra_host(tmp_path):
    cfg = make_config(tmp_path, ONNX_FORGE_ALLOWED_HOSTS="forge.internal")
    with TestClient(create_app(cfg), base_url="http://forge.internal", headers={"Authorization": f"Bearer {TOKEN}"}) as c:
        assert c.get("/api/session").status_code == 200


def test_cross_origin_writes_refused(client):
    r = client.patch("/api/settings", json={"theme": "dark"}, headers={"Origin": "http://evil.example"})
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "bad_origin"
    ok = client.patch("/api/settings", json={"theme": "dark"}, headers={"Origin": "http://localhost"})
    assert ok.status_code == 200


def test_security_headers_present(client):
    r = client.get("/api/session")
    assert r.headers["content-security-policy"] == CSP
    assert "script-src 'self'" in CSP
    assert "unsafe-inline" not in CSP
    assert "unsafe-eval" not in CSP
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["x-frame-options"] == "DENY"
    assert r.headers["referrer-policy"] == "no-referrer"
    assert r.headers["cache-control"] == "no-store"


def test_security_headers_on_errors_too(client):
    r = client.get("/api/session", headers={"Authorization": "Bearer wrong"})
    assert r.status_code == 401
    assert "content-security-policy" in r.headers


def test_oversized_and_wrong_content_type(client):
    big = client.post("/api/eligibility", content=b"{" + b" " * 70000 + b"}", headers={"Content-Type": "application/json"})
    assert big.status_code == 413
    form = client.post("/api/eligibility", content=b"model_id=a/b", headers={"Content-Type": "application/x-www-form-urlencoded"})
    assert form.status_code == 415


def test_api_docs_are_not_exposed(client):
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert client.get(path).status_code in (404, 405)


def test_validation_errors_do_not_echo_input(client):
    r = client.post("/api/eligibility", json={"model_id": "../../etc/passwd"})
    assert r.status_code == 422
    assert "passwd" not in r.text
    assert r.json()["error"]["code"] == "invalid_request"


def test_unknown_fields_rejected(client):
    r = client.post("/api/eligibility", json={"model_id": "a/b", "extra": 1})
    assert r.status_code == 422


def test_unhandled_error_hides_details(tmp_path):
    cfg = make_config(tmp_path)

    class Boom(FakeHF):
        async def model_info(self, model_id):
            raise RuntimeError("secret internal detail /srv/x")

    with TestClient(
        create_app(cfg, hf_factory=lambda _s: Boom(REPOS)),
        base_url="http://localhost", headers={"Authorization": f"Bearer {TOKEN}"}, raise_server_exceptions=False,
    ) as c:  # fmt: skip
        r = c.post("/api/eligibility", json={"model_id": "a/b"})
    assert r.status_code == 500
    assert "secret" not in r.text
    assert r.json()["error"]["code"] == "internal_error"


def test_job_id_shape_is_enforced(client):
    for bad in ("..%2f..%2fetc", "ZZZ", "0" * 31, "0" * 33):
        assert client.get(f"/api/conversions/{bad}").status_code == 404
