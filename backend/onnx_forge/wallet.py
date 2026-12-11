"""An uploaded database wallet, unpacked for one import and deleted straight after (spec section 10).

The browser keeps the wallet .zip in memory and sends it with each import. Here it is unpacked into a
private temporary folder under /tmp, which is memory-backed (tmpfs) in the shipped container, handed to
the driver, and removed when the import ends, whether it worked or not. It is never written to /data.
"""

from __future__ import annotations

import base64
import binascii
import io
import tempfile
import zipfile
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path, PurePosixPath

WALLET_MAX_BYTES = 512 * 1024  # an Autonomous AI Database wallet .zip is about 25 KB
_UNPACKED_MAX_BYTES = 4 * 1024 * 1024
_MAX_FILES = 30
_DOWNLOAD_AGAIN = (
    "Download the wallet again from your database's console (on Autonomous AI Database: Database connection, "
    "then Download wallet) and choose that .zip file."
)


class WalletError(Exception):
    """A plain-English reason the uploaded wallet can't be used."""


def decode_wallet(b64: str) -> bytes:
    try:
        data = base64.b64decode(b64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise WalletError("The wallet file could not be read. Choose the wallet .zip again.") from exc
    if len(data) > WALLET_MAX_BYTES:
        limit = WALLET_MAX_BYTES // 1024
        raise WalletError(f"The wallet file is larger than {limit} KB, so it is not a database wallet. {_DOWNLOAD_AGAIN}")
    return data


@contextmanager
def unpacked_wallet(data: bytes) -> Iterator[Path]:
    """Yield a private folder holding the wallet's files; the folder and files are gone afterwards."""
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as exc:
        raise WalletError(f"The wallet is not a .zip file. {_DOWNLOAD_AGAIN}") from exc
    with archive, tempfile.TemporaryDirectory(prefix="onnxforge-wallet-") as tmp:
        root = Path(tmp)  # created with mode 0700, readable only by the app's user
        members = [info for info in archive.infolist() if not info.is_dir()]
        if len(members) > _MAX_FILES:
            raise WalletError(f"The wallet .zip holds {len(members)} files, more than a database wallet has. {_DOWNLOAD_AGAIN}")
        budget = _UNPACKED_MAX_BYTES
        for info in members:
            # Wallets are flat; keep only the file name, so a wrapping folder is fine and no path can escape.
            name = PurePosixPath(info.filename.replace("\\", "/")).name
            if name in ("", ".", ".."):
                raise WalletError(f"The wallet .zip holds a file with an unusable name. {_DOWNLOAD_AGAIN}")
            try:
                with archive.open(info) as src, (root / name).open("xb") as dst:
                    while chunk := src.read(64 * 1024):
                        budget -= len(chunk)
                        if budget < 0:
                            raise WalletError(f"The wallet .zip unpacks to more than a database wallet would. {_DOWNLOAD_AGAIN}")
                        dst.write(chunk)
            except FileExistsError as exc:
                raise WalletError(f"The wallet .zip holds two files named {name}. {_DOWNLOAD_AGAIN}") from exc
            except (zipfile.BadZipFile, RuntimeError, OSError) as exc:  # damaged, encrypted, or unreadable member
                raise WalletError(f"The wallet .zip could not be unpacked ({name}). {_DOWNLOAD_AGAIN}") from exc
        if not (root / "ewallet.pem").is_file():
            raise WalletError("The wallet .zip has no ewallet.pem file, which ONNX Forge needs to connect. " + _DOWNLOAD_AGAIN)
        yield root
