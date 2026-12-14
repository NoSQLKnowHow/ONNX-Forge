"""Step-by-step instructions for loading a converted model into Oracle, built from the real file names.

One structure feeds three places: the result screen, the bundle's README.md and one .sql file per target.
Placeholders in angle brackets are filled in by the result screen when the user types a value; in the
bundle they stay for the reader to replace. The SQL follows Oracle's documentation (links on each step).
What has been run against a real database is stated per target in TESTED, and shown wherever the steps are.
"""

from __future__ import annotations

import re
import textwrap
import zipfile
from pathlib import Path
from typing import Any

from .artifact import ArtifactError, inspect_archive
from .names import valid_target_name

SCHEMA = "<YOUR_SCHEMA>"
FOLDER = "<SERVER_FOLDER>"
BUCKET = "<BUCKET_URL>"
DIRECTORY = "ONNX_MODELS"  # the directory object the on-premises steps create
CREDENTIAL = "ONNX_MODELS_CRED"
METRICS = {"COSINE", "DOT", "EUCLIDEAN", "EUCLIDEAN_SQUARED", "MANHATTAN"}
SAFE_FILE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
METADATA = '{"function":"embedding","embeddingOutput":"embedding","input":{"input":["DATA"]}}'

# What has actually been run, so no screen or file claims more (spec section 9). Update after each real test.
TESTED_ON = "Oracle AI Database 26ai Free (release 23.26.4)"


def tested_note(target: str, external: bool) -> str:
    if target == "adb":
        return (
            "These steps follow Oracle's documentation but have not yet been tested on Autonomous AI Database. "
            "Tell us if one fails."
        )
    if external:
        return (
            f"These steps were tested on {TESTED_ON} with a single-file model. Loading a model with external data, like this "
            "one, follows Oracle's documentation but has not yet been tested on a live database. Tell us if it fails."
        )
    return (
        f"Every step was tested on {TESTED_ON}, including granting another schema access and loading again over an "
        "existing model."
    )


_VEC = "https://docs.oracle.com/en/database/oracle/oracle-database/26/vecse"
_SQL = "https://docs.oracle.com/en/database/oracle/oracle-database/26/sqlrf"
_ADB = "https://docs.oracle.com/en/cloud/paas/autonomous-database/serverless/adbsb"
DOCS = {
    "example": (
        "Oracle: import ONNX models, end-to-end example",
        f"{_VEC}/import-onnx-models-oracle-ai-database-end-end-example.html",
    ),
    "load": ("Oracle: DBMS_VECTOR.LOAD_ONNX_MODEL", f"{_VEC}/load_onnx_model-procedure.html"),
    "metadata": ("Oracle: JSON metadata for ONNX models", f"{_VEC}/json-metadata-parameters-onnx-models.html"),
    "directory": ("Oracle: CREATE DIRECTORY", f"{_SQL}/CREATE-DIRECTORY.html"),
    "embedding": ("Oracle: VECTOR_EMBEDDING", f"{_SQL}/vector_embedding.html"),
    "distance": ("Oracle: VECTOR_DISTANCE", f"{_SQL}/vector_distance.html"),
    "grant": ("Oracle: GRANT (object privileges on a mining model)", f"{_SQL}/GRANT.html"),
    "adb_users": ("Oracle: users and privileges on Autonomous AI Database", f"{_ADB}/manage-users-privileges.html"),
    "dbms_cloud": ("Oracle: DBMS_CLOUD (CREATE_CREDENTIAL, GET_OBJECT)", f"{_ADB}/dbms-cloud-subprograms.html"),
    "upload": (
        "OCI: upload objects to a bucket",
        "https://docs.oracle.com/en-us/iaas/Content/Object/Tasks/managingobjects_topic-To_upload_objects_to_a_bucket.htm",
    ),
    "auth_token": (
        "OCI: create an auth token",
        "https://docs.oracle.com/en-us/iaas/Content/Identity/access/managing-user-credentials.htm",
    ),
}


