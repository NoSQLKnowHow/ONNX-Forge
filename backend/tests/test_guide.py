"""The load-into-Oracle guide: built from the real file names, and identical in the screen, README and SQL."""

from __future__ import annotations

import zipfile

import pytest

from onnx_forge import guide


def make(files=("M.onnx", "M_external_data.json", ["M_0.data"]), dims=768, metric="COSINE"):
    return guide.build_guide(bundle_name="M_1.zip", artifact_name="M.zip", target="M", files=files, dims=dims, metric=metric)


def test_every_step_has_a_title_a_who_and_valid_links():
    for target in make()["targets"]:
        assert target["steps"][0]["title"] == "Unpack the bundle" and target["steps"][-1]["title"] == "Test it"
        for step in target["steps"]:
            assert step["title"] and step["who"] and step["text"]
            assert step["lang"] in ({"sql", "shell"} if step["code"] else {""})
            assert all(link["url"].startswith("https://docs.oracle.com/") for link in step["links"])


def test_the_test_step_checks_dimensions_and_meaning_with_the_chosen_metric():
    (test,) = [s for s in make(metric="DOT")["targets"][0]["steps"] if s["title"] == "Test it"]
    assert "returns 768 dimensions" in test["text"]
    assert "VECTOR_DIMENSION_COUNT" in test["code"] and "user_mining_models" in test["code"]
    assert test["code"].count(", DOT)") == 2 and "'a kitten'" in test["code"] and "'a tax return'" in test["code"]


def test_placeholders_appear_only_where_their_field_applies():
    g = make()
    for target in g["targets"]:
        text = "".join(s["text"] + s["code"] for s in target["steps"])
        for field in g["fields"]:
            assert (field["token"] in text) == (target["id"] in field["targets"]), (target["id"], field["token"])


def test_autonomous_copies_every_file_from_the_bucket():
    adb = make(files=("M.onnx", "M_external_data.json", ["M_0.data", "M_1.data"]))["targets"][1]
    code = "".join(s["code"] for s in adb["steps"])
    for name in ("M.onnx", "M_external_data.json", "M_0.data", "M_1.data"):
        assert f"RTRIM(bucket, '/') || '/{name}'" in code
    assert "GRANT DWROLE TO <YOUR_SCHEMA>;" in code and "DBMS_CLOUD.CREATE_CREDENTIAL" in code


def test_a_single_file_model_has_no_external_data_parts():
    g = make(files=("M.onnx", None, []), dims=None)
    text = "".join(s["text"] + s["code"] for t in g["targets"] for s in t["steps"])
    assert "external_data" not in text and "unzip M.zip" not in text
    assert "The model is one file: `M.onnx`." in text
    assert "returns the expected number of dimensions" in text


def test_model_files_reads_the_archive_and_falls_back_to_oml4py_names(tmp_path):
    art = tmp_path / "X.zip"
    with zipfile.ZipFile(art, "w") as z:
        z.writestr("graph.onnx", b"g")
        z.writestr("d1.bin", b"d")
        z.writestr("graph_external_data.json", '{"external_data_groups": [{"group_name": "d1.bin"}]}')
    assert guide.model_files(art) == ("graph.onnx", "graph_external_data.json", ["d1.bin"])
    broken = tmp_path / "Y.zip"
    broken.write_bytes(b"not a zip")
    assert guide.model_files(broken) == ("Y.onnx", "Y_external_data.json", ["Y_0.data"])
    single = tmp_path / "Z.onnx"
    single.write_bytes(b"x")
    assert guide.model_files(single) == ("Z.onnx", None, [])


def test_markdown_and_sql_carry_the_same_code():
    g = make()
    md, sql = guide.guide_markdown(g), guide.guide_sql(g, "-- header\n")
    for target in g["targets"]:
        for step in target["steps"]:
            assert step["code"] in md
            if step["lang"] == "sql":
                assert step["code"] in sql  # runnable as written
            elif step["code"]:
                for line in step["code"].splitlines():  # shell commands are commented out in the SQL file
                    assert f"--   {line}" in sql and f"\n{line}\n" not in sql
    assert max(len(line) for line in sql.splitlines() if line.startswith("-- ") and "http" not in line) <= 113


def test_markdown_shows_placeholders_in_prose_as_code():
    md = guide.guide_markdown(make())
    prose = [line for line in md.splitlines() if line and not line.startswith(("```", "[", "--", "GRANT", "CREATE", "scp"))]
    assert "(As `<YOUR_SCHEMA>`)" in md
    assert "`https://objectstorage.<region>.oraclecloud.com/n/<namespace>/b/<bucket>/o/`" in md  # code spans untouched
    assert all("<YOUR_SCHEMA>" not in line.replace("`<YOUR_SCHEMA>`", "") for line in prose if "<" in line and "=>" not in line)


@pytest.mark.parametrize(
    "kwargs",
    [
        {"target": "M'; DROP"},
        {"metric": "COSINE) --"},
        {"files": ("M.onnx", "M x.json", ["M_0.data"])},
        {"files": ("M'.onnx", None, [])},
        {"bundle_name": "a b.zip"},
    ],
)
def test_unexpected_names_are_refused(kwargs):
    args = {
        "bundle_name": "M_1.zip",
        "artifact_name": "M.zip",
        "target": "M",
        "files": ("M.onnx", None, []),
        "dims": 1,
        "metric": "COSINE",
    }
    with pytest.raises(ValueError):
        guide.build_guide(**{**args, **kwargs})
