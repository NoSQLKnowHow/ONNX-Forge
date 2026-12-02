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

## Deploy and test the proof of concept

This is the step-by-step procedure for standing the app up and checking that it works. Work through it in order.
Each step says what you should see. **If a step does not behave as described, stop and note the step number and the
output**; that is exactly the information needed to fix it.

> **Status.** The interface, API, eligibility rules, bundle and container hardening are tested. A **real conversion
> through OML4Py has not been run yet**, because Oracle's image needs a login. Steps 6 to 9 are therefore the first real
> test of the conversion path, so expect that something may need adjusting. Section "Not yet verified" of
> [docs/SPEC.md](docs/SPEC.md) (16.3) lists what is still open.

### What you need

- A Linux x86_64 machine with Docker or Podman (an OCI compute instance with Podman, as in the demo repo, works well).
  Allow about 10 GB of free disk: Oracle's base image alone was reported as roughly 5 GB (not measured here).
- An Oracle account that has accepted the OML4Py license at <https://container-registry.oracle.com>
  (repository `database/oml4py-client`).
- Internet access to Hugging Face from that machine, directly or through a proxy.
- Read access to this repository. It is private, so clone with your own credentials (for example `gh repo clone`).
- For the optional database import test only: an Autonomous Database wallet and a user with `CREATE MINING MODEL`.

### Step 1. Quick look with the placeholder converter (5 minutes, no Oracle login)

Do this first if you only want to see the interface. It needs no Oracle account and no Hugging Face access for the UI
itself (checking a model does need Hugging Face).

```bash
git clone https://github.com/NoSQLKnowHow/ONNX-Forge.git
cd ONNX-Forge
docker build --build-arg OML4PY_IMAGE=python:3.13-slim -t onnx-forge:mock .
docker run --rm -p 127.0.0.1:7860:7860 -e ONNX_FORGE_CONVERTER=mock onnx-forge:mock
```

Open the `http://127.0.0.1:7860/#token=...` link the container prints. You should see an amber **Mock converter** banner on
every screen. Anything you convert is a placeholder and says so. Press Ctrl+C to stop it, then continue with the real
deployment below.

### Step 2. Log in to Oracle's registry

```bash
docker login container-registry.oracle.com
```

Use your Oracle account. If the next step says access is denied, you have not accepted the OML4Py license on
container-registry.oracle.com yet.

### Step 3. Build the image

```bash
git clone https://github.com/NoSQLKnowHow/ONNX-Forge.git   # skip if you already cloned it in step 1
cd ONNX-Forge
docker build -t onnx-forge .
```

Expected: the build ends without errors and `docker images onnx-forge` lists the image. The first build pulls Oracle's large
base image, so it takes a while. **If the build fails, send the last 30 lines of its output.** The likely trouble
spots are in the base image, which has not been tested here: where `python3` and `pip` point, and whether `groupadd` and
`useradd` exist. See the troubleshooting table below.

### Step 4. Start it

```bash
docker run -d --name onnx-forge \
  -p 127.0.0.1:7860:7860 \
  -v onnx-forge-data:/data \
  --cap-drop ALL --security-opt no-new-privileges:true \
  onnx-forge
docker logs onnx-forge
```

Expected: the log prints `ONNX Forge 0.1.0 (converter: oml)` and a link like `http://127.0.0.1:7860/#token=...`.
There must be **no** "mock converter" warning. Keep that link private: the token in it is the password.

If the container exits immediately, `docker logs onnx-forge` says why. Do not remove `--cap-drop ALL` as a first reaction;
note the message instead, because it tells us what the Oracle image needs.

**Running on a remote machine (for example an OCI instance).** The port is published on the machine's loopback only, so
reach it through an SSH tunnel from your own computer, then open the link in your local browser:

```bash
ssh -L 7860:127.0.0.1:7860 <user>@<machine>
```

### Step 5. Check the container's security (1 minute)

