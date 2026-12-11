"""Access token, Host/Origin checks, security headers, CSP and request size limits.

Owner decision D16: keep an access token, Origin/Host checks, strict headers and a CSP.
"""

from __future__ import annotations

import hmac
from urllib.parse import urlsplit

from fastapi import Request
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .errors import ApiError, error_body

SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
MAX_API_BODY_BYTES = 64 * 1024
# A database import carries the wallet .zip (base64), so its route alone allows more.
MAX_IMPORT_BODY_BYTES = 2 * 1024 * 1024

CSP = (
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
    "font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; "
    "frame-ancestors 'none'; object-src 'none'"
)

SECURITY_HEADERS = {
    "Content-Security-Policy": CSP,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
}


def host_name(host_header: str) -> str:
    """Host name without port, lower-cased. Handles bracketed IPv6."""
    h = host_header.strip().lower()
    if h.startswith("["):
        return h[1 : h.find("]")] if "]" in h else h
    return h.rsplit(":", 1)[0] if h.count(":") == 1 else h


def check_token(presented: str | None, expected: str) -> bool:
    if not presented:
        return False
    return hmac.compare_digest(presented.encode(), expected.encode())


def bearer_from_header(value: str | None) -> str | None:
    if not value:
        return None
    scheme, _, rest = value.partition(" ")
    return rest.strip() if scheme.lower() == "bearer" and rest else None


def make_auth_dependency(expected_token: str):
    async def require_token(request: Request) -> None:
        if not check_token(bearer_from_header(request.headers.get("authorization")), expected_token):
            raise ApiError(401, "unauthorized", "A valid access token is required.")

    return require_token


class SecurityMiddleware:
    """Pure ASGI middleware: Host allow-list, same-origin check for writes, headers, body cap."""

    def __init__(self, app: ASGIApp, allowed_hosts: frozenset[str]) -> None:
        self.app = app
        self.allowed_hosts = allowed_hosts

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope["headers"]}
        method = scope["method"]
        path = scope["path"]
        is_api = path.startswith("/api/")

        # DNS-rebinding defence: only answer to names we expect.
        if host_name(headers.get("host", "")) not in self.allowed_hosts:
            await self._reject(scope, receive, send, 421, "bad_host", "Unexpected Host header.")
            return

        if method not in SAFE_METHODS:
            origin = headers.get("origin")
            if origin is not None:
                o = urlsplit(origin)
                if o.netloc.lower() != headers.get("host", "").lower():
                    await self._reject(scope, receive, send, 403, "bad_origin", "Cross-origin request refused.")
                    return

        if is_api:
            length = headers.get("content-length")
            if method in {"POST", "PUT", "PATCH"} and length is None and "transfer-encoding" in headers:
                # Chunked bodies have no declared size, so the cap above could not be enforced.
                await self._reject(scope, receive, send, 411, "length_required", "Content-Length is required.")
                return
            cap = MAX_IMPORT_BODY_BYTES if method == "POST" and path.endswith("/import") else MAX_API_BODY_BYTES
            if length is not None and (not length.isdigit() or int(length) > cap):
                await self._reject(scope, receive, send, 413, "too_large", "Request body is too large.")
                return
            if method in {"POST", "PUT", "PATCH"} and length not in (None, "0"):
                if not headers.get("content-type", "").lower().startswith("application/json"):
                    await self._reject(scope, receive, send, 415, "bad_content_type", "Send application/json.")
                    return

        async def send_wrapped(message: Message) -> None:
            if message["type"] == "http.response.start":
                hdrs = list(message.get("headers", []))
                present = {k.lower() for k, _ in hdrs}
                for k, v in SECURITY_HEADERS.items():
                    if k.lower().encode() not in present:
                        hdrs.append((k.encode(), v.encode()))
                if is_api and b"cache-control" not in present:
                    hdrs.append((b"cache-control", b"no-store"))
                message["headers"] = hdrs
            await send(message)

        await self.app(scope, receive, send_wrapped)

    async def _reject(self, scope: Scope, receive: Receive, send: Send, status: int, code: str, msg: str) -> None:
        import json

        body = json.dumps(error_body(code, msg)).encode()
        await send(
            {
                "type": "http.response.start",
                "status": status,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"content-length", str(len(body)).encode()),
                    (b"x-content-type-options", b"nosniff"),
                    (b"cache-control", b"no-store"),
                ],
            }
        )
        await send({"type": "http.response.body", "body": body})
