"""The Compose file is the route most people will use, so its safeguards and its documentation are tested."""

from __future__ import annotations

import re
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
COMPOSE = ROOT / "docker-compose.yml"
README = ROOT / "README.md"


@pytest.fixture(scope="module")
def spec() -> dict:
    return yaml.safe_load(COMPOSE.read_text("utf-8"))


def test_compose_file_is_at_the_repo_root_under_the_widely_recognised_name():
    assert COMPOSE.is_file()
    assert not (ROOT / "compose.yaml").exists(), "keep one compose file, or tools may pick the wrong one"


def test_readme_embeds_the_real_compose_file():
    text = README.read_text("utf-8")
    m = re.search(r"<!-- docker-compose\.yml -->\n```yaml\n(.*?)\n```", text, flags=re.S)
    assert m, "the README must embed docker-compose.yml under the marker comment"
    assert m.group(1).strip() == COMPOSE.read_text("utf-8").strip(), "README copy of docker-compose.yml is out of date"


def test_services_exist(spec):
    assert set(spec["services"]) == {"onnx-forge", "onnx-forge-mock"}
    assert spec["services"]["onnx-forge"]["image"] == "onnx-forge"  # same tag as `docker build -t onnx-forge`
    assert spec["services"]["onnx-forge-mock"]["profiles"] == ["mock"], "the placeholder must never start by default"


@pytest.mark.parametrize("name", ["onnx-forge", "onnx-forge-mock"])
def test_ports_are_published_on_loopback_only(spec, name):
    ports = spec["services"][name]["ports"]
    assert ports, "expected a published port"
    for p in ports:
        assert str(p).startswith("127.0.0.1:"), f"{p} would expose the app on every interface"


@pytest.mark.parametrize("name", ["onnx-forge", "onnx-forge-mock"])
def test_services_are_hardened(spec, name):
    svc = spec["services"][name]
    assert str(svc["user"]).split(":")[0] == "10001", "must not run as root"
    assert svc["cap_drop"] == ["ALL"]
    assert "no-new-privileges:true" in svc["security_opt"]
    assert svc["read_only"] is True, "issue #25: only /data and /tmp may be writable"
    assert any(str(t).startswith("/tmp:") for t in svc["tmpfs"]), "a read-only container still needs a writable /tmp"


def test_real_service_uses_the_real_converter_and_a_data_volume(spec):
    real = spec["services"]["onnx-forge"]
    assert "ONNX_FORGE_CONVERTER" not in real["environment"], "the default must be the real converter"
    assert spec["services"]["onnx-forge-mock"]["environment"]["ONNX_FORGE_CONVERTER"] == "mock"
    assert any(str(v).startswith("onnx-forge-data:/data") for v in real["volumes"])
    assert "onnx-forge-data" in spec["volumes"]


def test_wallet_mount_is_read_only_wherever_it_appears():
    for line in COMPOSE.read_text("utf-8").splitlines():
        if "/wallet" in line and "- ./wallet" in line:
            assert ":ro" in line, "a wallet must never be mounted writable"


def test_placeholder_service_builds_without_any_oracle_file(spec):
    build = spec["services"]["onnx-forge-mock"]["build"]
    assert build["args"]["ONNX_FORGE_CONVERTER"] == "mock"
    assert "OML4PY_IMAGE" not in str(build), "the old registry base image is no longer used"


def test_project_name_is_explicit_and_lowercase(spec):
    """The repository folder is ONNX-Forge (uppercase); compose project names must be lowercase."""
    assert spec["name"] == "onnx-forge"
