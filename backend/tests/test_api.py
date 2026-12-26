from __future__ import annotations

import asyncio
import json
import time
import zipfile
from io import BytesIO

from .conftest import REPOS, FakeHF, convert_body, wait_for


def test_session_reports_mock(client):
    s = client.get("/api/session").json()
    assert s["mock"] is True
    assert "db_import_enabled" not in s  # no on/off switch: nothing runs until someone presses Import


def test_session_reports_the_bundle_retention_count(client):
    from onnx_forge.config import RETENTION_COUNT

    assert client.get("/api/session").json()["retention_count"] == RETENTION_COUNT  # issue #24: the UI reads it here


def test_settings_never_return_secrets(client):
    r = client.patch("/api/settings", json={"hf_token": "hf_abcdefghijklmnopqrstuvwxyz", "proxy_url": "http://proxy.local:3128"})
    assert r.status_code == 200
    body = r.json()
    assert body["hf_token_set"] is True
    assert "hf_abcdefghijklmnopqrstuvwxyz" not in json.dumps(body)  # pragma: allowlist secret
    assert "hf_abcdefghijklmnopqrstuvwxyz" not in json.dumps(client.get("/api/settings").json())  # pragma: allowlist secret
    cleared = client.patch("/api/settings", json={"hf_token": ""}).json()
    assert cleared["hf_token_set"] is False


def test_theme_defaults_to_system_and_accepts_each_choice(client):
    assert client.get("/api/settings").json()["theme"] == "system"
    for choice in ("light", "dark", "system"):
        assert client.patch("/api/settings", json={"theme": choice}).json()["theme"] == choice


def test_settings_validation(client):
    assert client.patch("/api/settings", json={"theme": "neon"}).status_code == 422
    assert client.patch("/api/settings", json={"proxy_url": "ftp://x"}).status_code == 422
    assert client.patch("/api/settings", json={"proxy_url": "javascript:alert(1)"}).status_code == 422
    assert client.patch("/api/settings", json={"hf_token": "has space"}).status_code == 422
    assert client.patch("/api/settings", json={"db_import": {"dsn": "a\nb"}}).status_code == 422
    assert client.patch("/api/settings", json={"db_import": "x"}).status_code == 422
    assert client.patch("/api/settings", json={"bogus": 1}).status_code == 422


def test_settings_file_is_private(client, config):
    client.patch("/api/settings", json={"hf_token": "hf_secret_value_123"})
    assert oct(config.settings_path.stat().st_mode & 0o777) == "0o600"


class _TokenAwareHF(FakeHF):
    """Accepts exactly one token; records which token each client was built with."""

    good = "hf_good_token_value"

    def __init__(self, token: str, calls: list[tuple[str, str]]) -> None:
        super().__init__(REPOS)
        self.token, self.calls = token, calls

    async def model_info(self, model_id):
        self.calls.append(("model_info", self.token))
        return await super().model_info("BAAI/bge-base-en-v1.5")

    async def whoami(self):
        from onnx_forge.hf import HFError

        self.calls.append(("whoami", self.token))
        if self.token != self.good:
            raise HFError("hf_token_invalid", "Hugging Face did not accept this token.", 400)
        return {"name": "alice", "role": "write"}


def _token_test_client(tmp_path, calls):
    from fastapi.testclient import TestClient

    from onnx_forge.app import create_app

    from .conftest import TOKEN, make_config

    app = create_app(make_config(tmp_path), hf_factory=lambda s: _TokenAwareHF(s.get("hf_token", ""), calls))
    return TestClient(app, base_url="http://localhost", headers={"Authorization": f"Bearer {TOKEN}"})


def test_hf_test_checks_the_typed_token_without_saving_it(tmp_path):
    """Issue #9: Test must validate the token the user typed, not ignore it."""
    calls: list[tuple[str, str]] = []
    with _token_test_client(tmp_path, calls) as c:
        r = c.post("/api/settings/test-hf", json={"hf_token": _TokenAwareHF.good})
        assert r.status_code == 200
        assert calls == [("whoami", _TokenAwareHF.good)]
        msg = r.json()["message"]
        assert "token you entered" in msg and "alice" in msg and "not saved" in msg and "read-only token is enough" in msg
        assert c.get("/api/settings").json()["hf_token_set"] is False  # testing never saves

        bad = c.post("/api/settings/test-hf", json={"hf_token": "hf_typo"})
        assert bad.status_code == 400 and bad.json()["error"]["code"] == "hf_token_invalid"  # 400, never 401
        assert c.post("/api/settings/test-hf", json={"hf_token": "has space"}).status_code == 422


