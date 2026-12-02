"""The app cannot start without its data files and templates, so they must be tracked by git.

Regression test: a broad `data/` rule in .gitignore once kept backend/onnx_forge/data/ out of the repository.
Everything passed locally (the files existed on disk) and failed on a clean checkout.
"""

from __future__ import annotations

import shutil
import subprocess
from importlib import resources
from pathlib import Path

import pytest

import onnx_forge

PKG = Path(onnx_forge.__file__).parent
REQUIRED = [
    "data/supported_tokenizers.json",
    "data/featured_models.json",
    "templates/README.md.tmpl",
    "templates/load_model.sql.tmpl",
    "templates/load_model_external.sql.tmpl",
]


@pytest.mark.parametrize("rel", REQUIRED)
def test_required_files_exist_in_the_package(rel):
    assert resources.files("onnx_forge").joinpath(rel).is_file()


GIT = shutil.which("git")


@pytest.mark.skipif(GIT is None, reason="git is not available")
@pytest.mark.parametrize("rel", REQUIRED)
def test_required_files_are_not_git_ignored(rel):
    inside = subprocess.run([GIT, "-C", str(PKG), "rev-parse", "--is-inside-work-tree"], capture_output=True, check=False)  # noqa: S603
    if inside.returncode != 0:
        pytest.skip("not a git checkout")
    ignored = subprocess.run([GIT, "-C", str(PKG), "check-ignore", "--no-index", "-q", rel], check=False)  # noqa: S603
    assert ignored.returncode == 1, f"{rel} is ignored by .gitignore, so it would be missing from a clean clone"
