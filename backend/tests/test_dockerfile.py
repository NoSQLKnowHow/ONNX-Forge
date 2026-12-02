"""Static checks on the Dockerfile, the OML4Py client inputs and the CI stub. The real build runs in CI."""

from __future__ import annotations

import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
DOCKERFILE = (ROOT / "Dockerfile").read_text("utf-8")
STUB_SCRIPT = ROOT / "scripts" / "make-stub-oml4py-zip.py"


def instructions(text: str) -> list[str]:
    return [ln.strip() for ln in text.splitlines() if ln.strip() and not ln.strip().startswith("#")]


def test_runs_as_a_non_root_user_to_the_end():
    users = [i for i in instructions(DOCKERFILE) if i.startswith("USER ")]
    assert users[-1] == "USER 10001:10001"


def test_exposes_exactly_one_port():
    assert [i for i in instructions(DOCKERFILE) if i.startswith("EXPOSE ")] == ["EXPOSE 7860"]


def test_base_image_arg_is_declared_before_the_first_from():
    lines = instructions(DOCKERFILE)
    first_from = next(i for i, ln in enumerate(lines) if ln.startswith("FROM "))
    assert any(ln.startswith("ARG PYTHON_IMAGE=") for ln in lines[:first_from])
    assert all(ln.split()[1].startswith(("docker.io/", "${")) for ln in lines if ln.startswith("FROM ")), "fully qualified names"


def stages(text: str) -> list[str]:
    """Split a Dockerfile into its build stages (each starts at a FROM line)."""
    parts = re.split(r"^(?=FROM )", text, flags=re.M)
    return [p for p in parts if p.startswith("FROM ")]


def test_oracles_files_are_copied_only_into_a_throwaway_stage_never_the_final_image():
    built = stages(DOCKERFILE)
    assert len(built) == 3, "frontend, pyenv (Oracle's client), runtime"
    assert "COPY vendor/" in built[1], "Oracle's files go into the throwaway Python-environment stage"
    final = built[-1]
    assert "vendor" not in final, "the final image must never see Oracle's zip or wheel"
    assert "COPY --from=pyenv /opt/venv /opt/venv" in final, "only the finished environment is carried across"


def test_no_bind_mount_because_selinux_blocks_it_on_oracle_linux():
    """A RUN --mount bind of the build context failed with 'Permission denied' under rootless Podman with SELinux
    enforcing (the default on Oracle Linux), and the error was hidden. COPY is done by the builder, so it works."""
    assert "--mount" not in "\n".join(instructions(DOCKERFILE))


def test_dockerignore_never_drops_oracles_download():
    ignore = (ROOT / ".dockerignore").read_text("utf-8").splitlines()
    assert "!vendor/*.zip" in ignore
    assert "!vendor/client/**" in ignore


def test_the_placeholder_build_skips_every_oracle_step():
    assert "ARG ONNX_FORGE_CONVERTER=oml" in DOCKERFILE
    assert 'if [ "${ONNX_FORGE_CONVERTER}" = "oml" ]' in DOCKERFILE
    assert "ONNX_FORGE_CONVERTER=${ONNX_FORGE_CONVERTER}" in DOCKERFILE


def test_matplotlib_gets_a_writable_config_dir_because_the_app_user_has_no_home():
    assert "MPLCONFIGDIR=/data/cache/matplotlib" in DOCKERFILE


def test_the_build_fails_fast_when_onnxpipeline_is_missing():
    assert "from oml.utils import ONNXPipeline, ONNXPipelineConfig" in DOCKERFILE


def test_oml4py_requirements_are_exact_pins():
    reqs = [ln for ln in (ROOT / "backend" / "requirements-oml4py.txt").read_text().splitlines() if ln and not ln.startswith("#")]
    assert reqs, "expected pinned requirements"
    assert all("==" in r for r in reqs), "Oracle documents exact versions"
    assert {"torch", "transformers", "onnx", "onnxruntime", "sentencepiece"} <= {r.split("==")[0].lower() for r in reqs}


def test_stub_requirements_file_is_empty_of_packages():
    lines = [
        ln
        for ln in (ROOT / "backend" / "requirements-oml4py-ci.txt").read_text().splitlines()
        if ln.strip() and not ln.startswith("#")
    ]
    assert lines == [], "the CI stub must not download anything"


def test_the_ci_stub_matches_the_names_the_dockerfile_looks_for(tmp_path):
    subprocess.run([sys.executable, str(STUB_SCRIPT), str(tmp_path)], check=True, capture_output=True)  # noqa: S603
    zips = list(tmp_path.glob("oml4py-client-linux-x86_64-*.zip"))
    assert len(zips) == 1
    with zipfile.ZipFile(zips[0]) as z:
        wheels = [n for n in z.namelist() if re.fullmatch(r"client/oml-[0-9.]+-cp313-cp313-linux_x86_64\.whl", n)]
        assert len(wheels) == 1
    assert "oml4py-client-linux-x86_64-*.zip" in DOCKERFILE
    assert "client/oml-*-cp313-cp313-linux_x86_64.whl" in DOCKERFILE
    assert "/vendor/client/oml-*-cp313-cp313-linux_x86_64.whl" in DOCKERFILE, "the unzipped folder form must be accepted too"


def test_the_stub_is_labelled_so_it_cannot_pass_for_the_real_thing(tmp_path):
    subprocess.run([sys.executable, str(STUB_SCRIPT), str(tmp_path)], check=True, capture_output=True)  # noqa: S603
    zip_path = next(tmp_path.glob("*.zip"))
    with (
        zipfile.ZipFile(zip_path) as z,
        zipfile.ZipFile(__import__("io").BytesIO(z.read("client/oml-2.1.1-cp313-cp313-linux_x86_64.whl"))) as w,
    ):
        assert b"STUB" in w.read("oml/utils.py")
        assert b"__stub__ = True" in w.read("oml/__init__.py")


@pytest.mark.skipif(shutil.which("git") is None, reason="git is not available")
@pytest.mark.parametrize(
    "name",
    [
        "oml4py-client-linux-x86_64-2.1.1.zip",
        "oml-2.1.1-cp313-cp313-linux_x86_64.whl",
        "client/oml-2.1.1-cp313-cp313-linux_x86_64.whl",
        "client/client.pl",
    ],
)
def test_oracles_downloads_can_never_be_committed(name):
    git = shutil.which("git")
    inside = subprocess.run([git, "-C", str(ROOT), "rev-parse", "--is-inside-work-tree"], capture_output=True, check=False)  # noqa: S603
    if inside.returncode != 0:
        pytest.skip("not a git checkout")
    res = subprocess.run([git, "-C", str(ROOT), "check-ignore", "--no-index", "-q", f"vendor/{name}"], check=False)  # noqa: S603
    assert res.returncode == 0, f"vendor/{name} must be git-ignored (Oracle's licensed software)"
    assert (ROOT / "vendor" / "README.md").is_file()


def test_ci_has_the_stub_job_and_it_never_needs_an_oracle_secret():
    wf = yaml.safe_load((ROOT / ".github" / "workflows" / "ci.yml").read_text())
    job = wf["jobs"]["oml4py-install"]
    text = yaml.safe_dump(job)
    assert "make-stub-oml4py-zip.py" in text
    assert "vendor/client" in text, "the unzipped-folder form must be tested too"
    assert "secrets." not in text
    assert "if" not in job, "the stub job must run on every push"
