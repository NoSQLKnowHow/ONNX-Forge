"""Worker subprocess entry point.

Usage: python -m onnx_forge.convert.worker <job_dir> [--list-preconfigured]

Protocol: one JSON event per line on a dedicated pipe (a duplicate of the original stdout).
Anything libraries print to stdout or stderr is redirected to stderr, which the parent logs.
"""

from __future__ import annotations

import json
import os
import sys
import traceback
from pathlib import Path

from . import events, mock_backend, oml_backend, validate


class Emitter:
    def __init__(self, stream) -> None:
        self._stream = stream

    def _send(self, event: dict) -> None:
        self._stream.write(events.encode(event) + "\n")
        self._stream.flush()

    def step(self, key: str, status: str, note: str = "") -> None:
        self._send({"type": "step", "key": key, "status": status, "note": events.clean_line(note)})

    def log(self, level: str, msg: str) -> None:
        self._send({"type": "log", "level": level if level in events.LEVELS else "INFO", "msg": events.clean_line(msg)})

    def result(self, data: dict) -> None:
        self._send({"type": "result", **data})

    def error(self, code: str, message: str) -> None:
        self._send({"type": "error", "code": code, "message": events.clean_line(message)})


def main(argv: list[str]) -> int:
    # Keep the event channel clean: send the real stdout to a private stream, point fd 1 at stderr.
    channel = os.fdopen(os.dup(1), "w", encoding="utf-8")
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    emit = Emitter(channel)

    if "--list-preconfigured" in argv:
        try:
            emit.result({"preconfigured": oml_backend.list_preconfigured()})
            return 0
        except oml_backend.ConverterUnavailable as exc:
            emit.error("converter_unavailable", str(exc))
            return 3

    job_dir = Path(argv[1])
    req = json.loads((job_dir / "request.json").read_text("utf-8"))
    mode = os.environ.get("ONNX_FORGE_CONVERTER", "oml")
    delay = float(os.environ.get("ONNX_FORGE_MOCK_DELAY", "0.4"))
    out_dir = job_dir / "work"
    try:
        if mode == "mock":
            outcome = mock_backend.run(req, out_dir, emit, delay)
        else:
            outcome = oml_backend.run(req, out_dir, emit)

        emit.step("validate", "start")
        artifact = out_dir / outcome["artifact"]
        report = validate.validate_artifact(
            artifact,
            external_data=req["external_data"],
            smoke_text=req["smoke_text"],
            log=emit.log,
            run_inference=not outcome.get("mock", False),
        )
        smoke = report["smoke"]
        if smoke["status"] == "failed":
            raise validate.ValidationError(f"Smoke test failed: {smoke.get('reason')}")
        warning = validate.normalization_warning(req["normalize"], smoke)
        if warning:
            emit.log("WARN", warning)
        emit.step("validate", "done")
        emit.result(
            {
                "artifact": outcome["artifact"],
                "artifact_bytes": report["artifact_bytes"],
                "smoke": smoke,
                "mock": bool(outcome.get("mock", False)),
                "dimensions_hint": outcome.get("dimensions_hint"),
            }
        )
        return 0
    except oml_backend.ConverterUnavailable as exc:
        emit.error("converter_unavailable", str(exc))
        return 3
    except oml_backend.DryRunFailed as exc:
        emit.error("dry_run_failed", str(exc))
        return 5
    except validate.ValidationError as exc:
        emit.error("validation_failed", str(exc))
        return 4
    except Exception as exc:  # noqa: BLE001 - last-resort reporting for any converter failure
        traceback.print_exc(file=sys.stderr)
        emit.error("conversion_failed", f"{type(exc).__name__}: {exc}")
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