def test_hf_test_falls_back_to_the_saved_token_then_to_reachability(tmp_path):
    calls: list[tuple[str, str]] = []
    with _token_test_client(tmp_path, calls) as c:
        r = c.post("/api/settings/test-hf")  # no body, nothing saved: reachability only
        assert r.status_code == 200 and "No token is saved" in r.json()["message"]
        assert calls == [("model_info", "")]

        calls.clear()
        c.patch("/api/settings", json={"hf_token": _TokenAwareHF.good})
        r = c.post("/api/settings/test-hf", json={})
        assert r.status_code == 200 and "saved token" in r.json()["message"]
        assert calls == [("whoami", _TokenAwareHF.good)]


def test_every_hugging_face_client_is_closed_whether_the_call_works_or_fails(tmp_path):
    """Issue #22: the client is closed by `async with`, and Hugging Face errors still become API errors."""
    from fastapi.testclient import TestClient

    from onnx_forge.app import create_app

    from .conftest import TOKEN, make_config

    made: list[FakeHF] = []
    calls: list[tuple[str, str]] = []

    class Recording(_TokenAwareHF):
        async def model_info(self, model_id):
            if model_id not in REPOS and model_id != "BAAI/bge-small-en-v1.5":
                return await FakeHF.model_info(self, model_id)  # the not-found error
            return await super().model_info(model_id)

    def factory(s):
        c = Recording(s.get("hf_token", ""), calls)
        made.append(c)
        return c

    app = create_app(make_config(tmp_path), hf_factory=factory)
    with TestClient(app, base_url="http://localhost", headers={"Authorization": f"Bearer {TOKEN}"}) as c:
        assert c.post("/api/eligibility", json={"model_id": "BAAI/bge-base-en-v1.5"}).status_code == 200
        missing = c.post("/api/eligibility", json={"model_id": "no/such-model"})
        assert missing.status_code == 404 and missing.json()["error"]["code"] == "hf_not_found"
        assert c.post("/api/settings/test-hf").status_code == 200  # reachability, returns from inside the block
        assert c.post("/api/settings/test-hf", json={"hf_token": _TokenAwareHF.good}).status_code == 200
        bad = c.post("/api/settings/test-hf", json={"hf_token": "hf_typo"})
        assert bad.status_code == 400 and bad.json()["error"]["code"] == "hf_token_invalid"
    assert len(made) == 5
    assert all(m.closed for m in made)


def test_featured_list(client):
    models = client.get("/api/featured").json()["models"]
    assert len(models) == 5
    assert all("/" in m["id"] for m in models)


def test_eligibility_endpoint(client):
    ok = client.post("/api/eligibility", json={"model_id": "BAAI/bge-base-en-v1.5"}).json()
    assert ok["verdict"] == "eligible"
    assert ok["preconfigured"] is None  # unknown without OML4Py; never guessed
    bad = client.post("/api/eligibility", json={"model_id": "Qwen/Qwen3-Embedding-0.6B"}).json()
    assert bad["verdict"] == "not_eligible"
    assert client.post("/api/eligibility", json={"model_id": "nope/nothing"}).status_code == 404


def test_full_conversion_lifecycle(client, config):
    r = client.post("/api/conversions", json=convert_body())
    assert r.status_code == 202, r.text
    job = r.json()
    assert job["mock"] is True
    done = wait_for(client, job["id"], {"completed", "failed"})
    assert done["status"] == "completed", done.get("error")
    assert [s["status"] for s in done["steps"]] == ["done"] * 5
    res = done["result"]
    assert res["bundle_name"].startswith("BGE_BASE_") and res["bundle_name"].endswith(".zip")
    assert res["artifact_name"] == "BGE_BASE.zip"  # external data is the default (D11) and kept as created (D12)
    assert res["smoke"]["status"] == "skipped"  # mock output is never smoke-tested

    # Download via single-use ticket
    t = client.post(f"/api/conversions/{job['id']}/download-ticket").json()["ticket"]
    anon = client.__class__(client.app, base_url="http://localhost")
    d = anon.get(f"/api/download/{t}")
    assert d.status_code == 200
    assert "attachment" in d.headers["content-disposition"]
    with zipfile.ZipFile(BytesIO(d.content)) as z:
        assert sorted(z.namelist()) == [
            "BGE_BASE.zip",
            "README.md",
            "load_model_adb.sql",
            "load_model_onprem.sql",
            "manifest.json",
        ]
        manifest = json.loads(z.read("manifest.json"))
        inner = zipfile.ZipFile(BytesIO(z.read("BGE_BASE.zip")))  # the artifact is untouched, still a zip
        assert any(n.endswith("_external_data.json") for n in inner.namelist())
    assert manifest["mock"] is True
    assert manifest["parameters"]["external_data"] is True
    assert "MOCK OUTPUT" in zipfile.ZipFile(BytesIO(d.content)).read("README.md").decode()
    assert anon.get(f"/api/download/{t}").status_code == 404  # tickets are single use


