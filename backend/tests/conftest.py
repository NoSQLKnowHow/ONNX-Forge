from __future__ import annotations

import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from onnx_forge.app import create_app
from onnx_forge.config import AppConfig
from onnx_forge.hf import HFError

TOKEN = "t" * 40
MB = 1024 * 1024


def make_repo(
    *,
    tokenizer_class: str | None = "BertTokenizer",
    model_type: str = "bert",
    auto_map: bool = False,
    size: int = 200 * MB,
    license_: str | None = "mit",
    embedding: bool = True,
    files: list[str] | None = None,
    hidden: int = 768,
    max_pos: int = 512,
    sha: str = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",  # pragma: allowlist secret
) -> dict[str, Any]:
    names = (
        files if files is not None else ["config.json", "tokenizer_config.json", "tokenizer.json", "vocab.txt", "modules.json"]
    )
    sib = [{"rfilename": n} for n in names]
    sib.append({"rfilename": "model.safetensors", "size": size})
    cfg: dict[str, Any] = {"model_type": model_type, "hidden_size": hidden, "max_position_embeddings": max_pos}
    if auto_map:
        cfg["auto_map"] = {"AutoModel": "modeling.Custom"}
    tok: dict[str, Any] = {}
    if tokenizer_class:
        tok["tokenizer_class"] = tokenizer_class
    info: dict[str, Any] = {
        "sha": sha, "siblings": sib, "tags": ["sentence-transformers"] if embedding else ["clip"],
        "downloads": 1234, "likes": 5, "lastModified": "2026-01-01T00:00:00.000Z",
    }  # fmt: skip
    if license_:
        info["cardData"] = {"license": license_}
    if embedding:
        info["pipeline_tag"] = "feature-extraction"
    return {"info": info, "files": {"config.json": cfg, "tokenizer_config.json": tok}}


class FakeHF:
    def __init__(self, repos: dict[str, dict[str, Any]]) -> None:
        self.repos = repos
        self.closed = False

    async def model_info(self, model_id: str) -> dict[str, Any]:
        if model_id not in self.repos:
            raise HFError("hf_not_found", "Model not found on Hugging Face.", 404)
        return self.repos[model_id]["info"]

    async def file_json(self, model_id: str, filename: str, revision: str) -> dict[str, Any] | None:
        return self.repos[model_id]["files"].get(filename)

    async def __aenter__(self) -> FakeHF:
        return self

    async def __aexit__(self, *exc_info: object) -> None:
        self.closed = True


REPOS = {
    "BAAI/bge-base-en-v1.5": make_repo(),
    "intfloat/multilingual-e5-base": make_repo(tokenizer_class="XLMRobertaTokenizer", model_type="xlm-roberta", max_pos=514),
    "sentence-transformers/all-mpnet-base-v2": make_repo(tokenizer_class="MPNetTokenizer", model_type="mpnet"),
    # A real embedding model whose tokenizer (Qwen2) is not one of Oracle's supported families.
    "Qwen/Qwen3-Embedding-0.6B": make_repo(tokenizer_class="Qwen2Tokenizer", model_type="qwen3"),
    "nomic-ai/nomic-embed-text-v1.5": make_repo(auto_map=True),
    "big/model-large": make_repo(size=900 * MB),
}


def make_config(tmp_path: Path, **over: Any) -> AppConfig:
    base = {
        "ONNX_FORGE_DATA_DIR": str(tmp_path / "data"),
        "ONNX_FORGE_TOKEN": TOKEN,
        "ONNX_FORGE_CONVERTER": "mock",
        "ONNX_FORGE_MOCK_DELAY": "0.05",
    }
    base.update({k: str(v) for k, v in over.items()})
    return AppConfig.from_env(base)


@pytest.fixture
def config(tmp_path: Path) -> AppConfig:
    return make_config(tmp_path)


@pytest.fixture
def client(config: AppConfig):
    app = create_app(config, hf_factory=lambda _settings: FakeHF(REPOS))
    with TestClient(app, base_url="http://localhost", headers={"Authorization": f"Bearer {TOKEN}"}) as c:
        yield c


def wait_for(client: TestClient, job_id: str, statuses: set[str], timeout: float = 20.0) -> dict[str, Any]:
    end = time.time() + timeout
    while time.time() < end:
        job = client.get(f"/api/conversions/{job_id}").json()
        if job["status"] in statuses:
            return job
        time.sleep(0.05)
    raise AssertionError(f"job {job_id} did not reach {statuses}; last status {job['status']}")


def convert_body(**over: Any) -> dict[str, Any]:
    body = {
        "model_id": "BAAI/bge-base-en-v1.5", "target_name": "BGE_BASE", "max_sequence_length": 512,
        "normalize": True, "quantization": "none", "external_data": True,
    }  # fmt: skip
    body.update(over)
    return body
