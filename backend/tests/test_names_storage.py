from __future__ import annotations

import json
import os
import threading

import pytest

from onnx_forge.names import safe_download_name, sanitize_target_name, valid_model_id, valid_target_name
from onnx_forge.storage import JsonStore


@pytest.mark.parametrize("value", ["BAAI/bge-base-en-v1.5", "bert-base-uncased", "a/b", "org/name_with.dots-and_dash"])
def test_valid_model_ids(value):
    assert valid_model_id(value)


@pytest.mark.parametrize(
    "value",
    [
        "",
        "../etc/passwd",
        "a/../b",
        "a//b",
        "a/b/c",
        "a b/c",
        "-bad/x",
        ".hidden/x",
        "x/y?z=1",
        "x/y#frag",
        "a\\b",
        "a/b\n",
        "x" * 200,
    ],
)
def test_invalid_model_ids(value):
    assert not valid_model_id(value)


@pytest.mark.parametrize("value", ["BGE_BASE", "A", "X1_$#", "A" * 128])
def test_valid_target_names(value):
    assert valid_target_name(value)


@pytest.mark.parametrize("value", ["", "bge", "1ABC", "_ABC", "A" * 129, "A B", "A;DROP", "A'B", 'A"B', "A-B", "A\n"])
def test_invalid_target_names(value):
    assert not valid_target_name(value)


def test_sanitize_target_name():
    # Only the part after the slash is used; the organization is left out.
    assert sanitize_target_name("BAAI/bge-base-en-v1.5") == "BGE_BASE_EN_V1_5"
    assert sanitize_target_name("sentence-transformers/all-MiniLM-L12-v2") == "ALL_MINILM_L12_V2"
    assert sanitize_target_name("BAAI/bge-base-en-v1.5", int8=True) == "BGE_BASE_EN_V1_5_INT8"
    assert sanitize_target_name("no-org-model") == "NO_ORG_MODEL"
    assert sanitize_target_name("org/9lives").startswith("M_")
    assert valid_target_name(sanitize_target_name("a" * 200 + "/" + "b" * 200, int8=True))


def test_safe_download_name():
    assert safe_download_name('a/b";x.zip') == "a_b__x.zip"
    assert safe_download_name("") == "download"


def test_store_roundtrip_and_atomic(tmp_path):
    s = JsonStore(tmp_path / "x.json", lambda: {"n": 0}, private=True)
    assert s.read() == {"n": 0}
    s.update(lambda d: d.update(n=5))
    assert s.read() == {"n": 5}
    assert oct(os.stat(tmp_path / "x.json").st_mode & 0o777) == "0o600"
    assert not list(tmp_path.glob("*.tmp"))


def test_store_recovers_from_corrupt_file(tmp_path):
    p = tmp_path / "x.json"
    p.write_text("{not json")
    s = JsonStore(p, lambda: {"ok": True})
    assert s.read() == {"ok": True}
    assert (tmp_path / "x.json.corrupt").exists()


def test_store_concurrent_updates_do_not_lose_writes(tmp_path):
    s = JsonStore(tmp_path / "c.json", lambda: {"n": 0})

    def bump():
        for _ in range(50):
            s.update(lambda d: d.update(n=d["n"] + 1))

    threads = [threading.Thread(target=bump) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert json.loads((tmp_path / "c.json").read_text())["n"] == 200
