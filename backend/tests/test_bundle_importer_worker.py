from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path

import pytest

from onnx_forge import bundle
from onnx_forge.convert import events, validate
from onnx_forge.importer import DbImportError, import_to_database
from onnx_forge.jobs import worker_env

from .conftest import make_config


def make_job(external: bool, mock: bool = False, trust: bool = False):
    return {
        "mock": mock,
        "request": {
            "model_id": "BAAI/bge-base-en-v1.5", "target_name": "BGE_BASE", "max_sequence_length": 512, "normalize": True,
            "quantization": "none", "external_data": external, "distance_metric": "COSINE", "do_lower_case": True,
            "languages": [], "smoke_text": "hi", "trust_remote_code": trust,
        },
        "eligibility": {
            "revision": "a" * 40, "license": "mit", "tokenizer": {"class": "BertTokenizer", "family": "BERT"},
            "estimates": {"dimensions": 768},
        },
    }  # fmt: skip


def make_zip_artifact(path: Path, names=("g.bin",)):
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("M.onnx", b"graph")
        for n in names:
            z.writestr(n, b"data")
        z.writestr("M_external_data.json", json.dumps({"external_data_groups": [{"group_name": n} for n in names]}))


def test_bundle_single_onnx(tmp_path):
    art = tmp_path / "BGE_BASE.onnx"
    art.write_bytes(b"onnxbytes")
    out = tmp_path / "out" / "b.zip"
    info = bundle.build_bundle(make_job(False), art, {"smoke": {"status": "passed", "dimensions": 768, "norm": 1.0}}, out)
    with zipfile.ZipFile(out) as z:
        assert sorted(z.namelist()) == [
            "BGE_BASE.onnx",
            "README.md",
            "load_model_adb.sql",
            "load_model_onprem.sql",
            "manifest.json",
        ]
        assert z.read("BGE_BASE.onnx") == b"onnxbytes"  # untouched
        sql = z.read("load_model_onprem.sql").decode() + z.read("load_model_adb.sql").decode()
        man = json.loads(z.read("manifest.json"))
    assert "LOAD_ONNX_MODEL" in sql and "BGE_BASE.onnx" in sql and "returns 768 dimensions" in sql
    assert "external_data_file_name" not in sql and "unzip BGE_BASE.onnx" not in sql  # a single file has neither
    assert "$" not in sql.replace("$#", "")  # no unsubstituted placeholders
    assert man["output"]["dimensions_source"] == "smoke_test"
    assert man["artifact"]["sha256"] == info["artifact_sha256"] == bundle.sha256_file(art)
    assert info["bundle_sha256"] == bundle.sha256_file(out)


def test_bundle_external_data_loads_with_the_exact_file_names(tmp_path):
    art = tmp_path / "BGE_BASE.zip"
    make_zip_artifact(art, names=("M_0.data", "M_1.data"))
    out = tmp_path / "BGE_BASE_20261211-163355.zip"
    info = bundle.build_bundle(make_job(True), art, {"smoke": {"status": "skipped"}}, out)
    with zipfile.ZipFile(out) as z:
        onprem, adb = z.read("load_model_onprem.sql").decode(), z.read("load_model_adb.sql").decode()
        readme = z.read("README.md").decode()
    sql = onprem + adb
    for text in (sql, readme):
        assert "external_data_file_name => 'M_external_data.json'" in text  # named explicitly, not guessed
        assert "file_name  => 'M.onnx'" in text and "model_name => 'BGE_BASE'" in text
        assert "M_0.data" in text and "M_1.data" in text  # every data file is copied or uploaded
        assert "unzip BGE_BASE.zip" in text  # the model's own zip is unpacked
    assert onprem.count("DBMS_VECTOR.LOAD_ONNX_MODEL(") == adb.count("DBMS_VECTOR.LOAD_ONNX_MODEL(") == 1
    assert "DIRECTORY ONNX_MODELS" in onprem and "DATA_PUMP_DIR" not in onprem  # each file holds only its own target
    assert "DATA_PUMP_DIR" in adb and "DIRECTORY ONNX_MODELS" not in adb
    assert info["scripts"] == {"load_model_onprem.sql": onprem, "load_model_adb.sql": adb}
    assert "returns the expected number of dimensions" in sql  # only an estimate, so no number is promised
    assert "$" not in sql.replace("$#", "")  # no unsubstituted template placeholders
    # Each file's header says what has been run on a real database, and no longer claims nothing was.
    assert "-- These steps were tested on Oracle AI Database 26ai Free" in onprem
    assert "have not yet been tested on Autonomous AI Database" in adb.split("\n\n")[0]
    assert "not yet verified against a live database" not in sql + readme
    assert "not endorsed by Oracle" in readme
    assert [t["id"] for t in info["guide"]["targets"]] == ["onprem", "adb"]


