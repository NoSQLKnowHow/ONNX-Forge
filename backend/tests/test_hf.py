from __future__ import annotations

import asyncio
import json

import httpx
import pytest

from onnx_forge.hf import MAX_FILE_BYTES, HFClient, HFError


def client_for(handler, **kw) -> HFClient:
    return HFClient(transport=httpx.MockTransport(handler), **kw)


def run(coro):
    return asyncio.run(coro)


def test_invalid_ids_never_touch_the_network():
    calls = []
    c = client_for(lambda r: calls.append(r) or httpx.Response(200, json={}))
    for bad in ("../etc/passwd", "a b/c", "x/y?z", ""):
        with pytest.raises(HFError) as exc:
            run(c.model_info(bad))
        assert exc.value.status == 422
    with pytest.raises(HFError):
        run(c.file_json("a/b", "config.json", "not-a-sha"))
    with pytest.raises(HFError):
        run(c.file_json("a/b", "../config.json", "a" * 40))
    assert calls == []


@pytest.mark.parametrize(
    ("status", "code"), [(401, "hf_no_access"), (403, "hf_no_access"), (404, "hf_not_found"), (500, "hf_error")]
)
def test_model_info_error_mapping(status, code):
    c = client_for(lambda r: httpx.Response(status))
    with pytest.raises(HFError) as exc:
        run(c.model_info("a/b"))
    assert exc.value.code == code


def test_no_access_is_reported_as_not_found_to_the_browser():
    c = client_for(lambda r: httpx.Response(401))
    with pytest.raises(HFError) as exc:
        run(c.model_info("a/b"))
    assert exc.value.status == 404


def test_missing_repo_message_covers_typos_and_gating():
    c = client_for(lambda r: httpx.Response(401))
    with pytest.raises(HFError) as exc:
        run(c.model_info("a/b"))
    assert "spelling" in exc.value.message and "gated" in exc.value.message


def test_token_is_sent_only_when_set():
    seen = []
    c = client_for(
        lambda r: seen.append(r.headers.get("authorization")) or httpx.Response(200, json={"sha": "a" * 40}), token="hf_abc"
    )
    run(c.model_info("a/b"))
    c2 = client_for(lambda r: seen.append(r.headers.get("authorization")) or httpx.Response(200, json={"sha": "a" * 40}))
    run(c2.model_info("a/b"))
    assert seen == ["Bearer hf_abc", None]


def test_requests_go_to_huggingface_only_and_ids_are_encoded():
    urls = []
    c = client_for(lambda r: urls.append(str(r.url)) or httpx.Response(200, json={"sha": "a" * 40}))
    run(c.model_info("BAAI/bge-base-en-v1.5"))
    assert urls == ["https://huggingface.co/api/models/BAAI/bge-base-en-v1.5?blobs=true"]


def test_unreadable_or_wrong_shaped_bodies_are_errors():
    with pytest.raises(HFError):
        run(client_for(lambda r: httpx.Response(200, content=b"<html>")).model_info("a/b"))
    with pytest.raises(HFError):
        run(client_for(lambda r: httpx.Response(200, json=[1, 2])).model_info("a/b"))


def test_file_json_roundtrip_missing_and_oversized():
    rev = "a" * 40
    ok = client_for(lambda r: httpx.Response(200, content=json.dumps({"model_type": "bert"}).encode()))
    assert run(ok.file_json("a/b", "config.json", rev)) == {"model_type": "bert"}
    assert run(client_for(lambda r: httpx.Response(404)).file_json("a/b", "config.json", rev)) is None
    assert run(client_for(lambda r: httpx.Response(200, content=b"not json")).file_json("a/b", "config.json", rev)) is None
    assert run(client_for(lambda r: httpx.Response(200, content=b"[1]")).file_json("a/b", "config.json", rev)) is None
    big = client_for(lambda r: httpx.Response(200, content=b" " * (MAX_FILE_BYTES + 10)))
    with pytest.raises(HFError, match="larger than expected"):
        run(big.file_json("a/b", "config.json", rev))


def test_network_failure_is_reported_without_details():
    def boom(request):
        raise httpx.ConnectError("secret internal host details")

    with pytest.raises(HFError) as exc:
        run(client_for(boom).model_info("a/b"))
    assert exc.value.code == "hf_unreachable"
    assert "secret" not in exc.value.message


# ---- whoami: validating a token (issue #9) ----
def test_whoami_sends_the_token_and_reads_name_and_role():
    seen = {}

    def handler(r):
        seen["auth"] = r.headers.get("authorization")
        seen["path"] = r.url.path
        return httpx.Response(200, json={"name": "alice", "auth": {"accessToken": {"role": "read"}}})

    assert run(client_for(handler, token="hf_abc").whoami()) == {"name": "alice", "role": "read"}
    assert seen == {"auth": "Bearer hf_abc", "path": "/api/whoami-v2"}


def test_whoami_rejected_token_is_a_400_not_a_401():
    # A 401 from ONNX Forge's own API would log the user out of the UI, so a bad HF token must map to something else.
    with pytest.raises(HFError) as exc:
        run(client_for(lambda r: httpx.Response(401, json={"error": "Invalid username or password."})).whoami())
    assert (exc.value.code, exc.value.status) == ("hf_token_invalid", 400)


def test_whoami_tolerates_unexpected_shapes():
    assert run(client_for(lambda r: httpx.Response(200, json={"name": 3, "auth": "x"})).whoami()) == {"name": None, "role": None}
    for resp in (httpx.Response(200, json=[1]), httpx.Response(200, content=b"not json"), httpx.Response(503)):
        with pytest.raises(HFError):
            run(client_for(lambda r, resp=resp: resp).whoami())
