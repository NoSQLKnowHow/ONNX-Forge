#!/usr/bin/env python3
"""Write a STUB stand-in for Oracle's OML4Py client zip, to test the Dockerfile's install steps.

The stub contains a wheel named like Oracle's (oml-2.1.1-cp313-cp313-linux_x86_64.whl) whose `oml.utils` defines
ONNXPipeline and ONNXPipelineConfig that refuse to do anything. It exists only so CI can prove that the Dockerfile
unzips the file, installs the wheel, passes its import check and leaves no zip behind. It is NOT Oracle software, it
cannot convert a model, and an image built from it must never be used for real work.

    python scripts/make-stub-oml4py-zip.py [output_dir]       # default: vendor/
"""

from __future__ import annotations

import base64
import hashlib
import io
import sys
import zipfile
from pathlib import Path

NAME = "oml4py-client-linux-x86_64-2.1.1.zip"
WHEEL = "client/oml-2.1.1-cp313-cp313-linux_x86_64.whl"
DIST = "oml-2.1.1.dist-info"

INIT = '"""STUB of Oracle\'s oml package. Not real. Used only to test ONNX Forge\'s Dockerfile."""\n__stub__ = True\n'
UTILS = '''"""STUB. Refuses to run: this is not OML4Py."""
__stub__ = True


class _Stub:
    def __init__(self, *args, **kwargs):
        raise RuntimeError("This is a STUB of oml.utils used to test the Docker build. It is not OML4Py.")

    @classmethod
    def from_template(cls, *args, **kwargs):
        raise RuntimeError("STUB of OML4Py: not a real converter.")

    @classmethod
    def show_preconfigured(cls):
        raise RuntimeError("STUB of OML4Py: not a real converter.")


class ONNXPipeline(_Stub):
    pass


class ONNXPipelineConfig(_Stub):
    pass
'''
METADATA = "Metadata-Version: 2.1\nName: oml\nVersion: 2.1.1\nSummary: STUB of Oracle OML4Py for testing only\n"
WHEEL_META = "Wheel-Version: 1.0\nGenerator: stub\nRoot-Is-Purelib: false\nTag: cp313-cp313-linux_x86_64\n"


def _record_line(path: str, data: bytes) -> str:
    digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode()
    return f"{path},sha256={digest},{len(data)}"


def build_wheel() -> bytes:
    files = {
        "oml/__init__.py": INIT.encode(),
        "oml/utils.py": UTILS.encode(),
        f"{DIST}/METADATA": METADATA.encode(),
        f"{DIST}/WHEEL": WHEEL_META.encode(),
    }
    record = "\n".join([_record_line(p, d) for p, d in files.items()] + [f"{DIST}/RECORD,,", ""])
    files[f"{DIST}/RECORD"] = record.encode()
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for path, data in files.items():
            z.writestr(path, data)
    return buf.getvalue()


def main() -> int:
    out_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("vendor")
    out_dir.mkdir(parents=True, exist_ok=True)
    target = out_dir / NAME
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(WHEEL, build_wheel())
    print(f"wrote STUB {target} (not Oracle software; for testing the Docker build only)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
