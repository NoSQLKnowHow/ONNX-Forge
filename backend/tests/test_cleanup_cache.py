"""Issue #33: leftovers are removed at startup, a failed bundle leaves no .part, and the download cache has a cap."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from onnx_forge import bundle as bundle_mod
from onnx_forge import cache as cache_mod
from onnx_forge.app import create_app
from onnx_forge.jobs import JobManager

from .conftest import REPOS, TOKEN, FakeHF, convert_body, make_config, wait_for

GB = cache_mod.GB


def _dirs(cfg) -> None:
    for d in (cfg.jobs_dir, cfg.outputs_dir, cfg.tmp_dir, cfg.cache_dir):
        d.mkdir(parents=True, exist_ok=True)


def _sparse(path: Path, size: int) -> Path:
    """A file that reports `size` bytes without using the disk space."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("wb") as fh:
        fh.truncate(size)
    return path


def _model(root: Path, model_id: str, size: int, mtime: float | None = None) -> Path:
    folder = root / "hub" / cache_mod.model_folder(model_id)
    blob = _sparse(folder / "blobs" / "abc123", size)
    snap = folder / "snapshots" / "rev1"
    snap.mkdir(parents=True)
    (snap / "model.safetensors").symlink_to(blob)  # how huggingface_hub lays it out
    if mtime is not None:
        os.utime(folder, (mtime, mtime))
    return folder


def _job(cfg, job_id: str, status: str, model_id: str = "org/model", bundle: str | None = None, **extra) -> None:
    d = cfg.jobs_dir / job_id
    d.mkdir(parents=True, exist_ok=True)
    record = {
        "id": job_id, "created_at": "2026-12-01T10:00:00.000Z", "finished_at": None, "status": status,
        "request": {"model_id": model_id}, "steps": [], "result": {"bundle_name": bundle} if bundle else None,
        "bundle_deleted": False, **extra,
    }  # fmt: skip
    (d / "job.json").write_text(json.dumps(record), encoding="utf-8")
    (d / "log.jsonl").write_text('{"seq":1}\n', encoding="utf-8")
    (d / "request.json").write_text("{}", encoding="utf-8")


# ---------- startup cleanup ----------


def test_startup_removes_what_an_interrupted_job_left(tmp_path):
    cfg = make_config(tmp_path)
    _dirs(cfg)
    jid = "a" * 32
    _job(cfg, jid, "running")
    for sub in ("work", "home", "cwd"):
        (cfg.jobs_dir / jid / sub).mkdir()
    (cfg.jobs_dir / jid / "work" / "MODEL.onnx").write_bytes(b"\0" * 5000)

    JobManager(cfg).recover()

    left = sorted(p.name for p in (cfg.jobs_dir / jid).iterdir())
    assert left == ["job.json", "log.jsonl", "request.json"]  # the History entry stays, the scratch is gone
    assert json.loads((cfg.jobs_dir / jid / "job.json").read_text())["status"] == "failed"


def test_startup_removes_half_written_and_unreferenced_bundles(tmp_path):
    cfg = make_config(tmp_path)
    _dirs(cfg)
    _job(cfg, "b" * 32, "completed", bundle="KEEP_20261201-100000.zip")
    _job(cfg, "c" * 32, "completed", bundle="EVICTED_20261201-090000.zip", bundle_deleted=True)
    for name in ("KEEP_20261201-100000.zip", "EVICTED_20261201-090000.zip", "ORPHAN_20261201-110000.zip",
                 "HALF_20261201-120000.zip.part"):  # fmt: skip
        (cfg.outputs_dir / name).write_bytes(b"PK")

    JobManager(cfg).recover()

    assert sorted(p.name for p in cfg.outputs_dir.iterdir()) == ["KEEP_20261201-100000.zip"]


def test_startup_empties_the_temp_folder_without_following_links(tmp_path):
    cfg = make_config(tmp_path)
    _dirs(cfg)
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "precious.txt").write_text("keep me")
    (cfg.tmp_dir / "torch-xyz").mkdir()
    (cfg.tmp_dir / "torch-xyz" / "chunk.bin").write_bytes(b"\0" * 100)
    (cfg.tmp_dir / "stray.tmp").write_bytes(b"x")
    (cfg.tmp_dir / "link").symlink_to(outside, target_is_directory=True)

    JobManager(cfg).recover()

    assert list(cfg.tmp_dir.iterdir()) == []
    assert (outside / "precious.txt").read_text() == "keep me"  # a link is removed, never what it points to


