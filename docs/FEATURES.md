# ONNX Forge: what it does and why it's worth having

**ONNX Forge turns a Hugging Face embedding model into an ONNX model that Oracle AI Database can load and use for vector
search.** You type a model id, it tells you whether Oracle can use that model, converts it with Oracle's own OML4Py
client, checks the result, and then either loads it into your database for you or hands you a bundle with step-by-step
load instructions.

It's a browser app in a single container (Docker or Podman). There's nothing to install on the user's laptop and no
Python to write.

> Independent project, not endorsed by Oracle. ONNX Forge doesn't replace OML4Py: it *uses* OML4Py for the conversion and
> does everything around it.

## The one-page pitch

### The problem

Getting an embedding model into Oracle AI Database is a chain of separate jobs, and each one is a chance to waste an
afternoon:

1. Find a model and work out whether Oracle can load it at all. Most failures (an unsupported tokenizer, an architecture
   the converter doesn't know, custom code) only show up **after** a multi-gigabyte download.
2. Install Oracle's OML4Py client (Linux x86_64, Python 3.13, a licensed zip) with exactly the right PyTorch and
   `transformers` versions.
3. Write Python against `ONNXPipelineConfig` and `ONNXPipeline`, and pick values such as the maximum sequence length,
   which has no default for most models.
4. Check that the ONNX file actually works and produces vectors of the expected size.
5. Write the SQL to grant privileges, create a directory, copy files, call `DBMS_VECTOR.LOAD_ONNX_MODEL`, and test it,
   with a different route for Autonomous AI Database.

### What ONNX Forge does instead

| Step | By hand with OML4Py in Python | With ONNX Forge |
|---|---|---|
| Will Oracle accept this model? | Find out when the conversion fails, after the download | **Pre-flight check in seconds, before any download**: tokenizer family, architecture, size, license and custom code, each with a plain-English reason |
| Install the converter | Build your own Python environment with Oracle's pinned versions | One container build; Oracle's client is installed inside the image from the zip you download once |
| Configure | Write and debug Python; look up valid options | A form with sensible defaults, values prefilled from the model's own files, and validation on both browser and server |
| Run it | A script in a terminal; Ctrl+C and hope | Live progress and log in the browser, a real **Cancel** that stops the whole process, and a timeout |
| Check the output | Your own test code, if any | Automatic validation: ONNX checker, a smoke inference, the dimension count and an honest report of whether vectors are normalized |
| Get it into Oracle | Write the SQL yourself, separately for on-premises and Autonomous | **One-click database import**, or generated step-by-step instructions and SQL scripts for both targets, filled in with your names |
| Keep track | Folders of files | History of the last conversions, re-download, convert again, and a download cache that cleans itself up |
| Custom model code | `trust_remote_code=True` and hope you read it | Blocked by default; an explicit opt-in that says where the code runs, why it's needed, and links to every file to review |

### Why that matters

- **Fewer dead ends.** The pre-flight check refuses models Oracle can't use before you spend time and bandwidth on them,
  and says why.
- **No Python, no SQL to write.** Anyone who can paste a model id can produce a working model, and a DBA gets
  instructions they can follow line by line.
- **Results you can trust.** Each conversion is validated and labelled with what was actually checked, not what was
  assumed.
- **Safe to run on a shared machine.** A hardened container (no root, read-only filesystem, one port, access token)
  and passwords that are never stored.
- **Maintained like a product.** About 480 backend and 140 frontend automated tests, 95% backend code coverage, pinned
  and hash-checked dependencies, and security scans in CI on every change.

## Features in detail

This section is for the engineers taking it over. Paths are relative to the repository root.

### 1. Eligibility pre-flight check

Type a model id, paste the link to its Hugging Face page, or pick a featured model, then press **Check model**. ONNX Forge reads the model's metadata and config files
from Hugging Face, downloads no weights, and returns **Eligible**, **Eligible, review** or **Not eligible**, with one row per
check.

- **Blocking checks:**
  - the tokenizer belongs to a family Oracle documents (BERT, GPT2, SentencePiece, CLIP, RoBERTa)
  - the model's architecture is one the `transformers` version pinned by OML4Py knows, or one its own custom code supplies
- **Missing or gated models** get a clear error instead of a report: it names both causes (a typo, or a gated or private
  model) and has a button that goes to the access token in Settings; going back checks the model again.
- **Advisory checks** (warnings only): size, license, and whether it's on OML4Py's preconfigured list.
- **Display:** a band at the top gives the answer, what to review and the Configure button, and stays in view. Below it,
  blocking and warning rows are boxed, labelled and listed first, so the reason a model fails can't be missed.
- **Convert now:** a model with nothing to review can be converted from its report in one click, with the standard settings.
- **Checked models** are remembered on the server (the 50 newest), each with a **×**, plus **Remove not eligible** to clear
  the rejects in one click.
- **Network:** Hugging Face rate limits get a plain explanation, and an optional HTTP(S) proxy and access token apply to
  every Hugging Face connection.

Code: `backend/onnx_forge/eligibility.py`, `hf.py`, `checked_store.py`, `data/transformers_model_types.json`
(regenerated with `scripts/refresh-model-types.py`); `frontend/src/screens/Models.tsx`.
Spec: [SPEC.md](SPEC.md) section 5.

### 2. Custom model code, with informed consent

Some models (Nomic, Jina) need Python code from Hugging Face to load. ONNX Forge blocks them unless you tick an explicit
opt-in. Before you tick it, you're told:

- where the code runs: inside the ONNX Forge container, as the app's user, with what that user can reach
- why the model needs it
- every file it would run, linked at the exact version, including code fetched from a **separate** repository and the
  warning that such code is fetched at that repository's latest version

Code: `eligibility.py` (custom-code detection), `frontend/src/components/CustomCode.tsx`. Spec: section 5.5.

### 3. Configure and convert

- **Form:** target name (a valid Oracle identifier, suggested from the model id), quantization (none or Int8), **external
  data** (on by default, so the database can share the model's memory), maximum sequence length (prefilled from the
  model), normalization, distance metric, lowercase input, and the smoke-test text.
- **Live summary:** the output file name and bundle name update as you change options. If something still stops the start,
  a list under the button says what and takes you there.
- **Names that just work:** type or paste `all-MiniLM-L12-v2` as the target name and it becomes `ALL_MINILM_L12_V2`.
- **Back means back:** return from a result and History still has your search, filter and open rows.
- **Compare versions:** the finished page puts the FP32 and Int8 runs of a model side by side: size, latency and norm.
- **Your settings stay put:** changes survive stepping back or reloading, are marked in the summary, and can be reset. A name
  already used for a different model is pointed out.
- **Runs in its own subprocess:** one conversion at a time, with a scrubbed environment. Progress and the log stream to the
  browser over Server-Sent Events and reconnect if the stream drops.
- **Honest progress:** one part of the bar per real step, with that step's own time, and no invented percentage.
- **Go and do something else:** the running step stays in the sidebar and the browser tab, and a notice says when it ends.
  An optional desktop notice covers the case where the tab is in the background.
- **How long will it take?** The screen says how long the same model took last time.
- **Try again** after a failure or a cancel opens Configure with the same settings. Permission to run custom code is always
  asked again.
- **Cancel** kills the whole process tree, even mid-download or mid-packaging. A configurable timeout (30 minutes by
  default) does the same.

Code: `backend/onnx_forge/convert/` (`worker.py`, `oml_backend.py`, `mock_backend.py`), `jobs.py`;
`frontend/src/screens/Configure.tsx`, `Job.tsx`. Spec: section 6.

### 4. Validation you can believe

Each output goes through `onnx.checker` and a smoke inference with `onnxruntime`. ONNX Forge then reports:

- the embedding dimension count
- the vector's length, labelled **"L2 verified"** only when it was actually measured at about 1
- **NOT RUN with the reason** when a check can't run, instead of a silent pass

External-data archives are checked by one shared function, used both after conversion and before import.

Code: `convert/validate.py`, `artifact.py`. Spec: section 6.3, decision D26.

### 5. The bundle

One `.zip` per conversion holding:

- the model **exactly as OML4Py produced it** (a `.onnx`, or the external-data `.zip`)
- `README.md` with step-by-step load instructions
- `load_model_onprem.sql` and `load_model_adb.sql`
- `manifest.json` with the source model and revision, parameters, size, dimensions, SHA-256 and tool version

Code: `bundle.py`, `guide.py`, `templates/README.md.tmpl`. Spec: section 7.

### 6. Load it into Oracle: two ways

On the result screen, **Load it into Oracle** has two tabs.

**Database import (one click):**
- Enter the database alias or connect string and user, choose a wallet `.zip` if needed, type the password, and press
  **Import into database**.
- The model is uploaded under a temporary name, its dimension count is checked, and only then is it renamed into place.
  Any previous model is kept as a backup.
- **Errors take you to the field to fix**, where there is one, and are in plain English, for example "The user name or password was not accepted". The raw Oracle message is
  folded under **Details**.
- **Nothing sensitive is kept:**
  - passwords are typed for each import and never stored or logged
  - the wallet stays in the browser tab's memory, is unpacked into memory-backed `/tmp` for one import, and is deleted
    straight after, whether the import worked or not
  - the importer takes only a recorded job id (never a path), uses bind variables, and runs no free-form SQL

**Manual steps:**
- Numbered steps for **Oracle AI Database 23ai/26ai** (on-premises) and **Autonomous AI Database** (Object Storage,
  `DBMS_CLOUD`, `DATA_PUMP_DIR`).
- Fields at the top fill your schema, model and directory names into every snippet, with copy buttons.
- Covers the DBA grants, the load, a test (dimensions, plus "a cat" is closer to "a kitten" than to "a tax return"), cleanup,
  and granting other schemas access, with links to Oracle's documentation.
- The steps never create the schema.

Code: `importer.py`, `db_errors.py`, `wallet.py`, `guide.py`; `frontend/src/components/LoadGuide.tsx`,
`frontend/src/lib/wallet.ts`. Spec: sections 7 and 10.

### 7. History, storage and housekeeping

- **History:** past jobs with status, log, download, delete and **Convert again**,
  grouped by day, with a count on each filter. The five newest bundles are kept.
- **Download cache:** a 10 GB limit by default, least recently used models evicted first, and a **Clear download cache**
  button in Settings.
- **Startup cleanup:** removes what an interrupted conversion left behind, orphaned bundles and temporary files.
- **Job store:** one record per job, with the live log read incrementally, so the History screen stays fast with
  hundreds of jobs.

Code: `jobs.py`, `cache.py`, `storage.py`; `frontend/src/screens/History.tsx`, `Settings.tsx`.

### 8. Settings and the interface

- **Home page:** a live 3D forge in Oracle's Redwood colours, where the hammer turns a hot billet into the Oracle O. It
  takes a model id straight to the eligibility check and shows the four newest conversions. It can be paused, respects the
  system's reduced-motion setting, and falls back to a still picture without a capable GPU. The sign-in page is the same
  forge, unlit.
- **Sign-in** takes the token or the whole sign-in link, and shows the command that prints it with a **Copy** button.
- **When something goes wrong:** a notice says when the server isn't answering and clears itself once it is back, and a
  fault in one screen shows a way on instead of a blank page.
- **Quick over a tunnel:** the interface's files are compressed and kept by the browser, so later visits fetch only a few KB.
- **Theme:** follows the operating system by default (System), or Light or Dark. Home and sign-in are always dark.
- **Hugging Face:** one section holds the access token (with a **Test** button) and the proxy.
- **Storage** and **About** sections, and a side nav that tracks the section on screen.
- **Stack:** React 19, TypeScript, Vite 8, and three.js for the home page only (a separate file the working screens
  never download); no UI framework, a strict Content-Security-Policy, and keyboard-accessible
  controls.

### 9. Security and operations

- **Access token:** generated on first start and kept in the data volume (mode 0600). `python -m onnx_forge link` prints
  the sign-in link at any time; the token travels in the URL fragment, which browsers never send to the server.
- **Request checks:** Host and Origin checks (against DNS rebinding and cross-site requests), strict security headers,
  and a 64 KB cap on request bodies (2 MB for the import route only).
- **Container:**
  - runs as UID 10001 and refuses to start as root
  - drops all capabilities
  - **read-only root filesystem**, with writable `/data` and memory-backed `/tmp` only
  - one port, bound to localhost by default
  - a health check
- **The converter process** gets no database credentials and a scrubbed environment.

Code: `security.py`, `__main__.py`, `Dockerfile`, `docker-compose.yml`, `scripts/container-smoke.sh`. Spec: section 9.

### 10. Engineering quality

- **Tests:** about 480 backend tests (95% coverage, the converter subprocess included) and about 220 frontend tests.
- **CI on every pull request:**
  - lint: `ruff`, ESLint with security and React Hooks rules
  - type checks
  - security scans: `bandit`, `pip-audit`, `npm audit`, and a secret scan
  - container build and smoke test
- **Reproducible builds:**
  - hashed Python lock files (`pip-tools`)
  - an npm lock file
  - GitHub Actions pinned to commit SHAs
  - base images pinned by digest
  - the model-type list tied to OML4Py's `transformers` pin, with a hash-checked download in CI
- **Dependabot:** version updates only, with majors one per pull request. Oracle's OML4Py pins are excluded; they follow
  Oracle's releases.
- **Docs:** the README covers Docker and Podman deployment step by step, local development, and troubleshooting.
  [SPEC.md](SPEC.md) records every design decision and what has and hasn't been verified.

## What changed during the production-readiness review

The first working version (December 2) had the core flow: eligibility, conversion, bundle, UI and container. A review
then opened 29 issues, and more than 50 pull requests followed. In short:

- **Fixed:**
  - cancel now really stops a job at every stage
  - the proxy applies to the model download too
  - the token test actually validates the token
  - stuck "running" steps, dead download buttons, a live log that froze on a dropped connection, silent History
    failures, and misleading file-name previews
- **Faster and leaner:**
  - one record per job instead of one big file
  - concurrent config fetches
  - event-stream progress instead of polling
  - shared code instead of duplicates, and dead code removed
- **Safer:**
  - read-only container filesystem
  - pinned, hash-checked dependencies
  - custom code explained before it's allowed
  - wallet upload that's never kept on the server
  - architecture check against the converter's real `transformers` version
- **New features:**
  - the two-tab **Load it into Oracle** section, with one-click import and generated instructions for on-premises and
    Autonomous AI Database
  - plain-English database errors
  - remembered checked models
  - download cache management
  - a sign-in link that survives restarts, plus a command to print it
  - a theme that follows the system
- **Better tested and documented:** coverage measured in CI, screen tests for every screen, separate Docker and Podman
  guides, and a local development workflow that works as written.

## Status and known limits

- **Proof of concept.** The interface, eligibility rules, bundle, security controls and container are tested. Oracle's
  real OML4Py client has been installed and run on Oracle Linux. The full path on the current build (real conversion,
  then load) is being validated by the owner.
- **Database loading is partly verified.** The database import and the on-premises manual steps were tested on
  Oracle AI Database 26ai Free with a single-file model. Not yet tested on a live database:
  - loading a model **with external data** (the default)
  - anything on **Autonomous AI Database**
- **Custom model code isn't sandboxed.** If you opt in, it runs inside the ONNX Forge container with the app's
  permissions. The opt-in screen says exactly what that means.
- **The converter versions are Oracle's.** PyTorch, `transformers` and ONNX follow the versions Oracle's OML4Py client
  pins. Models that need a newer `transformers` are reported Not eligible until Oracle updates its client.
- **One conversion at a time, Linux x86_64 only**, because those are the platforms Oracle's client supports.
- **Single user.** One access token protects the app. It's meant for a person or a small team on a trusted machine,
  not as a multi-tenant service.