def test_single_onnx_when_external_data_off(client):
    job = client.post("/api/conversions", json=convert_body(external_data=False, target_name="PLAIN")).json()
    done = wait_for(client, job["id"], {"completed", "failed"})
    assert done["status"] == "completed", done.get("error")
    assert done["result"]["artifact_name"] == "PLAIN.onnx"
    assert done["result"]["smoke"]["status"] == "skipped"


def test_events_stream_and_replay(client):
    job = client.post("/api/conversions", json=convert_body()).json()
    with client.stream("GET", f"/api/conversions/{job['id']}/events") as s:
        assert s.headers["content-type"].startswith("text/event-stream")
        events = [json.loads(line[6:]) for line in s.iter_lines() if line.startswith("data: ")]
    assert events[-1]["type"] == "done" and events[-1]["status"] == "completed"
    assert [e["seq"] for e in events] == sorted(e["seq"] for e in events)
    assert any(e["type"] == "log" and e["level"] == "WARN" for e in events)  # the mock warning
    with client.stream("GET", f"/api/conversions/{job['id']}/events?after={events[2]['seq']}") as s:
        later = [json.loads(line[6:]) for line in s.iter_lines() if line.startswith("data: ")]
    assert later and later[0]["seq"] == events[3]["seq"]


def test_the_worker_downloads_through_the_settings_proxy(client, monkeypatch):
    """Issue #5: the proxy saved in Settings must reach the converter, not only the eligibility check."""
    seen: dict[str, str] = {}
    real_exec = asyncio.create_subprocess_exec

    async def spy(*args, **kwargs):
        seen.update(kwargs.get("env") or {})
        return await real_exec(*args, **kwargs)

    monkeypatch.setattr(asyncio, "create_subprocess_exec", spy)
    assert client.patch("/api/settings", json={"proxy_url": "http://proxy.local:3128"}).status_code == 200
    job = client.post("/api/conversions", json=convert_body()).json()
    assert wait_for(client, job["id"], {"completed", "failed"})["status"] == "completed"
    assert seen["HTTPS_PROXY"] == seen["HTTP_PROXY"] == "http://proxy.local:3128"


def test_second_conversion_gets_409(client, config):
    first = client.post("/api/conversions", json=convert_body()).json()
    second = client.post("/api/conversions", json=convert_body(target_name="OTHER"))
    assert second.status_code == 409
    assert second.json()["error"]["code"] == "conversion_running"
    wait_for(client, first["id"], {"completed", "failed"})
    assert client.post("/api/conversions", json=convert_body(target_name="OTHER")).status_code == 202


def test_cancel_stops_the_worker_and_cleans_up(tmp_path):
    from fastapi.testclient import TestClient

    from onnx_forge.app import create_app

    from .conftest import TOKEN, make_config

    cfg = make_config(tmp_path, ONNX_FORGE_MOCK_DELAY="30")
    with TestClient(
        create_app(cfg, hf_factory=lambda _s: FakeHF(REPOS)),
        base_url="http://localhost",
        headers={"Authorization": f"Bearer {TOKEN}"},
    ) as c:
        job = c.post("/api/conversions", json=convert_body()).json()
        time.sleep(1.0)
        assert c.post(f"/api/conversions/{job['id']}/cancel").status_code == 200
        done = wait_for(c, job["id"], {"cancelled", "failed", "completed"}, timeout=15)
        assert done["status"] == "cancelled"
        # Issue #8: the step that was running is closed as cancelled, not left "running" forever.
        statuses = [s["status"] for s in done["steps"]]
        assert "running" not in statuses
        assert statuses.count("cancelled") == 1
        stopped = next(s for s in done["steps"] if s["status"] == "cancelled")
        assert stopped["ended_at"] is not None
        stream = c.get(f"/api/conversions/{job['id']}/events?after=0").text  # the live view learns it too
        events = [json.loads(line[5:]) for line in stream.splitlines() if line.startswith("data:")]
        assert {"type": "step", "key": stopped["key"], "status": "cancelled"}.items() <= next(
            ev for ev in events if ev.get("type") == "step" and ev.get("status") == "cancelled"
        ).items()
        assert not (cfg.jobs_dir / job["id"] / "work").exists()
        assert list(cfg.outputs_dir.iterdir()) == []
        assert c.post(f"/api/conversions/{job['id']}/cancel").status_code == 409  # nothing running now
        assert c.post("/api/conversions", json=convert_body()).status_code == 202  # a new one can start


