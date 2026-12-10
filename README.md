# ONNX Forge

Convert Hugging Face embedding models into ONNX bundles that Oracle AI Database can load, using Oracle's
OML4Py ONNX pipeline. A React web app in one container, with a JSON API behind it.

1. Enter a Hugging Face model id.
2. ONNX Forge checks whether Oracle can load it. A model is **eligible only if its tokenizer is one Oracle documents
   as supported** (BERT, GPT2, SentencePiece, CLIP, RoBERTa). There is no override.
3. Configure and convert it with OML4Py. The OML4Py `.onnx` (or `.zip` with external data) is kept exactly as created.
4. Download a bundle: the model file, `load_model.sql`, `README.md` and `manifest.json`.
5. Optionally import it straight into Oracle Autonomous AI Database. This is **off by default**.

![The Models screen: BAAI/bge-base-en-v1.5 checked and shown as Eligible with a size advisory, with the full list of checks on the right](docs/images/01-models-eligible.png)

*The Models screen. Type a Hugging Face model id, press **Check model**, and the report on the right says whether Oracle can load it and why.*

> Independent project, not endorsed by Oracle. ONNX Forge **installs Oracle's OML4Py client itself**, so you do not need
> Oracle's OML4Py container image or a container-registry login. You download Oracle's client zip once (you accept Oracle's
> license on their site) and the build does the rest. Linux x86_64 only.

## Run it

**Docker or Podman, your choice.** Everything in this README works with either one. Podman is a drop-in replacement: swap
`docker` for `podman` in any command, and `docker compose` for `podman compose`. Rootless Podman works and is a good choice on a
shared machine. Compose is the easiest route, so it comes first.

You need Docker or Podman, and **Oracle's OML4Py client zip** (a one-time download). Get the code first:

```bash
git clone https://github.com/NoSQLKnowHow/ONNX-Forge.git
cd ONNX-Forge
```

