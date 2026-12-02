"""Entry point: `python -m onnx_forge`. Refuses to run as root and listens on exactly one port."""

from __future__ import annotations

import logging
import os
import sys
from collections.abc import Callable

import uvicorn

from . import __version__
from .app import create_app
from .config import AppConfig, ConfigError


class RunningAsRoot(RuntimeError):
    pass


def ensure_not_root(geteuid: Callable[[], int] = os.geteuid) -> None:
    """Owner decision D14: ONNX Forge never runs as root."""
    if geteuid() == 0:
        raise RunningAsRoot(
            "ONNX Forge refuses to run as root. Run the container as an unprivileged user "
            "(the image already does; do not override it with --user 0)."
        )


def main() -> int:
    try:
        ensure_not_root()
        config = AppConfig.from_env()
    except (RunningAsRoot, ConfigError) as exc:
        print(f"onnx-forge: {exc}", file=sys.stderr)
        return 2
    os.umask(0o077)  # everything under /data is private to this user
    logging.basicConfig(level=config.log_level, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

    print(f"ONNX Forge {__version__} (converter: {config.converter})", flush=True)
    if config.converter == "mock":
        print("WARNING: mock converter. Output is a placeholder, not a usable model.", flush=True)
    if config.token_from_env:
        print("Access token: taken from ONNX_FORGE_TOKEN.", flush=True)
        print(f"Open http://127.0.0.1:{config.port}/ and paste the token.", flush=True)
    else:
        print("Open this link (the token is in the part after #; it is never sent to the server):", flush=True)
        print(f"  http://127.0.0.1:{config.port}/#token={config.token}", flush=True)
        print("If you published a different host port, change the port number in that link.", flush=True)

    uvicorn.run(
        create_app(config),
        host=config.host,
        port=config.port,
        log_level=config.log_level.lower(),
        access_log=False,  # download tickets travel in the URL; keep them out of logs
        server_header=False,
        date_header=False,
        proxy_headers=False,
        workers=1,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
