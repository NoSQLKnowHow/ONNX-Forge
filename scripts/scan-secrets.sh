#!/usr/bin/env bash
# Fail if a tracked file contains something that looks like a committed secret.
# Intentional test fixtures carry "# pragma: allowlist secret".
set -euo pipefail
cd "$(dirname "$0")/.."
command -v detect-secrets >/dev/null || pip install --quiet detect-secrets

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
git ls-files -z | xargs -0 detect-secrets scan \
  --exclude-files '(^|/)package-lock\.json$' --exclude-files '^docs/archive/' > "$tmp"

python3 - "$tmp" <<'PY'
import json
import sys

results = json.load(open(sys.argv[1]))["results"]
found = [(path, f["line_number"], f["type"]) for path, items in sorted(results.items()) for f in items]
if found:
    print("FAIL: possible secrets found:")
    for path, line, kind in found:
        print(f"  {path}:{line}  {kind}")
    sys.exit(1)
print("PASS: no secrets found in tracked files")
PY