def model_files(artifact: Path) -> tuple[str, str | None, list[str]]:
    """(graph, external-data JSON or None, data files) as they will sit next to each other in the database's folder."""
    if artifact.suffix != ".zip":
        return artifact.name, None, []
    try:
        with zipfile.ZipFile(artifact) as z:
            layout = inspect_archive(z)
    except (ArtifactError, zipfile.BadZipFile, OSError):
        return f"{artifact.stem}.onnx", f"{artifact.stem}_external_data.json", [f"{artifact.stem}_0.data"]  # OML4Py's usual names
    return layout.graph, layout.manifest, layout.data_files


def _links(*keys: str) -> list[dict[str, str]]:
    return [{"label": DOCS[k][0], "url": DOCS[k][1]} for k in keys]


def _step(title: str, who: str, text: str, code: str = "", lang: str = "sql", links: tuple[str, ...] = ()) -> dict[str, Any]:
    return {"title": title, "who": who, "text": text, "code": code, "lang": lang if code else "", "links": _links(*links)}


def build_guide(
    *, bundle_name: str, artifact_name: str, target: str, files: tuple[str, str | None, list[str]], dims: int | None, metric: str
) -> dict[str, Any]:
    graph, manifest, data = files
    names = [graph] + ([manifest] if manifest else []) + data
    # Everything below goes into SQL and shell text that people paste. The request checks already enforce these
    # rules; checking again here means a future caller cannot slip a quote or a space into that text.
    if not valid_target_name(target) or metric not in METRICS or not all(SAFE_FILE.fullmatch(n) for n in [*names, bundle_name]):
        raise ValueError("Refusing to write load instructions for an unexpected model, metric or file name.")
    listing = ", ".join(f"`{n}`" for n in names)
    folder = Path(bundle_name).stem

    unpack_cmd = f"unzip {bundle_name} -d {folder}\ncd {folder}"
    if manifest:
        unpack_cmd += f"\nunzip {artifact_name}    # the model's own files"
    unpack = _step(
        "Unpack the bundle",
        "On your computer",
        (f"The model is these {len(names)} files: {listing}." if manifest else f"The model is one file: {listing}.")
        + " Only the model goes to the database, not the README or manifest."
        + (" Keep them together: the JSON file tells Oracle where the model's data is." if manifest else ""),
        unpack_cmd,
        "shell",
    )
    load_args = (
        f"    file_name  => '{graph}',\n    model_name => '{target}',\n    metadata   => JSON('{METADATA}')"
        + (f",\n    external_data_file_name => '{manifest}'" if manifest else "")
        + ");"
    )
    drop = (
        "  -- Replaces any model with this name; delete this line to get an error instead.\n"
        f"  DBMS_VECTOR.DROP_ONNX_MODEL(model_name => '{target}', force => TRUE);\n"
    )
    expect = f"returns {dims} dimensions" if dims else "returns the expected number of dimensions"
    release = " Works on 23ai and 26ai (26ai is release 23.26 and later)." + (
        " If this fails with PLS-00306 (wrong number or types of arguments), your 23ai release update predates "
        "`external_data_file_name`: apply a newer release update, or convert again with External data off."
        if manifest
        else ""
    )
    dims_check = (
        "SELECT VECTOR_DIMENSION_COUNT(\n"  # nosec B608 - text for people to run; every value is checked above
        f"         VECTOR_EMBEDDING({target} USING 'Hello, Oracle AI Database' AS data)) AS dimensions\n"
        "FROM dual;"
    )
    test = _step(
        "Test it",
        f"As {SCHEMA}",
        f"Three checks: the model is listed, a sentence {expect}, and similar sentences are closer together than unrelated ones "
        "(the first distance should be clearly smaller than the second).",
        "SELECT model_name, mining_function, algorithm, model_size\nFROM user_mining_models\n"  # nosec B608 - text for people to run; every value is checked above
        f"WHERE model_name = '{target}';\n\n{dims_check}\n\n"
        f"SELECT VECTOR_DISTANCE(VECTOR_EMBEDDING({target} USING 'a cat' AS data),\n"
        f"                       VECTOR_EMBEDDING({target} USING 'a kitten' AS data), {metric}) AS cat_vs_kitten,\n"
        f"       VECTOR_DISTANCE(VECTOR_EMBEDDING({target} USING 'a cat' AS data),\n"
        f"                       VECTOR_EMBEDDING({target} USING 'a tax return' AS data), {metric}) AS cat_vs_tax_return\n"
        "FROM dual;",
        links=("embedding", "distance"),
    )
    share = _step(
        "Optional: let other schemas use it",
        f"As {SCHEMA}",
        f"The model belongs to {SCHEMA}, and only {SCHEMA} can use it until you grant access. Each schema that should use it "
        f"needs this grant, and then names the model with your schema in front: `{SCHEMA}.{target}`.",
        f"GRANT SELECT ON MINING MODEL {target} TO <OTHER_SCHEMA>;\n\n"  # noqa: S608  # nosec B608 - text for people to run; every value is checked above
        "-- Then, connected as <OTHER_SCHEMA>:\n"
        f"-- SELECT VECTOR_EMBEDDING({SCHEMA}.{target} USING 'Hello' AS data) FROM dual;",
        links=("grant", "embedding"),
    )
    recheck = f"run the dimensions query from the test step again; it should still return {dims or 'the same number'}."

    onprem = [
        unpack,
        _step(
            "Copy the files to the database server",
            "On your computer",
            f"Put them in a folder on the database server, {FOLDER}, that the operating-system user running the database "
            "(usually `oracle`) can read.",
            f"scp {' '.join(names)} oracle@<db-host>:{FOLDER}/",
            "shell",
        ),
        _step(
            "Give your schema access",
            "As a DBA (for example SYS), connected to the pluggable database",
            f"{SCHEMA} must already exist. This creates a directory object for the folder and grants {SCHEMA} what it needs "
            "to load and use the model. The first query shows your release: 23.x is 23ai, 23.26 and later is 26ai.",
            "SELECT version_full FROM product_component_version;\n\n"  # noqa: S608  # nosec B608 - text for people to run; every value is checked above
            f"GRANT DB_DEVELOPER_ROLE, CREATE MINING MODEL TO {SCHEMA};\n"
            f"CREATE OR REPLACE DIRECTORY {DIRECTORY} AS '{FOLDER}';\nGRANT READ ON DIRECTORY {DIRECTORY} TO {SCHEMA};",
            links=("example", "directory"),
        ),
        _step(
            "Load the model",
            f"As {SCHEMA}",
            f"Loads `{graph}`"
            + (f" with its external data, named in `{manifest}`," if manifest else "")
            + f" as `{target}`."
            + release,
            f"BEGIN\n{drop}  DBMS_VECTOR.LOAD_ONNX_MODEL(\n    directory  => '{DIRECTORY}',\n{load_args}\nEND;\n/",
            links=("load", "metadata"),
        ),
        test,
        _step(
            "Clean up the copies",
            "On the database server, after the test passes",
            f"The model now lives in the database, so the files in {FOLDER} can go. To confirm, {recheck} Keep the "
            f"{DIRECTORY} directory object if you will load more models; otherwise a DBA can remove it with "
            f"`DROP DIRECTORY {DIRECTORY};`.",
            f"cd {FOLDER}\nrm {' '.join(names)}",
            "shell",
        ),
        share,
    ]

    gets = "\n".join(
        f"  DBMS_CLOUD.GET_OBJECT(\n    credential_name => '{CREDENTIAL}',\n"
        f"    object_uri      => RTRIM(bucket, '/') || '/{n}',\n    directory_name  => 'DATA_PUMP_DIR');"
        for n in names
    )
    adb = [
        unpack,
        _step(
            "Upload the files to Object Storage",
            "In the OCI Console",
            f"Upload the {len(names)} file{'s' if len(names) > 1 else ''} to a bucket. "
            "Then copy the bucket's URL, which looks like "
            "`https://objectstorage.<region>.oraclecloud.com/n/<namespace>/b/<bucket>/o/`. With the OCI CLI instead:",
            "\n".join(f"oci os object put --bucket-name <bucket> --file {n}" for n in names),
            "shell",
            links=("upload",),
        ),
        _step(
            "Give your schema access",
            "As ADMIN",
            f"{SCHEMA} must already exist. On Autonomous AI Database, the predefined DWROLE role includes CREATE MINING MODEL, "
            "read and write on DATA_PUMP_DIR, and DBMS_CLOUD.",
            f"GRANT DWROLE TO {SCHEMA};",
            links=("adb_users",),
        ),
        _step(
            "Let the database read your bucket",
            f"As {SCHEMA}, once",
            "Create an auth token for your OCI user (Profile, Auth tokens) and store it as a credential.",
            f"BEGIN\n  DBMS_CLOUD.CREATE_CREDENTIAL(\n    credential_name => '{CREDENTIAL}',\n"
            "    username        => '<your OCI user name>',\n    password        => '<auth token>');\nEND;\n/",
            links=("auth_token", "dbms_cloud"),
        ),
        _step(
            "Copy the files in and load the model",
            f"As {SCHEMA}",
            "Copies the files from the bucket into DATA_PUMP_DIR, then loads them"
            + (f" (the external data is named in `{manifest}`)." if manifest else "."),
            f"DECLARE\n  bucket VARCHAR2(1000) := '{BUCKET}';\nBEGIN\n{gets}\n{drop}"
            f"  DBMS_VECTOR.LOAD_ONNX_MODEL(\n    directory  => 'DATA_PUMP_DIR',\n{load_args}\nEND;\n/",
            links=("dbms_cloud", "load"),
        ),
        test,
        _step(
            "Clean up the copies",
            f"As {SCHEMA}, after the test passes",
            f"The model now lives in the database, so the copies in DATA_PUMP_DIR can go. To confirm, {recheck} You can also "
            "delete the files from the bucket, and drop the credential if you will not load more models.",
            "BEGIN\n"
            + "\n".join(f"  DBMS_CLOUD.DELETE_FILE(directory_name => 'DATA_PUMP_DIR', file_name => '{n}');" for n in names)
            + f"\n  -- DBMS_CLOUD.DROP_CREDENTIAL(credential_name => '{CREDENTIAL}');\nEND;\n/\n\n{dims_check}",
            links=("dbms_cloud",),
        ),
        share,
    ]
    return {
        "targets": [
            {
                "id": "onprem",
                "label": "Oracle AI Database",
                "detail": "on-premises, VM or Exadata; 23ai or 26ai",
                "script": "load_model_onprem.sql",
                "tested": tested_note("onprem", bool(manifest)),
                "steps": onprem,
            },
            {
                "id": "adb",
                "label": "Autonomous AI Database",
                "detail": "Oracle Cloud",
                "script": "load_model_adb.sql",
                "tested": tested_note("adb", bool(manifest)),
                "steps": adb,
            },
        ],
        "fields": [
            {"token": SCHEMA, "label": "Schema that will own the model", "targets": ["onprem", "adb"]},
            {"token": FOLDER, "label": "Folder on the database server", "targets": ["onprem"]},
            {"token": BUCKET, "label": "Bucket URL", "targets": ["adb"]},
        ],
    }


