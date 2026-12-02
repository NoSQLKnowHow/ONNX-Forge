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

**Docker or Podman, your choice.** Everything in this README works with either one. Podman is a drop-in replacement: swap
`docker` for `podman` in any command, and `docker compose` for `podman compose`. Rootless Podman works and is a good choice on a
shared machine. Compose is the easiest route, so it comes first.

You need Docker or Podman, and a one-time login to Oracle's registry (accept the OML4Py license first at
<https://container-registry.oracle.com>, repository `database/oml4py-client`). Then get the code:

```bash
git clone https://github.com/NoSQLKnowHow/ONNX-Forge.git
cd ONNX-Forge
```

### With Compose (recommended)

The repository includes [`docker-compose.yml`](docker-compose.yml). It builds the image, publishes the port on your machine's loopback only,
creates a persistent data volume, and applies the security hardening for you.

| | Docker | Podman |
|---|---|---|
| Log in to Oracle's registry (once) | `docker login container-registry.oracle.com` | `podman login container-registry.oracle.com` |
| Build and start | `docker compose up -d --build` | `podman compose up -d --build` |
| Show the link with your access token | `docker compose logs onnx-forge` | `podman compose logs onnx-forge` |
| Stop | `docker compose stop` | `podman compose stop` |
| Start again | `docker compose start` | `podman compose start` |
| Remove the container (data is kept) | `docker compose down` | `podman compose down` |
| Remove the container **and all data** | `docker compose down -v` | `podman compose down -v` |

Open the `http://127.0.0.1:7860/#token=...` link from the logs. The token after the `#` is your password; your browser never sends
it to the server. Set your own with `ONNX_FORGE_TOKEN=<24+ characters> docker compose up -d`, or put it in a `.env` file next to
`docker-compose.yml`.

`podman compose` needs a compose provider installed (`podman-compose` or `docker-compose`). If it says none was found, see the
troubleshooting table below.

### Without Compose

```bash
docker build -t onnx-forge .
docker run -d --name onnx-forge \
  -p 127.0.0.1:7860:7860 \
  -v onnx-forge-data:/data \
  --cap-drop ALL --security-opt no-new-privileges:true \
  onnx-forge
docker logs onnx-forge
```

