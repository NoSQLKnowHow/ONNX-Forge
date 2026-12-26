"""Turn database and driver errors from a database import into one plain-English sentence and what to do next.

The raw message is still returned, separately, so the result screen can fold it under "Details" for whoever has to
search Oracle's documentation. Rules are tried in order; the first whose codes or phrases appear in the message wins.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

_CODE = re.compile(r"\b(?:ORA|PLS|DPY)-\d{4,5}\b")


@dataclass(frozen=True)
class _Rule:
    codes: tuple[str, ...]
    phrases: tuple[str, ...]
    text: str
    field: str = ""  # the field of the import form to look at, where one is to blame


_RULES = (
    _Rule(
        ("ORA-01017",),
        ("invalid username/password", "invalid credential"),
        "The database did not accept the user name or password for {user}. Check the user name, then type the password again.",
        "password",
    ),
    _Rule(
        ("ORA-28000",),
        ("account is locked",),
        "The database user {user} is locked. A DBA can unlock it with: ALTER USER {user} ACCOUNT UNLOCK;",
    ),
    _Rule(
        ("ORA-28001",),
        ("password has expired",),
        "The password for {user} has expired. Set a new one in the database (or ask your DBA), then try again.",
    ),
    _Rule(
        ("ORA-12506",),
        ("ACL filtering",),
        "The database refused the connection from this machine. On Autonomous AI Database, check that its access control "
        "list (in the console's Network section) allows this machine's IP address.",
    ),
    _Rule(
        ("ORA-12514",),
        ("does not currently know of service",),
        "The database at {dsn} does not know that service name. Check the service name in the connect string or in the "
        "wallet's tnsnames.ora.",
        "dsn",
    ),
    _Rule(
        ("DPY-4000",),
        ("unable to find",),
        "{dsn} is not one of the names in the wallet's tnsnames.ora. Use a name listed there (on Autonomous AI Database "
        "they end in _low, _medium or _high), or a full connect string such as dbhost:1521/servicename.",
        "dsn",
    ),
    _Rule(
        ("DPY-4026", "DPY-4027"),
        ("tnsnames.ora not found", "no configuration directory"),
        "{dsn} looks like a name from a wallet, but no tnsnames.ora was found. Choose your wallet .zip under Wallet, or use "
        "a full connect string such as dbhost:1521/servicename.",
        "wallet",
    ),
    _Rule(
        (),
        ("ewallet.pem", "decrypt", "PEM lib", "wallet password"),
        "The wallet could not be opened. If your wallet has a password, type it in Wallet password (on Autonomous AI "
        "Database, the password you chose when you downloaded the wallet). Otherwise download the wallet again and "
        "choose that .zip.",
        "wallet_password",
    ),
    _Rule(
        ("DPY-4011",),
        ("closed the connection",),
        "The database closed the connection straight away. On Autonomous AI Database this usually means it needs a wallet: "
        "choose your wallet .zip under Wallet, or allow TLS connections without a wallet in the database's network settings.",
        "wallet",
    ),
    _Rule(
        ("ORA-12541", "ORA-12170", "ORA-12535", "ORA-12543", "ORA-12545", "DPY-6005", "DPY-6000"),
        ("connection refused", "timed out", "name or service not known", "no route to host", "nodename nor servname"),
        "ONNX Forge could not reach the database at {dsn}. Check the host name and port, that the database is running, "
        "and that no firewall or proxy blocks connections from the container.",
        "dsn",
    ),
    _Rule(
        ("ORA-01031",),
        ("insufficient privileges",),
        "{user} is not allowed to create models. A DBA needs to run: GRANT CREATE MINING MODEL TO {user};",
    ),
    _Rule(
        ("ORA-01950", "ORA-01536"),
        ("no privileges on tablespace", "space quota exceeded"),
        "{user} has no storage space for the model. A DBA needs to give it a quota, for example: ALTER USER {user} QUOTA "
        "UNLIMITED ON DATA; (DATA on Autonomous AI Database; usually USERS elsewhere).",
    ),
    _Rule(
        ("ORA-04036", "ORA-04030"),
        ("PGA memory", "out of process memory"),
        "The database ran out of session memory while loading the model. Ask your DBA to raise PGA_AGGREGATE_LIMIT, or "
        "convert again with Int8 quantization to make the model smaller.",
    ),
    _Rule(
        ("PLS-00306",),
        ("wrong number or types of arguments",),
        "This database release cannot import models with external data. Use Oracle AI Database 26ai (or a recent 23ai "
        "release update), or convert again with External data off.",
    ),
    _Rule(
        ("PLS-00201", "ORA-00904"),
        ("VECTOR_EMBEDDING", "IMPORT_ONNX_MODEL", "DBMS_VECTOR"),
        "This database does not support ONNX embedding models. They need Oracle AI Database 23ai or 26ai.",
    ),
)

_FALLBACK = (
    "The import failed with a database error that ONNX Forge has no plain explanation for. Oracle's own message is under "
    "Details; search Oracle's error reference for its code{code}."
)


def _raw(exc: BaseException) -> str:
    return f"{type(exc).__name__}: {str(exc)[:600]}"


def _match(raw: str) -> _Rule | None:
    codes = set(_CODE.findall(raw))
    lower = raw.lower()
    for rule in _RULES:
        by_code = bool(codes.intersection(rule.codes))
        by_phrase = any(p.lower() in lower for p in rule.phrases)
        # The last two rules name a package or function, so a code alone is too broad: need both.
        needs_both = rule.codes and rule.codes[0] in {"PLS-00201"}
        if (by_code and by_phrase) if needs_both else (by_code or by_phrase):
            return rule
    return None


def field_to_check(exc: BaseException) -> str:
    """Which field of the import form the error is about: dsn, password, wallet, wallet_password, or "" for none."""
    rule = _match(_raw(exc))
    return rule.field if rule else ""


def explain(exc: BaseException, *, user: str = "", dsn: str = "") -> tuple[str, str]:
    """(plain-English message, the raw error for Details). Never includes passwords: only the driver's message."""
    raw = _raw(exc)
    rule = _match(raw)
    if rule:
        return rule.text.format(user=user or "the database user", dsn=dsn or "that address"), raw
    codes = sorted(set(_CODE.findall(raw)))
    first = codes[0] if codes else ""
    return _FALLBACK.format(code=f" ({first})" if first else ""), raw