From the cloned repository, run the repeatable checks:

```bash
scripts/container-smoke.sh onnx-forge
```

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
| `docker restart onnx-forge`, then open the new link from `docker logs` | **History** still lists your conversions (the token changes on each restart unless you set `ONNX_FORGE_TOKEN`). |
| Convert six models in total | Only the five newest bundles stay on disk; the oldest row shows **Evicted** but keeps its log. |
| Settings, press **Dark** | The whole interface switches and the choice survives a reload. |

### Step 11. Database import (optional, off by default)

1. Mount your wallet read-only when starting the container: add `-v /path/to/wallet:/wallet:ro` to the `docker run` command
   in step 4 (remove the old container first with `docker rm -f onnx-forge`; the data volume keeps your history).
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
2. `docker logs onnx-forge` (it contains no passwords; the token is only in the first lines, so remove that line).
3. For a failed conversion, the error and log lines from **History**.
4. The output of this command, run inside the same image. It shows what OML4Py really accepts and lets the tokenizer table and
   form options be checked against facts instead of assumptions:

```bash
docker run --rm --entrypoint python3 onnx-forge -c "import sys; from oml.utils import ONNXPipelineConfig as C; print(sys.version); print(C.show_templates()); print(C.show_preconfigured()); help(C.from_template)"
```

### Stop, update and clean up

```bash
docker stop onnx-forge                      # stop; data is kept
docker start onnx-forge                     # start again; get the new link with: docker logs onnx-forge
docker rm -f onnx-forge                     # remove the container; the data volume (history, bundles) is kept
docker volume rm onnx-forge-data            # also delete all history and bundles (cannot be undone)
git pull && docker build -t onnx-forge .    # update to the latest code, then run step 4 again
```

### Troubleshooting

| Symptom | Likely cause and what to do |
|---|---|
| `docker build` says access denied or unauthorized for `container-registry.oracle.com` | Run step 2, and accept the OML4Py license for your Oracle account on the registry website. |
| Build fails at `pip install` | The base image may point pip at an Oracle-internal index. The Dockerfile already passes `https://pypi.org/simple`; behind a proxy, add `--build-arg PIP_INDEX_URL=<your mirror>` and set `HTTPS_PROXY`. Send the error otherwise. |
| Build fails at `groupadd` or `useradd` | The base image lacks them. Send the error; the user-creation step needs adapting to that image. |
| Container exits at once | `docker logs onnx-forge`. A line saying "refuses to run as root" means something forced `--user 0`; remove it. |
| The browser shows the login screen | The token changed (each start without `ONNX_FORGE_TOKEN` makes a new one). Use the newest link from `docker logs onnx-forge`. |
| "Unexpected Host header" | You reached it through a different host name. Add it with `-e ONNX_FORGE_ALLOWED_HOSTS=<name>` or use an SSH tunnel to `127.0.0.1`. |
| Port 7860 is already in use | Publish another host port, for example `-p 127.0.0.1:7861:7860`, and change the port in the link. |
| "Could not reach Hugging Face" | The machine needs outbound HTTPS. Behind a proxy, set it in Settings or add `-e HTTPS_PROXY=http://proxy:3128` to `docker run`. |
| A model that needs a Hugging Face login says it may be gated | Add a read-only token in Settings, then check again. Gated models that also need custom code cannot be converted (see section 5.5 of the spec). |
| Conversion fails with "OML4Py (the 'oml' package) is not installed" | The image was built on a stand-in base, or the converter is set to mock. Rebuild without `--build-arg OML4PY_IMAGE=...`. |
| Permission errors writing `/data` with a bind mount | Use the named volume from step 4, or `chown 10001:10001` the host folder (it is owned by UID 10001 inside the container). |
| Apple Silicon | Add `--platform linux/amd64` to the build and run commands; Oracle's image is x86_64 only and runs under emulation. |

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
