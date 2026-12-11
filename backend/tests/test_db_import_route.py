"""POST /api/conversions/{id}/import at the HTTP level, with the database driver replaced by a fake.

The importer itself is tested in test_bundle_importer_worker.py. These tests cover what the route adds:
the checks before it calls the importer, one import at a time, how failures are reported and recorded,
and what it passes in.
"""

from __future__ import annotations

import base64
import json
import threading
from pathlib import Path
from typing import Any

import pytest

from onnx_forge import app as app_module
from onnx_forge.importer import DbImportError

from .conftest import convert_body, wait_for

DONE = {"model_name": "BGE_BASE", "backup_name": None, "dimensions": 768, "steps": ["loaded"]}


def real_looking_job(client: Any, config: Any, **result: Any) -> str:
    """A finished conversion whose record says it came from the real converter (only the mock one runs here)."""
    job_id = client.post("/api/conversions", json=convert_body()).json()["id"]
    wait_for(client, job_id, {"completed"})
    record = Path(config.jobs_dir) / job_id / "job.json"
    job = json.loads(record.read_text())
    job["mock"] = False
    job["result"].update(result)
    record.write_text(json.dumps(job))
    return job_id


@pytest.fixture
def configured(client: Any) -> Any:
    r = client.patch("/api/settings", json={"db_import": {"dsn": "demo_low", "user": "DEMO"}})
    assert r.status_code == 200, r.text
    return client