def test_bundle_mock_is_labeled(tmp_path):
    art = tmp_path / "BGE_BASE.onnx"
    art.write_bytes(b"x")
    bundle.build_bundle(make_job(False, mock=True), art, {"smoke": {}, "dimensions_hint": 8}, tmp_path / "m.zip")
    with zipfile.ZipFile(tmp_path / "m.zip") as z:
        assert "MOCK OUTPUT" in z.read("README.md").decode()
        assert json.loads(z.read("manifest.json"))["mock"] is True


def test_bundle_notes_custom_code(tmp_path):
    art = tmp_path / "BGE_BASE.onnx"
    art.write_bytes(b"x")
    bundle.build_bundle(make_job(False, trust=True), art, {"smoke": {}}, tmp_path / "c.zip")
    with zipfile.ZipFile(tmp_path / "c.zip") as z:
        assert "allowed by the user" in z.read("README.md").decode()


# ---- worker environment: secrets must not reach the converter ----
def test_worker_env_strips_secrets(tmp_path):
    cfg = make_config(tmp_path)
    base = {
        "PATH": "/usr/bin",
        "ONNX_FORGE_TOKEN": "t",
        "DB_PASSWORD": "p",
        "TNS_ADMIN": "/w",
        "AWS_SECRET_ACCESS_KEY": "s",
        "LANG": "C",
    }
    env = worker_env(cfg, "", {"trust_remote_code": False}, tmp_path, base)
    assert env["PATH"] == "/usr/bin" and env["LANG"] == "C"
    for k in ("ONNX_FORGE_TOKEN", "DB_PASSWORD", "TNS_ADMIN", "AWS_SECRET_ACCESS_KEY"):
        assert k not in env


def test_worker_env_hf_token_rules(tmp_path):
    cfg = make_config(tmp_path)
    assert worker_env(cfg, "hf_x", {"trust_remote_code": False}, tmp_path, {})["HF_TOKEN"] == "hf_x"
    assert "HF_TOKEN" not in worker_env(cfg, "hf_x", {"trust_remote_code": True}, tmp_path, {})  # untrusted code never sees it
    assert "HF_TOKEN" not in worker_env(cfg, "", {"trust_remote_code": False}, tmp_path, {"HF_TOKEN": "inherited"})


def test_worker_env_uses_the_settings_proxy(tmp_path):
    cfg = make_config(tmp_path)
    proxy = "http://proxy.local:3128"
    env = worker_env(cfg, "", {"trust_remote_code": False}, tmp_path, {"HTTPS_PROXY": "http://inherited:1"}, proxy_url=proxy)
    for name in ("HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"):
        assert env[name] == proxy  # the Settings value wins over an inherited one
    # Without a Settings proxy, inherited proxy variables pass through untouched.
    assert worker_env(cfg, "", {"trust_remote_code": False}, tmp_path, {"HTTPS_PROXY": "http://inherited:1"})["HTTPS_PROXY"] == (
        "http://inherited:1"
    )


# ---- event protocol ----
def test_clean_line_strips_control_chars_and_caps():
    assert events.clean_line("a\x1b[31mred\x00\r") == "a[31mred"
    assert len(events.clean_line("x" * 10000)) == events.MAX_LINE


def test_parse_rejects_forged_or_unknown_events():
    assert events.parse("not json") is None
    assert events.parse('{"type":"rm -rf"}') is None
    assert events.parse("[1,2]") is None
    assert events.parse('{"type":"log","msg":"ok"}')["type"] == "log"


# ---- artifact validation ----
def test_zip_validation_rules(tmp_path):
    good = tmp_path / "good.zip"
    make_zip_artifact(good, ("a.bin", "b.bin"))
    assert validate.inspect_artifact_zip(good).data_files == ["a.bin", "b.bin"]

    missing = tmp_path / "missing.zip"
    with zipfile.ZipFile(missing, "w") as z:
        z.writestr("M.onnx", b"g")
        z.writestr("M_external_data.json", json.dumps({"external_data_groups": [{"group_name": "ghost.bin"}]}))
    with pytest.raises(validate.ValidationError):
        validate.inspect_artifact_zip(missing)

    slip = tmp_path / "slip.zip"
    with zipfile.ZipFile(slip, "w") as z:
        z.writestr("../evil.onnx", b"g")
        z.writestr("M_external_data.json", "{}")
    with pytest.raises(validate.ValidationError):
        validate.inspect_artifact_zip(slip)

    nomanifest = tmp_path / "nm.zip"
    with zipfile.ZipFile(nomanifest, "w") as z:
        z.writestr("M.onnx", b"g")
    with pytest.raises(validate.ValidationError):
        validate.inspect_artifact_zip(nomanifest)