def test_startup_still_starts_when_something_cannot_be_removed(tmp_path, monkeypatch):
    cfg = make_config(tmp_path)
    _dirs(cfg)
    jid = "e" * 32
    _job(cfg, jid, "running")
    (cfg.jobs_dir / jid / "work").mkdir()
    (cfg.tmp_dir / "locked.tmp").write_bytes(b"x")
    (cfg.outputs_dir / "ORPHAN_20261201-110000.zip").write_bytes(b"PK")

    def denied(*_a, **_k):
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr(Path, "unlink", denied)
    monkeypatch.setattr(cache_mod.shutil, "rmtree", lambda *_a, **_k: None)  # ignore_errors=True: silently leaves it

    JobManager(cfg).recover()  # must not raise

    assert json.loads((cfg.jobs_dir / jid / "job.json").read_text())["status"] == "failed"
    assert (cfg.tmp_dir / "locked.tmp").exists()  # left in place, startup carried on
    assert cache_mod.remove(cfg.tmp_dir / "locked.tmp") == 0  # and nothing is claimed as freed


def test_a_failed_bundle_leaves_no_part_file(client, config, monkeypatch):
    def disk_full(*_a, **_k):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(bundle_mod.zipfile.ZipFile, "writestr", disk_full)  # fails after the .part file exists
    job = client.post("/api/conversions", json=convert_body()).json()
    done = wait_for(client, job["id"], {"completed", "failed", "cancelled"})
    assert done["status"] == "failed"
    assert "No space left" in done["error"]["message"]
    assert list(config.outputs_dir.iterdir()) == []  # neither a .zip nor a .zip.part


# ---------- the cache cap ----------


def test_cache_size_counts_each_file_once(tmp_path):
    _model(tmp_path, "org/a", 3000)  # one blob, linked from a snapshot
    assert cache_mod.tree_size(tmp_path) == 3000


def test_least_recently_used_models_go_first_and_the_newest_stays(tmp_path):
    root = tmp_path / "hf"
    _model(root, "org/old", 4 * GB)
    _model(root, "org/mid", 4 * GB)
    _model(root, "org/new", 4 * GB)
    last_used = {
        "models--org--old": "2026-12-01T00:00:00Z",
        "models--org--mid": "2026-12-05T00:00:00Z",
        "models--org--new": "2026-12-09T00:00:00Z",
    }
    out = cache_mod.enforce_cap(root, 10 * GB, last_used)
    assert out["removed"] == ["models--org--old"]
    assert sorted(p.name for p in (root / "hub").iterdir()) == ["models--org--mid", "models--org--new"]

    out = cache_mod.enforce_cap(root, 1 * GB, last_used)  # the newest model alone is over the cap: it stays
    assert out["removed"] == ["models--org--mid"]
    assert [p.name for p in (root / "hub").iterdir()] == ["models--org--new"]


def test_models_without_history_count_as_oldest(tmp_path):
    root = tmp_path / "hf"
    _model(root, "org/known", 4 * GB)
    _model(root, "org/unknown", 4 * GB, mtime=time.time() + 3600)  # newer on disk, but no job ever used it
    cache_mod.enforce_cap(root, 5 * GB, {"models--org--known": "2026-12-01T00:00:00Z"})
    assert [p.name for p in (root / "hub").iterdir()] == ["models--org--known"]


def test_other_cache_data_goes_before_any_model(tmp_path):
    root = tmp_path / "hf"
    _model(root, "org/a", 4 * GB)
    _model(root, "org/b", 4 * GB)
    _sparse(root / "xet" / "chunks" / "c1", 3 * GB)
    out = cache_mod.enforce_cap(root, 9 * GB, {})
    assert out["removed"] == ["xet"]
    assert len(list((root / "hub").iterdir())) == 2


def test_unfinished_downloads_are_always_removed_and_zero_means_no_cap(tmp_path):
    root = tmp_path / "hf"
    _model(root, "org/a", 4 * GB)
    _model(root, "org/b", 4 * GB)
    _sparse(root / "hub" / "models--org--a" / "blobs" / "def456.incomplete", 1000)
    out = cache_mod.enforce_cap(root, 0, {})
    assert out["removed"] == []
    assert out["freed_bytes"] == 1000
    assert not list(root.rglob("*.incomplete"))
    assert len(list((root / "hub").iterdir())) == 2