@pytest.fixture
def calls(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    seen: list[dict[str, Any]] = []

    def fake(**kwargs: Any) -> dict[str, Any]:
        seen.append(kwargs)
        return dict(DONE)

    monkeypatch.setattr(app_module, "import_to_database", fake)
    return seen


def test_a_successful_import_is_returned_and_recorded(configured, config, calls):
    job_id = real_looking_job(configured, config, dimensions=768, dimensions_source="smoke_test")
    r = configured.post(f"/api/conversions/{job_id}/import", json={"password": "pw", "wallet_password": "wpw"})
    assert r.status_code == 200, r.text
    assert r.json() == {"ok": True, **DONE}
    (call,) = calls
    assert call["cfg"]["dsn"] == "demo_low" and call["cfg"]["user"] == "DEMO"
    assert (call["password"], call["wallet_password"]) == ("pw", "wpw")
    assert call["target_name"] == "BGE_BASE"
    assert call["expected_dims"] == 768  # measured by the smoke test, so the database is checked against it
    assert Path(call["bundle_zip"]).is_file()
    recorded = configured.get(f"/api/conversions/{job_id}").json()["db_import"]
    assert recorded["status"] == "completed" and recorded["model_name"] == "BGE_BASE"


def test_an_uploaded_wallet_is_passed_to_the_import_and_not_kept(configured, config, calls):
    wallet = b"PK-pretend-wallet-bytes-SECRET-3"
    job_id = real_looking_job(configured, config)
    body = {"password": "pw", "wallet_zip": base64.b64encode(wallet).decode()}
    assert configured.post(f"/api/conversions/{job_id}/import", json=body).status_code == 200
    assert calls[0]["wallet_zip"] == wallet
    for path in Path(config.data_dir).rglob("*"):
        assert not path.is_file() or b"SECRET-3" not in path.read_bytes(), path
    assert "wallet" not in json.dumps(configured.get("/api/settings").json())


def test_no_wallet_means_none(configured, config, calls):
    job_id = real_looking_job(configured, config)
    configured.post(f"/api/conversions/{job_id}/import", json={"password": "pw"})
    assert calls[0]["wallet_zip"] is None


def test_an_unreadable_or_oversized_wallet_is_a_plain_400(configured, config, calls):
    job_id = real_looking_job(configured, config)
    bad = configured.post(f"/api/conversions/{job_id}/import", json={"password": "pw", "wallet_zip": "not base64!"})
    assert bad.status_code == 400 and "could not be read" in bad.json()["error"]["message"]
    big = base64.b64encode(b"x" * (600 * 1024)).decode()
    r = configured.post(f"/api/conversions/{job_id}/import", json={"password": "pw", "wallet_zip": big})
    assert r.status_code == 400 and "larger than 512 KB" in r.json()["error"]["message"]
    assert calls == []


def test_only_the_import_route_accepts_a_wallet_sized_body(configured, config, calls):
    job_id = real_looking_job(configured, config)
    wallet = base64.b64encode(b"x" * (100 * 1024)).decode()  # bigger than any other API body may be
    r = configured.post(f"/api/conversions/{job_id}/import", json={"password": "pw", "wallet_zip": wallet})
    assert r.status_code != 413
    other = configured.post("/api/eligibility", json={"model_id": "a/b", "pad": wallet})
    assert other.status_code == 413


def test_only_measured_dimensions_are_checked(configured, config, calls):
    # An estimate from config.json must not fail an import whose real output differs.
    job_id = real_looking_job(configured, config, dimensions=768, dimensions_source="config")
    assert configured.post(f"/api/conversions/{job_id}/import", json={"password": "pw"}).status_code == 200
    assert calls[0]["expected_dims"] is None


def test_the_passwords_are_never_written_to_disk(configured, config, calls):
    job_id = real_looking_job(configured, config)
    configured.post(f"/api/conversions/{job_id}/import", json={"password": "pw-SECRET-1", "wallet_password": "wpw-SECRET-2"})
    for path in Path(config.data_dir).rglob("*"):
        if path.is_file() and path.suffix != ".zip":
            text = path.read_bytes()
            assert b"SECRET-1" not in text and b"SECRET-2" not in text, path


def test_an_import_problem_is_reported_as_400_and_recorded(configured, config, monkeypatch):
    def fake(**_: Any) -> dict[str, Any]:
        raise DbImportError("The model name is already taken by a model that is not an ONNX model.")

    monkeypatch.setattr(app_module, "import_to_database", fake)
    job_id = real_looking_job(configured, config)
    r = configured.post(f"/api/conversions/{job_id}/import", json={"password": "pw"})
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "db_import_failed"
    recorded = configured.get(f"/api/conversions/{job_id}").json()["db_import"]
    assert recorded["status"] == "failed" and "already taken" in recorded["message"]


def test_a_driver_error_is_explained_in_plain_english_with_the_raw_text_as_details(configured, config, monkeypatch):
    def fake(**_: Any) -> dict[str, Any]:
        raise ConnectionError("ORA-12506: TNS:listener rejected connection based on service ACL filtering " + "x" * 1000)

    monkeypatch.setattr(app_module, "import_to_database", fake)
    job_id = real_looking_job(configured, config)
    r = configured.post(f"/api/conversions/{job_id}/import", json={"password": "pw"})
    assert r.status_code == 502
    error = r.json()["error"]
    assert error["code"] == "database_error"
    assert error["message"].startswith("The database refused the connection from this machine.")
    assert "ORA-" not in error["message"]
    assert error["details"]["technical"].startswith("ConnectionError: ORA-12506")
    assert len(error["details"]["technical"]) <= len("ConnectionError: ") + 600
    record = configured.get(f"/api/conversions/{job_id}").json()["db_import"]
    assert record["status"] == "failed" and record["message"] == error["message"]


def test_a_second_import_while_one_runs_is_refused(configured, config, monkeypatch):
    entered, release = threading.Event(), threading.Event()

    def slow(**_: Any) -> dict[str, Any]:
        entered.set()
        assert release.wait(10)
        return dict(DONE)

    monkeypatch.setattr(app_module, "import_to_database", slow)
    job_id = real_looking_job(configured, config)
    first: dict[str, Any] = {}
    t = threading.Thread(
        target=lambda: first.update(r=configured.post(f"/api/conversions/{job_id}/import", json={"password": "pw"}))
    )
    t.start()
    try:
        assert entered.wait(10)
        second = configured.post(f"/api/conversions/{job_id}/import", json={"password": "pw"})
        assert second.status_code == 409
        assert second.json()["error"]["code"] == "import_running"
    finally:
        release.set()
        t.join(10)
    assert first["r"].status_code == 200
    # The refused attempt left no trace; the record shows the import that ran.
    assert configured.get(f"/api/conversions/{job_id}").json()["db_import"]["status"] == "completed"


def test_an_evicted_bundle_cannot_be_imported(configured, config, calls):
    job_id = real_looking_job(configured, config)
    bundle = configured.get(f"/api/conversions/{job_id}").json()["result"]["bundle_name"]
    (Path(config.outputs_dir) / bundle).unlink()
    r = configured.post(f"/api/conversions/{job_id}/import", json={"password": "pw"})
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "no_bundle"
    assert calls == []


@pytest.mark.parametrize(
    "body",
    [{}, {"password": ""}, {"password": "pw", "extra": 1}, {"password": "x" * 257}],  # pragma: allowlist secret
)
def test_a_malformed_request_is_refused_before_anything_runs(configured, config, calls, body):
    job_id = real_looking_job(configured, config)
    assert configured.post(f"/api/conversions/{job_id}/import", json=body).status_code == 422
    assert calls == []


def test_an_unknown_or_malformed_job_id_is_404(configured, calls):
    for job_id in ("0" * 32, "not-a-job-id"):
        r = configured.post(f"/api/conversions/{job_id}/import", json={"password": "pw"})
        assert r.status_code == 404, job_id
    assert calls == []
