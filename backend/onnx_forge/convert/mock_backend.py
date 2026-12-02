"""MOCK converter. It produces a tiny placeholder model so the UI and API can be exercised
without the OML4Py client. Its output is NOT a usable embedding model, and the app labels
every job it runs as mock. Selected only with ONNX_FORGE_CONVERTER=mock."""

from __future__ import annotations

import json
import shutil
import time
import zipfile
from pathlib import Path
from typing import Any


def _model():
    """A tiny valid model with a weight tensor, or None when the onnx package is not installed."""
    try:
        import numpy as np  # noqa: PLC0415
        from onnx import TensorProto, helper, numpy_helper  # noqa: PLC0415
    except ImportError:
        return None
    x = helper.make_tensor_value_info("input", TensorProto.FLOAT, [1, 8])
    y = helper.make_tensor_value_info("embedding", TensorProto.FLOAT, [1, 8])
    bias = numpy_helper.from_array(np.zeros((1, 8), dtype=np.float32), "mock_weights")
    node = helper.make_node("Add", ["input", "mock_weights"], ["embedding"])
    graph = helper.make_graph([node], "onnx_forge_mock", [x], [y], [bias])
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 8
    return model


def _tiny_graph_bytes() -> bytes:
    model = _model()
    return model.SerializeToString() if model is not None else b"MOCK-ONNX-PLACEHOLDER"


def _write_external_model(directory: Path, name: str, data_name: str) -> None:
    """Write <name>.onnx whose weights live in a separate <data_name> file, the layout OML4Py's archive has."""
    model = _model()
    if model is None:
        (directory / f"{name}.onnx").write_bytes(b"MOCK-ONNX-PLACEHOLDER")
        (directory / data_name).write_bytes(b"\x00" * 1024)
        return
    import onnx  # noqa: PLC0415

    onnx.save_model(
        model, str(directory / f"{name}.onnx"), save_as_external_data=True,
        all_tensors_to_one_file=True, location=data_name, size_threshold=0,
    )  # fmt: skip


def run(req: dict[str, Any], out_dir: Path, emit, delay: float) -> dict[str, Any]:
    emit.log("WARN", "MOCK converter in use. This output is a placeholder, not a real embedding model.")
    emit.step("dry_run", "start")
    time.sleep(delay)
    emit.log("INFO", f"Pretending to load {req['model_id']}")
    emit.step("dry_run", "done")

    emit.step("export", "start")
    time.sleep(delay)
    name = req["target_name"]
    out_dir.mkdir(parents=True, exist_ok=True)
    if req["external_data"]:
        data_name = f"{name}_0.data"
        manifest_name = f"{name}_external_data.json"
        artifact = out_dir / f"{name}.zip"
        stage = out_dir / "stage"
        stage.mkdir()
        _write_external_model(stage, name, data_name)
        with zipfile.ZipFile(artifact, "w", zipfile.ZIP_STORED) as z:
            z.write(stage / f"{name}.onnx", f"{name}.onnx")
            z.write(stage / data_name, data_name)
            z.writestr(manifest_name, json.dumps({"external_data_groups": [{"group_name": data_name}]}))
        shutil.rmtree(stage)
    else:
        artifact = out_dir / f"{name}.onnx"
        artifact.write_bytes(_tiny_graph_bytes())
    time.sleep(delay)
    emit.log("OK", f"Wrote {artifact.name}")
    emit.step("export", "done")
    return {"artifact": artifact.name, "mock": True, "dimensions_hint": 8}