# ---------- settings and API ----------


def _client(cfg) -> TestClient:
    return TestClient(
        create_app(cfg, hf_factory=lambda _s: FakeHF(REPOS)),
        base_url="http://localhost",
        headers={"Authorization": f"Bearer {TOKEN}"},
    )


def test_cache_limit_setting_defaults_to_10_gb_and_is_validated(client):
    assert client.get("/api/settings").json()["cache_limit_gb"] == 10
    for bad in (-1, 10.5, "10", True, 100_001):
        r = client.patch("/api/settings", json={"cache_limit_gb": bad})
        assert r.status_code == 422, bad
    assert client.patch("/api/settings", json={"cache_limit_gb": 0}).json()["cache_limit_gb"] == 0
    assert client.patch("/api/settings", json={"cache_limit_gb": 25}).json()["cache_limit_gb"] == 25


def test_a_hand_edited_limit_falls_back_to_the_default(tmp_path):
    cfg = make_config(tmp_path)
    _dirs(cfg)
    cfg.settings_path.write_text(json.dumps({"cache_limit_gb": "lots"}), encoding="utf-8")
    assert JobManager(cfg).cache_limit_bytes() == 10 * GB


def test_lowering_the_limit_applies_it_at_once_when_idle(tmp_path):
    cfg = make_config(tmp_path)
    with _client(cfg) as c:
        root = cfg.cache_dir / "hf"
        _model(root, "org/old", 6 * GB, mtime=time.time() - 3600)
        _model(root, "org/new", 6 * GB)
        assert c.get("/api/cache").json() == {"bytes": 12 * GB, "models": 2, "limit_bytes": 10 * GB}
        c.patch("/api/settings", json={"cache_limit_gb": 8})
        assert c.get("/api/cache").json() == {"bytes": 6 * GB, "models": 1, "limit_bytes": 8 * GB}
        assert (root / "hub" / "models--org--new").exists()


def test_clear_download_cache(tmp_path):
    cfg = make_config(tmp_path)
    with _client(cfg) as c:
        _model(cfg.cache_dir / "hf", "org/a", 2 * GB)
        _sparse(cfg.cache_dir / "hf" / "xet" / "c1", 1 * GB)
        r = c.delete("/api/cache")
        assert r.status_code == 200
        assert r.json()["freed_bytes"] == 3 * GB
        assert r.json()["bytes"] == 0
        assert c.get("/api/cache").json()["models"] == 0


def test_the_cache_is_left_alone_while_a_conversion_runs_and_capped_when_it_ends(tmp_path):
    cfg = make_config(tmp_path, ONNX_FORGE_MOCK_DELAY="0.3")
    with _client(cfg) as c:
        root = cfg.cache_dir / "hf"
        _model(root, "org/stale", 6 * GB, mtime=time.time() - 3600)
        job = c.post("/api/conversions", json=convert_body()).json()
        _model(root, "sentence-transformers/all-MiniLM-L12-v2", 6 * GB)  # what the running job downloaded

        assert c.delete("/api/cache").status_code == 409  # refused: the job may be downloading
        c.patch("/api/settings", json={"cache_limit_gb": 8})  # saved, but not applied mid-job
        assert (root / "hub" / "models--org--stale").exists()

        done = wait_for(c, job["id"], {"completed", "failed", "cancelled"})
        assert done["status"] == "completed"
        assert not (root / "hub" / "models--org--stale").exists()
        assert (root / "hub" / "models--sentence-transformers--all-MiniLM-L12-v2").exists()
        stream = c.get(f"/api/conversions/{job['id']}/events?after=0").text
        logs = [json.loads(line[5:]) for line in stream.splitlines() if line.startswith("data:")]
        assert any("Download cache was over its 8 GB limit" in str(ev.get("msg", "")) for ev in logs)


def test_no_conversion_starts_while_the_cache_is_being_cleaned(tmp_path):
    from onnx_forge.errors import ApiError
    from onnx_forge.models import ConversionRequest

    cfg = make_config(tmp_path)
    _dirs(cfg)
    jobs = JobManager(cfg)
    jobs._maintenance = True
    with pytest.raises(ApiError) as err:
        jobs.start(ConversionRequest(**convert_body()), {"revision": "r" * 40})
    assert err.value.code == "cache_busy"
    assert list(cfg.jobs_dir.iterdir()) == []  # refused before anything was written