def test_cancel_during_packaging_really_cancels(client, config, monkeypatch):
    """Issue #6: a cancel that arrives while the bundle is being packaged must end the job as cancelled."""
    from onnx_forge import jobs as jobs_mod

    real_build = jobs_mod.bundle_mod.build_bundle

    def slow_build(*args, **kwargs):
        time.sleep(1.5)
        return real_build(*args, **kwargs)

    monkeypatch.setattr(jobs_mod.bundle_mod, "build_bundle", slow_build)
    job = client.post("/api/conversions", json=convert_body()).json()
    end = time.time() + 20
    while not any(
        s["key"] == "package" and s["status"] == "running" for s in client.get(f"/api/conversions/{job['id']}").json()["steps"]
    ):
        assert time.time() < end, "packaging never started"
        time.sleep(0.05)
    assert client.post(f"/api/conversions/{job['id']}/cancel").status_code == 200
    done = wait_for(client, job["id"], {"cancelled", "failed", "completed"})
    assert done["status"] == "cancelled"
    assert done["result"] is None
    assert list(config.outputs_dir.iterdir()) == []  # no orphaned bundle on disk


def test_not_eligible_is_refused_server_side(client):
    r = client.post("/api/conversions", json=convert_body(model_id="Qwen/Qwen3-Embedding-0.6B"))
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "not_eligible"
    assert client.get("/api/conversions").json()["jobs"] == []


def test_custom_code_requires_explicit_opt_in(client):
    body = convert_body(model_id="nomic-ai/nomic-embed-text-v1.5", target_name="NOMIC")
    r = client.post("/api/conversions", json=body)
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "custom_code_opt_in_required"
    ok = client.post("/api/conversions", json={**body, "trust_remote_code": True})
    assert ok.status_code == 202
    assert ok.json()["request"]["trust_remote_code"] is True
    wait_for(client, ok.json()["id"], {"completed", "failed"})


def test_opt_in_is_not_granted_when_not_needed(client):
    job = client.post("/api/conversions", json=convert_body(trust_remote_code=True)).json()
    assert job["request"]["trust_remote_code"] is False
    wait_for(client, job["id"], {"completed", "failed"})


def test_request_validation(client):
    for bad in (
        {"target_name": "lower"}, {"target_name": "A;DROP TABLE"}, {"max_sequence_length": 0}, {"max_sequence_length": 99999},
        {"quantization": "fp16"}, {"distance_metric": "HAMMING"}, {"languages": ["en; rm"]}, {"model_id": "../x"},
        {"smoke_text": ""},
    ):  # fmt: skip
        assert client.post("/api/conversions", json=convert_body(**bad)).status_code == 422, bad


def test_cancel_while_the_worker_is_starting_stops_it_at_once(tmp_path, monkeypatch):
    """Issue #7: a cancel that lands before the worker process exists must not let the conversion run to the end."""
    import asyncio

    from fastapi.testclient import TestClient

    from onnx_forge.app import create_app

    from .conftest import TOKEN, make_config

    real_exec = asyncio.create_subprocess_exec

    async def slow_start(*args, **kwargs):
        await asyncio.sleep(1.0)  # widen the window between "job started" and "process exists"
        return await real_exec(*args, **kwargs)

    monkeypatch.setattr(asyncio, "create_subprocess_exec", slow_start)
    cfg = make_config(tmp_path, ONNX_FORGE_MOCK_DELAY="30")  # a full run would take well over a minute
    with TestClient(
        create_app(cfg, hf_factory=lambda _s: FakeHF(REPOS)),
        base_url="http://localhost",
        headers={"Authorization": f"Bearer {TOKEN}"},
    ) as c:
        job = c.post("/api/conversions", json=convert_body()).json()
        time.sleep(0.3)
        assert c.post(f"/api/conversions/{job['id']}/cancel").status_code == 200
        done = wait_for(c, job["id"], {"cancelled", "failed", "completed"}, timeout=10)
        assert done["status"] == "cancelled"
        assert c.post("/api/conversions", json=convert_body()).status_code == 202  # the queue is free again


