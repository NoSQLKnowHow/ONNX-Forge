"""The uploaded database wallet: checked, unpacked into a private temporary folder, and always removed."""

from __future__ import annotations

import base64
import io
import zipfile
from pathlib import Path

import pytest

from onnx_forge.wallet import WALLET_MAX_BYTES, WalletError, decode_wallet, unpacked_wallet

PEM = b"-----BEGIN ENCRYPTED PRIVATE KEY-----\n"
BOMB = {"ewallet.pem": PEM, "bomb.bin": b"\0" * (5 * 1024 * 1024)}  # 5 MB of zeros, a few KB zipped


def wallet(entries: dict[str, bytes] | None = None, **kw: object) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", **kw) as z:  # type: ignore[arg-type]
        for name, data in (entries or {"ewallet.pem": PEM, "tnsnames.ora": b"db_low = (...)", "sqlnet.ora": b""}).items():
            z.writestr(name, data)
    return buf.getvalue()


def test_a_normal_wallet_is_unpacked_privately_and_removed_afterwards():
    with unpacked_wallet(wallet()) as folder:
        assert sorted(p.name for p in folder.iterdir()) == ["ewallet.pem", "sqlnet.ora", "tnsnames.ora"]
        assert (folder / "ewallet.pem").read_bytes() == PEM
        assert folder.stat().st_mode & 0o777 == 0o700
    assert not folder.exists()


def test_it_is_removed_when_the_caller_fails_too():
    with pytest.raises(RuntimeError), unpacked_wallet(wallet()) as folder:
        raise RuntimeError("database said no")
    assert not folder.exists()


def test_a_wrapping_folder_is_fine():
    data = wallet({"Wallet_mydb/ewallet.pem": PEM, "Wallet_mydb/tnsnames.ora": b"x"})
    with unpacked_wallet(data) as folder:
        assert sorted(p.name for p in folder.iterdir()) == ["ewallet.pem", "tnsnames.ora"]


def test_paths_cannot_escape_the_folder():
    data = wallet({"../../etc/evil": b"x", "/abs/ewallet.pem": PEM, "a\\..\\b.ora": b"y"})
    with unpacked_wallet(data) as folder:
        assert sorted(p.name for p in folder.iterdir()) == ["b.ora", "evil", "ewallet.pem"]


@pytest.mark.parametrize(
    ("data", "message"),
    [
        (b"not a zip at all", "is not a .zip file"),
        (wallet({"cwallet.sso": b"x", "tnsnames.ora": b"y"}), "no ewallet.pem"),
        (wallet({"a/ewallet.pem": PEM, "b/ewallet.pem": PEM}), "two files named ewallet.pem"),
        (wallet({f"f{i}.ora": b"x" for i in range(31)} | {"ewallet.pem": PEM}), "more than a database wallet has"),
        (wallet(BOMB, compression=zipfile.ZIP_DEFLATED), "unpacks to more"),
        (wallet({"..": b"x", "ewallet.pem": PEM}), "unusable name"),
    ],
)
def test_bad_wallets_get_a_plain_english_reason(data, message):
    with pytest.raises(WalletError, match=message), unpacked_wallet(data):
        pass


def test_nothing_is_left_behind_after_a_bad_wallet(tmp_path, monkeypatch):
    monkeypatch.setenv("TMPDIR", str(tmp_path))
    import tempfile

    monkeypatch.setattr(tempfile, "tempdir", None)
    with pytest.raises(WalletError), unpacked_wallet(wallet({"cwallet.sso": b"x"})):
        pass
    assert list(Path(tmp_path).iterdir()) == []


def test_decode_checks_base64_and_size():
    assert decode_wallet(base64.b64encode(b"abc").decode()) == b"abc"
    with pytest.raises(WalletError, match="could not be read"):
        decode_wallet("%%%")
    with pytest.raises(WalletError, match="larger than 512 KB"):
        decode_wallet(base64.b64encode(b"x" * (WALLET_MAX_BYTES + 1)).decode())
