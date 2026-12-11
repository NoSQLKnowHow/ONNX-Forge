"""The list of checked models is remembered on the server, and models can be removed from it."""

from __future__ import annotations

from fastapi.testclient import TestClient

from onnx_forge.app import create_app
from onnx_forge.checked_store import CHECKED_LIMIT, CheckedModels

from .conftest import REPOS, TOKEN, FakeHF

GOOD, BAD, CUSTOM = "BAAI/bge-base-en-v1.5", "Qwen/Qwen3-Embedding-0.6B", "nomic-ai/nomic-embed-text-v1.5"


def check(client, model_id):
    return client.post("/api/eligibility", json={"model_id": model_id})


def listed(client):
    return [(m["model_id"], m["verdict"]) for m in client.get("/api/checked").json()["models"]]


def test_checks_are_remembered_newest_first_without_duplicates(client):
    assert listed(client) == []
    for m in (GOOD, BAD, GOOD):
        check(client, m)
    assert listed(client) == [(GOOD, "eligible"), (BAD, "not_eligible")]
    first = client.get("/api/checked").json()["models"][0]
    assert first["checked_at"].endswith("Z")
    assert first["checks"] and first["revision"]  # the whole report, so the screen can show it again


def test_a_failed_check_is_not_remembered(client):
    assert check(client, "nope/nothing").status_code == 404
    assert listed(client) == []


def test_the_list_survives_a_restart(config):
    def app():
        return TestClient(create_app(config, hf_factory=lambda _s: FakeHF(REPOS)), base_url="http://localhost",
                          headers={"Authorization": f"Bearer {TOKEN}"})  # fmt: skip

    with app() as c:
        check(c, BAD)
    with app() as c:
        assert listed(c) == [(BAD, "not_eligible")]


def test_remove_one(client):
    check(client, GOOD)
    check(client, BAD)
    assert client.delete(f"/api/checked/{BAD}").status_code == 204
    assert listed(client) == [(GOOD, "eligible")]
    assert client.delete(f"/api/checked/{BAD}").status_code == 204  # already gone: not an error


def test_remove_rejects_a_bad_id(client):
    r = client.delete("/api/checked/not a model")
    assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_model_id"


def test_remove_not_eligible_keeps_the_rest(client):
    for m in (GOOD, BAD, CUSTOM):
        check(client, m)
    r = client.delete("/api/checked", params={"verdict": "not_eligible"})
    assert r.json() == {"removed": 1}
    assert listed(client) == [(CUSTOM, "eligible_with_warnings"), (GOOD, "eligible")]


def test_clearing_needs_the_verdict(client):
    check(client, GOOD)
    assert client.delete("/api/checked").status_code == 422
    assert client.delete("/api/checked", params={"verdict": "eligible"}).status_code == 422
    assert listed(client) == [(GOOD, "eligible")]


def test_the_list_is_capped(config):
    store = CheckedModels(config)
    for i in range(CHECKED_LIMIT + 5):
        store.remember({"model_id": f"org/m{i}", "verdict": "eligible"})
    ids = [m["model_id"] for m in store.list()]
    assert len(ids) == CHECKED_LIMIT and ids[0] == f"org/m{CHECKED_LIMIT + 4}"


def test_a_damaged_file_does_not_break_the_list(config):
    config.ensure_dirs()
    (config.data_dir / "checked-models.json").write_text('{"models": [1, {"x": 2}, {"model_id": "a/b"}]}')
    assert [m["model_id"] for m in CheckedModels(config).list()] == ["a/b"]
    (config.data_dir / "checked-models.json").write_text("not json")
    assert CheckedModels(config).list() == []


def test_needs_the_token(config):
    with TestClient(create_app(config, hf_factory=lambda _s: FakeHF(REPOS)), base_url="http://localhost") as c:
        assert c.get("/api/checked").status_code == 401
        assert c.delete(f"/api/checked/{GOOD}").status_code == 401