def test_a_job_that_runs_too_long_is_stopped_and_says_why(tmp_path):
    """Issue #34: the timeout path ends the job as failed, names the setting, and frees the queue."""
    import dataclasses

    from fastapi.testclient import TestClient

    from onnx_forge.app import create_app

    from .conftest import TOKEN, make_config

    # The 60-second minimum applies to the environment variable; the test sets 1 s directly to keep the run short.
    cfg = dataclasses.replace(make_config(tmp_path, ONNX_FORGE_MOCK_DELAY="30"), job_timeout_s=1)
    with TestClient(
        create_app(cfg, hf_factory=lambda _s: FakeHF(REPOS)),
        base_url="http://localhost",
        headers={"Authorization": f"Bearer {TOKEN}"},
    ) as c:
        started = time.time()
        job = c.post("/api/conversions", json=convert_body()).json()
        done = wait_for(c, job["id"], {"cancelled", "failed", "completed"}, timeout=15)
        assert done["status"] == "failed"
        assert done["error"]["code"] == "timeout"
        assert "ONNX_FORGE_JOB_TIMEOUT" in done["error"]["message"]
        assert time.time() - started < 12  # stopped at the limit, not after the full mock run
        assert all(s["status"] != "running" for s in done["steps"])
        assert [s["status"] for s in done["steps"]].count("error") == 1  # the step it was stopped in
        assert list(cfg.outputs_dir.iterdir()) == []  # no bundle from a stopped job
        assert c.post("/api/conversions", json=convert_body()).status_code == 202  # the queue is free again


def test_a_relative_data_dir_still_converts(tmp_path, monkeypatch):
    """The README's local run uses ONNX_FORGE_DATA_DIR=./data. The converter runs in each job's own folder, so the
    data folder must be absolute by then, or the worker cannot find its request.json and every conversion fails."""
    from fastapi.testclient import TestClient

    from onnx_forge.app import create_app

    from .conftest import TOKEN, make_config

    monkeypatch.chdir(tmp_path)
    cfg = make_config(tmp_path, ONNX_FORGE_DATA_DIR="./data")
    assert cfg.data_dir == tmp_path / "data"
    with TestClient(
        create_app(cfg, hf_factory=lambda _s: FakeHF(REPOS)),
        base_url="http://localhost",
        headers={"Authorization": f"Bearer {TOKEN}"},
    ) as c:
        job = c.post("/api/conversions", json=convert_body()).json()
        done = wait_for(c, job["id"], {"cancelled", "failed", "completed"}, timeout=30)
        assert done["status"] == "completed", done.get("error")


def test_timeout_message_reads_well():
    from onnx_forge.jobs import timeout_message

    assert timeout_message(1800).startswith("The conversion ran longer than 30 minutes and was stopped.")
    assert "ran longer than 90 seconds" in timeout_message(90)
    assert "ONNX_FORGE_JOB_TIMEOUT (now 1800 seconds)" in timeout_message(1800)


def test_delete_and_history(client, config):
    job = client.post("/api/conversions", json=convert_body()).json()
    done = wait_for(client, job["id"], {"completed"})
    bundle = config.outputs_dir / done["result"]["bundle_name"]
    assert bundle.is_file()
    (listed,) = client.get("/api/conversions").json()["jobs"]
    assert "guide" in done["result"] and "scripts" in done["result"]  # on the job's own page
    assert listed["result"] == {k: v for k, v in done["result"].items() if k not in ("guide", "scripts")}  # the list stays small
    assert client.delete(f"/api/conversions/{job['id']}").status_code == 204
    assert not bundle.exists()
    assert client.get("/api/conversions").json()["jobs"] == []
    assert client.get(f"/api/conversions/{job['id']}").status_code == 404


def test_retention_keeps_five_bundles_and_marks_evicted(client, config):
    ids = []
    for i in range(7):
        job = client.post("/api/conversions", json=convert_body(target_name=f"M{i}")).json()
        wait_for(client, job["id"], {"completed", "failed"})
        ids.append(job["id"])
        time.sleep(1.05)  # bundle names carry a one-second timestamp
    jobs = {j["id"]: j for j in client.get("/api/conversions").json()["jobs"]}
    assert len(list(config.outputs_dir.glob("*.zip"))) == 5
    assert [jobs[i]["bundle_deleted"] for i in ids] == [True, True, False, False, False, False, False]
    assert jobs[ids[0]]["status"] == "completed"  # the record stays; History shows it as evicted
    t = client.post(f"/api/conversions/{ids[0]}/download-ticket")
    assert t.status_code == 404


