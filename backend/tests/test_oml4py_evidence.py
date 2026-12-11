"""Evidence from a real OML4Py 2.1.1 client: every text model Oracle itself preconfigures must pass our tokenizer gate.

The snapshot was produced on the owner's machine with ONNXPipelineConfig.show_preconfigured(). If this test fails, our
class-to-family table is rejecting a model Oracle has validated, which is exactly the mistake the table was too strict about
before this evidence existed.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from onnx_forge.eligibility import ModelTypes, TokenizerRules, architecture_check, detect_tokenizer
from onnx_forge.preconfigured import PreconfiguredCache

SNAPSHOT = json.loads((Path(__file__).parent / "data" / "oml4py_preconfigured_snapshot.json").read_text("utf-8"))
RULES = TokenizerRules.load()


def test_snapshot_is_what_the_owner_observed():
    assert "text" in SNAPSHOT["templates"], "the demo and this app use the 'text' template"
    assert len(SNAPSHOT["preconfigured"]) == 38
    assert "BAAI/bge-base-en-v1.5" in SNAPSHOT["preconfigured"]


@pytest.mark.parametrize("entry", SNAPSHOT["text_models"], ids=lambda e: e["model"])
def test_every_preconfigured_text_model_passes_the_tokenizer_gate(entry):
    tok_cfg = {"tokenizer_class": entry["tokenizer_class"]} if entry["tokenizer_class"] else {}
    found = detect_tokenizer(tok_cfg, {"model_type": entry["model_type"]}, RULES)
    assert found["family"] in RULES.families, f"{entry['model']} is on Oracle's preconfigured list but the gate rejects it"


@pytest.mark.parametrize("entry", SNAPSHOT["text_models"], ids=lambda e: e["model"])
def test_every_preconfigured_text_model_has_an_architecture_the_pinned_transformers_knows(entry):
    found = architecture_check({"model_type": entry["model_type"]}, ModelTypes.load())
    assert found is None or found["status"] == "pass", f"{entry['model']} is on Oracle's preconfigured list but is blocked"


def test_featured_models_are_all_preconfigured_by_oracle():
    featured = json.loads((Path(__file__).parents[1] / "onnx_forge" / "data" / "featured_models.json").read_text("utf-8"))
    ids = {m["id"].lower() for m in featured["models"]}
    assert ids <= {m.lower() for m in SNAPSHOT["preconfigured"]}


def test_the_preconfigured_badge_matches_ids_case_insensitively():
    class _Cfg:
        converter = "oml"

    cache = PreconfiguredCache(_Cfg())  # type: ignore[arg-type]
    assert cache.is_preconfigured("BAAI/bge-base-en-v1.5") is None  # unknown until the client has been asked
    cache.models = frozenset(m.lower() for m in SNAPSHOT["preconfigured"])
    assert cache.is_preconfigured("baai/BGE-base-en-v1.5") is True
    assert cache.is_preconfigured("Qwen/Qwen3-Embedding-0.6B") is False