For Podman, run exactly the same commands with `podman` in place of `docker`. Always publish the port on **loopback only**
(`127.0.0.1:`), never as a bare `7860:7860`. Apple Silicon needs `--platform linux/amd64` (Oracle's image is x86_64 only).

### Try the interface without Oracle's image

`ONNX_FORGE_CONVERTER=mock` swaps OML4Py for a placeholder converter. The whole UI and API work, but the bundle it makes is
**not a real model**, every screen and file says so, and database import refuses it. No Oracle login is needed.

| Docker | Podman |
|---|---|
| `docker compose --profile mock up --build onnx-forge-mock` | `podman compose --profile mock up --build onnx-forge-mock` |

(Stop the real service first; both use port 7860.)

## Deploy and test the proof of concept

This is the step-by-step procedure for standing the app up and checking that it works. Work through it in order.
Each step says what you should see. **If a step does not behave as described, stop and note the step number and the
output**; that is exactly the information needed to fix it.

> **Status.** The interface, API, eligibility rules, bundle and container hardening are tested. A **real conversion
> through OML4Py has not been run yet**, because Oracle's image needs a login. Steps 6 to 9 are therefore the first real
> test of the conversion path, so expect that something may need adjusting. Section "Not yet verified" of
> [docs/SPEC.md](docs/SPEC.md) (16.3) lists what is still open.

### What you need

- A Linux x86_64 machine with **Docker or Podman** (an OCI compute instance with Podman, as in the demo repo, works well).
  For the Compose route: Docker Compose v2 (included with current Docker), or Podman 4 or newer with `podman-compose` installed.
  Allow about 10 GB of free disk: Oracle's base image alone was reported as roughly 5 GB (not measured here).
- An Oracle account that has accepted the OML4Py license at <https://container-registry.oracle.com>
  (repository `database/oml4py-client`).
- Internet access to Hugging Face from that machine, directly or through a proxy.
- Read access to this repository. It is private, so clone with your own credentials (for example `gh repo clone`).
- For the optional database import test only: an Autonomous Database wallet and a user with `CREATE MINING MODEL`.

### Step 1. Quick look with the placeholder converter (5 minutes, no Oracle login)

Do this first if you only want to see the interface. It needs no Oracle account, and the interface itself needs no Hugging Face
access (checking a model does).

```bash
git clone https://github.com/NoSQLKnowHow/ONNX-Forge.git
cd ONNX-Forge
```

| | Docker | Podman |
|---|---|---|
| Build and start the placeholder | `docker compose --profile mock up --build onnx-forge-mock` | `podman compose --profile mock up --build onnx-forge-mock` |

Open the `http://127.0.0.1:7860/#token=...` link it prints. You should see an amber **Mock converter** banner on every screen,
and anything you convert is a placeholder that says so. Press Ctrl+C to stop it, then run
`docker compose --profile mock down` (or `podman compose --profile mock down`) before continuing, because the real service uses
the same port.

### Step 2. Log in to Oracle's registry

| Docker | Podman |
|---|---|
| `docker login container-registry.oracle.com` | `podman login container-registry.oracle.com` |

Use your Oracle account. If the next step says access is denied, you have not accepted the OML4Py license on
container-registry.oracle.com yet.

### Step 3. Build the image

| | Docker | Podman |
|---|---|---|
| Compose (recommended) | `docker compose build` | `podman compose build` |
| Without Compose | `docker build -t onnx-forge .` | `podman build -t onnx-forge .` |

Expected: the build ends without errors and the image `onnx-forge` exists (`docker images onnx-forge` or
`podman images onnx-forge`). The first build pulls Oracle's large base image, so it takes a while.
**If the build fails, send the last 30 lines of its output.** The likely trouble spots are in the base image, which has not been
tested here: where `python3` and `pip` point, and whether `groupadd` and `useradd` exist. See the troubleshooting table below.

### Step 4. Start it

**Option A: Compose (recommended).** Run these from the repository folder:

| | Docker | Podman |
|---|---|---|
| Start in the background | `docker compose up -d` | `podman compose up -d` |
| Show the link and token | `docker compose logs onnx-forge` | `podman compose logs onnx-forge` |

(`up -d --build` does steps 3 and 4 together.) This is the whole file Compose uses, `docker-compose.yml` in the repository root:

<!-- docker-compose.yml -->
```yaml
# Docker:  docker compose up -d --build
# Podman:  podman compose up -d --build
#
# Needs a one-time login to Oracle's registry first (see the README):
#   docker login container-registry.oracle.com      (or: podman login container-registry.oracle.com)
services:
  onnx-forge:
    build: .
    image: onnx-forge
    container_name: onnx-forge
    # Publish on the host's loopback only. Never use "7860:7860" (that exposes every interface).
    ports:
      - "127.0.0.1:7860:7860"
    volumes:
      - onnx-forge-data:/data
      # Optional, only for database import. Mount a wallet read-only, then enter "/wallet" in Settings.
      # On Podman with SELinux (Oracle Linux, Fedora, RHEL) add :Z, for example ./wallet:/wallet:ro,Z
      # - ./wallet:/wallet:ro
    environment:
      # Leave empty to get a random token printed in the container log at startup.
      ONNX_FORGE_TOKEN: ${ONNX_FORGE_TOKEN:-}
      # Optional proxy for Hugging Face traffic:
      # HTTPS_PROXY: http://proxy.example.com:3128
    # Hardening. The image already runs as UID 10001, never root.
    user: "10001:10001"
    cap_drop: [ALL]
    security_opt:
      - no-new-privileges:true
    # Stricter still, once verified with your OML4Py image (it may need other writable paths):
    # read_only: true
    # tmpfs: ["/tmp:size=1g,mode=1777"]
    restart: unless-stopped

  # Optional: try the interface with a placeholder converter. No Oracle login is needed, and the
  # bundles it makes are NOT real models. Start it with:  docker compose --profile mock up --build onnx-forge-mock
  # (stop the real service first; both use port 7860)
  onnx-forge-mock:
    profiles: ["mock"]
    build:
      context: .
      args:
        OML4PY_IMAGE: docker.io/library/python:3.13-slim
    image: onnx-forge:mock
    container_name: onnx-forge-mock
    ports:
      - "127.0.0.1:7860:7860"
    environment:
      ONNX_FORGE_CONVERTER: mock
      ONNX_FORGE_TOKEN: ${ONNX_FORGE_TOKEN:-}
    user: "10001:10001"
    cap_drop: [ALL]
    security_opt:
      - no-new-privileges:true

volumes:
  onnx-forge-data:
```

What it does: builds the image from the `Dockerfile`; publishes the app on **`127.0.0.1` only**, so nothing outside your machine can
reach it; keeps your history and bundles in a named volume (`onnx-forge-data`); runs as UID 10001, never root; drops all Linux
capabilities; and restarts the container unless you stop it. To choose your own access token instead of a random one, run
`ONNX_FORGE_TOKEN=<24 or more characters> docker compose up -d`, or put `ONNX_FORGE_TOKEN=...` in a `.env` file beside it.

**Option B: without Compose.** For Podman, replace `docker` with `podman`:

```bash
docker run -d --name onnx-forge \
  -p 127.0.0.1:7860:7860 \
  -v onnx-forge-data:/data \
  --cap-drop ALL --security-opt no-new-privileges:true \
  onnx-forge
docker logs onnx-forge
```

Expected with either option: the log prints `ONNX Forge 0.1.0 (converter: oml)` and a link like
`http://127.0.0.1:7860/#token=...`. There must be **no** "mock converter" warning. Keep that link private: the token in it is the
password.

If the container exits immediately, the logs say why. Do not remove `--cap-drop ALL` (or `cap_drop` in the file) as a first
reaction; note the message instead, because it tells us what the Oracle image needs.

**Running on a remote machine (for example an OCI instance).** The port is published on the machine's loopback only, so
reach it through an SSH tunnel from your own computer, then open the link in your local browser:

```bash
ssh -L 7860:127.0.0.1:7860 <user>@<machine>
```

### Step 5. Check the container's security (1 minute)

From the cloned repository, run the repeatable checks. The image is named `onnx-forge` whichever way you built it:

| Docker | Podman |
|---|---|
| `scripts/container-smoke.sh onnx-forge` | `CONTAINER_RUNTIME=podman scripts/container-smoke.sh onnx-forge` |

Expected: ten lines starting with `PASS` and a final `ALL CONTAINER CHECKS PASSED`. They confirm the container is not root,
holds no Linux capabilities, listens on exactly one port, refuses requests without the token, and refuses to run as root
even when forced with `--user 0`. (The script starts its own throwaway container on port 7890 using the mock converter, so it
does not disturb the one from step 4.)

### Step 6. Check eligibility (no conversion yet)

In the browser:

| Do this | You should see |
|---|---|
| Click `BAAI/bge-base-en-v1.5` | **Eligible, review**. Tokenizer family BERT, supported. Size 418 MB with a "quantization recommended" advisory. License MIT. |
| Type `sentence-transformers/all-mpnet-base-v2` and press **Check model** | **Not eligible**: its tokenizer class (MPNetTokenizer) is not one ONNX Forge can match to Oracle's supported families. **Configure conversion** is greyed out. |
| Type `nomic-ai/nomic-embed-text-v1.5` and press **Check model** | **Eligible, review** with a "needs custom model code" row. On the Configure screen the start button stays disabled until you tick the opt-in. Do not convert it yet. |
| Type `not-a-real-org/not-a-model` | An error saying the model may not exist or may be gated or private. |

If the tokenizer verdict for a model you care about looks wrong, note the model id. The class-to-family table is
deliberately conservative and is meant to grow with your evidence.

### Step 7. Convert a model for real

1. Check `BAAI/bge-base-en-v1.5` and click **Configure conversion**.
2. Leave the defaults: target name `BAAI_BGE_BASE_EN_V1_5`, max length 512, L2 normalization on, **Quantization: None**,
   **External data: With external data**. Press **Start conversion**.
3. Watch the five steps. The first run downloads the model from Hugging Face, so allow several minutes on CPU.
   The live log shows the converter's own output.

Expected: the screen moves to **Your model is ready for Oracle**, and the file shows a `.zip` model file. This is the first
real exercise of OML4Py, so if the job **fails**, open **History**, expand the failed row, and copy the error and the last
log lines. That is the most useful output of the whole exercise.

### Step 8. Check the bundle

Click **Download bundle** and unzip it:

```bash
unzip BAAI_BGE_BASE_EN_V1_5_*.zip -d bundle && ls -l bundle
cat bundle/manifest.json
```

Expected: four files: `BAAI_BGE_BASE_EN_V1_5.zip` (the model, kept exactly as OML4Py produced it), `load_model.sql`, `README.md`
and `manifest.json`. In the manifest, `mock` is `false`, and `artifact.sha256` matches:

```bash
sha256sum bundle/BAAI_BGE_BASE_EN_V1_5.zip
```

On the success screen, look at the verification band. **Smoke test: PASS** with a measured dimension (768) means ONNX Forge
could run the converted model locally. **SKIPPED** is acceptable and expected if onnxruntime cannot run the Oracle graph on
its own; the reason is shown. Please note which one you get.

Then repeat step 7 with **External data: Single file** and a different target name (for example `BGE_BASE_SINGLE`). Expected:
a `.onnx` model file instead of a `.zip`, and a `load_model.sql` with `DBMS_VECTOR.LOAD_ONNX_MODEL` blocks (commented out; uncomment the one that applies to you).

### Step 9. Cross-check against the demo repo (recommended)

Your demo repo already imports this kind of archive successfully. Point its `import-db` step at the `.zip` from the bundle
(see its README) and confirm it loads and returns an embedding. If it does, the external-data layout is confirmed; if it does
not, the difference between the two outputs is what to investigate.

### Step 10. Everyday behaviour

| Test | You should see |
|---|---|
| Start a second conversion while one is running | The start is refused with "A conversion is already running". |
| Start one, then press **Cancel** on the progress screen | It stops within a few seconds and shows **Cancelled**. No bundle, no leftover files. |
| Restart it (`docker compose restart` or `podman compose restart`), then open the new link from the logs | **History** still lists your conversions (the token changes on each restart unless you set `ONNX_FORGE_TOKEN`). |
| Convert six models in total | Only the five newest bundles stay on disk; the oldest row shows **Evicted** but keeps its log. |
| Settings, press **Dark** | The whole interface switches and the choice survives a reload. |

### Step 11. Database import (optional, off by default)

1. Mount your wallet read-only. With Compose, remove the `#` from the `./wallet:/wallet:ro` line in `docker-compose.yml`
   (put your wallet files in a `wallet` folder beside it, or change the left-hand path), then run `docker compose up -d`
   (or `podman compose up -d`); Compose recreates the container and your history stays in the data volume. On Podman with
   SELinux (Oracle Linux, Fedora, RHEL), write the line as `./wallet:/wallet:ro,Z`. Without Compose, remove the old container
   (`docker rm -f onnx-forge`) and add `-v /path/to/wallet:/wallet:ro` to the `docker run` command in step 4.
2. In **Settings, Database import**, switch it on and enter the service alias from the wallet's `tnsnames.ora`, the database
   user, and `/wallet`. Press **Save**.
3. Open a finished conversion. In **Database import**, enter the database password and press **Import into database**.

Expected: the log lists the upload, a staged import, a successful embedding check, and the rename. The model then appears in
`USER_MINING_MODELS` with algorithm `ONNX`, and `VECTOR_EMBEDDING(<name> USING 'hello' AS data)` returns a vector.
If you import over an existing model, the old one is kept under an `ONNX_BACKUP_...` name. This path is a port of the demo's
`import-db` and has not been run against a real database yet.

### Step 12. Send back what you found

For anything that did not match, send:

1. The step number and what you saw.
2. The container log (`docker compose logs onnx-forge`, or `docker logs onnx-forge`, or the `podman` equivalents). It contains no
   passwords; the token is only in the first lines, so remove that line.
3. For a failed conversion, the error and log lines from **History**.
4. The output of this command, run inside the same image. It shows what OML4Py really accepts and lets the tokenizer table and
   form options be checked against facts instead of assumptions (for Podman, use `podman run` instead of `docker run`):

```bash
docker run --rm --entrypoint python3 onnx-forge -c "import sys; from oml.utils import ONNXPipelineConfig as C; print(sys.version); print(C.show_templates()); print(C.show_preconfigured()); help(C.from_template)"
```

### Stop, update and clean up

| To do this | Docker | Podman |
|---|---|---|
| Stop (data is kept) | `docker compose stop` | `podman compose stop` |
| Start again (get the new link from the logs) | `docker compose start` | `podman compose start` |
| Remove the container (history and bundles are kept in the volume) | `docker compose down` | `podman compose down` |
| Remove the container **and delete all history and bundles** (cannot be undone) | `docker compose down -v` | `podman compose down -v` |
| Update to the latest code | `git pull && docker compose up -d --build` | `git pull && podman compose up -d --build` |

Without Compose, the equivalents are `docker stop onnx-forge`, `docker start onnx-forge`, `docker rm -f onnx-forge`,
`docker volume rm onnx-forge-data` (deletes all data) and `git pull && docker build -t onnx-forge .` (then run step 4 again);
use `podman` in place of `docker` for Podman.

### Troubleshooting

| Symptom | Likely cause and what to do |
|---|---|
| The build says access denied or unauthorized for `container-registry.oracle.com` | Run step 2, and accept the OML4Py license for your Oracle account on the registry website. |
| Build fails at `pip install` | The base image may point pip at an Oracle-internal index. The Dockerfile already passes `https://pypi.org/simple`; behind a proxy, add `--build-arg PIP_INDEX_URL=<your mirror>` and set `HTTPS_PROXY`. Send the error otherwise. |
| Build fails at `groupadd` or `useradd` | The base image lacks them. Send the error; the user-creation step needs adapting to that image. |
| Container exits at once | Read its log (`docker compose logs onnx-forge`). A line saying "refuses to run as root" means something forced `--user 0`; remove it. |
| The browser shows the login screen | The token changed (each start without `ONNX_FORGE_TOKEN` makes a new one). Use the newest link from the container log. |
| "Unexpected Host header" | You reached it through a different host name. Add it (`-e ONNX_FORGE_ALLOWED_HOSTS=<name>`, or an `ONNX_FORGE_ALLOWED_HOSTS` entry under `environment:` in `docker-compose.yml`) or use an SSH tunnel to `127.0.0.1`. |
| Port 7860 is already in use | Publish another host port, for example `-p 127.0.0.1:7861:7860` (in `docker-compose.yml`, change the `ports:` line to `"127.0.0.1:7861:7860"`), and change the port in the link. If it is the placeholder service from step 1, stop it first (`docker compose --profile mock down`). |
| "Could not reach Hugging Face" | The machine needs outbound HTTPS. Behind a proxy, set it in Settings, or add `HTTPS_PROXY: http://proxy:3128` under `environment:` in `docker-compose.yml` (or `-e HTTPS_PROXY=...` to `docker run`). |
| A model that needs a Hugging Face login says it may be gated | Add a read-only token in Settings, then check again. Gated models that also need custom code cannot be converted (see section 5.5 of the spec). |
| Conversion fails with "OML4Py (the 'oml' package) is not installed" | The image was built on a stand-in base, or the converter is set to mock. Rebuild without `--build-arg OML4PY_IMAGE=...`. |
| Permission errors writing `/data` with a bind mount | Use the named volume from step 4, or `chown 10001:10001` the host folder (it is owned by UID 10001 inside the container). |
| Apple Silicon | Add `--platform linux/amd64` to the build and run commands (in `docker-compose.yml`, add `platform: linux/amd64` to the service); Oracle's image is x86_64 only and runs under emulation. |
| **Podman:** `podman compose` says no compose provider was found | It only wraps a provider. Install one: `podman-compose` (`pip install --user podman-compose`, or your distribution's package) or `docker-compose`. Then run the same command again. |
| **Podman:** "permission denied" reading the wallet folder (Oracle Linux, Fedora, RHEL) | SELinux blocks the mount. Add `:Z` to the volume, for example `./wallet:/wallet:ro,Z`. |
| **Podman:** a warning that `HEALTHCHECK` is not supported for the OCI image format | Harmless: Podman builds OCI images by default and drops the health check. To keep it, build with `podman build --format docker -t onnx-forge .`. |
| **Podman:** an error about "short-name" image resolution | Use fully qualified image names. The repository's own files already do; if you set `OML4PY_IMAGE` yourself, give it in full, for example `docker.io/library/python:3.13-slim`. |
| "The container name `/onnx-forge` is already in use" | A container from the other method (Compose versus `docker run`) still exists. Remove it with `docker rm -f onnx-forge` (or `podman rm -f onnx-forge`), then start again. |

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
