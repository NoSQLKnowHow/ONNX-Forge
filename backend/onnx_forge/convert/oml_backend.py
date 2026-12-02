"""Real conversion with Oracle's OML4Py ONNXPipeline, following the proven flow in the demo repo
(hf-to-onnx-oracle-demo/embedding_model_demo.py). Runs only inside the OML4Py client image."""

from __future__ import annotations

import contextlib
from pathlib import Path
from typing import Any


class ConverterUnavailable(Exception):
    pass


def _import_oml():
    try:
        from oml.utils import ONNXPipeline, ONNXPipelineConfig  # noqa: PLC0415
    except ImportError as exc:
        raise ConverterUnavailable(
            "OML4Py (the 'oml' package) is not installed in this image. Rebuild it with Oracle's OML4Py client zip "
            "in ./vendor/ (see vendor/README.md), or set ONNX_FORGE_CONVERTER=mock to try the UI with a placeholder converter."
        ) from exc
    return ONNXPipeline, ONNXPipelineConfig


def list_preconfigured() -> list[str]:
    _, config_cls = _import_oml()
    return sorted(str(m) for m in config_cls.show_preconfigured())


def build_config(config_cls, req: dict[str, Any]):
    # Pooling is fixed at mean (owner decision D20). Normalize is optional.
    post_processors = [{"name": "Pooling", "type": "mean"}]
    if req["normalize"]:
        post_processors.append({"name": "Normalize"})
    return config_cls.from_template(
        "text",
        max_seq_length=req["max_sequence_length"],
        distance_metrics=[req["distance_metric"]],
        quantize_model=req["quantization"] == "int8",
        use_external_data=req["external_data"],
        do_lower_case=req["do_lower_case"],
        post_processors=post_processors,
        languages=req["languages"],
        use_float16=False,  # FP16 is not offered in v1 (owner decision D20)
    )


def run(req: dict[str, Any], out_dir: Path, emit) -> dict[str, Any]:
    pipeline_cls, config_cls = _import_oml()
    out_dir.mkdir(parents=True, exist_ok=True)
    name = req["target_name"]
    expected = out_dir / (f"{name}.zip" if req["external_data"] else f"{name}.onnx")

    # Dry run: build the pipeline (downloads and loads model and tokenizer) without exporting.
    emit.step("dry_run", "start")
    emit.log("INFO", f"Loading {req['model_id']} through OML4Py ONNXPipeline")
    config = build_config(config_cls, req)
    pipeline = pipeline_cls(model_name=req["model_id"], config=config)
    emit.log("OK", "Model and tokenizer loaded; the pipeline was built.")
    emit.step("dry_run", "done")

    emit.step("export", "start")
    pipeline.export2file(name, output_dir=str(out_dir))
    if not expected.is_file():
        found = ", ".join(sorted(p.name for p in out_dir.iterdir())) or "nothing"
        raise RuntimeError(f"OML4Py finished but {expected.name} was not found. The output folder holds: {found}.")
    with contextlib.suppress(Exception):  # the summary is informational only
        emit.log("INFO", f"Pipeline summary: {pipeline.summary()}")
    emit.log("OK", f"Wrote {expected.name}")
    emit.step("export", "done")
    return {"artifact": expected.name, "mock": False}
