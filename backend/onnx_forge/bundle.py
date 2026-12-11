"""Build the downloadable bundle: model artifact (untouched), SQL, README and manifest."""

from __future__ import annotations

import hashlib
import json
import zipfile
from datetime import UTC, datetime
from importlib import resources
from pathlib import Path
from string import Template
from typing import Any

from . import TOOL_NAME, __version__
from . import guide as guide_mod


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def _template(name: str) -> Template:
    return Template(resources.files("onnx_forge").joinpath(f"templates/{name}").read_text("utf-8"))


def pick_dimensions(smoke: dict[str, Any], hint: int | None, estimate: int | None) -> tuple[int | None, str]:
    if smoke.get("status") == "passed" and isinstance(smoke.get("dimensions"), int):
        return smoke["dimensions"], "smoke_test"
    if hint:
        return hint, "mock"
    if estimate:
        return estimate, "config_estimate"
    return None, "unknown"


def render_texts(
    job: dict[str, Any],
    artifact_name: str,
    artifact_sha: str,
    dims: int | None,
    dims_source: str,
    generated_at: str,
    guide: dict[str, Any],
) -> dict[str, str]:
    req = job["request"]
    elig = job["eligibility"]
    external = req["external_data"]
    dims_text = f"{dims}" if dims and dims_source in {"smoke_test", "mock"} else (f"about {dims}" if dims else "unknown")
    tok = elig["tokenizer"]
    values = {
        "target_name": req["target_name"],
        "model_id": req["model_id"],
        "revision": elig["revision"],
        "generated_at": generated_at,
        "file_name": artifact_name,
        "dimensions_text": dims_text,
        "artifact_sha256": artifact_sha,
        "max_sequence_length": str(req["max_sequence_length"]),
        "normalize": "on" if req["normalize"] else "off",
        "quantization": "Int8" if req["quantization"] == "int8" else "none (FP32)",
        "external_data": "yes (the artifact is a .zip)" if external else "no (single .onnx file)",
        "distance_metric": req["distance_metric"],
        "do_lower_case": "yes" if req["do_lower_case"] else "no",
        "tokenizer_text": f"{tok.get('class') or 'unknown'} ({tok.get('family') or 'unknown'})",
        "license": elig.get("license") or "not declared",
        "tool_version": __version__,
        "mock_notice": (
            "\n> **MOCK OUTPUT.** This bundle came from ONNX Forge's placeholder converter. "
            "It is not a real embedding model and must not be loaded into a database.\n"
            if job.get("mock")
            else ""
        ),
        "custom_code_note": (
            "| Custom model code | **allowed by the user for this conversion** |\n" if req["trust_remote_code"] else ""
        ),
        "artifact_note": ("A zip holding the ONNX graph plus external data files." if external else "The ONNX model."),
        "load_instructions": guide_mod.guide_markdown(guide),
    }
    scripts = {
        t["script"]: guide_mod.guide_sql(
            t,
            f"-- ONNX Forge: load {req['target_name']} into {t['label']} ({t['detail']})\n"
            f"-- Source: {req['model_id']} @ {elig['revision']}, generated {generated_at}\n"
            "-- Run the steps one at a time, as the user each step names. Replace the <PLACEHOLDERS> first.\n"
            "-- Written from Oracle's documentation; not yet verified against a live database.\n",
        )
        for t in guide["targets"]
    }
    return {
        **scripts,
        "README.md": _template("README.md.tmpl").safe_substitute(values),
    }


def build_bundle(job: dict[str, Any], artifact: Path, result: dict[str, Any], out_zip: Path) -> dict[str, Any]:
    req = job["request"]
    elig = job["eligibility"]
    generated_at = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    artifact_sha = sha256_file(artifact)
    smoke = result.get("smoke") or {}
    dims, dims_source = pick_dimensions(smoke, result.get("dimensions_hint"), (elig.get("estimates") or {}).get("dimensions"))

    guide = guide_mod.build_guide(
        bundle_name=out_zip.name,
        artifact_name=artifact.name,
        target=req["target_name"],
        files=guide_mod.model_files(artifact),
        dims=dims if dims_source in {"smoke_test", "mock"} else None,
        metric=req["distance_metric"],
    )
    texts = render_texts(job, artifact.name, artifact_sha, dims, dims_source, generated_at, guide)
    manifest = {
        "tool": TOOL_NAME,
        "tool_version": __version__,
        "generated_at": generated_at,
        "mock": bool(job.get("mock")),
        "source": {
            "hf_model_id": req["model_id"],
            "hf_revision": elig["revision"],
            "license": elig.get("license"),
            "tokenizer": {"class": elig["tokenizer"].get("class"), "family": elig["tokenizer"].get("family")},
        },
        "target_name": req["target_name"],
        "parameters": {
            "max_sequence_length": req["max_sequence_length"],
            "pooling": "mean",
            "normalize": req["normalize"],
            "quantization": req["quantization"],
            "external_data": req["external_data"],
            "distance_metric": req["distance_metric"],
            "do_lower_case": req["do_lower_case"],
            "languages": req["languages"],
            "onnx_opset": 17,
            "trust_remote_code": req["trust_remote_code"],
        },
        "artifact": {"file": artifact.name, "bytes": artifact.stat().st_size, "sha256": artifact_sha},
        "output": {"dimensions": dims, "dimensions_source": dims_source, "smoke_test": smoke},
    }

    out_zip.parent.mkdir(parents=True, exist_ok=True)
    tmp = out_zip.with_suffix(".zip.part")
    try:
        with zipfile.ZipFile(tmp, "w") as z:
            z.write(artifact, artifact.name, compress_type=zipfile.ZIP_STORED)  # keep the artifact byte-for-byte
            for name, text in texts.items():
                z.writestr(name, text, compress_type=zipfile.ZIP_DEFLATED)
            z.writestr("manifest.json", json.dumps(manifest, indent=2), compress_type=zipfile.ZIP_DEFLATED)
        tmp.replace(out_zip)
    except BaseException:
        tmp.unlink(missing_ok=True)  # never leave a half-written bundle behind
        raise
    return {
        "bundle_name": out_zip.name,
        "bundle_bytes": out_zip.stat().st_size,
        "bundle_sha256": sha256_file(out_zip),
        "artifact_name": artifact.name,
        "artifact_bytes": artifact.stat().st_size,
        "artifact_sha256": artifact_sha,
        "dimensions": dims,
        "dimensions_source": dims_source,
        "smoke": smoke,
        "scripts": {t["script"]: texts[t["script"]] for t in guide["targets"]},
        "guide": guide,
    }
