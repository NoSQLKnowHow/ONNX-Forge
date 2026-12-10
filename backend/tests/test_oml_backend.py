"""The real-conversion code path, run against a fake `oml` so its steps, arguments and messages are tested.

The first run on the real client showed that building an ONNXPipeline downloads and loads nothing (it took under a second);
OML4Py does that inside export2file. The dry run therefore only builds the pipeline and checks the tokenizer.
"""

from __future__ import annotations

import sys
import types
from pathlib import Path

import pytest

from onnx_forge.convert import oml_backend


class Emitter:
    def __init__(self) -> None:
        self.steps: list[tuple[str, str]] = []
        self.logs: list[tuple[str, str]] = []

    def step(self, key, status, note=""):
        self.steps.append((key, status))

    def log(self, level, msg):
        self.logs.append((level, msg))

    def messages(self) -> str:
        return "\n".join(m for _, m in self.logs)


def req(**over):
    base = {
        "model_id": "BAAI/bge-base-en-v1.5", "target_name": "BGE", "max_sequence_length": 512, "normalize": True,
        "quantization": "none", "external_data": False, "distance_metric": "COSINE", "do_lower_case": True,
        "languages": [], "smoke_text": "hi", "trust_remote_code": False, "revision": "a" * 40,
    }  # fmt: skip
    base.update(over)
    return base


@pytest.fixture
def fake_oml(monkeypatch):
    calls = {"template": None, "pipeline": None, "export": None}

    class Config:
        @classmethod
        def from_template(cls, name, **kwargs):
            calls["template"] = (name, kwargs)
            return "CONFIG"

    class Pipeline:
        def __init__(self, model_name, config):
            calls["pipeline"] = (model_name, config)
            self.touch = True

        def export2file(self, name, output_dir):
            calls["export"] = (name, output_dir)
            suffix = ".zip" if calls["template"][1]["use_external_data"] else ".onnx"
            (Path(output_dir) / f"{name}{suffix}").write_bytes(b"x")

        def summary(self):
            return "summary"

    pkg = types.ModuleType("oml")
    utils = types.ModuleType("oml.utils")
    utils.ONNXPipeline, utils.ONNXPipelineConfig = Pipeline, Config
    monkeypatch.setitem(sys.modules, "oml", pkg)
    monkeypatch.setitem(sys.modules, "oml.utils", utils)
    return calls


@pytest.fixture
def fake_tokenizer(monkeypatch):
    seen = {}

    class AutoTokenizer:
        @staticmethod
        def from_pretrained(model_id, **kwargs):
            seen["args"] = (model_id, kwargs)
            if seen.get("fail"):
                raise OSError("tokenizer files not found")
            return types.SimpleNamespace()

    mod = types.ModuleType("transformers")
    mod.AutoTokenizer = AutoTokenizer
    monkeypatch.setitem(sys.modules, "transformers", mod)
    return seen


def test_happy_path_steps_and_artifact(fake_oml, fake_tokenizer, tmp_path):
    em = Emitter()
    out = oml_backend.run(req(), tmp_path, em)
    assert out == {"artifact": "BGE.onnx", "mock": False}
    assert em.steps == [("dry_run", "start"), ("dry_run", "done"), ("export", "start"), ("export", "done")]
    assert fake_oml["export"][0] == "BGE"


def test_the_dry_run_no_longer_claims_the_model_was_loaded(fake_oml, fake_tokenizer, tmp_path):
    em = Emitter()
    oml_backend.run(req(), tmp_path, em)
    text = em.messages()
    assert "Model and tokenizer loaded" not in text, "building the pipeline loads nothing; the log must not say it does"
    assert "downloads and loads the model itself in the next step" in text
    assert "Tokenizer loaded" in text