def test_validate_rejects_missing_empty_and_bad_graph(tmp_path):
    logs = []
    log = lambda lvl, msg: logs.append((lvl, msg))  # noqa: E731
    with pytest.raises(validate.ValidationError):
        validate.validate_artifact(tmp_path / "none.onnx", external_data=False, smoke_text="x", log=log)
    empty = tmp_path / "e.onnx"
    empty.write_bytes(b"")
    with pytest.raises(validate.ValidationError):
        validate.validate_artifact(empty, external_data=False, smoke_text="x", log=log)
    bad = tmp_path / "b.onnx"
    bad.write_bytes(b"this is not a protobuf graph")
    with pytest.raises(validate.ValidationError):
        validate.validate_artifact(bad, external_data=False, smoke_text="x", log=log, run_inference=False)


def test_validate_accepts_real_onnx_graph(tmp_path):
    pytest.importorskip("onnx")
    from onnx_forge.convert.mock_backend import _tiny_graph_bytes

    p = tmp_path / "ok.onnx"
    p.write_bytes(_tiny_graph_bytes())
    rep = validate.validate_artifact(p, external_data=False, smoke_text="x", log=lambda *_: None, run_inference=False)
    assert rep["artifact_bytes"] > 0


# ---- database importer, against a fake connection ----
class FakeCursor:
    def __init__(self, existing_algorithm=None, dims=768):
        self.calls, self._last, self.existing, self.dims = [], None, existing_algorithm, dims
        self.connection = FakeConn.current

    def execute(self, sql, binds=None):
        self.calls.append((sql, binds))
        self._last = sql

    def fetchone(self):
        if "FROM user_mining_models WHERE model_name" in (self._last or "") and "algorithm FROM" in self._last:
            return (self.existing,) if self.existing else None
        if "VECTOR_EMBEDDING" in (self._last or ""):
            return ([0.1] * self.dims,)
        return ("M", "ONNX", "EMBEDDING")

    def close(self):
        pass


class FakeBlob:
    def __init__(self):
        self.data = b""

    def write(self, chunk, offset):
        self.data += chunk


class FakeConn:
    current = None

    def __init__(self, **kwargs):
        FakeConn.current = self
        self.kwargs, self.closed, self.cursors = kwargs, False, []

    def cursor(self):
        c = FakeCursor(existing_algorithm=getattr(FakeConn, "existing", None), dims=getattr(FakeConn, "dims", 768))
        self.cursors.append(c)
        return c

    def createlob(self, _t):
        return FakeBlob()

    def close(self):
        self.closed = True


def run_import(tmp_path, artifact_name, existing=None, dims=768, expected=768, cfg=None, wallet_zip=None):
    tmp = tmp_path / "t"
    tmp.mkdir(exist_ok=True)
    FakeConn.existing, FakeConn.dims = existing, dims
    bundle_zip = tmp_path / "bundle.zip"
    with zipfile.ZipFile(bundle_zip, "w") as z:
        if artifact_name.endswith(".onnx"):
            z.writestr(artifact_name, b"graph")
        else:
            make_zip_artifact(tmp_path / "inner.zip")
            z.write(tmp_path / "inner.zip", artifact_name)
    return import_to_database(
        cfg=cfg or {"dsn": "db_low", "user": "DEMO"},
        password="pw",  # pragma: allowlist secret
        wallet_password="wpw" if wallet_zip else None,  # pragma: allowlist secret
        wallet_zip=wallet_zip,
        bundle_zip=bundle_zip, artifact_name=artifact_name, target_name="BGE_BASE", expected_dims=expected,
        smoke_text="hello", tmp_dir=tmp, connect=FakeConn, blob_type="BLOB",
    )  # fmt: skip


