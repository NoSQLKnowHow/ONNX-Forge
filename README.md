# ONNX Forge

Convert Hugging Face embedding models into ONNX bundles that Oracle AI Database can load, using Oracle's
OML4Py ONNX pipeline. A React web app in one container, with a JSON API behind it.

**New here?** [docs/FEATURES.md](docs/FEATURES.md) is the overview: what ONNX Forge does, how it compares with writing
OML4Py code by hand, the features in detail, and its current limits.

1. Enter a Hugging Face model id.
2. ONNX Forge checks whether Oracle can load it. A model is **eligible only if its tokenizer is one Oracle documents
   as supported** (BERT, GPT2, SentencePiece, CLIP, RoBERTa), and only if its architecture is one the `transformers`
   pinned by Oracle's OML4Py client (4.56.1) knows, or one its own custom code supplies. There is no override.
3. Configure and convert it with OML4Py. The OML4Py `.onnx` (or `.zip` with external data) is kept exactly as created.
4. Download a bundle: the model file, step-by-step load instructions (`README.md`, plus `load_model_onprem.sql` and
   `load_model_adb.sql`) and `manifest.json`.
5. Load it into Oracle: import it straight from the result screen, or follow the step-by-step manual instructions.

![The home page: a blacksmith's forge with a hammer striking glowing steel on an anvil, the headline "Raw model in. Oracle-ready ONNX out.", a field for a model id, and the latest conversions along the bottom](docs/images/00-home.jpg)

*The home page. Type a model id or paste its Hugging Face link and press **Check model**, or pick one of the suggestions. Your latest conversions are along the bottom.*

![The Models screen: BAAI/bge-base-en-v1.5 checked, with a band at the top of its report saying it is eligible, what to review, and a Configure button, and the full list of checks below](docs/images/01-models-eligible.png)

*The Models screen. Type a Hugging Face model id or paste the link to its page, press **Check model**, and the report on the right says whether Oracle can load it and why. Models you've checked stay listed under **Checked models**, even after a restart; remove one with its **×**, or every Not eligible one with **Remove not eligible**.*

> Independent project, not endorsed by Oracle. ONNX Forge **installs Oracle's OML4Py client itself**, so you do not need
> Oracle's OML4Py container image or a container-registry login. You download Oracle's client zip once (you accept Oracle's
> license on their site) and the build does the rest. Linux x86_64 only.

## Run it

ONNX Forge runs as one container, with **Docker or Podman**: pick one. Either way you need a Linux x86_64 machine and
**Oracle's OML4Py client zip**, a one-time download. The full procedure, with what to install, is in
[Deploy and test the proof of concept](#deploy-and-test-the-proof-of-concept) below:

1. [Before you start](#before-you-start-docker-and-podman): get the code and download Oracle's client (same for both).
2. Then **one** of:
   - [Deploy with Docker](#deploy-with-docker)
   - [Deploy with Podman](#deploy-with-podman) (Oracle's own container tool, and the route verified on Oracle Linux)
3. [Test it](#test-it-docker-and-podman) in the browser (same for both).

Already set up? Build and start from the `ONNX-Forge` folder, then print the sign-in link and open it in your browser:

| Docker | Podman |
|---|---|
| `docker compose up -d --build onnx-forge` | `podman compose up -d --build --force-recreate onnx-forge` |
| `docker compose exec onnx-forge python -m onnx_forge link` | `podman compose exec onnx-forge python -m onnx_forge link` |

The link stays the same across restarts and rebuilds. The token after the `#` is your password; your browser never sends
it to the server. Every other command (stop, restart,
update, remove) is in the command table at the end of your tool's section.

**Just want to look around?** Step 2 of either section starts a placeholder converter that needs no Oracle file. The whole UI
and API work, but what it makes is **not a real model**: every screen and file says so, and database import refuses it.

## Deploy and test the proof of concept

This is the step-by-step procedure for standing the app up and checking that it works. Each step says what you should see.
**If a step does not behave as described, stop and note the step number and the output**; that is exactly the information
needed to fix it.

> **Status.** The interface, API, eligibility rules, bundle and container hardening are tested. **Verified on a real Oracle Linux
> machine (Podman, SELinux enforcing):** the build installs Oracle's OML4Py client from the downloaded zip, `ONNXPipeline` imports,
> it runs as the unprivileged user, and it lists Oracle's 38 preconfigured models. **Not verified yet:** a real conversion (steps 7 to 9),
> the bundle's external-data layout, and database import. Section "Verification status" of [docs/SPEC.md](docs/SPEC.md) (16.3) has the details.

**How this section works:**

1. Do [Before you start](#before-you-start-docker-and-podman). It is the same for Docker and Podman.
2. Pick **one** container tool and follow only its section, steps 1 to 5:
   [Deploy with Docker](#deploy-with-docker) **or** [Deploy with Podman](#deploy-with-podman). Don't install both on one
   machine: Docker's installer removes Podman.
3. Then do [Test it](#test-it-docker-and-podman), steps 6 to 12. They happen in the browser and are the same for both.

**What you install** on the machine is only this. Python, Node, PyTorch and Oracle's libraries are installed *inside the
image* by the build.

| | Docker route | Podman route |
|---|---|---|
| Container tool | Docker Engine | Podman 4 or newer (`container-tools` on Oracle Linux) |
| Compose tool | `docker-compose-plugin` | `podman-compose` (installed with pip) |
| Other packages | `git`, `unzip` | `git`, `unzip`, `python3-pip` |
| From Oracle (both) | the OML4Py client zip, downloaded once | the same zip |

Not sure which to pick? On Oracle Linux, **Podman** is Oracle's own container tool and the route that has been verified on a
real machine. Pick **Docker** if the machine already runs Docker.

### Before you start (Docker and Podman)

#### What you need

- A Linux x86_64 machine (for example an OCI compute instance with Oracle Linux 8, 9 or 10), with `sudo` rights to install
  packages. Allow several GB of free disk for the image, which includes PyTorch (the exact size hasn't been measured).
- Internet access to Hugging Face from that machine, directly or through a proxy.
- Internet access to GitHub, to clone this repository. It is public, so no account is needed.
- For the optional database import test only: an Autonomous Database wallet and a user with `CREATE MINING MODEL`.

#### Get the code

```bash
git clone https://github.com/NoSQLKnowHow/ONNX-Forge.git
cd ONNX-Forge
```

If `git` or `unzip` is missing, install them first with `sudo dnf install -y git unzip`. Every later command runs from this
`ONNX-Forge` folder.

#### Download Oracle's OML4Py client (once)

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

Git ignores the zips, wheels and the `client/` folder in `vendor/`, so you cannot commit Oracle's software by accident. The
build uses the zip only in a throwaway build stage; it is never part of the final image.

#### What the Compose file sets up

Both routes use the same [`docker-compose.yml`](docker-compose.yml), whichever tool reads it. It builds the image from the
`Dockerfile`; publishes the app on **`127.0.0.1` only**, so nothing outside your machine can reach it; keeps your history and
bundles in a named volume (`onnx-forge-data`); runs as UID 10001, never root; drops all Linux capabilities; makes the root
filesystem read-only (only `/data` and `/tmp` are writable); and restarts the container unless you stop it.

<details>
<summary>The whole <code>docker-compose.yml</code></summary>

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
    environment:
      # Leave empty to get a random token, created once and kept in the data volume.
      # Print the sign-in link any time: podman (or docker) compose exec onnx-forge python -m onnx_forge link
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

</details>

### Deploy with Docker

Use this section if you run containers with **Docker**. Every command in it uses `docker`. When you finish step 5, go to
[Test it](#test-it-docker-and-podman).

#### Step 1. Install Docker Engine and the Compose plugin

**On Oracle Linux 8, 9 or 10**, these are the commands from Docker's own guide,
[Install Docker Engine on Oracle Linux](https://docs.docker.com/engine/install/oraclelinux/).

> **Docker replaces Podman on that machine.** The first command, from Docker's guide, removes Podman and other packages
> that conflict with Docker. If you want to keep Podman, stop here and use [Deploy with Podman](#deploy-with-podman) instead.

```bash
sudo dnf remove docker docker-client docker-client-latest docker-common docker-latest \
  docker-latest-logrotate docker-logrotate docker-engine podman runc
sudo dnf -y install dnf-plugins-core
sudo dnf config-manager --add-repo https://download.docker.com/linux/oracle/docker-ce.repo
sudo dnf install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo dnf install -y git unzip              # for cloning the code and checking zips
```

`dnf remove` may say none of those packages are installed; that is fine. If `dnf install` asks you to accept a GPG key,
Docker's guide lists the fingerprint to compare.

**On another Linux distribution**, follow [Docker's install guide](https://docs.docker.com/engine/install/) for it, and make
sure the `docker-compose-plugin` package is installed too.

**Run `docker` without `sudo`** (the rest of this section assumes you do):

```bash
sudo usermod -aG docker $USER
```

Then **log out and log back in**. Docker warns that members of the `docker` group effectively have root access to the
machine. If that is not acceptable, skip this and put `sudo` in front of every `docker` command below instead.

**Check it worked.** Both commands must print a version:

```bash
docker --version
docker compose version
```

If the second one says `'compose' is not a docker command`, the Compose plugin is missing: install `docker-compose-plugin`.

#### Step 2. Optional: a quick look with the placeholder converter (5 minutes, no Oracle file)

Do this if you want to see the interface first. It needs no Oracle file. From the `ONNX-Forge` folder:

```bash
docker compose --profile mock up --build onnx-forge-mock
```

Open the `http://127.0.0.1:7860/#token=...` link it prints. You should see an amber **Mock converter** banner on every screen,
and anything you convert is a placeholder that says so. Press Ctrl+C, then remove it, because the real service uses the same port:

```bash
docker compose --profile mock down
```

#### Step 3. Build the image

From the `ONNX-Forge` folder, with Oracle's zip in `vendor/` (see [Before you start](#before-you-start-docker-and-podman)):

```bash
docker compose build onnx-forge
```

Expected: the build ends without errors. The first build downloads PyTorch and the other libraries Oracle pins, so it takes
several minutes. Near the end you should see `OML4Py client installed: ONNXPipeline is available`. Check the image exists:

```bash
docker images onnx-forge
```

The build **stops with a clear message** if the zip is missing from `vendor/`, if the zip does not contain the expected wheel,
or if `from oml.utils import ONNXPipeline, ONNXPipelineConfig` fails after installing it. **If the build fails, send the last 30
lines of its output** and see [Troubleshooting](#troubleshooting).

**Fallback: Oracle's container image.** If the build cannot install Oracle's client, build on Oracle's own container image
instead. It needs a login to <https://container-registry.oracle.com> and acceptance of the OML4Py license there (repository
`database/oml4py-client`):

```bash
docker login container-registry.oracle.com
docker build -f Dockerfile.oracle-image -t onnx-forge .
```

Everything after the build works the same, because the image has the same name.

#### Step 4. Start it

```bash
docker compose up -d onnx-forge
docker compose logs onnx-forge
```

(Naming the `onnx-forge` service is deliberate: a compose tool that ignores profiles would otherwise also start the
placeholder service, which uses the same port.)

Expected: the log prints `ONNX Forge 0.1.0 (converter: oml)` and a sign-in link like `http://127.0.0.1:7860/#token=...`. There
must be **no** "mock converter" warning. Open the link in a browser. Keep it private: the token in it is the password.

**Lost the link?** Print it again at any time with **Show the sign-in link** from the command table below. It stays the same
across restarts and rebuilds; it only changes if you delete the data volume or ask for a new token (**New access token** in the
table). To choose your own token instead, put `ONNX_FORGE_TOKEN=<24 or more characters>` in a `.env` file next to
`docker-compose.yml`.

If the container exits immediately, the logs say why. Do not remove the `cap_drop` or `read_only` settings as a first reaction;
note the message instead, because it tells us what the OML4Py client needs.

**On a remote machine (for example an OCI instance)**, the port is published on that machine's loopback only. Reach it through
an SSH tunnel from your own computer, then open the link in your local browser:

```bash
ssh -L 7860:127.0.0.1:7860 <user>@<machine>
```

**Without Compose** (only if you can't use Compose), the same container with plain `docker` commands:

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

Always publish the port on **loopback only** (`127.0.0.1:`), never as a bare `7860:7860`.

#### Step 5. Check the container's security (1 minute)

From the `ONNX-Forge` folder:

```bash
scripts/container-smoke.sh onnx-forge
```

Expected: ten lines starting with `PASS` and a final `ALL CONTAINER CHECKS PASSED`. They confirm the container is not root,
holds no Linux capabilities, listens on exactly one port, refuses requests without the token, and refuses to run as root even
when forced with `--user 0`. (The script starts its own throwaway container on port 7890 with the placeholder converter, so it
does not disturb the one from step 4.)

The container's root filesystem is **read-only**: only the `/data` volume and a `/tmp` scratch area are writable. A placeholder
conversion has been checked this way end to end. Step 7 is the first real OML4Py conversion with it switched on, so watch for
"Read-only file system" there.

**Now continue with [Test it](#test-it-docker-and-podman), step 6.**

#### Docker commands you'll need later

| To do this | Run |
|---|---|
| Show the sign-in link | `docker compose exec onnx-forge python -m onnx_forge link` |
| Show the log | `docker compose logs onnx-forge` |
| Restart (the link stays the same) | `docker compose restart onnx-forge` |
| Stop (data is kept) | `docker compose stop onnx-forge` |
| Start again | `docker compose start onnx-forge` |
| Remove the container (history and bundles are kept in the volume) | `docker compose down` |
| New access token (the old link stops working after the restart) | `docker compose exec onnx-forge python -m onnx_forge new-token`, then `docker compose restart onnx-forge` |
| Remove the container **and delete all history, bundles and the access token** (cannot be undone) | `docker compose down -v` |
| Update to the latest code | `git pull && docker compose up -d --build onnx-forge` |

Without Compose: `docker exec onnx-forge python -m onnx_forge link`, `docker logs onnx-forge`, `docker restart onnx-forge`, `docker stop onnx-forge`, `docker start onnx-forge`,
`docker rm -f onnx-forge`, `docker volume rm onnx-forge-data` (deletes all data), and `git pull && docker build -t onnx-forge .`
followed by the `run` command from step 4.

**Show what OML4Py accepts** (step 12). Runs inside the same image:

```bash
docker run --rm --entrypoint python3 onnx-forge -c "import sys; from oml.utils import ONNXPipelineConfig as C; print(sys.version); print(C.show_templates()); print(C.show_preconfigured()); help(C.from_template)"
```

### Deploy with Podman

Use this section if you run containers with **Podman**. Every command in it uses `podman`. When you finish step 5, go to
[Test it](#test-it-docker-and-podman). This is the route that has been verified on a real Oracle Linux machine
(rootless Podman, SELinux enforcing).

#### Step 1. Install Podman and podman-compose

**Podman.** On Oracle Linux, from Oracle's guide
[Install Podman and Related Utilities](https://docs.oracle.com/en/operating-systems/oracle-linux/podman/install.html):

| Oracle Linux | Command |
|---|---|
| 8 | `sudo dnf module install container-tools:ol8` |
| 9 or 10 | `sudo dnf install container-tools` |

On another Linux distribution, install the `podman` package from your distribution. You need Podman 4 or newer.

**podman-compose.** `podman compose` only passes your command on to a compose tool, so one must be installed. On Oracle
Linux the dependable way is pip, which needs no extra repositories:

```bash
sudo dnf install -y python3-pip git unzip   # pip for podman-compose; git and unzip for the code and zips
python3 -m pip install --user podman-compose
export PATH="$HOME/.local/bin:$PATH"       # if podman-compose is not found afterwards
```

`podman-compose` drives the `podman` command itself, so it needs no background service or socket.

**Run everything as your normal user, without `sudo`.** That is rootless Podman, which this app is designed for. Podman
keeps root's images and containers separate from yours, so mixing `sudo podman` and `podman` makes images seem to vanish.

**Check it worked.** All three must print a version:

```bash
podman --version
podman-compose --version
podman compose version
```

If `podman compose` says no compose provider was found, `podman-compose` is not on your `PATH`; run the `export PATH=...`
line above and try again.

#### Step 2. Optional: a quick look with the placeholder converter (5 minutes, no Oracle file)

Do this if you want to see the interface first. It needs no Oracle file. From the `ONNX-Forge` folder:

```bash
podman compose --profile mock up --build onnx-forge-mock
```

Open the `http://127.0.0.1:7860/#token=...` link it prints. You should see an amber **Mock converter** banner on every screen,
and anything you convert is a placeholder that says so. Press Ctrl+C, then remove it, because the real service uses the same port:

```bash
podman compose --profile mock down
```

#### Step 3. Build the image

From the `ONNX-Forge` folder, with Oracle's zip in `vendor/` (see [Before you start](#before-you-start-docker-and-podman)):

```bash
podman compose build onnx-forge
```

Expected: the build ends without errors. The first build downloads PyTorch and the other libraries Oracle pins, so it takes
several minutes. Near the end you should see `OML4Py client installed: ONNXPipeline is available`. Check the image exists:

```bash
podman images onnx-forge
```

The build **stops with a clear message** if the zip is missing from `vendor/`, if the zip does not contain the expected wheel,
or if `from oml.utils import ONNXPipeline, ONNXPipelineConfig` fails after installing it. **If the build fails, send the last 30
lines of its output** and see [Troubleshooting](#troubleshooting).

Podman may warn that `HEALTHCHECK` is not supported for the OCI image format. That is harmless: Podman builds OCI images by
default and drops the health check. To keep it, build with `podman build --format docker -t onnx-forge .` instead.

**Fallback: Oracle's container image.** If the build cannot install Oracle's client, build on Oracle's own container image
instead. It needs a login to <https://container-registry.oracle.com> and acceptance of the OML4Py license there (repository
`database/oml4py-client`):

```bash
podman login container-registry.oracle.com
podman build -f Dockerfile.oracle-image -t onnx-forge .
```

Everything after the build works the same, because the image has the same name.

#### Step 4. Start it

```bash
podman compose up -d onnx-forge
podman compose logs onnx-forge
```

(Naming the `onnx-forge` service is deliberate: a compose tool that ignores profiles would otherwise also start the
placeholder service, which uses the same port.)

Expected: the log prints `ONNX Forge 0.1.0 (converter: oml)` and a sign-in link like `http://127.0.0.1:7860/#token=...`. There
must be **no** "mock converter" warning. Open the link in a browser. Keep it private: the token in it is the password.

**Lost the link?** Print it again at any time with **Show the sign-in link** from the command table below. It stays the same
across restarts and rebuilds; it only changes if you delete the data volume or ask for a new token (**New access token** in the
table). To choose your own token instead, put `ONNX_FORGE_TOKEN=<24 or more characters>` in a `.env` file next to
`docker-compose.yml`.

If the container exits immediately, the logs say why. Do not remove the `cap_drop` or `read_only` settings as a first reaction;
note the message instead, because it tells us what the OML4Py client needs.

**On a remote machine (for example an OCI instance)**, the port is published on that machine's loopback only. Reach it through
an SSH tunnel from your own computer, then open the link in your local browser:

```bash
ssh -L 7860:127.0.0.1:7860 <user>@<machine>
```

**Without Compose** (only if you can't use Compose), the same container with plain `podman` commands:

```bash
podman build -t onnx-forge .
podman run -d --name onnx-forge \
  -p 127.0.0.1:7860:7860 \
  -v onnx-forge-data:/data \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --read-only --tmpfs /tmp:size=1g,mode=1777 \
  onnx-forge
podman logs onnx-forge
```

Always publish the port on **loopback only** (`127.0.0.1:`), never as a bare `7860:7860`.

#### Step 5. Check the container's security (1 minute)

From the `ONNX-Forge` folder:

```bash
CONTAINER_RUNTIME=podman scripts/container-smoke.sh onnx-forge
```

Expected: ten lines starting with `PASS` and a final `ALL CONTAINER CHECKS PASSED`. They confirm the container is not root,
holds no Linux capabilities, listens on exactly one port, refuses requests without the token, and refuses to run as root even
when forced with `--user 0`. (The script starts its own throwaway container on port 7890 with the placeholder converter, so it
does not disturb the one from step 4.)

The container's root filesystem is **read-only**: only the `/data` volume and a `/tmp` scratch area are writable. A placeholder
conversion has been checked this way end to end. Step 7 is the first real OML4Py conversion with it switched on, so watch for
"Read-only file system" there.

**Now continue with [Test it](#test-it-docker-and-podman), step 6.**

#### Podman commands you'll need later

| To do this | Run |
|---|---|
| Show the sign-in link | `podman compose exec onnx-forge python -m onnx_forge link` |
| Show the log | `podman compose logs onnx-forge` |
| Restart (the link stays the same) | `podman compose restart onnx-forge` |
| Stop (data is kept) | `podman compose stop onnx-forge` |
| Start again | `podman compose start onnx-forge` |
| Remove the container (history and bundles are kept in the volume) | `podman compose down` |
| New access token (the old link stops working after the restart) | `podman compose exec onnx-forge python -m onnx_forge new-token`, then `podman compose restart onnx-forge` |
| Remove the container **and delete all history, bundles and the access token** (cannot be undone) | `podman compose down -v` |
| Update to the latest code | `git pull && podman compose up -d --build --force-recreate onnx-forge` |

Why `--force-recreate`: podman-compose replaces a running container only when the service's settings in
`docker-compose.yml` change, not when the image is rebuilt. Without it, `up --build` builds the new image and leaves the
old container running the old code. (Docker Compose replaces the container on its own, so its commands don't need it.)

Without Compose: `podman exec onnx-forge python -m onnx_forge link`, `podman logs onnx-forge`, `podman restart onnx-forge`, `podman stop onnx-forge`, `podman start onnx-forge`,
`podman rm -f onnx-forge`, `podman volume rm onnx-forge-data` (deletes all data), and `git pull && podman build -t onnx-forge .`
followed by the `run` command from step 4.

Compose names the data volume after the project (`onnx-forge_onnx-forge-data`), so data from an earlier plain `podman run`
stays in that container's separate `onnx-forge-data` volume. If a container named `onnx-forge` already exists from a
`podman run`, remove it first (`podman rm -f onnx-forge`).

**Show what OML4Py accepts** (step 12). Runs inside the same image:

```bash
podman run --rm --entrypoint python3 onnx-forge -c "import sys; from oml.utils import ONNXPipelineConfig as C; print(sys.version); print(C.show_templates()); print(C.show_preconfigured()); help(C.from_template)"
```

#### Podman-specific problems

| Symptom | What to do |
|---|---|
| `podman compose` says no compose provider was found | Install `podman-compose` (step 1) and make sure `$HOME/.local/bin` is on your `PATH`. |
| A warning that `HEALTHCHECK` is not supported for the OCI image format | Harmless (see step 3). To keep the health check, build with `podman build --format docker -t onnx-forge .`. |
| An error about "short-name" image resolution | Use fully qualified image names. The repository's own files already do; if you set `PYTHON_IMAGE` yourself, give it in full, for example `docker.io/library/python:3.13-slim`. |
| Images or containers seem to have vanished | You mixed `sudo podman` and `podman`; they keep separate stores. Use one consistently, without `sudo`. |

### Test it (Docker and Podman)

Steps 6 to 12 happen mostly in the browser and are the same whichever tool you used. Where a step needs a command (restart,
logs), it points to the command table at the end of your section:
[Docker commands](#docker-commands-youll-need-later) or [Podman commands](#podman-commands-youll-need-later).

#### Step 6. Check eligibility (no conversion yet)

In the browser, open **Models** from the bar at the top of the home page:

| Do this | You should see |
|---|---|
| Click `BAAI/bge-base-en-v1.5` | **Eligible, review**. Tokenizer family BERT, supported. Size 418 MB with a "quantization recommended" advisory. License MIT. |
| Type `Qwen/Qwen3-Embedding-0.6B` and press **Check model** | **Not eligible**: its tokenizer class (Qwen2Tokenizer) is not one ONNX Forge can match to Oracle's supported families. The report has no **Configure** button. |
| Type `nomic-ai/nomic-embed-text-v1.5` and press **Check model** | **Eligible, review** with a "needs custom model code" row. On the Configure screen the start button stays disabled until you tick the opt-in. Try converting it only after bge-base works; it runs the model's own code. |
| Type `not-a-real-org/not-a-model` | An error saying the model may not exist or may be gated or private, with **Add a token in Settings** and **Try again**. |
| Paste `https://huggingface.co/BAAI/bge-small-en-v1.5` | The field turns it into `BAAI/bge-small-en-v1.5`. The model is **Eligible** with nothing to review, so the report also offers **Convert now**, which starts with the standard settings and skips the Configure screen. |

![The Models screen showing Qwen/Qwen3-Embedding-8B as Not eligible: a red box says the tokenizer is not supported, a yellow box warns that the model is large](docs/images/02-models-not-eligible.png)

*A model that cannot be converted. The band at the top gives the answer and the reason. Below it, anything that blocks conversion is a red box listed first; warnings are yellow boxes. The size warning links to the Oracle page that states the 400 MB guidance.*

`sentence-transformers/all-mpnet-base-v2` is **Eligible** (and shows a **Preconfigured** badge once the client has been asked): Oracle lists it as preconfigured. If the tokenizer verdict for a model you care about looks wrong, note the model id. The class-to-family table is
deliberately conservative and is meant to grow with your evidence.

#### Step 7. Convert a model for real

1. Check `BAAI/bge-base-en-v1.5` and click **Configure** in the band at the top of its report.
2. Leave the defaults: target name `BGE_BASE_EN_V1_5`, max length 512, L2 normalization on, **Quantization: None**,
   **External data: With external data**. Press **Start conversion**. If it is greyed out, the list under it says what is
   still needed; click an item to go to it. Settings you change are marked in the summary and kept for this browser tab;
   **Reset to standard** puts them back.
3. Watch the five steps. The first run downloads the model from Hugging Face, so allow several minutes on CPU.
   The live log shows the converter's own output under the step it belongs to, with warnings in yellow and errors in red.
   Scroll up to read and it stays where you are; a button takes you back to the newest line. The bar has one part per step and shows no percentage, because OML4Py
   doesn't report how far along it is within a step.
4. You can leave the page. The sidebar (and the home page) keeps showing the running step, and you are told on whichever
   screen you are on when the conversion ends. Tick **Tell me when it's done** for a desktop notice when the tab is in
   the background (browsers offer this only on `localhost` or over https).

![The Configure screen with the target name BGE_BASE_EN_V1_5, max sequence length 512, L2 normalization on, quantization None and external data selected, plus a live conversion summary](docs/images/03-configure.png)

*The Configure screen (step 1 above). Most people only change the target name. The summary on the right updates as you change settings, and the **Output model file** field follows the External data choice (`.zip` or `.onnx`).*

![The progress screen: five steps, the third one running, with the live log beside them](docs/images/04-progress.png)

*The progress screen (step 3 above): five steps with a live log. This capture used the placeholder converter, so the log says so; a real run shows OML4Py's own output.*

Expected: the screen moves to **Your model is ready for Oracle**, and the file shows a `.zip` model file. It says so only
when the test sentence ran and the vector had the right length. Otherwise the title is **Converted, but not test-run** or
**Converted, with one thing to check**, and a yellow box says what to do. This is the first
real exercise of OML4Py, so if the job **fails**, open it, press **Copy log**, and keep that and the error. That is the most
useful output of the whole exercise. **Try again** checks the model again and opens Configure with the same settings.

![A failed run: a red box saying the converter stopped unexpectedly and that exit code -9 usually means the machine ran out of memory, the settings used, and the five steps with the third marked as failed beside the log](docs/images/08-failed-run.png)

*A failed run: the reason and what usually helps, the settings used, and the log beside the step that stopped. For this capture the placeholder converter was killed on purpose, which is what the system does when memory runs out.*

#### Step 8. Check the bundle

Click **Download bundle** and unzip it:

```bash
unzip BGE_BASE_EN_V1_5_*.zip -d bundle && ls -l bundle
cat bundle/manifest.json
```

Expected: five files: `BGE_BASE_EN_V1_5.zip` (the model, kept exactly as OML4Py produced it), `load_model_onprem.sql`,
`load_model_adb.sql`, `README.md` and `manifest.json`. In the manifest, `mock` is `false`, and `artifact.sha256` matches:

```bash
sha256sum bundle/BGE_BASE_EN_V1_5.zip
```

On the success screen, look at the numbers in the band at the top. The **Output norm** tile says "L2 verified" only when L2 normalization was on and the measured length is about 1.0. If it says "expected 1.0: not normalized?", the job log also carries a WARN: OML4Py's pipeline summary printed `mean_pooling,mean_pooling`, so please report that value.

**Smoke test: PASS** with a measured dimension (768) means ONNX Forge
could run the converted model locally. **NOT RUN** (`skipped` in the manifest) is acceptable and expected if onnxruntime cannot run the Oracle graph on
its own; the reason is shown. Please note which one you get.

![The success screen: a deep teal band with the model name, its dimensions, output norm, latency and smoke test and a Download button, and beside it the database import form](docs/images/05-success.png)

*The success screen. This capture used the placeholder converter, so the dimensions (`~8`), the smoke test that was not run and the "Mock output" notice are placeholders. With a real model you see its real dimensions, the measured output norm and the smoke test result.*

Convert the same model again with **Quantization: Int8** and the finished page compares the two under **Your versions of
this model**: size, latency and output norm.

<img src="docs/images/09-versions.png" width="431" alt="The &quot;Your versions of this model&quot; table: an FP32 run and an Int8 run with their model size, latency and output norm">

*Two versions of one model side by side. These are sample figures, not measurements; your own runs fill in the real ones.*

Then repeat step 7 with **External data: Single file** and a different target name (for example `BGE_BASE_SINGLE`). Expected:
a `.onnx` model file instead of a `.zip`, and load steps with no external-data parts (no inner unzip and no
`external_data_file_name`).

#### Step 9. Cross-check against the demo repo (recommended)

The [hf-to-onnx-oracle-demo](https://github.com/NoSQLKnowHow/hf-to-onnx-oracle-demo) repository already imports this kind of
archive successfully. Point its `import-db` step at the `.zip` from the bundle (see its README) and confirm it loads and
returns an embedding. If it does, the external-data layout is confirmed; if it does
not, the difference between the two outputs is what to investigate.

#### Step 10. Everyday behaviour

![The History screen: totals, a search box with filters, and one completed conversion with a Download button](docs/images/06-history.png)

*History lists every conversion by day, with its log; each filter shows how many it matches. The 15 newest rows show first. The five newest bundles stay on disk. (This capture shows a placeholder-converter run, marked "mock".)*

| Test | You should see |
|---|---|
| Open **Configure** for another model while a conversion is running | You can set it up, but **Start conversion** stays greyed out, with a link to the running one, until that ends. |
| Stop the container (**Stop** in your command table), click around, then start it again | A notice says ONNX Forge isn't answering and keeps trying. When it is back, the notice says so and the page catches up by itself. |
| Start one, press **Cancel conversion** on the progress screen, then **Stop it** | It asks first, and the run carries on until you confirm. Then it stops within a few seconds and shows **Cancelled**. No bundle, no leftover files. |
| Restart it (**Restart** in your command table), then reload the page | You are still signed in with the same link, and **History** still lists your conversions. |
| Convert six models in total | Only the five newest bundles stay on disk; the oldest row shows **Bundle removed** but keeps its log. |
| Settings, press **Dark** | The whole interface switches and the choice survives a reload. |

#### Step 11. Database import (optional)

1. Open a finished conversion. **Load it into Oracle** opens on the **Database import** tab.
2. Fill in **Database** (a name from the wallet's `tnsnames.ora`, such as `mydb_low`, or a connect string such as
   `dbhost:1521/FREEPDB1`) and **Database user**. ONNX Forge remembers these two for next time.
3. If your database needs a wallet (Autonomous AI Database with mutual TLS), choose the wallet `.zip` under **Wallet**,
   exactly as you downloaded it from the database console (Database connection, then Download wallet). Don't unzip it.
   Databases reached with a plain connect string need no wallet.
4. Type the database password (and the wallet password, if your wallet has one) and press **Import into database**. The panel counts the time while the database works.
5. When it has worked, the title changes to **Your model is in Oracle**, with what was done and a short SQL query to try.
   It is still there when you open the job again. **Import again** brings the form back.

**What happens to the wallet.** It stays in your browser tab's memory and is sent with each import. On the server it is
unpacked into a private folder under `/tmp`, which is memory-backed in the container, used for that one import, and
deleted as soon as the import finishes, whether it worked or not. It is never written to the data volume or saved in
settings, and reloading or closing the browser tab forgets it. Keeping wallets off the server means a copy of the
container's data can't leak your database credentials.

If something goes wrong, the tab says what happened in plain English and what to do, for example "The database did not
accept the user name or password". Oracle's own message (with its `ORA-` or `DPY-` code) is folded under **Details**.

Expected: the result lists the upload, a staged import, a successful embedding check, and the rename. The model then appears in
`USER_MINING_MODELS` with algorithm `ONNX`, and `VECTOR_EMBEDDING(<name> USING 'hello' AS data)` returns a vector.
If you import over an existing model, the old one is kept under an `ONNX_BACKUP_...` name. This path is a port of the demo's
`import-db`. It has been tested on Oracle AI Database 26ai Free (release 23.26.4) with a single-file model, including an
import over an existing model and the plain-English messages for a wrong password, an unknown service, an unreachable
database and a missing `CREATE MINING MODEL` grant. Not yet tested: a model with external data, and Autonomous AI Database
with an uploaded wallet.

#### Step 12. Send back what you found

For anything that did not match, send:

1. The step number and what you saw.
2. The container log (**Show the log** in your command table). Remove the line with `#token=` first: that token is the
   password. Nothing else in the log is secret.
3. For a failed conversion, the error and log lines from **History**.
4. The output of **Show what OML4Py accepts** from your command table. It shows what OML4Py really accepts and lets the
   tokenizer table and form options be checked against facts instead of assumptions.

### Troubleshooting

Problems specific to Podman are listed at the end of [Deploy with Podman](#podman-specific-problems).

| Symptom | Likely cause and what to do |
|---|---|
| The build says "Oracle's OML4Py client was not found" | Do [Download Oracle's OML4Py client](#download-oracles-oml4py-client-once). Either the zip (named like `oml4py-client-linux-x86_64-2.1.1.zip`) or the unzipped `client/` folder (containing `oml-2.1.1-cp313-cp313-linux_x86_64.whl`) must be in the `vendor/` folder of the repository you are building from. The message lists what the build can see there. Or build the placeholder with `--build-arg ONNX_FORGE_CONVERTER=mock`. |
| A conversion fails with "Read-only file system" (or `[Errno 30]`) | Something in OML4Py or torch writes outside `/data` and `/tmp`. Note the path in the message and report it (step 12), then comment out the `read_only:` and `tmpfs:` lines in `docker-compose.yml` (or drop `--read-only --tmpfs ...` from the `run` command) and start the container again. |
| `pip install client/oml-2.1.1-...whl` says the file does not exist | Expected if you ran it by hand: the wheel only exists after you unzip Oracle's zip, and `client/` is relative to the folder you unzipped it in. The build does this for you; see the note in [Download Oracle's OML4Py client](#download-oracles-oml4py-client-once). |
| The build says the zip does not contain `client/oml-*-cp313-cp313-linux_x86_64.whl` | You downloaded a different file (for example for another Python version or platform). The build lists what the zip does contain. Download the Linux 64 bit client for v2.1.1 (Python 3.13). |
| The build installs the wheel, then fails on `from oml.utils import ONNXPipeline, ONNXPipelineConfig` | Send the error. If it names `libclntsh` or "Oracle Client", the client needs Oracle Instant Client. If it says `ONNXPipeline` cannot be imported, that Oracle build does not include the ONNX pipeline; use the fallback in step 3. |
| `pip` reports conflicting versions while installing the wheel | Send the output. Oracle's wheel and its pinned libraries (`backend/requirements-oml4py.txt`) disagree; the pins come from Oracle's documentation and may need adjusting. |
| Build fails at `pip install` | The base image may point pip at an Oracle-internal index. The Dockerfile already passes `https://pypi.org/simple`; behind a proxy, add `--build-arg PIP_INDEX_URL=<your mirror>` and set `HTTPS_PROXY`. Send the error otherwise. |
| Build fails at `groupadd` or `useradd` | The base image lacks them. Send the error; the user-creation step needs adapting to that image. |
| Container exits at once | Read its log (**Show the log** in your command table). A line saying "refuses to run as root" means something forced `--user 0`; remove it. |
| The browser shows the login screen | The tab was closed (the token lives only in the tab), or the token was replaced. Run **Show the sign-in link** from your command table and open the link it prints. |
| "Unexpected Host header" | You reached it through a different host name. Add it (`-e ONNX_FORGE_ALLOWED_HOSTS=<name>`, or an `ONNX_FORGE_ALLOWED_HOSTS` entry under `environment:` in `docker-compose.yml`) or use an SSH tunnel to `127.0.0.1`. |
| Port 7860 is already in use | Publish another host port, for example `-p 127.0.0.1:7861:7860` (in `docker-compose.yml`, change the `ports:` line to `"127.0.0.1:7861:7860"`), and change the port in the link. If it is the placeholder service from step 2, remove it first (step 2 shows the `down` command). |
| "Could not reach Hugging Face" | The machine needs outbound HTTPS. Behind a proxy, set it in Settings, or add `HTTPS_PROXY: http://proxy:3128` under `environment:` in `docker-compose.yml` (or `-e HTTPS_PROXY=...` to the `run` command). |
| A model that needs a Hugging Face login says it may be gated | Add a read-only token in Settings, then check again. Gated models that also need custom code cannot be converted (see section 5.5 of the spec). |
| A job fails with "This model's own code needs the Python package(s) ..." | Custom-code models import extra libraries, and the image cannot install them at run time. The message names them. Add them to `backend/requirements.in`, regenerate the lock (see [Dependencies](#dependencies)) and rebuild. `einops` (needed by `nomic-embed-text`) is already included. |
| Conversion fails with "OML4Py (the 'oml' package) is not installed" | The image was built as the placeholder-only image. Rebuild without `--build-arg ONNX_FORGE_CONVERTER=mock` and with Oracle's zip in `vendor/`. |
| Permission errors writing `/data` with a bind mount | Use the named volume from step 4, or `chown 10001:10001` the host folder (it is owned by UID 10001 inside the container). |
| Apple Silicon | Add `--platform linux/amd64` to the build and run commands (in `docker-compose.yml`, add `platform: linux/amd64` to the service); Oracle's client is x86_64 only and runs under emulation. |
| "The container name `/onnx-forge` is already in use" | A container from the other method (Compose versus `docker run`) still exists. Remove it with `docker rm -f onnx-forge` or `podman rm -f onnx-forge`, whichever you use, then start again. |

## The home page

Signing in opens the forge: a 3D blacksmith's shop, drawn live in your browser, where a glowing billet is hammered into
the Oracle O. The sign-in page is the same forge with the fire banked; a correct token lights it. You can paste either
the token or the whole sign-in link.

![The sign-in page: the access-token form beside the anvil, with the coals low and a hammer resting on dull red steel](docs/images/00-sign-in.jpg)

- **It works, too.** **Check model** takes the model id straight to the Models screen, and the bar along the bottom holds
  your four newest conversions, including the step a running one is on.
- **Pause the forge** freezes it, and your browser remembers the choice. If your system asks for reduced motion, it starts
  as a still picture; **Light the forge** starts it.
- **Sound** is off until you turn it on. Click the anvil (or press Space on it) to strike.
- **On a slow machine** it lowers its own resolution, and falls back to the still picture if that isn't enough.
  Everything else on the page works the same without it.
- Nothing is loaded from outside: the scene, its textures and its sounds are all part of the app.

## Settings

![The Settings screen: theme (System, Light or Dark), the download cache limit of 10 GB with the cache size and a Clear download cache button, a Hugging Face section with the access token and HTTP(S) proxy, and About](docs/images/07-settings.png)

*The Settings screen. This capture used the placeholder converter, which downloads nothing, so the cache shows 0 B and About says "converter: mock".*

**Settings** in the UI holds the theme (System by default, so it follows your computer's light or dark mode), the
download cache, and a **Hugging Face** section with an optional access token (for gated models) and an HTTP(S) proxy.
The proxy is used for every connection to Hugging Face: model checks, the token test and the download during a
conversion. The database connection is entered in the result screen's **Database import** tab. Everything else is set with the environment variables in the table below.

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
| `ONNX_FORGE_TOKEN` | random, kept in the data volume | Access token (24+ characters). Unset means one is generated on first start, stored in `/data/access-token.json` (readable only by the app's user) and reused; `python -m onnx_forge link` prints the sign-in link. |
| `ONNX_FORGE_CONVERTER` | `oml` | `oml` (real OML4Py) or `mock` (placeholder, for trying the UI). |
| `ONNX_FORGE_PORT` | `7860` | The single listening port. |
| `ONNX_FORGE_HOST` | `127.0.0.1` (`0.0.0.0` in the image) | Bind address inside the container. |
| `ONNX_FORGE_DATA_DIR` | `/data` | Where settings, jobs and bundles live. Mount a volume here. |
| `ONNX_FORGE_ALLOWED_HOSTS` | `localhost,127.0.0.1,::1` | Extra Host names to answer to (DNS-rebinding guard). |
| `ONNX_FORGE_JOB_TIMEOUT` | `1800` | Seconds before a conversion is stopped (minimum 60). Covers the model download too, so raise it for a first download of a large model over a slow connection. |
| `HTTPS_PROXY` / `NO_PROXY` | unset | Standard proxy variables for Hugging Face traffic (also settable in the UI). |


### Database import

On a finished conversion, **Load it into Oracle** has two tabs: **Database import**, which loads the model for you, and
**Manual steps**, which you follow yourself. For the import, enter the database (a wallet name or a connect string), the user
and, if needed, choose your wallet `.zip`. Step 11 walks through it. The connection is remembered; the passwords are typed
for each import and never stored, and the wallet is used for one import at a time and deleted straight after (never kept on
the server). Nothing connects to a
database until you press **Import into database**.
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

You need **Python 3.13** and **Node 22**. Run each block from the repository folder (`ONNX-Forge`).

**Backend:** install, then test and lint.

```bash
cd backend
python3.13 -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt   # exact, hashed versions for Linux; on macOS or Windows use requirements-dev.in
pytest && ruff check . && bandit -q -r onnx_forge -c pyproject.toml
cd ..
```

**Frontend:** install, then test, lint and build.

```bash
cd frontend
npm ci
npm test && npm run lint && npm run build
cd ..
```

**Run it locally** with the placeholder converter (no Oracle file needed). Use the backend's virtual environment from
above, and a normal user: ONNX Forge refuses to run as root.

```bash
cd backend
ONNX_FORGE_CONVERTER=mock ONNX_FORGE_DATA_DIR=./data ONNX_FORGE_STATIC_DIR=../frontend/dist python -m onnx_forge
```

Open the `http://127.0.0.1:7860/#token=...` link it prints. To work on the UI with live reload, keep that running and start
the Vite dev server in a second terminal (`cd frontend && npm run dev`). Open `http://localhost:5173/#token=...` with the
same token; it sends `/api` requests to the backend on port 7860.

**Container checks** (non-root, one port, headers, health). Build the placeholder image first; it needs no Oracle file:

```bash
docker build --build-arg ONNX_FORGE_CONVERTER=mock -t onnx-forge:local .
scripts/container-smoke.sh onnx-forge:local
```

With Podman, use `podman build ...` and `CONTAINER_RUNTIME=podman scripts/container-smoke.sh onnx-forge:local`.

### Dependencies

Builds are pinned so that two builds a month apart install the same thing:

| What | Edit | Locked in | Refresh with |
|---|---|---|---|
| Python packages | `backend/requirements.in` (runtime), `backend/requirements-dev.in` (tests and linters) | `requirements.txt`, `requirements-dev.txt`: exact versions with hashes, installed with `--require-hashes` | `pip-compile --allow-unsafe --generate-hashes --strip-extras requirements.in`, then the same for `requirements-dev.in` (run from `backend/`, Python 3.13 on Linux; `pip install pip-tools`) |
| npm packages | `frontend/package.json` | `frontend/package-lock.json` | `npm install` |
| GitHub Actions | `.github/workflows/ci.yml` | full commit SHAs, version in a comment | Dependabot |
| Base images (`python`, `node`) | the Dockerfiles | `@sha256:` digests | `scripts/refresh-base-images.sh` (`--check` only reports) |
| Model types the converter's `transformers` knows (eligibility) | nothing: follows Oracle's `transformers` pin in `backend/requirements-oml4py.txt` | `backend/onnx_forge/data/transformers_model_types.json` | `python3 scripts/refresh-model-types.py <transformers wheel>` (`--check` only reports) |

Dependabot (`.github/dependabot.yml`) proposes weekly version updates for the first four: minor and patch updates as one grouped pull request per ecosystem, and each major update as its own pull request, since majors often need code changes. It never touches Oracle's OML4Py pins (`backend/requirements-oml4py.txt`) or Oracle's image: those follow Oracle's own releases. When Oracle's OML4Py client pins a new `transformers`, update `requirements-oml4py.txt`, then regenerate the model-type list from that version: `pip download --no-deps transformers==X.Y.Z -d /tmp/tf` and `python3 scripts/refresh-model-types.py /tmp/tf/transformers-X.Y.Z-py3-none-any.whl`. Also update `TRANSFORMERS_WHEEL_SHA256` in `.github/workflows/ci.yml` to that wheel's SHA-256 (`sha256sum` on the downloaded file, which should match the hash PyPI lists): CI downloads the wheel only if the hash matches. A test fails until the list's version matches the pin. Models whose architecture only a newer `transformers` has are Not eligible until then. The fallback `Dockerfile.oracle-image` installs the version ranges (`requirements.in`) rather than the lock, so it cannot replace packages in Oracle's image.

## Documents

- [`docs/FEATURES.md`](docs/FEATURES.md): what ONNX Forge does, how it compares with writing OML4Py code by hand, and its current limits.
- [`docs/SPEC.md`](docs/SPEC.md): the specification, the decisions behind it, what was verified, and what still needs your environment.
- [`docs/images/`](docs/images/): the screenshots used in this README.
- [`docs/archive/`](docs/archive/): the original v1.5 spec, design file and HTML mockup (the visual target for the UI).

## License

Copyright (c) 2026 Oracle and/or its affiliates. Released under the [Universal Permissive License 1.0](LICENSE)
(<https://oss.oracle.com/licenses/upl/>).

It covers the code in this repository, not everything the app uses:

- **Oracle's OML4Py client** stays under Oracle's own license, which you accept when you download it.
- **Oracle's name and logo** are Oracle's trademarks. The license gives no right to use them.
- **The models you convert** keep their own licenses. The eligibility check shows each one.
- **Other libraries** installed by the build keep theirs.
