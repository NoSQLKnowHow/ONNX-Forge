"""Models whose weights live in a separate file, the layout real OML4Py conversions produce.

A real conversion of sentence-transformers/all-MiniLM-L12-v2 succeeded, then our own validation rejected it:
"Data of TensorProto ... should be stored in ..._0.data, but it doesn't exist or is not accessible". The checker had been
given an in-memory model, so it looked for the weights in the current directory instead of next to the graph.
Our mock model had no external weights, so no test could catch it.
"""

from __future__ import annotations

import json
import sys
import zipfile
from pathlib import Path

import pytest

onnx = pytest.importorskip("onnx")
np = pytest.importorskip("numpy")

from onnx import TensorProto, helper, numpy_helper  # noqa: E402

from onnx_forge.convert import mock_backend, validate  # noqa: E402


def write_model_with_external_weights(directory: Path, name: str = "MODEL", data_name: str = "MODEL_0.data") -> None:
    weights = numpy_helper.from_array(np.arange(2048, dtype=np.float32).reshape(256, 8), "embeddings.word_embeddings.weight")
    ids = helper.make_tensor_value_info("ids", TensorProto.INT64, [1])
    out = helper.make_tensor_value_info("emb", TensorProto.FLOAT, [1, 8])
    node = helper.make_node("Gather", ["embeddings.word_embeddings.weight", "ids"], ["emb"], axis=0)
    model = helper.make_model(
        helper.make_graph([node], "g", [ids], [out], [weights]), opset_imports=[helper.make_opsetid("", 17)]
    )
    model.ir_version = 8
    onnx.save_model(
        model, str(directory / f"{name}.onnx"), save_as_external_data=True,
        all_tensors_to_one_file=True, location=data_name, size_threshold=0,
    )  # fmt: skip


def make_archive(tmp_path: Path, *, listed_data: str = "MODEL_0.data", include_data: bool = True) -> Path:
    stage = tmp_path / "stage"
    stage.mkdir()
    write_model_with_external_weights(stage)
    archive = tmp_path / "MODEL.zip"
    with zipfile.ZipFile(archive, "w") as z:
        z.write(stage / "MODEL.onnx", "MODEL.onnx")
        if include_data:
            z.write(stage / "MODEL_0.data", listed_data if listed_data != "MODEL_0.data" else "MODEL_0.data")
        z.writestr("MODEL_external_data.json", json.dumps({"external_data_groups": [{"group_name": listed_data}]}))
    return archive


def test_an_archive_with_real_external_weights_passes_validation(tmp_path):
    logs = []
    report = validate.validate_artifact(
        make_archive(tmp_path), external_data=True, smoke_text="x", log=lambda lvl, m: logs.append(lvl), run_inference=False
    )
    assert report["artifact_bytes"] > 0
    assert "OK" in logs


def test_the_validation_does_not_depend_on_the_current_directory(tmp_path, monkeypatch):
    archive = make_archive(tmp_path)
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    monkeypatch.chdir(elsewhere)
    validate.validate_artifact(archive, external_data=True, smoke_text="x", log=lambda *_: None, run_inference=False)


def test_a_graph_pointing_at_weights_that_are_not_in_the_archive_is_still_rejected_and_explained(tmp_path):
    # The graph wants MODEL_0.data, but the manifest lists (and the archive holds) a differently named file.
    stage = tmp_path / "s"
    stage.mkdir()
    write_model_with_external_weights(stage)
    archive = tmp_path / "BAD.zip"
    with zipfile.ZipFile(archive, "w") as z:
        z.write(stage / "MODEL.onnx", "MODEL.onnx")
        z.write(stage / "MODEL_0.data", "other.data")
        z.writestr("MODEL_external_data.json", json.dumps({"external_data_groups": [{"group_name": "other.data"}]}))
    with pytest.raises(validate.ValidationError) as exc:
        validate.validate_artifact(archive, external_data=True, smoke_text="x", log=lambda *_: None, run_inference=False)
    assert "should be stored in" in str(exc.value) and "MODEL_0.data" in str(exc.value)
    assert "other.data" in str(exc.value), "the message lists the files that were next to the graph"


def test_a_single_file_model_with_embedded_weights_still_passes(tmp_path):
    p = tmp_path / "m.onnx"
    p.write_bytes(mock_backend._tiny_graph_bytes())
    assert validate.validate_artifact(p, external_data=False, smoke_text="x", log=lambda *_: None, run_inference=False)


def test_the_mock_now_makes_an_archive_like_the_real_one(tmp_path):
    class Em:
        def step(self, *a, **k): ...
        def log(self, *a, **k): ...

    req = {"model_id": "a/b", "target_name": "NAME", "external_data": True}
    out = mock_backend.run(req, tmp_path, Em(), 0)
    with zipfile.ZipFile(tmp_path / out["artifact"]) as z:
        assert sorted(z.namelist()) == ["NAME.onnx", "NAME_0.data", "NAME_external_data.json"]
        assert z.getinfo("NAME_0.data").file_size > 0
        assert json.loads(z.read("NAME_external_data.json"))["external_data_groups"] == [{"group_name": "NAME_0.data"}]
    assert not (tmp_path / "stage").exists(), "scratch files are cleaned up"
    report = validate.validate_artifact(
        tmp_path / out["artifact"], external_data=True, smoke_text="x", log=lambda *_: None, run_inference=False
    )
    assert report["artifact_bytes"] > 0


def test_normalization_warning_only_when_it_was_asked_for_and_the_length_is_wrong():
    passed = lambda n: {"status": "passed", "norm": n}  # noqa: E731
    assert validate.normalization_warning(True, passed(1.0)) is None
    assert validate.normalization_warning(True, passed(1.004)) is None
    assert "5.3" in validate.normalization_warning(True, passed(5.3))
    assert validate.normalization_warning(False, passed(5.3)) is None, "no warning when normalization was not requested"
    assert validate.normalization_warning(True, {"status": "skipped"}) is None, "nothing measured, nothing to warn about"
    assert validate.normalization_warning(True, {"status": "passed"}) is None


def test_numpy_and_onnx_are_available_in_the_image_that_runs_this():
    assert "numpy" in sys.modules and "onnx" in sys.modules
