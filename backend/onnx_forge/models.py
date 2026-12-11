"""Request schemas. Everything user-supplied is validated here before it can reach a path, URL or SQL."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, field_validator

from .names import LANG_RE, valid_model_id, valid_target_name
from .wallet import WALLET_MAX_BYTES

# Room for a wallet up to twice the accepted size, so an oversized one gets wallet.py's plain-English error.
WALLET_B64_MAX = 4 * (2 * WALLET_MAX_BYTES // 3 + 1)

MAX_SEQUENCE_LIMIT = 8192


def _model_id(v: str) -> str:
    if not valid_model_id(v):
        raise ValueError("invalid model id")
    return v


ModelId = Annotated[str, Field(min_length=1, max_length=200), AfterValidator(_model_id)]
DistanceMetric = Literal["COSINE", "DOT", "EUCLIDEAN", "EUCLIDEAN_SQUARED", "MANHATTAN"]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class EligibilityRequest(Strict):
    model_id: ModelId


class ConversionRequest(Strict):
    model_id: ModelId
    target_name: str = Field(min_length=1, max_length=128)
    max_sequence_length: int = Field(ge=1, le=MAX_SEQUENCE_LIMIT)
    normalize: bool = True
    quantization: Literal["none", "int8"] = "none"
    external_data: bool = True  # owner decision D11
    distance_metric: DistanceMetric = "COSINE"
    do_lower_case: bool = True
    languages: list[str] = Field(default_factory=list, max_length=20)
    smoke_text: Annotated[str, StringConstraints(min_length=1, max_length=500)] = "Hello, Oracle AI Database"
    trust_remote_code: bool = False

    @field_validator("target_name")
    @classmethod
    def _target(cls, v: str) -> str:
        if not valid_target_name(v):
            raise ValueError("invalid Oracle model name")
        return v

    @field_validator("languages")
    @classmethod
    def _langs(cls, v: list[str]) -> list[str]:
        for item in v:
            if not LANG_RE.fullmatch(item):
                raise ValueError("invalid language code")
        return v


class SettingsPatch(Strict):
    theme: Literal["system", "light", "dark"] | None = None
    proxy_url: str | None = Field(default=None, max_length=300)
    hf_token: str | None = Field(default=None, max_length=200)
    cache_limit_gb: int | None = Field(default=None, ge=0, le=100_000, strict=True)
    db_import: dict | None = None


class ImportRequest(Strict):
    password: str = Field(min_length=1, max_length=256)
    wallet_password: str | None = Field(default=None, max_length=256)
    # The wallet .zip, base64. Used for this import only and deleted afterwards; never saved (wallet.py).
    wallet_zip: str | None = Field(default=None, max_length=WALLET_B64_MAX)


class HFTestRequest(Strict):
    """Optional body of POST /api/settings/test-hf: a token to try before saving it."""

    hf_token: str | None = Field(default=None, max_length=200)

    @field_validator("hf_token")
    @classmethod
    def _token(cls, v: str | None) -> str | None:
        if v and any(c.isspace() for c in v):
            raise ValueError("invalid token")
        return v or None