def _md(text: str) -> str:
    """Prose for Markdown: a bare <PLACEHOLDER> would be read as an HTML tag and hidden, so show it as code."""
    parts = re.split(r"(`[^`]*`)", text)  # leave existing code spans alone
    return "".join(p if p.startswith("`") else re.sub(r"(<[A-Za-z][A-Za-z_ -]*>)", r"`\1`", p) for p in parts)


def guide_markdown(guide: dict[str, Any]) -> str:
    out: list[str] = []
    for target in guide["targets"]:
        intro = f"The SQL below is also in `{target['script']}`. {target['tested']}"
        out.append(f"### {target['label']} ({target['detail']})\n\n{intro}\n")
        for i, s in enumerate(target["steps"], 1):
            out.append(f"**{i}. {s['title']}** ({_md(s['who'])})\n\n{_md(s['text'])}\n")
            if s["code"]:
                out.append(f"```{s['lang']}\n{s['code']}\n```\n")
            if s["links"]:
                out.append(" · ".join(f"[{link['label']}]({link['url']})" for link in s["links"]) + "\n")
    return "\n".join(out)


def guide_sql(target: dict[str, Any], header: str) -> str:
    """One target's steps as a script: SQL as-is, everything else as comments."""
    out = [header]
    for i, s in enumerate(target["steps"], 1):
        out.append(f"-- Step {i}. {s['title']} ({s['who']})")
        out.extend(textwrap.wrap(s["text"].replace("`", ""), 110, initial_indent="-- ", subsequent_indent="-- "))
        if s["lang"] == "sql":
            out.append(s["code"])
        elif s["code"]:
            out.append("\n".join(f"--   {line}" for line in s["code"].splitlines()))
        out.append("")
    return "\n".join(out)
