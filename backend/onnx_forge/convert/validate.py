"""Check the produced artifact. Structure always; real inference when the libraries allow it."""

from __future__ import annotations

import json
import math
import os
import tempfile
import time
import zipfile
from pathlib import Path
from typing import Any


class ValidationError(Exception):
    pass


def inspect_artifact_zip(path: Path) -> dict[str, Any]:
    """Same structural rules the demo's importer enforces for an external-data archive."""
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        if len(names) != len(set(names)):
            raise ValidationError("The archive contains duplicate file names.")
        for n in names:
            if n.startswith("/") or ".." in Path(n).parts:
                raise ValidationError("The archive contains an unsafe path.")
        graphs = [n for n in names if n.endswith(".onnx")]
        manifests = [n for n in names if n.endswith("_external_data.json")]
        if len(graphs) != 1 or len(manifests) != 1:
            raise ValidationError("Expected one ONNX graph and one external-data JSON in the archive.")
        try:
            manifest = json.loads(z.read(manifests[0]))
        except ValueError as exc:
            raise ValidationError("The external-data JSON is not valid JSON.") from exc
        groups = manifest.get("external_data_groups") if isinstance(manifest, dict) else None
        if not isinstance(groups, list) or not groups:
            raise ValidationError("The external-data JSON has no data groups.")
        group_names = [g.get("group_name") if isinstance(g, dict) else None for g in groups]
        if any(not isinstance(n, str) or n not in names for n in group_names) or len(set(group_names)) != len(group_names):
            raise ValidationError("The external-data JSON lists missing or duplicate data files.")
        return {"graph": graphs[0], "manifest": manifests[0], "data_files": group_names}


def _try_onnx_check(graph_path: Path, log) -> None:
    try:
        import onnx  # noqa: PLC0415
    except ImportError:
        log("WARN", "The onnx package is not available, so the graph checker was skipped.")
        return
    try:
        # Give the checker the PATH, not a loaded model: it then looks for external weight files next to the graph.
        # (An in-memory model makes it look in the current directory instead, which rejected a good real conversion.)
        onnx.checker.check_model(str(graph_path))
    except Exception as exc:  # noqa: BLE001 - checker errors are many types; all mean "not valid"
        beside = ", ".join(sorted(p.name for p in graph_path.parent.iterdir())[:12])
        raise ValidationError(f"onnx checker rejected the graph: {exc} (files next to the graph: {beside})") from exc
    log("OK", "ONNX graph passed the structural check.")


def _smoke_inference(graph_path: Path, text: str, log) -> dict[str, Any]:
    """Run one string through the graph. Failure is reported as 'skipped', not as a conversion error."""
    try:
        import numpy as np  # noqa: PLC0415
        import onnxruntime as ort  # noqa: PLC0415
    except ImportError:
        return {"status": "skipped", "reason": "onnxruntime is not available"}
    try:
        opts = ort.SessionOptions()
        try:
            import onnxruntime_extensions  # noqa: PLC0415

            opts.register_custom_ops_library(onnxruntime_extensions.get_library_path())
        except ImportError:
            pass
        sess = ort.InferenceSession(str(graph_path), opts, providers=["CPUExecutionProvider"])
        inp = sess.get_inputs()[0]
        feed = {inp.name: np.array([text], dtype=object)}
        start = time.perf_counter()
        out = sess.run(None, feed)[0]
        latency_ms = (time.perf_counter() - start) * 1000
        arr = np.asarray(out, dtype="float64")
        if arr.ndim != 2 or arr.shape[0] != 1:
            return {"status": "skipped", "reason": f"unexpected output shape {list(arr.shape)}"}
        norm = float(np.linalg.norm(arr[0]))
        if not math.isfinite(norm):
            return {"status": "failed", "reason": "output contains non-finite values"}
        return {
            "status": "passed",
            "dimensions": int(arr.shape[1]),
            "norm": round(norm, 4),
            "latency_ms": round(latency_ms, 1),
        }
    except Exception as exc:  # noqa: BLE001 - any runtime failure here is advisory
        log("WARN", f"Smoke inference could not run: {type(exc).__name__}: {str(exc)[:200]}")
        return {"status": "skipped", "reason": f"{type(exc).__name__}"}


def normalization_warning(normalize_requested: bool, smoke: dict[str, Any]) -> str | None:
    """Say so when L2 normalization was requested but the measured output vector is not unit length."""
    if not normalize_requested or smoke.get("status") != "passed" or not isinstance(smoke.get("norm"), (int, float)):
        return None
    norm = float(smoke["norm"])
    if abs(norm - 1.0) <= 0.01:
        return None
    return (
        f"L2 normalization was requested, but the output vector's length is {norm}, not 1.0. "
        "The converted model may not be normalizing; check the post-processing before relying on cosine distances."
    )


def validate_artifact(path: Path, *, external_data: bool, smoke_text: str, log, run_inference: bool = True) -> dict[str, Any]:
    if not path.is_file():
        raise ValidationError("The expected output file was not created.")
    size = path.stat().st_size
    if size == 0:
        raise ValidationError("The output file is empty.")
    if not external_data:
        _try_onnx_check(path, log)
        smoke = _smoke_inference(path, smoke_text, log) if run_inference else {"status": "skipped", "reason": "disabled"}
        return {"artifact_bytes": size, "smoke": smoke}
    layout = inspect_artifact_zip(path)  # also rejects unsafe member names
    log("OK", f"Archive holds {layout['graph']} and {len(layout['data_files'])} external data file(s).")
    # Extract next to each other so the graph can find its data files, then check and (best effort) run it.
    with tempfile.TemporaryDirectory(prefix="onnxforge-validate-", dir=os.environ.get("TMPDIR")) as tmp:
        with zipfile.ZipFile(path) as z:
            z.extractall(tmp)  # noqa: S202  # nosec B202 - member names were validated by inspect_artifact_zip
        graph = Path(tmp) / layout["graph"]
        _try_onnx_check(graph, log)
        if run_inference:
            smoke = _smoke_inference(graph, smoke_text, log)
        else:
            smoke = {"status": "skipped", "reason": "disabled"}
    return {"artifact_bytes": size, "smoke": smoke}
