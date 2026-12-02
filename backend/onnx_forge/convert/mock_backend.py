"""MOCK converter. It produces a tiny placeholder model so the UI and API can be exercised
without Oracle's OML4Py image. Its output is NOT a usable embedding model, and the app labels
every job it runs as mock. Selected only with ONNX_FORGE_CONVERTER=mock."""

from __future__ import annotations

import json
import time
import zipfile
from pathlib import Path
from typing import Any


def _tiny_graph_bytes() -> bytes:
    try:
        import onnx  # noqa: PLC0415
        from onnx import TensorProto, helper  # noqa: PLC0415

        x = helper.make_tensor_value_info("input", TensorProto.FLOAT, [1, 8])
        y = helper.make_tensor_value_info("embedding", TensorProto.FLOAT, [1, 8])
        node = helper.make_node("Identity", ["input"], ["embedding"])
        graph = helper.make_graph([node], "onnx_forge_mock", [x], [y])
        model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
        model.ir_version = 8
        onnx.checker.check_model(model)
        return model.SerializeToString()
    except ImportError:
        return b"MOCK-ONNX-PLACEHOLDER"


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
    graph = _tiny_graph_bytes()
    if req["external_data"]:
        data_name = f"{name}_weights_0.bin"
        manifest_name = f"{name}_external_data.json"
        artifact = out_dir / f"{name}.zip"
        with zipfile.ZipFile(artifact, "w", zipfile.ZIP_STORED) as z:
            z.writestr(f"{name}.onnx", graph)
            z.writestr(data_name, b"\x00" * 1024)
            z.writestr(manifest_name, json.dumps({"external_data_groups": [{"group_name": data_name}]}))
    else:
        artifact = out_dir / f"{name}.onnx"
        artifact.write_bytes(graph)
    time.sleep(delay)
    emit.log("OK", f"Wrote {artifact.name}")
    emit.step("export", "done")
    return {"artifact": artifact.name, "mock": True, "dimensions_hint": 8}