def test_import_single_onnx_uses_staging_then_rename(tmp_path):
    out = run_import(tmp_path, "BGE_BASE.onnx")
    calls = FakeConn.current.cursors[0].calls
    sqls = [c[0] for c in calls]
    assert any("IMPORT_ONNX_MODEL(:name, :model, JSON(:metadata))" in s for s in sqls)
    imp = next(c for c in calls if "IMPORT_ONNX_MODEL" in c[0])
    assert imp[1]["name"].startswith("ONNX_STAGE_")  # never straight into the real name
    rename = next(c for c in calls if "RENAME_MODEL" in c[0])
    assert rename[1]["target"] == "BGE_BASE" and rename[1]["backup"] is None
    assert out["dimensions"] == 768 and out["backup_name"] is None
    assert FakeConn.current.closed
    assert FakeConn.current.kwargs["password"] == "pw"  # pragma: allowlist secret
    assert "config_dir" not in FakeConn.current.kwargs  # no wallet uploaded: a plain connect string


def _wallet_zip(**files: bytes) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for name, data in (files or {"ewallet.pem": b"pem", "tnsnames.ora": b"db_low = (...)"}).items():
            z.writestr(name, data)
    return buf.getvalue()


def test_an_uploaded_wallet_is_used_for_the_connection_and_deleted_afterwards(tmp_path, monkeypatch):
    seen = {}
    real_init = FakeConn.__init__

    def init(self, **kwargs):
        real_init(self, **kwargs)
        wallet = Path(kwargs["config_dir"])
        seen.update(dir=wallet, files=sorted(p.name for p in wallet.iterdir()), mode=wallet.stat().st_mode & 0o777)

    monkeypatch.setattr(FakeConn, "__init__", init)
    run_import(tmp_path, "BGE_BASE.onnx", wallet_zip=_wallet_zip())
    kwargs = FakeConn.current.kwargs
    assert kwargs["config_dir"] == kwargs["wallet_location"] == str(seen["dir"])
    assert kwargs["wallet_password"] == "wpw"  # pragma: allowlist secret
    assert seen["files"] == ["ewallet.pem", "tnsnames.ora"] and seen["mode"] == 0o700
    assert not seen["dir"].exists()  # gone as soon as the import ended
    assert not any("wallet" in p.name for p in tmp_path.rglob("*"))  # never written under the data folder


def test_the_wallet_is_deleted_when_the_import_fails_too(tmp_path, monkeypatch):
    seen = {}
    real_init = FakeConn.__init__

    def init(self, **kwargs):
        real_init(self, **kwargs)
        seen["dir"] = Path(kwargs["config_dir"])

    monkeypatch.setattr(FakeConn, "__init__", init)
    with pytest.raises(DbImportError, match="expected embedding"):
        run_import(tmp_path, "BGE_BASE.onnx", dims=384, expected=768, wallet_zip=_wallet_zip())
    assert seen["dir"] and not seen["dir"].exists()


def test_a_bad_wallet_stops_before_connecting(tmp_path):
    FakeConn.current = None
    with pytest.raises(DbImportError, match="no ewallet.pem"):
        run_import(tmp_path, "BGE_BASE.onnx", wallet_zip=_wallet_zip(**{"cwallet.sso": b"x"}))
    assert FakeConn.current is None


def test_import_external_data_zip_passes_groups(tmp_path):
    run_import(tmp_path, "BGE_BASE.zip")
    imp = next(c for c in FakeConn.current.cursors[0].calls if "IMPORT_ONNX_MODEL" in c[0])
    assert "EXTERNAL_DATA_GROUPS_T" in imp[0]
    assert imp[1]["filename0"] == "g.bin"
    assert "external_metadata" in imp[1]


def test_import_keeps_backup_of_existing_onnx_model(tmp_path):
    out = run_import(tmp_path, "BGE_BASE.onnx", existing="ONNX")
    rename = next(c for c in FakeConn.current.cursors[0].calls if "RENAME_MODEL" in c[0])
    assert rename[1]["backup"].startswith("ONNX_BACKUP_")
    assert out["backup_name"] == rename[1]["backup"]


def test_import_refuses_to_replace_a_non_onnx_model(tmp_path):
    with pytest.raises(DbImportError, match="not an ONNX model"):
        run_import(tmp_path, "BGE_BASE.onnx", existing="SVM")


def test_import_wrong_dimension_stops_before_rename(tmp_path):
    with pytest.raises(DbImportError, match="expected embedding"):
        run_import(tmp_path, "BGE_BASE.onnx", dims=384, expected=768)
    assert not any("RENAME_MODEL" in c[0] for c in FakeConn.current.cursors[0].calls)
    assert FakeConn.current.closed


def test_import_never_interpolates_user_values_into_sql(tmp_path):
    run_import(tmp_path, "BGE_BASE.onnx")
    for sql, _ in FakeConn.current.cursors[0].calls:
        assert "hello" not in sql and "pw" not in sql and "DEMO" not in sql


