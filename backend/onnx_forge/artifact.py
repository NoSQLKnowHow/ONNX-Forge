"""The structure of an OML4Py external-data archive.

Checked once after conversion (convert/validate.py) and again before a database import (importer.py),
with the same rules and the same messages.
"""

from __future__ import annotations

import json
import zipfile
from dataclasses import dataclass
from pathlib import PurePosixPath


class ArtifactError(Exception):
    pass


@dataclass(frozen=True)
class ArchiveLayout:
    graph: str  # the one .onnx member
    manifest: str  # the one *_external_data.json member
    manifest_text: str
    data_files: list[str]  # in the manifest's order


def inspect_archive(z: zipfile.ZipFile) -> ArchiveLayout:
    names = z.namelist()
    if len(names) != len(set(names)):
        raise ArtifactError("The archive contains duplicate file names.")
    for n in names:
        if n.startswith("/") or ".." in PurePosixPath(n).parts:
            raise ArtifactError("The archive contains an unsafe path.")
    graphs = [n for n in names if n.endswith(".onnx")]
    manifests = [n for n in names if n.endswith("_external_data.json")]
    if len(graphs) != 1 or len(manifests) != 1:
        raise ArtifactError("Expected one ONNX graph and one external-data JSON in the archive.")
    try:
        text = z.read(manifests[0]).decode("utf-8")
        manifest = json.loads(text)
    except ValueError as exc:  # also UnicodeDecodeError
        raise ArtifactError("The external-data JSON is not valid JSON.") from exc
    groups = manifest.get("external_data_groups") if isinstance(manifest, dict) else None
    if not isinstance(groups, list) or not groups:
        raise ArtifactError("The external-data JSON has no data groups.")
    files = [g.get("group_name") if isinstance(g, dict) else None for g in groups]
    if any(not isinstance(n, str) or n not in names for n in files) or len(set(files)) != len(files):
        raise ArtifactError("The external-data JSON lists missing or duplicate data files.")
    return ArchiveLayout(graphs[0], manifests[0], text, files)  # type: ignore[arg-type]  # all str, checked above