def test_restart_marks_interrupted_jobs_failed(tmp_path):
    from fastapi.testclient import TestClient

    from onnx_forge.app import create_app
    from onnx_forge.jobs import JobManager

    from .conftest import TOKEN, make_config

    cfg = make_config(tmp_path)
    cfg.ensure_dirs()
    steps = [
        {"key": "eligibility", "status": "done", "started_at": "2026-01-01T00:00:00Z", "ended_at": "2026-01-01T00:00:01Z"},
        {"key": "export", "status": "running", "started_at": "2026-01-01T00:00:01Z", "ended_at": None},
        {"key": "package", "status": "pending", "started_at": None, "ended_at": None},
    ]
    job = {"id": "0" * 32, "created_at": "2026-01-01T00:00:00Z", "status": "running", "steps": steps}
    JobManager(cfg)._save(job)
    with TestClient(create_app(cfg), base_url="http://localhost", headers={"Authorization": f"Bearer {TOKEN}"}) as c:
        job = c.get(f"/api/conversions/{'0' * 32}").json()
    assert job["status"] == "failed"
    assert job["error"]["code"] == "interrupted"
    # Issue #8: the step the restart interrupted is closed as an error; the others are untouched.
    assert [s["status"] for s in job["steps"]] == ["done", "error", "pending"]
    assert job["steps"][1]["ended_at"] == job["finished_at"]


def test_db_import_needs_no_switch(client):
    job = client.post("/api/conversions", json=convert_body()).json()
    wait_for(client, job["id"], {"completed"})
    r = client.post(f"/api/conversions/{job['id']}/import", json={"password": "x"})
    assert r.json()["error"]["code"] == "mock_job"  # past any on/off check, stopped only because the bundle is a mock
    assert "enabled" not in client.get("/api/settings").json()["db_import"]


def test_db_import_refuses_mock_bundles(client):
    job = client.post("/api/conversions", json=convert_body()).json()
    wait_for(client, job["id"], {"completed"})
    client.patch("/api/settings", json={"db_import": {"dsn": "x_low", "user": "DEMO"}})
    r = client.post(f"/api/conversions/{job['id']}/import", json={"password": "x"})
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "mock_job"


def test_the_worker_is_given_the_revision_that_eligibility_reviewed(client, config):
    job = client.post("/api/conversions", json=convert_body()).json()
    wait_for(client, job["id"], {"completed"})
    sent = json.loads((config.jobs_dir / job["id"] / "request.json").read_text())
    assert sent["revision"] == job["eligibility"]["revision"] == "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"


def test_secrets_never_reach_the_job_record_or_log(client, config):
    client.patch("/api/settings", json={"hf_token": "hf_TOPSECRETTOKENVALUE"})
    job = client.post("/api/conversions", json=convert_body()).json()
    wait_for(client, job["id"], {"completed"})
    blob = json.dumps(client.get(f"/api/conversions/{job['id']}").json())
    blob += (config.jobs_dir / job["id"] / "log.jsonl").read_text()
    blob += (config.jobs_dir / job["id"] / "job.json").read_text()
    assert "TOPSECRET" not in blob


def test_hugging_face_rate_limit_reaches_the_browser_as_429(tmp_path):
    # Issue #44: the browser gets 429 and a plain explanation, not 502 "answered with status 429".
    import httpx
    from fastapi.testclient import TestClient

    from onnx_forge.app import create_app
    from onnx_forge.hf import HFClient

    from .conftest import TOKEN, make_config

    limited = httpx.MockTransport(lambda r: httpx.Response(429, headers={"Retry-After": "20"}))
    app = create_app(make_config(tmp_path), hf_factory=lambda _s: HFClient(transport=limited))
    with TestClient(app, base_url="http://localhost", headers={"Authorization": f"Bearer {TOKEN}"}) as c:
        r = c.post("/api/eligibility", json={"model_id": "BAAI/bge-base-en-v1.5"})
    assert r.status_code == 429
    error = r.json()["error"]
    assert error["code"] == "hf_rate_limited"
    assert "Try again in 20 seconds" in error["message"]
