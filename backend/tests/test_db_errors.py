"""Database errors from an import, explained in plain English with the raw text kept for Details."""

from __future__ import annotations

import pytest

from onnx_forge.db_errors import explain, field_to_check


class DatabaseError(Exception):
    """Stands in for oracledb.DatabaseError: only the class name and message matter here."""


@pytest.mark.parametrize(
    ("raw", "starts"),
    [
        (
            "ORA-01017: invalid credential or not authorized; logon denied",
            "The database did not accept the user name or password for DEMO.",
        ),
        ("ORA-28000: The account is locked.", "The database user DEMO is locked."),
        ("ORA-28001: the password has expired", "The password for DEMO has expired."),
        (
            "DPY-6005: cannot connect to database. ORA-12506: TNS:listener rejected connection based on service ACL filtering",
            "The database refused the connection",
        ),
        (
            "ORA-12514: Cannot connect to database. Service x is not registered",
            "The database at mydb_low does not know that service name.",
        ),
        (
            'DPY-4000: unable to find "mydb_low" in /wallet/tnsnames.ora',
            "mydb_low is not one of the names in the wallet's tnsnames.ora.",
        ),
        (
            "DPY-4027: no configuration directory specified",
            "mydb_low looks like a name from a wallet, but no tnsnames.ora was found.",
        ),
        ("DPY-6005: cannot connect to database. [SSL] PEM lib (_ssl.c:3916)", "The wallet could not be opened."),
        ("DPY-4011: the database or network closed the connection", "The database closed the connection straight away."),
        (
            "DPY-6005: cannot connect to database. [Errno 111] Connection refused",
            "ONNX Forge could not reach the database at mydb_low.",
        ),
        ("DPY-6005: cannot connect to database. timed out", "ONNX Forge could not reach the database"),
        ("ORA-01031: insufficient privileges", "DEMO is not allowed to create models."),
        ("ORA-01950: no privileges on tablespace 'DATA'", "DEMO has no storage space for the model."),
        ("ORA-04036: PGA memory used by the instance exceeds PGA_AGGREGATE_LIMIT", "The database ran out of session memory"),
        (
            "ORA-06550: line 1, column 7: PLS-00306: wrong number or types of arguments in call to 'IMPORT_ONNX_MODEL'",
            "This database release cannot import models with external data.",
        ),
        (
            "ORA-06550: PLS-00201: identifier 'DBMS_VECTOR' must be declared",
            "This database does not support ONNX embedding models.",
        ),
    ],
)
def test_known_errors_get_a_plain_explanation_and_keep_the_raw_text(raw, starts):
    message, technical = explain(DatabaseError(raw), user="DEMO", dsn="mydb_low")
    assert message.startswith(starts), message
    assert "ORA-" not in message and "DPY-" not in message and "PLS-" not in message  # the code lives in Details
    assert technical == f"DatabaseError: {raw}"


def test_an_unknown_error_says_so_and_names_its_code():
    message, technical = explain(DatabaseError("ORA-40284: model does not exist"), user="DEMO", dsn="x")
    assert message.startswith("The import failed with a database error that ONNX Forge has no plain explanation for.")
    assert "(ORA-40284)" in message and technical.endswith("model does not exist")


def test_an_unrelated_pls_00201_is_not_blamed_on_the_release():
    message, _ = explain(DatabaseError("PLS-00201: identifier 'MY_PKG' must be declared"), user="U", dsn="d")
    assert "does not support ONNX" not in message


def test_the_raw_text_is_capped_and_blanks_are_filled_in():
    message, technical = explain(DatabaseError("ORA-01017: " + "x" * 2000))
    assert len(technical) == len("DatabaseError: ") + 600
    assert "for the database user." in message


@pytest.mark.parametrize(
    ("raw", "field"),
    [
        ("ORA-01017: invalid credential", "password"),
        ('DPY-4000: unable to find "nope" in tnsnames.ora', "dsn"),
        ("DPY-6005: cannot connect to database", "dsn"),
        ("DPY-4027: no configuration directory specified", "wallet"),
        ("could not decrypt ewallet.pem", "wallet_password"),
        ("ORA-01031: insufficient privileges", ""),  # nothing in the form would fix it
        ("ORA-40284: model does not exist", ""),
    ],
)
def test_the_field_to_look_at(raw, field):
    assert field_to_check(DatabaseError(raw)) == field
