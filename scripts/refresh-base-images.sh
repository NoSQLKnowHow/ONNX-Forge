#!/usr/bin/env bash
# Pin (or re-pin) the Docker Hub base images in the Dockerfiles to the digest their tag points at today.
#
#   scripts/refresh-base-images.sh           update the digests in place
#   scripts/refresh-base-images.sh --check   only report; exit 1 if any digest is out of date
#
# A digest pins the exact image, so builds are reproducible, but it also means Debian security fixes only
# arrive when the digest moves. Dependabot is configured to do that (.github/dependabot.yml); this script is
# the manual way, for when you want it now or Dependabot does not.
# Only docker.io/library/* images are touched. Oracle's OML4Py image (Dockerfile.oracle-image) is left alone.
set -euo pipefail

cd "$(dirname "$0")/.."
check=false
[ "${1:-}" = "--check" ] && check=true

files=(Dockerfile Dockerfile.oracle-image)
stale=0

digest_of() {  # $1 = repository (library/python), $2 = tag (3.13-slim); prints the digest, or nothing on failure
  local token headers
  token="$(curl -fsS "https://auth.docker.io/token?service=registry.docker.io&scope=repository:$1:pull" 2>/dev/null |
    python3 -c 'import json, sys; print(json.load(sys.stdin)["token"])' 2>/dev/null)" || return 0
  # HEAD on the multi-platform index (all architectures), which Docker Hub does not count as a pull.
  headers="$(curl -sSI -H "Authorization: Bearer ${token}" \
    -H "Accept: application/vnd.oci.image.index.v1+json" \
    -H "Accept: application/vnd.docker.distribution.manifest.list.v2+json" \
    "https://registry-1.docker.io/v2/$1/manifests/$2" 2>/dev/null | tr -d '\r')" || return 0
  case "$(printf '%s\n' "${headers}" | awk '/^HTTP/ { code = $2 } END { print code }')" in
    200) printf '%s\n' "${headers}" | awk -F': ' 'tolower($1) == "docker-content-digest" { print $2 }' ;;
    429)  # the registry allows 100 requests an hour per address; Docker Hub's web API reports the same digest
      echo "Docker Hub's registry is rate limiting this address (HTTP 429); asking hub.docker.com instead." >&2
      curl -fsS "https://hub.docker.com/v2/repositories/$1/tags/$2" 2>/dev/null |
        python3 -c 'import json, sys; print(json.load(sys.stdin).get("digest") or "")' 2>/dev/null || true ;;
  esac
}

# Every docker.io/library/NAME:TAG reference, with or without a digest already.
pattern='docker\.io/library/[a-z0-9._-]+:[A-Za-z0-9._-]+(@sha256:[0-9a-f]{64})?'
images="$(grep -ohE "${pattern}" "${files[@]}" | sed 's/@.*//' | sort -u)"
[ -n "${images}" ] || { echo "No docker.io/library images found in ${files[*]}." >&2; exit 1; }

while read -r image; do                    # docker.io/library/python:3.13-slim, once even if several files use it
  name="${image#docker.io/}"; repo="${name%%:*}"; tag="${name#*:}"
  new="$(digest_of "${repo}" "${tag}")"
  case "${new}" in sha256:????????????????????????????????????????????????????????????????) ;;
    *) echo "Could not read the digest of ${image} from Docker Hub." >&2; exit 1 ;; esac
  # What the files pin it to now (empty where unpinned); several values if the files disagree.
  old="$(grep -ohE "${pattern}" "${files[@]}" | grep -F "${image}" | grep -vxF "${image}@${new}" | sed -n 's/.*@//p' | sort -u | paste -sd, -)" || true  # grep finds none when up to date
  if ! grep -ohE "${pattern}" "${files[@]}" | grep -F "${image}" | grep -qvxF "${image}@${new}"; then
    echo "up to date  ${image}@${new}"
    continue
  fi
  stale=1
  if [ -n "${old}" ]; then echo "updated     ${image}@${new}  (was ${old})"; else echo "pinned      ${image}@${new}"; fi
  if ! "${check}"; then
    # Replace this image's reference, pinned or not, in every file.
    sed -i -E "s#${image//./\\.}(@sha256:[0-9a-f]{64})?([^A-Za-z0-9._@-]|\$)#${image}@${new}\\2#g" "${files[@]}"
  fi
done <<< "${images}"

if "${check}" && [ "${stale}" -eq 1 ]; then
  echo "Some base-image digests are out of date; run scripts/refresh-base-images.sh." >&2
  exit 1
fi
