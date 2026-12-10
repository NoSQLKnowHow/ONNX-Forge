"""Minimal Hugging Face Hub client. Talks only to huggingface.co (or the user's proxy).

Responses are untrusted input: bodies are size-capped and parsed defensively.
"""

from __future__ import annotations

import json
from typing import Any
from urllib.parse import quote

import httpx

from .names import REVISION_RE, valid_model_id

HF_BASE = "https://huggingface.co"
MAX_FILE_BYTES = 2 * 1024 * 1024  # small JSON config files only
USER_AGENT = "onnx-forge"
# Hugging Face answers 401 for a repo that does not exist exactly as it does for a gated one, so say both.
NO_ACCESS = (
    "Hugging Face did not give access to this model. It may not exist (check the spelling), "
    "or it may be gated or private; for those, add an access token in Settings."
)

NOT_ACCEPTED = "Hugging Face did not accept this token. Check that it was copied in full and has not been revoked."


class HFError(Exception):
    def __init__(self, code: str, message: str, status: int = 502) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


def _wait_hint(retry_after: str | None) -> str:
    """'in 30 seconds' / 'in about 3 minutes' from a Retry-After header in seconds; 'in a minute' when absent or unreadable."""
    try:
        seconds = int((retry_after or "").strip())
    except ValueError:
        return "in a minute"
    if seconds <= 0:
        return "in a moment"
    if seconds <= 90:
        return f"in {seconds} seconds"
    return f"in about {round(seconds / 60)} minutes"


class HFClient:
    def __init__(
        self,
        token: str | None = None,
        proxy: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        timeout: float = 15.0,
    ) -> None:
        headers = {"User-Agent": USER_AGENT}
        self._has_token = bool(token)
        if token:
            headers["Authorization"] = f"Bearer {token}"
        self._client = httpx.AsyncClient(
            base_url=HF_BASE,
            headers=headers,
            timeout=timeout,
            follow_redirects=True,
            proxy=proxy or None,
            transport=transport,
        )

    async def aclose(self) -> None:
        await self._client.aclose()

    async def __aenter__(self) -> HFClient:
        return self

    async def __aexit__(self, *exc_info: object) -> None:
        await self.aclose()

    def _status_error(self, resp: httpx.Response) -> HFError:
        """The error for a status the caller does not handle itself."""
        if resp.status_code == 429:
            advice = "" if self._has_token else " Adding a free access token in Settings raises the limit."
            return HFError(
                "hf_rate_limited",
                f"Hugging Face is limiting requests right now. Try again {_wait_hint(resp.headers.get('retry-after'))}.{advice}",
                429,
            )
        return HFError("hf_error", f"Hugging Face answered with status {resp.status_code}.")

    async def model_info(self, model_id: str) -> dict[str, Any]:
        if not valid_model_id(model_id):
            raise HFError("invalid_model_id", "That is not a valid Hugging Face model id.", 422)
        try:
            resp = await self._client.get(f"/api/models/{quote(model_id, safe='/')}", params={"blobs": "true"})
        except httpx.HTTPError as exc:
            raise HFError("hf_unreachable", f"Could not reach Hugging Face ({type(exc).__name__}).") from exc
        if resp.status_code in (401, 403):
            raise HFError("hf_no_access", NO_ACCESS, 404)
        if resp.status_code == 404:
            raise HFError("hf_not_found", "Model not found on Hugging Face.", 404)
        if resp.status_code != 200:
            raise self._status_error(resp)
        try:
            data = resp.json()
        except ValueError as exc:
            raise HFError("hf_bad_response", "Hugging Face sent an unreadable response.") from exc
        if not isinstance(data, dict):
            raise HFError("hf_bad_response", "Hugging Face sent an unexpected response.")
        return data

    async def whoami(self) -> dict[str, str | None]:
        """Ask Hugging Face who the configured token belongs to. Returns the account name and the token's role."""
        try:
            resp = await self._client.get("/api/whoami-v2")
        except httpx.HTTPError as exc:
            raise HFError("hf_unreachable", f"Could not reach Hugging Face ({type(exc).__name__}).") from exc
        if resp.status_code == 401:
            # 400, not 401: a 401 from this API means "your ONNX Forge session is invalid" to the UI.
            raise HFError("hf_token_invalid", NOT_ACCEPTED, 400)
        if resp.status_code != 200:
            raise self._status_error(resp)
        try:
            data = resp.json()
        except ValueError as exc:
            raise HFError("hf_bad_response", "Hugging Face sent an unreadable response.") from exc
        if not isinstance(data, dict):
            raise HFError("hf_bad_response", "Hugging Face sent an unexpected response.")
        auth = data.get("auth") if isinstance(data.get("auth"), dict) else {}
        token = auth.get("accessToken") if isinstance(auth.get("accessToken"), dict) else {}
        name, role = data.get("name"), token.get("role")
        return {"name": name if isinstance(name, str) else None, "role": role if isinstance(role, str) else None}

    async def file_json(self, model_id: str, filename: str, revision: str) -> dict[str, Any] | None:
        """Fetch a small JSON file at a pinned revision. Returns None if it does not exist."""
        if not valid_model_id(model_id) or not REVISION_RE.fullmatch(revision):
            raise HFError("invalid_request", "Invalid model id or revision.", 422)
        if "/" in filename or ".." in filename:
            raise HFError("invalid_request", "Invalid file name.", 422)
        url = f"/{quote(model_id, safe='/')}/resolve/{revision}/{quote(filename)}"
        try:
            async with self._client.stream("GET", url) as resp:
                if resp.status_code == 404:
                    return None
                if resp.status_code in (401, 403):
                    raise HFError("hf_no_access", NO_ACCESS, 404)
                if resp.status_code != 200:
                    raise self._status_error(resp)
                buf = bytearray()
                async for chunk in resp.aiter_bytes():
                    buf.extend(chunk)
                    if len(buf) > MAX_FILE_BYTES:
                        raise HFError("hf_bad_response", f"{filename} is larger than expected.")
        except httpx.HTTPError as exc:
            raise HFError("hf_unreachable", f"Could not reach Hugging Face ({type(exc).__name__}).") from exc
        try:
            data = json.loads(bytes(buf))
        except ValueError:
            return None
        return data if isinstance(data, dict) else None
