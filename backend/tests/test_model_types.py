"""The list of model types the converter's transformers can build, and the script that generates it (issue #93).

The list is generated from the transformers version Oracle's OML4Py client pins (backend/requirements-oml4py.txt) by
scripts/refresh-model-types.py. Set ONNX_FORGE_TRANSFORMERS_WHEEL to that version's wheel to check that the committed
file is exactly what the script produces from it (CI does).
"""

from __future__ import annotations

import io
import json
import os
import re
import subprocess
import sys
import zipfile
from importlib import resources
from pathlib import Path

import pytest

from onnx_forge.eligibility import ModelTypes

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "refresh-model-types.py"
DATA = ROOT / "backend" / "onnx_forge" / "data" / "transformers_model_types.json"
PINS = (ROOT / "backend" / "requirements-oml4py.txt").read_text("utf-8")
WHEEL = os.environ.get("ONNX_FORGE_TRANSFORMERS_WHEEL", "")
TYPES = ModelTypes.load()


def refresh(*args: str | Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run([sys.executable, "-I", str(SCRIPT), *map(str, args)], capture_output=True, text=True, check=False)  # noqa: S603


def test_list_is_for_the_transformers_oml4py_pins():
    pinned = re.search(r"^transformers==(\S+)$", PINS, re.M)
    assert pinned, "requirements-oml4py.txt no longer pins transformers"
    assert TYPES.transformers_version == pinned.group(1), (
        "requirements-oml4py.txt pins another transformers; regenerate the list with scripts/refresh-model-types.py"
    )


def test_list_has_bert_and_not_gte():
    assert {"bert", "xlm-roberta", "mpnet", "clip", "qwen3"} <= TYPES.model_types
    assert "gte" not in TYPES.model_types  # added in transformers 5


def test_list_is_sorted_and_without_duplicates():
    raw = json.loads(resources.files("onnx_forge").joinpath("data/transformers_model_types.json").read_text("utf-8"))
    assert raw["model_types"] == sorted(set(raw["model_types"]))
    assert len(raw["model_types"]) == len(TYPES.model_types) > 300


def fake_wheel(tmp_path: Path, version: str, entries: str) -> Path:
    source = f'CONFIG_MAPPING_NAMES = OrderedDict[str, str](\n    [\n{entries}    ]\n)\nOTHER = OrderedDict([("x", "Y")])\n'
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("transformers/models/auto/configuration_auto.py", source)
    path = tmp_path / f"transformers-{version}-py3-none-any.whl"
    path.write_bytes(buf.getvalue())
    return path


def test_script_writes_the_sorted_keys_and_the_version(tmp_path):
    wheel = fake_wheel(
        tmp_path, "9.1.0", '        # Add configs here\n        ("zeta", "ZetaConfig"),\n        ("alpha", "AlphaConfig"),\n'
    )
    out = tmp_path / "types.json"
    done = refresh("--output", out, wheel)
    assert done.returncode == 0, done.stderr
    data = json.loads(out.read_text("utf-8"))
    assert data["transformers_version"] == "9.1.0"
    assert data["model_types"] == ["alpha", "zeta"]
    assert refresh("--check", "--output", out, wheel).returncode == 0
    out.write_text(out.read_text("utf-8").replace('"zeta"', '"gte"'), "utf-8")
    assert refresh("--check", "--output", out, wheel).returncode == 1


def test_script_refuses_a_file_that_is_not_a_transformers_wheel(tmp_path):
    other = fake_wheel(tmp_path, "1.0.0", '        ("a", "A"),\n').rename(tmp_path / "tokenizers-1.0.0-py3-none-any.whl")
    done = refresh("--output", tmp_path / "out.json", other)
    assert done.returncode != 0
    assert not (tmp_path / "out.json").exists()


@pytest.mark.skipif(not WHEEL, reason="set ONNX_FORGE_TRANSFORMERS_WHEEL to the pinned transformers wheel")
def test_script_reproduces_the_committed_list_from_the_pinned_wheel(tmp_path):
    out = tmp_path / "types.json"
    done = refresh("--output", out, WHEEL)
    assert done.returncode == 0, done.stderr
    assert out.read_text("utf-8") == DATA.read_text("utf-8")
