#!/usr/bin/env bash
# Smoke-test a built ONNX Forge image against the owner's security requirements (spec 9.1):
#   - never root, - one listening port, - refuses --user 0, - healthy, - API and UI answer.
# Uses the mock converter, so it needs no Oracle login and no Hugging Face access.
#
#   scripts/container-smoke.sh onnx-forge:local
#   DOCKER_NETWORK=host scripts/container-smoke.sh onnx-forge:test   # daemons without bridge networking
set -euo pipefail

IMAGE="${1:?usage: container-smoke.sh IMAGE}"
PORT="${SMOKE_PORT:-7890}"
RUNTIME="${CONTAINER_RUNTIME:-docker}"
TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { echo "PASS: $*"; }

net_args=(-p "127.0.0.1:${PORT}:7860")
env_port=()
if [ "${DOCKER_NETWORK:-}" = "host" ]; then
  net_args=(--network host)
  env_port=(-e "ONNX_FORGE_PORT=${PORT}")
fi

CID="$($RUNTIME run -d "${net_args[@]}" "${env_port[@]}" \
  --read-only --tmpfs /tmp:size=256m,mode=1777 --cap-drop ALL --security-opt no-new-privileges:true \
  -e ONNX_FORGE_CONVERTER=mock -e "ONNX_FORGE_TOKEN=${TOKEN}" "$IMAGE")"
trap '$RUNTIME rm -f "$CID" >/dev/null 2>&1 || true' EXIT

for _ in $(seq 1 40); do
  curl -fs "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1 && break
  # Stop waiting as soon as the container has died, and show why.
  if [ "$($RUNTIME inspect -f '{{.State.Running}}' "$CID" 2>/dev/null)" != "true" ]; then
    echo "--- container exited early; its log:" >&2
    $RUNTIME logs "$CID" >&2 || true
    fail "the container stopped before it became healthy"
  fi
  sleep 1
done
curl -fs "http://127.0.0.1:${PORT}/api/health" >/dev/null || { $RUNTIME logs "$CID" >&2; fail "server did not come up"; }
pass "server answers on port ${PORT}"

uid="$($RUNTIME exec "$CID" id -u)"
[ "$uid" != "0" ] || fail "container user is root"
pass "container user is uid ${uid}, not root"

pid1_uid="$($RUNTIME exec "$CID" sh -c "awk '/^Uid:/{print \$2}' /proc/1/status")"
[ "$pid1_uid" != "0" ] || fail "the server process runs as root"
pass "server process (PID 1) runs as uid ${pid1_uid}"

caps="$($RUNTIME exec "$CID" sh -c "awk '/^CapEff:/{print \$2}' /proc/1/status")"
[ "$caps" = "0000000000000000" ] || fail "server holds Linux capabilities: ${caps}"
pass "no Linux capabilities"

ports="$($RUNTIME exec -i "$CID" python3 - <<'PY'
import os
inodes = set()
for pid in filter(str.isdigit, os.listdir("/proc")):
    try:
        for fd in os.listdir(f"/proc/{pid}/fd"):
            link = os.readlink(f"/proc/{pid}/fd/{fd}")
            if link.startswith("socket:["):
                inodes.add(link[8:-1])
    except OSError:
        pass
ports = set()
for f in ("/proc/net/tcp", "/proc/net/tcp6"):
    try:
        for line in open(f).read().splitlines()[1:]:
            p = line.split()
            if p[3] == "0A" and p[9] in inodes:
                ports.add(int(p[1].split(":")[1], 16))
    except FileNotFoundError:
        pass
print(" ".join(str(p) for p in sorted(ports)))
PY
)"
count="$(wc -w <<<"$ports" | tr -d ' ')"
[ "$count" = "1" ] || fail "expected exactly one listening port, found: ${ports:-none}"
pass "exactly one listening port (${ports})"

code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${PORT}/api/session")"
[ "$code" = "401" ] || fail "API answered ${code} without a token (expected 401)"
pass "API refuses requests without the token"

code="$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer ${TOKEN}" "http://127.0.0.1:${PORT}/api/session")"
[ "$code" = "200" ] || fail "API answered ${code} with the token"
pass "API accepts the token"

curl -fs "http://127.0.0.1:${PORT}/" | grep -q '<div id="root">' || fail "the React UI is not served"
pass "React UI is served"

hdr="$(curl -sI "http://127.0.0.1:${PORT}/" | tr -d '\r' | tr 'A-Z' 'a-z')"
grep -q "content-security-policy:" <<<"$hdr" || fail "no Content-Security-Policy header"
pass "Content-Security-Policy header present"

if $RUNTIME run --rm --user 0 -e ONNX_FORGE_CONVERTER=mock "$IMAGE" >/dev/null 2>&1; then
  fail "the image ran as root when forced with --user 0"
fi
pass "the image refuses to run as root (--user 0)"

echo "ALL CONTAINER CHECKS PASSED"