Then download Oracle's client and put it in the `vendor/` folder, **without unzipping it** (the build does that). Full steps are in
[`vendor/README.md`](vendor/README.md) and in step 2 below. The short version: open
[Oracle's OML4Py downloads page](https://www.oracle.com/technetwork/database/database-technologies/python/machine-learning-for-python/downloads/index.html),
accept the license, and download **Oracle Machine Learning for Python Client Install for Oracle AI Database on Linux 64 bit**
(`oml4py-client-linux-x86_64-2.1.1.zip`).

### With Compose (recommended)

The repository includes [`docker-compose.yml`](docker-compose.yml). It builds the image, publishes the port on your machine's loopback only,
creates a persistent data volume, and applies the security hardening for you.

| | Docker | Podman |
|---|---|---|
| Build and start | `docker compose up -d --build onnx-forge` | `podman compose up -d --build onnx-forge` |
| Show the link with your access token | `docker compose logs onnx-forge` | `podman compose logs onnx-forge` |
| Stop | `docker compose stop` | `podman compose stop` |
| Start again | `docker compose start` | `podman compose start` |
| Remove the container (data is kept) | `docker compose down` | `podman compose down` |
| Remove the container **and all data** | `docker compose down -v` | `podman compose down -v` |

Open the `http://127.0.0.1:7860/#token=...` link from the logs. The token after the `#` is your password; your browser never sends
it to the server. Set your own with `ONNX_FORGE_TOKEN=<24+ characters> docker compose up -d`, or put it in a `.env` file next to
`docker-compose.yml`.

`podman compose` only wraps a compose provider, so one must be installed. On Oracle Linux the dependable way is pip, which needs no
extra repositories and no root access to the machine's package set:

```bash
sudo dnf install -y python3-pip            # only if pip is missing
python3 -m pip install --user podman-compose
export PATH="$HOME/.local/bin:$PATH"       # if the command is not found afterwards
podman-compose --version
```

You can then run `podman-compose ...` directly, or `podman compose ...`, which calls it. `podman-compose` drives the `podman`
command itself, so it needs no background service or socket. Its volume is named after the project (`onnx-forge_onnx-forge-data`),
so data from an earlier plain `podman run` stays in that container's separate `onnx-forge-data` volume. If a container named
`onnx-forge` already exists from a `podman run`, remove it first (`podman rm -f onnx-forge`).

### Without Compose

```bash
docker build -t onnx-forge .
docker run -d --name onnx-forge \
  -p 127.0.0.1:7860:7860 \
  -v onnx-forge-data:/data \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --read-only --tmpfs /tmp:size=1g,mode=1777 \
  onnx-forge
docker logs onnx-forge
```

For Podman, run exactly the same commands with `podman` in place of `docker`. Always publish the port on **loopback only**
(`127.0.0.1:`), never as a bare `7860:7860`. Apple Silicon needs `--platform linux/amd64` (Oracle's client is x86_64 only).

### Try the interface without Oracle's client

`ONNX_FORGE_CONVERTER=mock` swaps OML4Py for a placeholder converter. The whole UI and API work, but the bundle it makes is
**not a real model**, every screen and file says so, and database import refuses it. No Oracle file is needed.

| Docker | Podman |
|---|---|
| `docker compose --profile mock up --build onnx-forge-mock` | `podman compose --profile mock up --build onnx-forge-mock` |

Without Compose: `docker build --build-arg ONNX_FORGE_CONVERTER=mock -t onnx-forge:mock .`. (Stop the real service first; both use port 7860.)

## Deploy and test the proof of concept

This is the step-by-step procedure for standing the app up and checking that it works. Work through it in order.
Each step says what you should see. **If a step does not behave as described, stop and note the step number and the
output**; that is exactly the information needed to fix it.

> **Status.** The interface, API, eligibility rules, bundle and container hardening are tested. **Verified on a real Oracle Linux
> machine (Podman, SELinux enforcing):** the build installs Oracle's OML4Py client from the downloaded zip, `ONNXPipeline` imports,
> it runs as the unprivileged user, and it lists Oracle's 38 preconfigured models. **Not verified yet:** a real conversion (steps 7 to 9),
> the bundle's external-data layout, and database import. Section "Verification status" of [docs/SPEC.md](docs/SPEC.md) (16.3) has the details.

### What you need

- A Linux x86_64 machine with **Docker or Podman** (an OCI compute instance with Podman, as in the demo repo, works well).
  For the Compose route: Docker Compose v2 (included with current Docker), or Podman 4 or newer with `podman-compose` installed.
  Allow several GB of free disk: the image installs PyTorch and other libraries (not measured here).
- **Oracle's OML4Py client zip** (`oml4py-client-linux-x86_64-2.1.1.zip`), downloaded from Oracle after accepting their license
  (step 2). No container-registry login is needed.
- Internet access to Hugging Face from that machine, directly or through a proxy.
- Read access to this repository. It is private, so clone with your own credentials (for example `gh repo clone`).
- For the optional database import test only: an Autonomous Database wallet and a user with `CREATE MINING MODEL`.

### Step 1. Quick look with the placeholder converter (5 minutes, no Oracle file)

Do this first if you only want to see the interface. It needs no Oracle file, and the interface itself needs no Hugging Face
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

### Step 2. Download Oracle's OML4Py client (once)

The OML4Py client is Oracle's licensed software, so it is not in this repository. You download it yourself:

1. Open [Oracle's OML4Py downloads page](https://www.oracle.com/technetwork/database/database-technologies/python/machine-learning-for-python/downloads/index.html)
   in a browser and accept the license agreement.
2. Choose **Oracle Machine Learning for Python Downloads (v2.1.1)**, then download **Oracle Machine Learning for Python Client
   Install for Oracle AI Database on Linux 64 bit**. The file is `oml4py-client-linux-x86_64-2.1.1.zip`.
3. Put the zip in the repository's `vendor/` folder. **Do not unzip it.** (If you already did, that is fine: the build also accepts
   the unzipped `client/` folder, as `vendor/client/`.) If the machine you build on has no browser (for example
   an OCI instance), download it on your own computer and copy it over:

```bash
scp oml4py-client-linux-x86_64-2.1.1.zip <user>@<machine>:ONNX-Forge/vendor/
```

Check that it is the right file. It must list a wheel named `oml-2.1.1-cp313-cp313-linux_x86_64.whl` inside a `client/` folder:

```bash
unzip -l vendor/oml4py-client-linux-x86_64-2.1.1.zip | grep whl
```

> **About the wheel.** That `.whl` file is **inside Oracle's zip**. It is not on PyPI, so `pip install` cannot find it by name, and
> `pip install client/oml-2.1.1-...whl` only works after the zip has been unzipped in your current folder. You do not need to do
> that by hand: the build unzips the file, installs the wheel and checks that `ONNXPipeline` imports.

The zips, wheels and the `client/` folder in `vendor/` are ignored by git, so you cannot commit Oracle's software by accident, and the build uses the zip only in a throwaway
build stage (it is never part of the final image).

### Step 3. Build the image

| | Docker | Podman |
|---|---|---|
| Compose (recommended) | `docker compose build` | `podman compose build` |
| Without Compose | `docker build -t onnx-forge .` | `podman build -t onnx-forge .` |

Expected: the build ends without errors and the image `onnx-forge` exists (`docker images onnx-forge` or `podman images onnx-forge`).
The first build downloads PyTorch and the other libraries Oracle pins, so it takes several minutes. Near the end you should see
`OML4Py client installed: ONNXPipeline is available`. The build **stops with a clear message** if the zip is missing from `vendor/`,
if the zip does not contain the expected wheel, or if `from oml.utils import ONNXPipeline, ONNXPipelineConfig` fails after
installing it. **If the build fails, send the last 30 lines of its output.** The likely trouble spots are the parts that have not
been run against Oracle's real zip yet: whether the wheel installs cleanly with Oracle's pinned libraries, and whether Oracle's
Instant Client is needed just to import it. See the troubleshooting table below.

**Fallback: Oracle's container image.** If the build above cannot install Oracle's client, you can still build on Oracle's own
container image, which needs a registry login and acceptance of the OML4Py license at <https://container-registry.oracle.com>
(repository `database/oml4py-client`):

| | Docker | Podman |
|---|---|---|
| Log in (once) | `docker login container-registry.oracle.com` | `podman login container-registry.oracle.com` |
| Build | `docker build -f Dockerfile.oracle-image -t onnx-forge .` | `podman build -f Dockerfile.oracle-image -t onnx-forge .` |

Everything after the build works the same, because the image has the same name.

### Step 4. Start it

**Option A: Compose (recommended).** Run these from the repository folder:

| | Docker | Podman |
|---|---|---|
| Start in the background | `docker compose up -d onnx-forge` | `podman compose up -d onnx-forge` |
| Show the link and token | `docker compose logs onnx-forge` | `podman compose logs onnx-forge` |

(`up -d --build onnx-forge` does steps 3 and 4 together. Naming the service is a safety measure: a compose tool that ignores profiles would otherwise also start the placeholder service, which uses the same port.) This is the whole file Compose uses, `docker-compose.yml` in the repository root:

<!-- docker-compose.yml -->
```yaml
# Docker:  docker compose up -d --build onnx-forge
# Podman:  podman compose up -d --build onnx-forge     (or: podman-compose up -d --build onnx-forge)
#
# Before the first build, download Oracle's OML4Py client zip and put it in ./vendor/ (see vendor/README.md).
# No registry login is needed. For a placeholder-only try-out that needs no Oracle file, use the "mock" profile below.
# An explicit project name: the repository folder is called ONNX-Forge, and project names must be lowercase.
name: onnx-forge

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
    # A read-only root filesystem: /data (the volume) and /tmp are the only writable paths.
    # If a real conversion ever fails with "Read-only file system", comment out these two lines and report the path it names.
    read_only: true
    tmpfs: ["/tmp:size=1g,mode=1777"]
    restart: unless-stopped

  # Optional: try the interface with a placeholder converter. No Oracle file is needed, and the
  # bundles it makes are NOT real models. Start it with:  docker compose --profile mock up --build onnx-forge-mock
  # (stop the real service first; both use port 7860)
  onnx-forge-mock:
    profiles: ["mock"]
    build:
      context: .
      args:
        ONNX_FORGE_CONVERTER: mock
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
    read_only: true
    tmpfs: ["/tmp:size=1g,mode=1777"]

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
  --read-only --tmpfs /tmp:size=1g,mode=1777 \
  onnx-forge
docker logs onnx-forge
```

Expected with either option: the log prints `ONNX Forge 0.1.0 (converter: oml)` and a link like
`http://127.0.0.1:7860/#token=...`. There must be **no** "mock converter" warning. Keep that link private: the token in it is the
password.

If the container exits immediately, the logs say why. Do not remove `--cap-drop ALL` (or `cap_drop` in the file) as a first
reaction; note the message instead, because it tells us what the OML4Py client needs.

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

The container's root filesystem is **read-only** (`read_only: true` in the Compose file, `--read-only` in the `docker run`
command): only the `/data` volume and a `/tmp` scratch area are writable. A conversion with the placeholder converter has been
checked this way end to end (convert, download, cancel, restart, clear the cache). Step 7 is the first real OML4Py conversion
with it switched on, so watch for "Read-only file system" in a failure there; the troubleshooting table says what to do.

### Step 6. Check eligibility (no conversion yet)

In the browser:

| Do this | You should see |
|---|---|
| Click `BAAI/bge-base-en-v1.5` | **Eligible, review**. Tokenizer family BERT, supported. Size 418 MB with a "quantization recommended" advisory. License MIT. |
| Type `Qwen/Qwen3-Embedding-0.6B` and press **Check model** | **Not eligible**: its tokenizer class (Qwen2Tokenizer) is not one ONNX Forge can match to Oracle's supported families. **Configure conversion** is greyed out. |
| Type `nomic-ai/nomic-embed-text-v1.5` and press **Check model** | **Eligible, review** with a "needs custom model code" row. On the Configure screen the start button stays disabled until you tick the opt-in. Try converting it only after bge-base works; it runs the model's own code. |
| Type `not-a-real-org/not-a-model` | An error saying the model may not exist or may be gated or private. |

![The Models screen showing Qwen/Qwen3-Embedding-8B as Not eligible: a red box says the tokenizer is not supported, a yellow box warns that the model is large](docs/images/02-models-not-eligible.png)

*A model that cannot be converted. Anything that blocks conversion is a red box listed first; warnings are yellow boxes. The size warning links to the Oracle page that states the 400 MB guidance.*

`sentence-transformers/all-mpnet-base-v2` is **Eligible** (and shows a **Preconfigured** badge once the client has been asked): Oracle lists it as preconfigured. If the tokenizer verdict for a model you care about looks wrong, note the model id. The class-to-family table is
deliberately conservative and is meant to grow with your evidence.

### Step 7. Convert a model for real

1. Check `BAAI/bge-base-en-v1.5` and click **Configure conversion**.
2. Leave the defaults: target name `BGE_BASE_EN_V1_5`, max length 512, L2 normalization on, **Quantization: None**,
   **External data: With external data**. Press **Start conversion**.
3. Watch the five steps. The first run downloads the model from Hugging Face, so allow several minutes on CPU.
   The live log shows the converter's own output.

![The Configure screen with the target name BGE_BASE_EN_V1_5, max sequence length 512, L2 normalization on, quantization None and external data selected, plus a live conversion summary](docs/images/03-configure.png)

*The Configure screen (step 1 above). Most people only change the target name. The summary on the right updates as you change settings, and the **Output model file** field follows the External data choice (`.zip` or `.onnx`).*

![The progress screen: five steps, the third one running, with a live log underneath](docs/images/04-progress.png)

*The progress screen (step 3 above): five steps with a live log. This capture used the placeholder converter, so the log says so; a real run shows OML4Py's own output.*

Expected: the screen moves to **Your model is ready for Oracle**, and the file shows a `.zip` model file. This is the first
real exercise of OML4Py, so if the job **fails**, open **History**, expand the failed row, and copy the error and the last
log lines. That is the most useful output of the whole exercise.

### Step 8. Check the bundle

Click **Download bundle** and unzip it:

```bash
unzip BGE_BASE_EN_V1_5_*.zip -d bundle && ls -l bundle
cat bundle/manifest.json
```

Expected: four files: `BGE_BASE_EN_V1_5.zip` (the model, kept exactly as OML4Py produced it), `load_model.sql`, `README.md`
and `manifest.json`. In the manifest, `mock` is `false`, and `artifact.sha256` matches:

```bash
sha256sum bundle/BGE_BASE_EN_V1_5.zip
```

On the success screen, look at the verification band. The **Output norm** tile says "L2 verified" only when L2 normalization was on and the measured length is about 1.0. If it says "expected 1.0: not normalized?", the job log also carries a WARN: OML4Py's pipeline summary printed `mean_pooling,mean_pooling`, so please report that value.

**Smoke test: PASS** with a measured dimension (768) means ONNX Forge
could run the converted model locally. **SKIPPED** is acceptable and expected if onnxruntime cannot run the Oracle graph on
its own; the reason is shown. Please note which one you get.

![The success screen: the downloadable bundle, a verification band with dimensions, output norm, latency and smoke test, and a preview of load_model.sql](docs/images/05-success.png)

*The success screen. This capture used the placeholder converter, so the dimensions (`~8`), the skipped smoke test and the "Mock output" notice are placeholders. With a real model you see its real dimensions, the measured output norm and the smoke test result.*

Then repeat step 7 with **External data: Single file** and a different target name (for example `BGE_BASE_SINGLE`). Expected:
a `.onnx` model file instead of a `.zip`, and a `load_model.sql` with `DBMS_VECTOR.LOAD_ONNX_MODEL` blocks (commented out; uncomment the one that applies to you).

### Step 9. Cross-check against the demo repo (recommended)

Your demo repo already imports this kind of archive successfully. Point its `import-db` step at the `.zip` from the bundle
(see its README) and confirm it loads and returns an embedding. If it does, the external-data layout is confirmed; if it does
not, the difference between the two outputs is what to investigate.

### Step 10. Everyday behaviour

![The History screen: totals, a search box with filters, and one completed conversion with a Download button](docs/images/06-history.png)

*History lists every conversion, with its log. The five newest bundles stay on disk. (This capture shows a placeholder-converter run, marked "mock".)*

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
| The build says "Oracle's OML4Py client was not found" | Do step 2. Either the zip (named like `oml4py-client-linux-x86_64-2.1.1.zip`) or the unzipped `client/` folder (containing `oml-2.1.1-cp313-cp313-linux_x86_64.whl`) must be in the `vendor/` folder of the repository you are building from. The message lists what the build can see there. Or build the placeholder with `--build-arg ONNX_FORGE_CONVERTER=mock`. |
| A conversion fails with "Read-only file system" (or `[Errno 30]`) | Something in OML4Py or torch writes outside `/data` and `/tmp`. Note the path in the message and report it (step 12), then comment out the `read_only:` and `tmpfs:` lines in `docker-compose.yml` (or drop `--read-only --tmpfs ...` from the `docker run` command) and start the container again. |
| `pip install client/oml-2.1.1-...whl` says the file does not exist | Expected if you ran it by hand: the wheel only exists after you unzip Oracle's zip, and `client/` is relative to the folder you unzipped it in. The build does this for you; see the note in step 2. |
| The build says the zip does not contain `client/oml-*-cp313-cp313-linux_x86_64.whl` | You downloaded a different file (for example for another Python version or platform). The build lists what the zip does contain. Download the Linux 64 bit client for v2.1.1 (Python 3.13). |
| The build installs the wheel, then fails on `from oml.utils import ONNXPipeline, ONNXPipelineConfig` | Send the error. If it names `libclntsh` or "Oracle Client", the client needs Oracle Instant Client. If it says `ONNXPipeline` cannot be imported, that Oracle build does not include the ONNX pipeline; use the fallback in step 3. |
| `pip` reports conflicting versions while installing the wheel | Send the output. Oracle's wheel and its pinned libraries (`backend/requirements-oml4py.txt`) disagree; the pins come from Oracle's documentation and may need adjusting. |
| Build fails at `pip install` | The base image may point pip at an Oracle-internal index. The Dockerfile already passes `https://pypi.org/simple`; behind a proxy, add `--build-arg PIP_INDEX_URL=<your mirror>` and set `HTTPS_PROXY`. Send the error otherwise. |
| Build fails at `groupadd` or `useradd` | The base image lacks them. Send the error; the user-creation step needs adapting to that image. |
| Container exits at once | Read its log (`docker compose logs onnx-forge`). A line saying "refuses to run as root" means something forced `--user 0`; remove it. |
| The browser shows the login screen | The token changed (each start without `ONNX_FORGE_TOKEN` makes a new one). Use the newest link from the container log. |
| "Unexpected Host header" | You reached it through a different host name. Add it (`-e ONNX_FORGE_ALLOWED_HOSTS=<name>`, or an `ONNX_FORGE_ALLOWED_HOSTS` entry under `environment:` in `docker-compose.yml`) or use an SSH tunnel to `127.0.0.1`. |
| Port 7860 is already in use | Publish another host port, for example `-p 127.0.0.1:7861:7860` (in `docker-compose.yml`, change the `ports:` line to `"127.0.0.1:7861:7860"`), and change the port in the link. If it is the placeholder service from step 1, stop it first (`docker compose --profile mock down`). |
| "Could not reach Hugging Face" | The machine needs outbound HTTPS. Behind a proxy, set it in Settings, or add `HTTPS_PROXY: http://proxy:3128` under `environment:` in `docker-compose.yml` (or `-e HTTPS_PROXY=...` to `docker run`). |
| A model that needs a Hugging Face login says it may be gated | Add a read-only token in Settings, then check again. Gated models that also need custom code cannot be converted (see section 5.5 of the spec). |
| A job fails with "This model's own code needs the Python package(s) ..." | Custom-code models import extra libraries, and the image cannot install them at run time. The message names them. Add them to `backend/requirements.in`, regenerate the lock (see [Dependencies](#dependencies)) and rebuild. `einops` (needed by `nomic-embed-text`) is already included. |
| Conversion fails with "OML4Py (the 'oml' package) is not installed" | The image was built as the placeholder-only image. Rebuild without `--build-arg ONNX_FORGE_CONVERTER=mock` and with Oracle's zip in `vendor/`. |
| Permission errors writing `/data` with a bind mount | Use the named volume from step 4, or `chown 10001:10001` the host folder (it is owned by UID 10001 inside the container). |
| Apple Silicon | Add `--platform linux/amd64` to the build and run commands (in `docker-compose.yml`, add `platform: linux/amd64` to the service); Oracle's client is x86_64 only and runs under emulation. |
| **Podman:** `podman compose` says no compose provider was found | It only wraps a provider. Install one: `podman-compose` (`pip install --user podman-compose`, or your distribution's package) or `docker-compose`. Then run the same command again. |
| **Podman:** "permission denied" reading the wallet folder (Oracle Linux, Fedora, RHEL) | SELinux blocks the mount. Add `:Z` to the volume, for example `./wallet:/wallet:ro,Z`. |
| **Podman:** a warning that `HEALTHCHECK` is not supported for the OCI image format | Harmless: Podman builds OCI images by default and drops the health check. To keep it, build with `podman build --format docker -t onnx-forge .`. |
| **Podman:** an error about "short-name" image resolution | Use fully qualified image names. The repository's own files already do; if you set `PYTHON_IMAGE` yourself, give it in full, for example `docker.io/library/python:3.13-slim`. |
| "The container name `/onnx-forge` is already in use" | A container from the other method (Compose versus `docker run`) still exists. Remove it with `docker rm -f onnx-forge` (or `podman rm -f onnx-forge`), then start again. |

## Settings

![The Settings screen: theme, the download cache limit of 10 GB with the cache size and a Clear download cache button, HTTP proxy, Hugging Face access token, the database import switch, which is off, and About](docs/images/07-settings.png)

*The Settings screen. Database import is off on a fresh install. This capture used the placeholder converter, which downloads nothing, so the cache shows 0 B and About says "converter: mock".*

**Storage.** Models downloaded from Hugging Face are kept in `/data/cache/hf`, so converting the same model again
(for example FP32 and then Int8) skips the download. Settings shows how much space the cache uses and lets you:

- set a **download cache limit** (default 10 GB; 0 means no limit). After each conversion, and when ONNX Forge starts,
  the least recently used models are removed until the cache is under the limit. The model you converted last is
  always kept.
- **clear the download cache** (asks first; not available while a conversion runs).

ONNX Forge also cleans up after itself when it starts: it removes what a conversion interrupted by a restart left
behind, half-written or unreferenced bundles in `outputs/`, and the converter's temporary files. Job history and
the five newest bundles are kept.

| Environment variable | Default | Meaning |
|---|---|---|
| `ONNX_FORGE_TOKEN` | random each start | Access token (24+ characters). Unset means a random one is printed in the log. |
| `ONNX_FORGE_CONVERTER` | `oml` | `oml` (real OML4Py) or `mock` (placeholder, for trying the UI). |
| `ONNX_FORGE_PORT` | `7860` | The single listening port. |
| `ONNX_FORGE_HOST` | `127.0.0.1` (`0.0.0.0` in the image) | Bind address inside the container. |
| `ONNX_FORGE_DATA_DIR` | `/data` | Where settings, jobs and bundles live. Mount a volume here. |
| `ONNX_FORGE_ALLOWED_HOSTS` | `localhost,127.0.0.1,::1` | Extra Host names to answer to (DNS-rebinding guard). |
| `ONNX_FORGE_JOB_TIMEOUT` | `1800` | Seconds before a conversion is stopped (minimum 60). Covers the model download too, so raise it for a first download of a large model over a slow connection. |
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
pip install -r requirements-dev.txt   # the Linux lock; on macOS or Windows use requirements-dev.in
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

### Dependencies

Builds are pinned so that two builds a month apart install the same thing:

| What | Edit | Locked in | Refresh with |
|---|---|---|---|
| Python packages | `backend/requirements.in` (runtime), `backend/requirements-dev.in` (tests and linters) | `requirements.txt`, `requirements-dev.txt`: exact versions with hashes, installed with `--require-hashes` | `pip-compile --allow-unsafe --generate-hashes --strip-extras requirements.in`, then the same for `requirements-dev.in` (run from `backend/`, Python 3.13 on Linux; `pip install pip-tools`) |
| npm packages | `frontend/package.json` | `frontend/package-lock.json` | `npm install` |
| GitHub Actions | `.github/workflows/ci.yml` | full commit SHAs, version in a comment | Dependabot |
| Base images (`python`, `node`) | the Dockerfiles | `@sha256:` digests | `scripts/refresh-base-images.sh` (`--check` only reports) |

Dependabot (`.github/dependabot.yml`) proposes weekly version updates for all four: minor and patch updates as one grouped pull request per ecosystem, and each major update as its own pull request, since majors often need code changes. It never touches Oracle's OML4Py pins (`backend/requirements-oml4py.txt`) or Oracle's image: those follow Oracle's own releases. The fallback `Dockerfile.oracle-image` installs the version ranges (`requirements.in`) rather than the lock, so it cannot replace packages in Oracle's image.

## Documents

- [`docs/SPEC.md`](docs/SPEC.md): the specification, the decisions behind it, what was verified, and what still needs your environment.
- [`docs/images/`](docs/images/): the screenshots used in this README.
- [`docs/archive/`](docs/archive/): the original v1.5 spec, design file and HTML mockup (the visual target for the UI).
