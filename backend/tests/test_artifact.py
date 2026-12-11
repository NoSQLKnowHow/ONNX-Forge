"""Issue #21: one set of archive rules, enforced the same way after conversion and before a database import."""

from __future__ import annotations

import json
import warnings
import zipfile
from pathlib import Path

import pytest

from onnx_forge.artifact import ArtifactError, inspect_archive
from onnx_forge.convert import validate
from onnx_forge.importer import DbImportError, import_to_database

from .test_bundle_importer_worker import FakeConn

GOOD_MANIFEST = json.dumps({"external_data_groups": [{"group_name": "w.bin"}]})


def archive(path: Path, members: list[tuple[str, bytes | str]]) -> Path:
    with warnings.catch_warnings(), zipfile.ZipFile(path, "w") as z:
        warnings.simplefilter("ignore", UserWarning)  # zipfile warns about the deliberate duplicate name
        for name, data in members:
            z.writestr(name, data)
    return path


BAD = {
    "duplicate names": ([("M.onnx", b"g"), ("M.onnx", b"g"), ("M_external_data.json", GOOD_MANIFEST)], "duplicate file names"),
    "unsafe path": ([("../M.onnx", b"g"), ("w.bin", b"d"), ("M_external_data.json", GOOD_MANIFEST)], "unsafe path"),
    "absolute path": ([("/M.onnx", b"g"), ("w.bin", b"d"), ("M_external_data.json", GOOD_MANIFEST)], "unsafe path"),
    "two graphs": ([("A.onnx", b"g"), ("B.onnx", b"g"), ("M_external_data.json", GOOD_MANIFEST)], "Expected one ONNX graph"),
    "no manifest": ([("M.onnx", b"g")], "Expected one ONNX graph"),
    "manifest not JSON": ([("M.onnx", b"g"), ("M_external_data.json", "{not json")], "not valid JSON"),
    "manifest not UTF-8": ([("M.onnx", b"g"), ("M_external_data.json", b"\xff\xfe{}")], "not valid JSON"),
    "manifest is a list": ([("M.onnx", b"g"), ("M_external_data.json", "[1, 2]")], "no data groups"),
    "no groups": ([("M.onnx", b"g"), ("M_external_data.json", '{"external_data_groups": []}')], "no data groups"),
    "missing data file": ([("M.onnx", b"g"), ("M_external_data.json", GOOD_MANIFEST)], "missing or duplicate"),
    "empty group name": (
        [("M.onnx", b"g"), ("M_external_data.json", json.dumps({"external_data_groups": [{"group_name": ""}]}))],
        "missing or duplicate",
    ),
    "group listed twice": (
        [("M.onnx", b"g"), ("w.bin", b"d"),
         ("M_external_data.json", json.dumps({"external_data_groups": [{"group_name": "w.bin"}] * 2}))],
        "missing or duplicate",
    ),
}  # fmt: skip


def test_good_archive_layout(tmp_path):
    good = archive(tmp_path / "g.zip", [("M.onnx", b"g"), ("w.bin", b"d"), ("M_external_data.json", GOOD_MANIFEST)])
    with zipfile.ZipFile(good) as z:
        layout = inspect_archive(z)
    assert (layout.graph, layout.manifest, layout.data_files) == ("M.onnx", "M_external_data.json", ["w.bin"])
    assert json.loads(layout.manifest_text) == json.loads(GOOD_MANIFEST)


@pytest.mark.parametrize("case", list(BAD))
def test_the_conversion_check_and_the_import_refuse_the_same_archives_with_the_same_message(tmp_path, case):
    members, message = BAD[case]
    bad = archive(tmp_path / "BGE_BASE.zip", members)

    with zipfile.ZipFile(bad) as z, pytest.raises(ArtifactError, match=message):
        inspect_archive(z)
    with pytest.raises(validate.ValidationError, match=message):
        validate.inspect_artifact_zip(bad)

    bundle_zip = tmp_path / "bundle.zip"
    with zipfile.ZipFile(bundle_zip, "w") as z:
        z.write(bad, "BGE_BASE.zip")
    (tmp_path / "t").mkdir()
    FakeConn.existing, FakeConn.dims = None, 768
    with pytest.raises(DbImportError, match=message):  # an import error, never a raw ValueError/AttributeError
        import_to_database(
            cfg={"dsn": "db_low", "user": "DEMO", "wallet_dir": str(tmp_path)},
            password="pw",  # pragma: allowlist secret
            wallet_password=None,
            bundle_zip=bundle_zip, artifact_name="BGE_BASE.zip", target_name="BGE_BASE", expected_dims=768,
            smoke_text="hello", tmp_dir=tmp_path / "t", connect=FakeConn, blob_type="BLOB",
        )  # fmt: skip
