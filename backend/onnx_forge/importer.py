"""Database import (spec section 10). Disabled by default; enabled with a Settings toggle.

Flow proven in the demo repo (embedding_model_demo.py import-db): upload the saved artifact as BLOBs,
import under a temporary staging name, check the embedding, then rename into place and keep a backup of
any previous model. Every value goes in as a bind variable. The only identifiers placed in SQL text are
names this module generated itself or that passed the strict Oracle-identifier check.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import re
import tempfile
import uuid
import zipfile
from collections.abc import Callable
from contextlib import ExitStack
from pathlib import Path
from typing import Any

from .names import valid_target_name

_GENERATED = re.compile(r"^ONNX_(STAGE|BACKUP)_[0-9A-F]{20}$")
METADATA = {"function": "embedding", "embeddingOutput": "embedding", "input": {"input": ["DATA"]}}


class DbImportError(Exception):
    pass


def _ident(name: str) -> str:
    """Return name only if it is safe to place in SQL text."""
    if _GENERATED.fullmatch(name) or valid_target_name(name):
        return name
    raise DbImportError("Refusing to use an unsafe identifier in SQL.")


def _default_connect(**kwargs: Any):
    try:
        import oracledb  # noqa: PLC0415
    except ImportError as exc:
        raise DbImportError("The 'oracledb' package is not installed in this image.") from exc
    return oracledb.connect(**kwargs)


def _upload_blob(conn: Any, stream: Any, db_type: Any) -> tuple[Any, str]:
    blob = conn.createlob(db_type)
    digest = hashlib.sha256()
    offset = 1
    while chunk := stream.read(1024 * 1024):
        blob.write(chunk, offset)
        digest.update(chunk)
        offset += len(chunk)
    return blob, digest.hexdigest()


def _import_artifact(cursor: Any, path: Path, candidate: str, log: Callable[[str], None], blob_type: Any) -> None:
    conn = cursor.connection
    metadata = json.dumps(METADATA)
    with ExitStack() as stack:
        blobs: list[Any] = []

        def upload(name: str, stream: Any) -> Any:
            blob, digest = _upload_blob(conn, stream, blob_type)
            blobs.append(blob)
            log(f"Uploaded {name} (SHA-256 {digest[:12]}...)")
            return blob

        binds: dict[str, Any] = {"name": candidate, "metadata": metadata}
        if path.suffix == ".onnx":
            with path.open("rb") as source:
                binds["model"] = upload(path.name, source)
            sql = "BEGIN DBMS_DATA_MINING.IMPORT_ONNX_MODEL(:name, :model, JSON(:metadata)); END;"
        else:
            archive = stack.enter_context(zipfile.ZipFile(path))
            names = archive.namelist()
            if len(names) != len(set(names)):
                raise DbImportError("The archive contains duplicate file names.")
            graphs = [n for n in names if n.endswith(".onnx")]
            manifests = [n for n in names if n.endswith("_external_data.json")]
            if len(graphs) != 1 or len(manifests) != 1:
                raise DbImportError("Expected one ONNX graph and one external-data JSON in the archive.")
            manifest_bytes = archive.read(manifests[0])
            groups = json.loads(manifest_bytes).get("external_data_groups")
            if not isinstance(groups, list) or not groups:
                raise DbImportError("The external-data JSON has no data groups.")
            group_names = [g.get("group_name") if isinstance(g, dict) else None for g in groups]
            if any(not isinstance(n, str) or not n or n not in names for n in group_names) or len(set(group_names)) != len(
                group_names
            ):
                raise DbImportError("The external-data JSON lists missing or duplicate data files.")
            with archive.open(graphs[0]) as source:
                binds["model"] = upload(graphs[0], source)
            binds["external_metadata"] = manifest_bytes.decode("utf-8")
            statements = []
            for index, gname in enumerate(group_names):
                with archive.open(gname) as source:
                    binds[f"data{index}"] = upload(gname, source)
                binds[f"filename{index}"] = gname
                statements.append(f"groups(:filename{index}) := :data{index};")
            sql = (
                "DECLARE groups DBMS_DATA_MINING.EXTERNAL_DATA_GROUPS_T; BEGIN "
                + " ".join(statements)
                + " DBMS_DATA_MINING.IMPORT_ONNX_MODEL(:name, :model, JSON(:metadata), JSON(:external_metadata), groups); END;"
            )
        cursor.execute(sql, binds)


def extract_artifact(bundle_zip: Path, artifact_name: str, dest_dir: Path) -> Path:
    """Copy the model artifact out of the bundle. The name must match a flat member exactly."""
    if "/" in artifact_name or ".." in artifact_name:
        raise DbImportError("Invalid artifact name.")
    with zipfile.ZipFile(bundle_zip) as z:
        if artifact_name not in z.namelist():
            raise DbImportError("The bundle does not contain the model artifact.")
        out = dest_dir / artifact_name
        with z.open(artifact_name) as src, out.open("wb") as dst:
            while chunk := src.read(1024 * 1024):
                dst.write(chunk)
    return out


def import_to_database(
    *,
    cfg: dict[str, Any],
    password: str,
    wallet_password: str | None,
    bundle_zip: Path,
    artifact_name: str,
    target_name: str,
    expected_dims: int | None,
    smoke_text: str,
    tmp_dir: Path,
    connect: Callable[..., Any] | None = None,
    blob_type: Any = None,
) -> dict[str, Any]:
    target = _ident(target_name)
    if not cfg.get("dsn") or not cfg.get("user"):
        raise DbImportError("Set the database alias and user in Settings first.")
    kwargs: dict[str, Any] = {"user": cfg["user"], "password": password, "dsn": cfg["dsn"]}
    wallet = (cfg.get("wallet_dir") or "").strip()
    if wallet:
        if not Path(wallet).is_absolute():
            raise DbImportError("The wallet directory must be an absolute path inside the container.")
        kwargs.update(config_dir=wallet, wallet_location=wallet)
        if wallet_password:
            kwargs["wallet_password"] = wallet_password
    if blob_type is None:
        try:
            import oracledb  # noqa: PLC0415

            blob_type = oracledb.DB_TYPE_BLOB
        except ImportError as exc:
            raise DbImportError("The 'oracledb' package is not installed in this image.") from exc

    steps: list[str] = []

    def log(msg: str) -> None:
        steps.append(msg)

    candidate = _ident("ONNX_STAGE_" + uuid.uuid4().hex[:20].upper())
    backup = _ident("ONNX_BACKUP_" + uuid.uuid4().hex[:20].upper())
    with tempfile.TemporaryDirectory(prefix="import-", dir=tmp_dir) as tmp:
        artifact = extract_artifact(bundle_zip, artifact_name, Path(tmp))
        conn = (connect or _default_connect)(**kwargs)
        try:
            cursor = conn.cursor()
            log("Connected to the database.")
            cursor.execute("SELECT algorithm FROM user_mining_models WHERE model_name = :name", {"name": target})
            existing = cursor.fetchone()
            if existing and existing[0] != "ONNX":
                raise DbImportError(f"Cannot replace {target}: the existing model is not an ONNX model.")
            log(f"Importing {artifact.name} under the temporary name {candidate}.")
            _import_artifact(cursor, artifact, candidate, log, blob_type)
            cursor.execute(f"SELECT VECTOR_EMBEDDING({candidate} USING :text AS data) FROM dual", {"text": smoke_text})  # noqa: S608  # nosec B608 - candidate is module-generated hex, checked by _ident()
            vec = cursor.fetchone()[0]
            if vec is None or (expected_dims and len(vec) != expected_dims):
                raise DbImportError(
                    f"The staged model did not return the expected embedding. It remains as {candidate} for inspection."
                )
            log(f"Staged model returned a {len(vec)}-dimensional embedding.")
            cursor.execute(
                "BEGIN DBMS_DATA_MINING.RENAME_MODEL(:candidate, :target, :backup); END;",
                {"candidate": candidate, "target": target, "backup": backup if existing else None},
            )
            if existing:
                log(f"Previous model kept as {backup}.")
            cursor.execute(
                "SELECT model_name, algorithm, mining_function FROM user_mining_models WHERE model_name = :name",
                {"name": target},
            )
            if not cursor.fetchone():
                raise DbImportError("The import finished but the model was not found afterwards.")
            log(f"Model {target} is in place.")
            cursor.close()
        finally:
            with contextlib.suppress(Exception):  # best effort; the demo notes a harmless cleanup warning
                conn.close()
    return {"model_name": target, "backup_name": backup if existing else None, "dimensions": len(vec), "steps": steps}
