"""How converter output is shown and explained. The sample is the real output of a failed conversion of
nomic-ai/nomic-embed-text-v1.5 on OML4Py 2.1.1 (the model's own code needs the einops package)."""

from __future__ import annotations

from onnx_forge.convert import events

REAL_LOG = [
    "/opt/venv/lib/python3.13/site-packages/oml/__init__.py:73: UserWarning: oml.automl import failed",
    "warn('oml.automl import failed')",
    "/opt/venv/lib/python3.13/site-packages/oml/__init__.py:79: UserWarning: oml.mlx import failed",
    "warn('oml.mlx import failed')",
    "Do you wish to run the custom code? [y/N]",
    "Traceback (most recent call last):",
    'File "/opt/venv/lib/python3.13/site-packages/transformers/dynamic_module_utils.py", line 224, in check_imports',
    "ImportError: This modeling file requires the following packages that were not found in your environment: "
    "einops. Run `pip install einops`",
    "During handling of the above exception, another exception occurred:",
    "ValueError: Could not download model.",
]
VAGUE = {"code": "conversion_failed", "message": "ValueError: Could not download model."}


def feed_all(lines):
    log = events.LibraryLog()
    entries = [e for line in lines for e in log.feed(line)]
    return log, entries


def test_the_real_failure_is_explained_instead_of_could_not_download_model():
    log, _ = feed_all(REAL_LOG)
    out = log.explain(VAGUE)
    assert out["code"] == "missing_package"
    assert "einops" in out["message"]
    assert "requirements.txt" in out["message"]
    assert "Could not download model" not in out["message"]


def test_harmless_oml4py_warnings_are_summarised_once_not_repeated():
    _, entries = feed_all(REAL_LOG)
    shown = [m for _, m in entries]
    assert sum("oml.automl and oml.mlx cannot be imported" in m for m in shown) == 1
    assert not any("UserWarning: oml.automl" in m or "warn('oml." in m for m in shown)
    assert any("ImportError" in m for m in shown), "the real error must still be shown"


def test_an_unrelated_failure_is_left_exactly_as_reported():
    log, _ = feed_all(["some other output", "RuntimeError: boom"])
    assert log.explain(VAGUE) == VAGUE


def test_several_missing_packages_are_listed():
    line = (
        "ImportError: This modeling file requires the following packages that were not found in your environment: "
        "einops, timm. Run `pip install einops timm`"
    )
    log, _ = feed_all([line])
    assert "einops, timm" in log.explain(VAGUE)["message"]


def test_only_the_most_recent_matching_line_is_used_and_old_lines_age_out():
    log = events.LibraryLog(tail=3)
    for line in REAL_LOG:
        log.feed(line)
    log.feed("a")
    log.feed("b")
    log.feed("c")
    assert log.explain(VAGUE) == VAGUE, "the einops line has aged out of the kept tail"


def test_long_output_is_capped_with_one_notice():
    log = events.LibraryLog(max_lines=3)
    entries = [e for i in range(10) for e in log.feed(f"line {i}")]
    assert len(entries) == 4
    assert entries[-1][0] == "WARN" and "hidden" in entries[-1][1]


def test_hostile_text_cannot_fake_an_explanation_with_html_or_control_characters():
    cleaned = events.clean_line(
        "\x1b[31mImportError: requires the following packages that were not found in your environment: x. Run\x00"
    )
    log, _ = feed_all([cleaned])
    assert "\x1b" not in log.explain(VAGUE)["message"]