def test_arguments_match_the_demo_and_the_decisions(fake_oml, fake_tokenizer, tmp_path):
    oml_backend.run(
        req(quantization="int8", external_data=True, distance_metric="DOT", languages=["en"], do_lower_case=False),
        tmp_path,
        Emitter(),
    )
    name, kw = fake_oml["template"]
    assert name == "text"
    assert kw["max_seq_length"] == 512
    assert kw["distance_metrics"] == ["DOT"]
    assert kw["quantize_model"] is True
    assert kw["use_external_data"] is True
    assert kw["do_lower_case"] is False
    assert kw["languages"] == ["en"]
    assert kw["use_float16"] is False, "FP16 is not offered (D20)"
    assert kw["post_processors"] == [{"name": "Pooling", "type": "mean"}, {"name": "Normalize"}]
    assert fake_oml["pipeline"] == ("BAAI/bge-base-en-v1.5", "CONFIG")


def test_normalize_off_drops_only_the_normalize_step(fake_oml, fake_tokenizer, tmp_path):
    oml_backend.run(req(normalize=False), tmp_path, Emitter())
    assert fake_oml["template"][1]["post_processors"] == [{"name": "Pooling", "type": "mean"}]


def test_external_data_expects_a_zip(fake_oml, fake_tokenizer, tmp_path):
    assert oml_backend.run(req(external_data=True), tmp_path, Emitter())["artifact"] == "BGE.zip"


def test_a_tokenizer_that_will_not_load_stops_the_job_before_the_big_download(fake_oml, fake_tokenizer, tmp_path):
    fake_tokenizer["fail"] = True
    with pytest.raises(oml_backend.DryRunFailed, match="could not be loaded"):
        oml_backend.run(req(), tmp_path, Emitter())
    assert fake_oml["export"] is None, "export2file (the download) must not start"


def test_the_custom_code_opt_in_is_passed_to_the_tokenizer_check_only_when_ticked(fake_oml, fake_tokenizer, tmp_path):
    oml_backend.run(req(), tmp_path, Emitter())
    assert fake_tokenizer["args"][1]["trust_remote_code"] is False
    oml_backend.run(req(trust_remote_code=True), tmp_path, Emitter())
    assert fake_tokenizer["args"][1]["trust_remote_code"] is True


def test_the_tokenizer_check_is_pinned_to_the_revision_that_was_reviewed(fake_oml, fake_tokenizer, tmp_path):
    oml_backend.run(req(revision="b" * 40), tmp_path, Emitter())
    assert fake_tokenizer["args"][1]["revision"] == "b" * 40


def test_a_missing_transformers_package_only_skips_the_tokenizer_check(fake_oml, monkeypatch, tmp_path):
    monkeypatch.setitem(sys.modules, "transformers", None)
    em = Emitter()
    oml_backend.run(req(), tmp_path, em)
    assert any(level == "WARN" and "tokenizer check was skipped" in m for level, m in em.logs)


def test_missing_output_lists_what_was_found(fake_oml, fake_tokenizer, tmp_path, monkeypatch):
    def no_file(self, name, output_dir):
        (Path(output_dir) / "other.txt").write_text("x")

    sys.modules["oml.utils"].ONNXPipeline.export2file = no_file
    with pytest.raises(RuntimeError, match=r"BGE\.onnx was not found.*other\.txt"):
        oml_backend.run(req(), tmp_path, Emitter())


def test_without_oml_the_converter_says_how_to_fix_it(monkeypatch, tmp_path):
    monkeypatch.setitem(sys.modules, "oml", None)
    monkeypatch.setitem(sys.modules, "oml.utils", None)
    with pytest.raises(oml_backend.ConverterUnavailable, match="vendor"):
        oml_backend.run(req(), tmp_path, Emitter())


def test_einops_is_installed_because_nomic_needs_it():
    backend = Path(__file__).resolve().parents[1]
    assert "einops" in (backend / "requirements.in").read_text()  # what we ask for
    assert "\neinops==" in (backend / "requirements.txt").read_text()  # what the image installs
