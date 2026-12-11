"""Entry point: `python -m onnx_forge`. Refuses to run as root and listens on exactly one port.

Two helper commands run in the same container (`<tool> compose exec onnx-forge python -m onnx_forge link`):
  link        print the sign-in link
  new-token   replace the stored access token (takes effect at the next restart)
"""

from __future__ import annotations

import dataclasses
import json
import logging
import os
import secrets
import sys
from collections.abc import Callable
from pathlib import Path

import uvicorn

from . import __version__
from .app import create_app
from .config import MIN_TOKEN_LENGTH, AppConfig, ConfigError
from .storage import write_json_atomic

SIGN_IN_FILE = "access-token.json"  # in the data volume, mode 0600
LINK_COMMAND = "compose exec onnx-forge python -m onnx_forge link"


class RunningAsRoot(RuntimeError):
    pass


def ensure_not_root(geteuid: Callable[[], int] = os.geteuid) -> None:
    """Owner decision D14: ONNX Forge never runs as root."""
    if geteuid() == 0:
        raise RunningAsRoot(
            "ONNX Forge refuses to run as root. Run the container as an unprivileged user "
            "(the image already does; do not override it with --user 0)."
        )


def stored_token(data_dir: Path, *, renew: bool = False) -> str:
    """The access token kept in the data volume: created on first use, so the sign-in link survives restarts."""
    path = data_dir / SIGN_IN_FILE
    if not renew:
        try:
            kept = str(json.loads(path.read_text(encoding="utf-8")).get("token", "")).strip()
            if len(kept) >= MIN_TOKEN_LENGTH:
                return kept
        except (OSError, ValueError, AttributeError):
            pass  # missing or unreadable: make a new one below
    token = secrets.token_urlsafe(32)
    write_json_atomic(path, {"token": token}, private=True)
    return token


def sign_in_lines(config: AppConfig) -> list[str]:
    if config.token_from_env:
        return [
            f"Access token: taken from ONNX_FORGE_TOKEN. Open http://127.0.0.1:{config.port}/ and paste it.",
        ]
    return [
        "Open this link to sign in (the token is the part after #; it is never sent to the server):",
        f"  http://127.0.0.1:{config.port}/#token={config.token}",
        "If you published a different host port, change the port number in that link.",
        "The link stays the same across restarts. To print it again, run one of these in the ONNX-Forge folder:",
        f"  podman {LINK_COMMAND}",
        f"  docker {LINK_COMMAND}",
    ]


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if args not in ([], ["link"], ["new-token"]):
        print("usage: python -m onnx_forge [link | new-token]", file=sys.stderr)
        return 2
    try:
        ensure_not_root()  # also for the helpers: a root-owned token file would lock the app out
        config = AppConfig.from_env()
    except (RunningAsRoot, ConfigError) as exc:
        print(f"onnx-forge: {exc}", file=sys.stderr)
        return 2
    os.umask(0o077)  # everything under /data is private to this user
    if not config.token_from_env:
        config = dataclasses.replace(config, token=stored_token(config.data_dir, renew=args == ["new-token"]))

    if args == ["link"]:
        print("\n".join(sign_in_lines(config)))
        return 0
    if args == ["new-token"]:
        if config.token_from_env:
            print("onnx-forge: the token comes from ONNX_FORGE_TOKEN; change it there instead.", file=sys.stderr)
            return 2
        print("New access token stored. Restart ONNX Forge to use it; the old link stops working then.")
        print("\n".join(sign_in_lines(config)))
        return 0

    logging.basicConfig(level=config.log_level, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    print(f"ONNX Forge {__version__} (converter: {config.converter})", flush=True)
    if config.converter == "mock":
        print("WARNING: mock converter. Output is a placeholder, not a usable model.", flush=True)
    print("\n".join(sign_in_lines(config)), flush=True)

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
