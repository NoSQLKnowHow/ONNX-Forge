# ONNX Forge

Convert Hugging Face embedding models into ONNX bundles that Oracle AI Database can load, using Oracle's
OML4Py ONNX pipeline. A React web app in one container, with a JSON API behind it.

1. Enter a Hugging Face model id.
2. ONNX Forge checks whether Oracle can load it. A model is **eligible only if its tokenizer is one Oracle documents
   as supported** (BERT, GPT2, SentencePiece, CLIP, RoBERTa). There is no override.
3. Configure and convert it with OML4Py. The OML4Py `.onnx` (or `.zip` with external data) is kept exactly as created.
4. Download a bundle: the model file, `load_model.sql`, `README.md` and `manifest.json`.
5. Optionally import it straight into Oracle Autonomous AI Database. This is **off by default**.

> Independent project, not endorsed by Oracle. The real conversion needs Oracle's OML4Py client image, which
> only runs on Linux x86_64 and needs a free Oracle account to pull.

## Run it

You need Docker or Podman, and a one-time login to Oracle's registry (accept the OML4Py license first at
<https://container-registry.oracle.com>, repository `database/oml4py-client`):

```bash
docker login container-registry.oracle.com
```

Get the code and build:

```bash
git clone https://github.com/NoSQLKnowHow/ONNX-Forge.git
cd ONNX-Forge
docker build -t onnx-forge .
```

Run it. Publish the port on **loopback only** (`127.0.0.1:`), never as a bare `7860:7860`:

```bash
docker run -d --name onnx-forge \
  -p 127.0.0.1:7860:7860 \
  -v onnx-forge-data:/data \
  --cap-drop ALL --security-opt no-new-privileges:true \
  onnx-forge
```

Open the link the container prints. It carries a random access token after the `#`, which your browser never sends to the server:

```bash
docker logs onnx-forge
```

Or use Compose, which applies the same hardening:

```bash
docker compose up --build
```

Podman works the same way: substitute `podman` for `docker` and `podman compose` for `docker compose`.
Apple Silicon needs `--platform linux/amd64` (Oracle's image is x86_64 only).

### Try the interface without Oracle's image

`ONNX_FORGE_CONVERTER=mock` swaps OML4Py for a placeholder converter. The whole UI and API work, but the bundle it makes is
**not a real model**, every screen and file says so, and database import refuses it.

```bash
docker build --build-arg OML4PY_IMAGE=python:3.13-slim -t onnx-forge:mock .
docker run --rm -p 127.0.0.1:7860:7860 -e ONNX_FORGE_CONVERTER=mock onnx-forge:mock
```

## Settings

| Environment variable | Default | Meaning |
|---|---|---|
| `ONNX_FORGE_TOKEN` | random each start | Access token (24+ characters). Unset means a random one is printed in the log. |
| `ONNX_FORGE_CONVERTER` | `oml` | `oml` (real OML4Py) or `mock` (placeholder, for trying the UI). |
| `ONNX_FORGE_PORT` | `7860` | The single listening port. |
| `ONNX_FORGE_HOST` | `127.0.0.1` (`0.0.0.0` in the image) | Bind address inside the container. |
| `ONNX_FORGE_DATA_DIR` | `/data` | Where settings, jobs and bundles live. Mount a volume here. |
| `ONNX_FORGE_ALLOWED_HOSTS` | `localhost,127.0.0.1,::1` | Extra Host names to answer to (DNS-rebinding guard). |
| `ONNX_FORGE_JOB_TIMEOUT` | `3600` | Seconds before a conversion is stopped. |
| `HTTPS_PROXY` / `NO_PROXY` | unset | Standard proxy variables for Hugging Face traffic (also settable in the UI). |

In the UI, **Settings** holds the theme, a proxy, an optional Hugging Face token (for gated models) and the database import switch.

### Database import (off by default)

Turn it on in Settings, give it a service alias and user, and mount your wallet read-only
(`-v ~/wallet:/wallet:ro`, then enter `/wallet`). The database password is typed for each import and is never stored.
The model is uploaded under a temporary name, checked, then renamed into place; any previous model is kept as a backup.
This follows the flow in [hf-to-onnx-oracle-demo](https://github.com/NoSQLKnowHow/hf-to-onnx-oracle-demo).

## Security

- **One port.** The container listens on 7860 and nothing else.
- **Never root.** The image runs as UID 10001 and the app refuses to start as root, even with `--user 0`.
- **Access token** on every API call; Host and Origin checks; strict headers and a Content-Security-Policy with no inline scripts.
- **No known problems in the code**, enforced in CI: `ruff` security rules, `bandit`, `pip-audit`, `npm audit`, an ESLint security
  plugin and a secret scan. This is evidence, not a guarantee.
- Models that ship custom code are blocked unless you tick an explicit opt-in. That code is **not sandboxed**; read
  [docs/SPEC.md](docs/SPEC.md) section 5.5 before using it.
- Database credentials are never stored or passed to the converter process.

## Develop

```bash
# backend (Python 3.13)
cd backend && python -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
pytest && ruff check . && bandit -q -r onnx_forge -c pyproject.toml

# frontend (Node 22)
cd frontend && npm ci
npm test && npm run lint && npm run build
npm run dev          # http://localhost:5173, proxies /api to :7860

# run the whole thing locally with the placeholder converter
ONNX_FORGE_CONVERTER=mock ONNX_FORGE_DATA_DIR=./data ONNX_FORGE_STATIC_DIR=./frontend/dist \
  python -m onnx_forge            # run from backend/, as a non-root user

# container checks (non-root, one port, headers, health)
scripts/container-smoke.sh onnx-forge:local
```

## Documents

- [`docs/SPEC.md`](docs/SPEC.md): the specification, the decisions behind it, what was verified, and what still needs your environment.
- [`docs/archive/`](docs/archive/): the original v1.5 spec, design file and HTML mockup (the visual target for the UI).