def test_import_validates_inputs(tmp_path):
    with pytest.raises(DbImportError):
        run_import(tmp_path, "BGE_BASE.onnx", cfg={"dsn": "", "user": ""})
    with pytest.raises(DbImportError):
        import_to_database(
            cfg={"dsn": "x", "user": "y"}, password="p", wallet_password=None, bundle_zip=tmp_path / "b.zip",
            artifact_name="../x.onnx", target_name="BGE_BASE", expected_dims=None, smoke_text="s", tmp_dir=tmp_path,
            connect=FakeConn, blob_type="BLOB",
        )  # fmt: skip
    with pytest.raises(DbImportError, match="unsafe identifier"):
        import_to_database(
            cfg={"dsn": "x", "user": "y"}, password="p", wallet_password=None, bundle_zip=tmp_path / "b.zip",
            artifact_name="a.onnx", target_name="X; DROP TABLE T", expected_dims=None, smoke_text="s", tmp_dir=tmp_path,
            connect=FakeConn, blob_type="BLOB",
        )  # fmt: skip


# ---- real inference through onnxruntime on a tiny genuine ONNX graph ----
def _string_to_vector_graph() -> bytes:
    """string input -> Cast to float -> reshape [1,1]. Lets a test run a real session with a string input."""
    onnx = pytest.importorskip("onnx")
    import numpy as np
    from onnx import TensorProto, helper, numpy_helper

    x = helper.make_tensor_value_info("input", TensorProto.STRING, [1])
    y = helper.make_tensor_value_info("embedding", TensorProto.FLOAT, [1, 1])
    shape = numpy_helper.from_array(np.array([1, 1], dtype=np.int64), "shape")
    graph = helper.make_graph(
        [
            helper.make_node("Cast", ["input"], ["f"], to=TensorProto.FLOAT),
            helper.make_node("Reshape", ["f", "shape"], ["embedding"]),
        ],
        "g",
        [x],
        [y],
        [shape],
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 8
    onnx.checker.check_model(model)
    return model.SerializeToString()


def test_validate_runs_real_inference_on_single_onnx(tmp_path):
    pytest.importorskip("onnxruntime")
    p = tmp_path / "m.onnx"
    p.write_bytes(_string_to_vector_graph())
    rep = validate.validate_artifact(p, external_data=False, smoke_text="0.5", log=lambda *_: None)
    assert rep["smoke"]["status"] == "passed"
    assert rep["smoke"]["dimensions"] == 1
    assert rep["smoke"]["norm"] == 0.5


def test_validate_runs_real_inference_inside_external_data_archive(tmp_path):
    pytest.importorskip("onnxruntime")
    z = tmp_path / "m.zip"
    with zipfile.ZipFile(z, "w") as zf:
        zf.writestr("M.onnx", _string_to_vector_graph())
        zf.writestr("w.bin", b"\x00" * 16)
        zf.writestr("M_external_data.json", json.dumps({"external_data_groups": [{"group_name": "w.bin"}]}))
    rep = validate.validate_artifact(z, external_data=True, smoke_text="0.25", log=lambda *_: None)
    assert rep["smoke"]["status"] == "passed" and rep["smoke"]["norm"] == 0.25


def test_inference_failure_is_skipped_not_fatal(tmp_path):
    pytest.importorskip("onnxruntime")
    from onnx_forge.convert.mock_backend import _tiny_graph_bytes

    p = tmp_path / "mock.onnx"
    p.write_bytes(_tiny_graph_bytes())  # takes a float tensor, so a string input must fail cleanly
    logs = []
    rep = validate.validate_artifact(p, external_data=False, smoke_text="hello", log=lambda lvl, m: logs.append(lvl))
    assert rep["smoke"]["status"] == "skipped"
    assert "WARN" in logs


def test_external_archive_is_extracted_safely_and_checked(tmp_path):
    from onnx_forge.convert.mock_backend import _tiny_graph_bytes

    z = tmp_path / "m.zip"
    with zipfile.ZipFile(z, "w") as zf:
        zf.writestr("M.onnx", _tiny_graph_bytes())
        zf.writestr("w.bin", b"0")
        zf.writestr("M_external_data.json", json.dumps({"external_data_groups": [{"group_name": "w.bin"}]}))
    rep = validate.validate_artifact(z, external_data=True, smoke_text="x", log=lambda *_: None, run_inference=False)
    assert rep["smoke"] == {"status": "skipped", "reason": "disabled"}
