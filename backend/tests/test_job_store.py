"""Issue #18: one small record per job, a one-time migration from jobs.json, and incremental log reads."""

from __future__ import annotations

import json

import pytest

from onnx_forge.errors import ApiError
from onnx_forge.jobs import JobManager

from .conftest import make_config


def _job(i: int, status: str = "completed") -> dict:
    return {"id": f"{i:032x}", "created_at": f"2026-01-0{i}T00:00:00Z", "status": status, "steps": [], "bundle_deleted": False}


@pytest.fixture
def jm(tmp_path) -> JobManager:
    cfg = make_config(tmp_path)
    cfg.ensure_dirs()
    return JobManager(cfg)


def test_each_job_has_its_own_record(jm):
    for i in (1, 2, 3):
        jm._save(_job(i))
    assert [j["id"] for j in jm.list_jobs()] == [f"{i:032x}" for i in (3, 2, 1)]  # newest first
    jm._update(f"{2:032x}", lambda j: j.update(status="failed"))
    assert jm.get(f"{2:032x}")["status"] == "failed"
    assert jm.get(f"{1:032x}")["status"] == "completed"  # untouched
    assert not jm.config.jobs_path.exists()  # no shared file any more


def test_get_rejects_unknown_and_malformed_ids(jm):
    for bad in ("f" * 32, "../../etc", "A" * 32):
        with pytest.raises(ApiError) as exc:
            jm.get(bad)
        assert exc.value.status == 404


def test_delete_removes_the_record_with_the_job_folder(jm):
    jm._save(_job(1))
    jm.delete(f"{1:032x}")
    assert jm.list_jobs() == []
    assert not (jm.config.jobs_dir / f"{1:032x}").exists()


def test_corrupt_record_is_skipped_not_fatal(jm):
    jm._save(_job(1))
    bad = jm.config.jobs_dir / f"{2:032x}"
    bad.mkdir()
    (bad / "job.json").write_text("{not json")
    assert [j["id"] for j in jm.list_jobs()] == [f"{1:032x}"]


def test_legacy_jobs_json_is_migrated_once_and_kept(tmp_path):
    cfg = make_config(tmp_path)
    cfg.ensure_dirs()
    legacy = {"jobs": [_job(1), _job(2, "running"), {"id": "../evil", "created_at": "x"}]}
    cfg.jobs_path.write_text(json.dumps(legacy))

    jm = JobManager(cfg)
    assert sorted(j["id"] for j in jm.list_jobs()) == [f"{1:032x}", f"{2:032x}"]  # the unsafe id is ignored
    assert not cfg.jobs_path.exists()
    assert json.loads((cfg.data_dir / "jobs.json.migrated").read_text()) == legacy  # kept for inspection

    jm._update(f"{1:032x}", lambda j: j.update(status="failed"))
    JobManager(cfg)  # a second start must not re-import or overwrite anything
    assert jm.get(f"{1:032x}")["status"] == "failed"


def test_tail_events_reads_only_new_whole_lines(jm):
    job_id = f"{1:032x}"
    (jm.config.jobs_dir / job_id).mkdir()
    log = jm.config.jobs_dir / job_id / "log.jsonl"
    jm._emit(job_id, {"type": "log", "msg": "one"})
    jm._emit(job_id, {"type": "log", "msg": "two"})

    events, offset = jm.tail_events(job_id)
    assert [e["msg"] for e in events] == ["one", "two"]
    assert jm.tail_events(job_id, offset) == ([], offset)  # nothing new: nothing re-read

    with log.open("a", encoding="utf-8") as fh:
        fh.write('{"seq": 3, "type": "log", "msg": "thr')  # a line still being written
    assert jm.tail_events(job_id, offset) == ([], offset)  # not consumed yet
    with log.open("a", encoding="utf-8") as fh:
        fh.write('ee"}\n')
    events, offset = jm.tail_events(job_id, offset)
    assert [e["msg"] for e in events] == ["three"]
    assert [e["seq"] for e in jm.read_events(job_id, after_seq=1)] == [2, 3]
