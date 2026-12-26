# ONNX Forge: POC Specification (v2 draft)

**Status:** Implemented as a proof of concept. A real OML4Py conversion has been run on the owner's machine; a full successful run through the app's validation and bundle step is still being confirmed (section 16.3 says what is verified and what is not).
**Replaces:** `docs/archive/ONNX_Forge_Functional_Spec_v1.5.md` (kept for reference, not authoritative).
**Visual target:** `docs/archive/ONNX_Forge_UI_Mockup.html` (7 static screens).

How to read this document: every technical claim is tagged.

- **[Oracle docs]** stated in Oracle's public documentation (links in section 12).
- **[Demo]** exercised by `hf-to-onnx-oracle-demo` on a real OML4Py 2.1.1 container.
- **[Unverified]** a proposal or assumption that must be confirmed inside the OML4Py container before it is relied on.
- **[Decision]** a choice made by the project owner in review.

## 1. Purpose

ONNX Forge is a containerized, single-user web app. The user enters a Hugging Face embedding model id. The app decides whether the model is eligible for Oracle's ONNX pipeline conversion. If it is, the user configures and runs the conversion with OML4Py, then downloads a bundle that is ready to load into Oracle AI Database.

## 2. Scope

| Version | In scope |
|---|---|
| **v1 (this POC)** | Enter a model id. Eligibility check. Configure. Convert. Live progress. Download bundle. History. Minimal Settings. **Database import into Oracle AI Database, Autonomous included** (section 10); nothing connects until the user presses Import. |
| **Cut** [Decision D18] | Hugging Face catalog search and filters, first-run wizard, mirror mode, air-gapped mode, retention settings UI (fixed at 5), editable allow/deny lists, rerankers, sparse encoders, MTEB, GPU. |

## 3. Decisions log

| # | Decision | Source |
|---|---|---|
| D1 | Runs in Docker or Podman, built from this GitHub repo. | [Decision] |
| D2 | React frontend, visual target is the UI mockup. | [Decision] |
| D3 | HF search is cut. A model is chosen by entering its id, with a short featured list as shortcuts. | [Decision] |
| D4 | A model is eligible only if its tokenizer is one of the families Oracle documents as supported. Oracle's documentation has the final say. | [Decision] |
| D5 | The converter also runs a dry-run check before conversion. It can block a model. It can never admit one that fails D4. | [Decision] |
| D6 | One image built on Oracle's OML4Py client image, running Python 3.13.5. The Python 3.15 request is dropped because `oml` only runs in that image. **Superseded by D23.** (The claim that `oml` only runs in Oracle's image was repeated from the v1.5 spec without being checked. It was wrong as a statement of fact: Oracle documents a manual client install.) | [Superseded] |
| D7 | One long-lived branch (`claude/funny-tesla-xdy9dk`) with one PR against `main`, updated on every push. Once that PR is merged, the branch restarts from `main` and the next push opens a new one. | [Decision] |
| D8 | Oracle logo on the page and as the favicon. Palette is the mockup's Redwood palette. Footer keeps the "© 2026 Oracle." text. | [Decision] |
| D9 | Telemetry is disabled by default. **Superseded by D21.** | [Superseded] |
| D10 | Database import is part of v1. It no longer has an on/off switch (owner decision, issue #86): nothing connects until the user presses Import. | [Decision] |
| D11 | The External data setting (`use_external_data`) defaults to **true**, matching the demo's `config.toml`. It is user-changeable on the Configure screen. | [Decision] |
| D12 | The model artifact is kept exactly as OML4Py creates it (`.onnx` or `.zip`). It is never unpacked or re-zipped. | [Decision] |
| D13 | The extra conversion options from the demo's `config.toml` are exposed as listed in section 6.2: distance metric, lowercase and languages under Advanced, dimensions auto-detected and read-only, smoke-test text editable. | [Decision] |
| D15 | **Superseded (issue #86).** The connection fields live in the result screen's Database import tab, which opens first; they are remembered, the passwords are typed per import and never stored. | [Superseded] |
| D16 | App-level controls are kept: a random access token required for every API call and the progress stream, Origin/Host checks on state-changing requests, strict security headers and a Content Security Policy. | [Decision] |
| D17 | Models that need custom code (`trust_remote_code`) are allowed only through an explicit per-job opt-in checkbox. (The owner chose this over the recommendation to block them. Residual risk is described in section 5.5.) | [Decision] |
| D18 | Cut for v1: first-run wizard, mirror mode, air-gapped mode, retention setting in the UI (fixed at the last 5 bundles), editable allow/deny lists. Dark mode and a small Settings page (HF token, proxy, theme, and the toggles above) stay. | [Decision] |
| D19 | Frontend is React, TypeScript and Vite. The mockup's CSS variables and styles are ported into plain CSS. No Tailwind, shadcn or Oracle JET. | [Decision] |
| D20 | Pooling is shown as Mean (fixed). FP16 is not offered. CLS, Max and FP16 can be added once the container proves they work. | [Decision] |
| D21 | Telemetry is removed from v1. At most an empty stub with nothing behind it. This also removes the Privacy screen. | [Decision] |
| D22 | The project is licensed under the **Universal Permissive License 1.0** (`LICENSE`), Copyright (c) 2026 Oracle and/or its affiliates, chosen by the owner on 2026-12-26. It is the most common license in Oracle's own GitHub organizations. The repo is public. The OML4Py client, Oracle's trademarks, converted models and third-party libraries are not covered by it. The image carries a copy in `/app/LICENSE`. (This replaces the earlier decisions to choose a license later and to stay private until then.) | [Decision] |
| D23 | **ONNX Forge replaces Oracle's OML4Py client container.** Its own image is built on a plain Python 3.13 base and installs the OML4Py client from the zip the user downloads from Oracle (the user accepts Oracle's license on Oracle's site), so no container-registry login is needed. The registry-image build stays as a fallback (`Dockerfile.oracle-image`) until the self-contained install is proven. Python stays 3.13 because Oracle's client wheel is built for cp313. | [Decision] |
| D24 | The default target model name is derived from the part of the Hugging Face id **after the slash** only. `sentence-transformers/all-MiniLM-L12-v2` defaults to `ALL_MINILM_L12_V2`, `BAAI/bge-base-en-v1.5` to `BGE_BASE_EN_V1_5`, with `_INT8` added when Int8 is chosen. The org prefix is never part of the name. The name is still an uppercase Oracle identifier (section 6.2), so hyphens become underscores and letters are upper-cased. The owner's example was written as `all-MiniLM-L12-v2`; asked whether mixed case and hyphens should be allowed, the owner answered that the name must be **all caps**. So the name stays an uppercase identifier, with no quoted identifiers in the generated SQL. | [Decision] |
| D25 | The Configure screen's read-only **Output model file** field shows the model file OML4Py will write, and follows the External data choice: `<NAME>.zip` with external data, `<NAME>.onnx` for a single file. The downloaded bundle is always a `.zip` (section 7), so its name is shown on a hint line beneath. (The owner chose this over downloading a bare `.onnx`.) | [Decision] |
| D26 | The app must not claim more than it measured. The success screen says "L2 verified" only when normalization was requested and the smoke test measured an output norm of about 1; the job log carries a WARN when normalization was requested but the measured norm is not about 1. Reason: OML4Py's pipeline summary printed `mean_pooling,mean_pooling`, so it is not known whether the Normalize step is applied. | [Decision] |
| D27 | The first page after signing in is a **home page themed as a working forge** (heat, hammer, steel), in Redwood colours on the dark side. Built as a live 3D scene with three.js, the one runtime dependency beyond React, bundled and fetched only for home and sign-in. The Models screen moved from `/` to `/models`; old `/?model=` links still work. | [Owner request] |
| D28 | **The ten interface changes from the first UI review** (2026-12-25), all accepted by the owner. Rules that follow from them: the answer and the next action come first on a report; no screen shows another model's answer; a reply appears beside the control that asked for it; progress is one part per real step, with **no percentage**, because OML4Py reports none (in the spirit of D26); permission to run custom code is **never** copied when a run is tried again. See section 8. | [Owner request] |
| D29 | **The ten refinements from the second UI review** (2026-12-26), all accepted by the owner. Rules that follow from them: stopping a conversion asks first, with the harmless answer selected; **the screens say "ready" only for a real bundle whose test sentence ran and whose vector length is as asked** (`frontend/src/lib/proof.ts` is the one place that decides, for the result page, Home, the end notice and the tab title); a model that is in the database says so, also when the job is reopened; one word per thing (Bundle removed, Convert again, Not run, Int8); text on status colours meets 4.5:1; every screen can be worked with the keyboard, starting at its title. Details in 16.2. | [Decision] |
| D30 | **The polish pass** (2026-12-26): the owner asked for an hour of improvements to make the interface easy enough to hand to customers. Rules that follow from it: whatever a user is likely to paste is accepted (a Hugging Face link, the whole sign-in link); a model with nothing to review can be converted in one click, with exactly the standard settings (`frontend/src/lib/draft.ts` is the one place that defines them), and **never** when there is a warning, custom code, or changed settings waiting; every error or refusal offers the next step; settings a user changed survive stepping back and reloading, but the custom-code opt-in never does; a desktop notice is opt-in, made by the browser, and sends nothing anywhere. Details in 16.2. | [Owner request] |
| D14 | "Secure" means three things: the app answers on **one port only**, the code has **no known security problems** (checked, section 9), and it **never runs as root**. Anything beyond those three in section 9 is a proposal until confirmed. | [Decision] |

Proposals awaiting owner confirmation are marked **[Proposal]** where they appear.

## 4. Platform and container

- **Base image:** `python:3.13-slim` (fully qualified as `docker.io/library/python:3.13-slim`, pinned by digest and refreshed by Dependabot or `scripts/refresh-base-images.sh`, overridable with `PYTHON_IMAGE`). [Decision D23] This replaces the earlier requirement to build on `container-registry.oracle.com/database/oml4py-client:2.1.1.0.0`, which is kept only as a fallback.
- **Python:** 3.13. Oracle documents "Python 3.13.5" for the 2.1.1 client and ships a `cp313` wheel. [Oracle docs] (Oracle's text-embedding page says 3.12 in one place; its client install and container pages say 3.13.5, and so does the demo's setup doc.)
- **Platform:** Linux x86_64 only. [Oracle docs] The wheel is tagged `linux_x86_64`.
- **The OML4Py client.** Oracle documents a non-container install of the 2.1.1 client for on-premises databases: download `oml4py-client-linux-x86_64-2.1.1.zip` from Oracle's downloads page after accepting the license, which contains `client/oml-2.1.1-cp313-cp313-linux_x86_64.whl`, then `pip3 install` the wheel. [Oracle docs] It is **not on PyPI**: the packages named `oml` and `oml4py` there are unrelated projects. The user puts the zip (or the unzipped `client/` folder from inside it) in `vendor/`; the Dockerfile COPYs it into a throwaway build stage that creates the Python virtual environment, and only that finished environment is copied into the final image, so Oracle's zip and wheel are never in the final image's layers (a first design used a `RUN --mount` bind mount, which rootless Podman on Oracle Linux could not read under SELinux), and `vendor/*.zip` and `vendor/*.whl` are git-ignored.
- **Pinned dependencies** are Oracle's documented pins for Python 3.13.5 ("Option 2", packages from PyPI): `numpy==2.1.0`, `pandas==2.2.3`, `scipy==1.14.1`, `matplotlib==3.10.0`, `oracledb==3.3.0`, `scikit_learn==1.6.1`, `packaging==24.2`, `onnxruntime==1.20.0`, `onnxruntime-extensions==0.14.0`, `onnx==1.18.0`, `torch==2.9.0` (CPU build), `transformers==4.56.1`, `sentencepiece==0.2.1`. [Oracle docs] They live in `backend/requirements-oml4py.txt` and are **not** covered by the repository's dependency audit, because they are Oracle's pins.
- **Oracle documents the ONNX pipeline only for the container.** The pages for the manual install never mention `ONNXPipeline`, `ONNXPipelineConfig` or `export2file`; only the container page shows them. [Oracle docs] So the Dockerfile ends its OML4Py step with `from oml.utils import ONNXPipeline, ONNXPipelineConfig` and **fails the build with a clear message** if that import does not work. Whether the manual install includes the ONNX pipeline is **[Unverified]**.
- **Instant Client.** Oracle's install page says Oracle Instant Client "must be installed on the client machine". [Oracle docs] Whether `import oml` or the ONNX conversion needs it (as opposed to database connections) is **[Unverified]**; the import check will reveal it.
- **Placeholder-only build.** `--build-arg ONNX_FORGE_CONVERTER=mock` skips every Oracle file, PyTorch and the OML4Py step, and bakes the mock converter in as the default. CI builds this, and separately builds with a clearly labelled **stub** client zip to prove the Dockerfile's own steps (missing-zip message, unzip, wheel install, import check, no zip left in the image). The stub proves nothing about Oracle's real client.
- **Pip index:** the Dockerfile passes `--index-url https://pypi.org/simple` explicitly (the demo found Oracle's image pointed at an internal index that did not resolve outside Oracle).
- **Backend dependencies:** FastAPI, uvicorn and httpx.
- **Build:** multi-stage. Stage 1 builds the React app with Node. Stage 2 starts from the Python base, installs the backend and (unless placeholder-only) the OML4Py client, and copies in the built frontend. Buildable from a clone of the repository once the zip is in `vendor/`.
- **Runtime user:** a non-privileged user. [Decision D14] The Dockerfile sets an explicit non-root `USER` as its last step, and the app exits at startup if it finds it is running as root. The Dockerfile creates a dedicated unprivileged user (UID and GID 10001). Whether the OML4Py client runs correctly as that user, with only `/data` writable, is **[Unverified]**. `/data` must be writable by that user.
- **Port:** one listening port, 7860. [Decision D14] No second listener of any kind: no dev server, no debug or metrics port, no separate SSE or admin port. Published to the host on `127.0.0.1` only (section 9).
- **Volume:** `/data` holds settings, jobs, outputs and cache. At startup, before any conversion can run, the app removes what interrupted jobs left (their `work/`, `home/` and `cwd/`), `*.zip.part` files and bundles no job references in `outputs/`, and everything in `tmp/`. The Hugging Face download cache (`cache/hf`) has a size cap set in Settings (default 10 GB, 1024-based like the UI's sizes; 0 means none), applied at startup and at the end of each job: unfinished downloads first, then data outside the model folders, then whole models, least recently used first (from job history), never the most recently used one. The cache is never touched while a conversion runs; clearing it from Settings is refused then, and a conversion cannot start while it is being cleared. [Decision, issue #33]

## 5. Eligibility check (the qualification process)

Input: a Hugging Face model id. Output: a verdict plus the list of checks behind it.

### 5.1 Verdicts

| Verdict | Meaning | Can configure? |
|---|---|---|
| **Eligible** | Passes every gating check. | Yes |
| **Eligible with warnings** | Passes every gating check, has non-gating advisories (for example, large size). | Yes |
| **Not eligible** | Fails at least one gating check. The reason is stated. | No. There is no override. |

### 5.2 Gating checks (any failure means Not eligible)

1. **Model reachable.** The id is well-formed (strict pattern) and the repo exists. Gated or private repos need the HF token from Settings.
2. **Tokenizer family is supported.** [Decision D4] Supported families, from Oracle's documentation: **BERT, GPT2, SENTENCEPIECE, CLIP, ROBERTA**. [Oracle docs] If the tokenizer cannot be positively identified as one of these, the model is Not eligible. "Unknown" is a block, not a pass.
3. **Tokenizer files present.** The files needed to load the tokenizer exist.
4. **Custom code needs an explicit opt-in.** [Decision D17] A model that needs `trust_remote_code` (an `auto_map` in its config) passes this check only when the user ticks the opt-in on the Configure screen. Without it the Configure action stays blocked and the verdict says why. With it the verdict is **Eligible with warnings**. This opt-in applies to custom code only. The tokenizer rule (check 2) has no override. (The demo shows Transformers prompting for approval of custom code, and that the prompt can time out. Oracle's docs do not mention `trust_remote_code`.)
5. **Is a text embedding model.** Evidence of a sentence-embedding setup, for example sentence-transformers module files or a feature-extraction tag. [Proposal] Oracle's docs say only "transformer models that support text embedding".
6. **Converter dry run passes.** [Decision D5] The converter builds the OML4Py pipeline and checks that the tokenizer downloads and loads, at the revision the eligibility check reviewed, before the big download starts. A failure blocks. A pass never overrides check 2. **Observed with the real client:** building an `ONNXPipeline` only validates the settings and takes under a second; OML4Py downloads and loads the model inside `export2file`. The first version of this step logged "Model and tokenizer loaded" at that point, which was false; it now says what is true, and the tokenizer check is the part that really loads something early.

7. **The converter's `transformers` knows the model's architecture.** [Issue #93] The `model_type` in the model's `config.json` must be one that the `transformers` pinned by Oracle's OML4Py client (4.56.1, `backend/requirements-oml4py.txt`) can build. A model can declare a type that only a newer `transformers` has (for example one saved by `transformers` 5 with a "native" config and no custom code); it would otherwise pass every other check and fail in the converter after the full download. Such a model is Not eligible, with: "This model's architecture (`<type>`) needs a newer transformers than the 4.56.1 that Oracle's OML4Py client uses, so the conversion would fail. Try another model, or wait for an OML4Py release with a newer transformers." When `config.json`'s `transformers_version` is newer than the pinned one, the message also says "The model was saved with transformers `<version>`." Details:
   - **Custom code.** An unknown type passes this check when `config.json`'s `auto_map` has an `AutoConfig` entry: that is the only way `transformers` 4.56.1 builds a type it doesn't have (`AutoConfig.from_pretrained` loads the model's own configuration class; without it, it looks the type up in its own list and fails, whatever other custom code there is). Such a model still needs the custom-code opt-in (check 4). An `auto_map` with only a model class (`AutoModel`), or only in `tokenizer_config.json`, does not supply the architecture, so an unknown type there is still Not eligible.
   - **No `model_type`.** A `config.json` without a `model_type` (or without a `config.json`) is not judged by this check, as before; the report has no architecture row.
   - **The list** of known types is `backend/onnx_forge/data/transformers_model_types.json`: the keys of `CONFIG_MAPPING_NAMES` in `transformers/models/auto/configuration_auto.py`, with the version they came from. It is generated, not edited: `python3 scripts/refresh-model-types.py <transformers wheel>` (or with no argument, from the `transformers` installed where it runs; `--check` only compares). When Oracle's OML4Py client pins a new `transformers`, update `requirements-oml4py.txt` and regenerate the list from that version's wheel (`pip download --no-deps transformers==X.Y.Z`). A test fails while the list's version differs from the pin, and CI checks that the script reproduces the committed file from the pinned wheel, which it downloads only if its SHA-256 matches the one in `.github/workflows/ci.yml` (update that hash with the pin; PyPI lists it on the release's files page). The web process reads only the file; it never imports `transformers`.

### 5.3 Advisory checks (warnings only)

- **Size.** Oracle recommends quantization for models over 400 MB. [Oracle docs] Over that, the UI recommends Int8. The warning's sentence "Oracle recommends quantization above 400 MB." is a link to the Oracle page that states it ("For models larger than 400MB, Oracle recommends quantization", checked 2026-12-02); a check row can carry an optional `link_text` and `link_url` for this. (The v1.5 spec's 800 MB and 950 MB thresholds are not in Oracle's docs and are dropped.)
- **Preconfigured.** Read at runtime from `ONNXPipelineConfig.show_preconfigured()`. [Demo/Oracle docs: the method exists, the list is not published] Shown as a badge. Never gating.
- **License.** Shown. Unrecognized licenses warn.
- **Dimensions and max tokens.** Read from model files when available, shown in the detail band.

### 5.4 How the tokenizer family is decided

- The supported-family list lives in one data file in the repo (`backend/.../supported_tokenizers.json`), with the Oracle docs URL and a `last_verified` date. Nothing is hardcoded in UI or logic.
- Oracle names families. Hugging Face models declare tokenizer classes and `tokenizer.json` model types. A conservative **class-to-family mapping table** lives in the same data file. A class not in the table is Not eligible.
- The mapping is **[Unverified]**. It is built from evidence (the container probe output and tested models), not from guesses, and it is expected to grow. Adding a row is the fix for a wrongly rejected model.
- The verdict always states the detected tokenizer and the supported list, with a link to the Oracle docs.

### 5.5 Custom code opt-in: what it costs [Decision D17]

Custom model code is arbitrary Python that a model's authors publish on Hugging Face because `transformers` doesn't include the model's design. The converter needs it to load the weights and trace the network into ONNX. It runs once, during conversion, inside the ONNX Forge container (on whatever machine runs ONNX Forge). It never runs in the browser or in the Oracle database: the ONNX file holds no Python. Ticking the opt-in accepts that risk. How the app contains it, mostly **[Proposal]**:

- The pre-flight check and the Configure screen say where the code runs and what it can reach, and list each code file the model's `auto_map` names: the model it comes from, a direct link, what it defines (configuration, network layers or tokenizer, with the class names) and a link to its change history. Other `.py` files in the model are listed too, since the listed files can import them. A "More info" bubble in both places explains why the code is needed, what to look for when reviewing it, and links Hugging Face's documentation. The opt-in is off by default, and the choice is recorded in the job and manifest. [Issue #89]
- **The code is not pinned.** The early tokenizer check loads at the reviewed revision, but OML4Py downloads the model itself at its latest version (section 11), and `transformers` fetches code that lives in a separate repository (an `auto_map` entry such as `other/repo--module.Class`) at that repository's latest version. The screens say so for every file, and warn most strongly when the code comes from a separate repository, saying that repository isn't converted, only its code is downloaded; `nomic-ai/nomic-embed-text-v1.5`, for example, has no code of its own and uses `nomic-ai/nomic-bert-2048`'s.
- What the code can reach is stated plainly on both screens: ONNX Forge's data folder, including the saved Hugging Face token and ONNX Forge's sign-in token, and the internet. ONNX Forge never stores a database password.
- Download happens in the parent process. The converter subprocess does not receive the HF token, any DB credentials, or the wallet path in its environment.
- The converter runs as the same non-root user, with no capabilities, `no-new-privileges`, and only `/data` writable. This limits damage but is not a sandbox: the code can still read anything that user can read, and make outbound network calls. If database import is enabled, a mounted wallet is readable by that user, so the UI warns about this.
- OML4Py asks for approval interactively. How to answer that non-interactively is **[Unverified]** and must be shown in the container before this feature is built. If it cannot be done safely, the opt-in is shipped as disabled and the models stay blocked.
- Packages the custom code imports are not installable at runtime by a non-root user with a read-only filesystem. **Observed:** converting `nomic-ai/nomic-embed-text-v1.5` failed with "requires the following packages that were not found in your environment: einops", which OML4Py reported only as "ValueError: Could not download model". `einops` is now in `backend/requirements.in` and its lock file (audited in CI), and the job reports a missing package by name and says to add it to `requirements.in` and rebuild. Other models may need other packages.

## 6. Conversion

### 6.1 What OML4Py does [Demo]

```
config   = ONNXPipelineConfig.from_template("text", max_seq_length=..., distance_metrics=[...],
             quantize_model=..., use_external_data=..., do_lower_case=..., post_processors=[...],
             languages=[...], use_float16=...)
pipeline = ONNXPipeline(model_name=<hf id>, config=config)
pipeline.export2file(<file name>, output_dir=<dir>)   # .onnx, or a .zip when external data is used
```

The text template uses mean pooling and normalization by default. [Oracle docs] The output file is created with opset 17 and IR version 8. [Oracle docs] The model contract is `string` in, `float32 [batch, dimensions]` out. [Oracle docs]

**Output artifact depends on `use_external_data`.** [Demo]

| `use_external_data` | Artifact from `export2file` | Notes |
|---|---|---|
| `false` | `<name>.onnx` (one file) | The unquantized Nomic conversion produced a single 547,912,283-byte file. [Demo] |
| `true` | `<name>.zip` containing one `.onnx` graph, one or more external data files, and one `*_external_data.json` manifest listing the data groups | Oracle documents that `export2file` produces this ZIP. [Demo/Oracle docs] The demo's `config.toml` defaults to `true` and says it "enables memory sharing once the model is in an Oracle database". The demo's own setup doc says this archive path has not yet been verified in the container. [Demo] |

**Observed on the real client (2.1.1, Python 3.13), 2026-12-02.** A conversion of `sentence-transformers/all-MiniLM-L12-v2` with external data on ran through OML4Py to completion and produced a `.zip` holding `<NAME>.onnx`, `<NAME>_0.data` and a `*_external_data.json` manifest. [Observed] Constructing `ONNXPipeline` only validates the settings (under a second); the download and load happen inside `export2file`. [Observed] The pipeline summary printed `mean_pooling,mean_pooling`, so whether L2 normalization is applied is **[Unverified]** until the smoke test reports an output norm (D26). OML4Py also prints harmless `oml.automl` and `oml.mlx import failed` warnings. [Observed]

The demo names the artifact `<model.name>_ONNX` plus `_INT8` when quantized, and the database model `<model.name>` plus `_INT8`. [Demo] ONNX Forge should keep one naming rule for both.

### 6.2 Form fields

| Field | v1 behavior |
|---|---|
| Target model name | Oracle identifier. Pattern `[A-Z][A-Z0-9_$#]{0,127}`, enforced in the UI and on the server. [Demo] Default derived from the part of the HF id after the slash, upper-cased, with runs of other characters turned into `_` (an `M_` prefix if it would start with a digit), plus `_INT8` for Int8. [Decision D24] The UI suggests it (`sanitizeTarget` in `frontend/src/lib/format.ts`) and turns what is typed or pasted into that form (16.2); the server only validates the pattern. |
| Max sequence length | Required. Oracle's docs say there is no default for non-preconfigured models. [Oracle docs] Prefilled from model files when known. |
| Normalize (L2) | On by default. |
| Quantization | None or Int8. Int8 maps to `quantize_model`. [Demo] |
| Pooling | Shown as Mean, fixed. CLS and Max are not offered. [Decision D20] (Unverified whether `post_processors` accepts them.) |
| FP16 | Not offered in v1. [Decision D20] `use_float16` exists in the demo config. [Demo] Its behavior is **[Unverified]**. |
| ONNX opset | **Removed.** Fixed at 17 by OML4Py. [Oracle docs] (The mockup and v1.5 spec showed an editable opset of 14. That was wrong.) |
| **External data** | A UI setting, mapped to `use_external_data`. [Demo] Two choices: **Single file** (`.onnx`) or **With external data** (`.zip`). Default is "With external data". [Decision D11] The Configure screen shows which file type will result in the read-only **Output model file** field, which switches between `<NAME>.zip` and `<NAME>.onnx` as the choice changes, and in the conversion summary. [Decision D25] |
| Distance metric | `distance_metrics`, default `COSINE`. [Demo] Under an Advanced disclosure. [Decision D13] |
| Lowercase input | `do_lower_case`, default true. [Demo] Under Advanced. [Decision D13] Should be prefilled from the model's tokenizer config when known. |
| Languages | `languages`, default empty. [Demo] Under Advanced. [Decision D13] |
| Dimensions | In the demo this is a hand-entered check value that does not resize anything. [Demo] ONNX Forge detects it from the model and from the smoke test, and shows it read-only. [Decision D13] |
| Smoke-test text | The demo's `model.query`. [Demo] Editable, with a default. [Decision D13] |

Quantized output differed from the reference embeddings in the demo's one tested model. [Demo] The UI says quantization changes output and recommends it only for large models.

### 6.3 Execution

- One conversion at a time. A second request returns 409.
- Each job runs in its own **subprocess**. [Proposal] Cancel means killing the process, which actually stops a stuck export. (The v1.5 spec used a thread plus a flag, which cannot interrupt a long OML4Py call.) Partial files are removed on cancel or failure.
- Five steps are shown: eligibility check; build pipeline and check the tokenizer (dry run); download, convert and export; validate; package (16.2 says why no finer). Logs stream to the UI over Server-Sent Events.
- Validation runs the produced `.onnx` (or the `.onnx` inside the archive, extracted to a temporary folder) through `onnx.checker` and a smoke inference with `onnxruntime`, checking output shape `[1, dimensions]`. The checker is given the **file path**, not the loaded model, so external weight files (`<NAME>_0.data`) are found next to the graph; the first build checked the in-memory model, looked for the weights in the working directory, and wrongly rejected the real output above. The smoke test also reports the output vector's length; with normalization requested and a length that is not about 1, the log shows a WARN (D26). Custom ops in the Oracle-augmented graph may need `onnxruntime-extensions`, which the image ships. [Oracle docs] Whether smoke inference works locally is **[Unverified]**.

## 7. Output bundle

Zip file `<TARGET>_<timestamp>.zip` containing:

- **The model artifact, exactly as OML4Py produced it.** [Decision D12] Either `<TARGET>.onnx` (single file) or `<TARGET>.zip` (external data). It is not unpacked or re-zipped, so the database importer can consume the same bytes the demo's importer reads, and the SHA-256 in the manifest matches the artifact.
- `load_model_onprem.sql` and `load_model_adb.sql` (one script per target)
- `README.md`
- `manifest.json` (source model id and revision, parameters including the external-data choice, artifact file name, dimensions, size, SHA-256, tool version)

The outer bundle is therefore a zip that contains an inner zip whenever external data is on, which is the default. The **download is always the outer `.zip`**, whichever model file is inside; the Configure screen's Output model file field names the inner model file and a hint line names the bundle (D25).

**Load instructions (issue #86).** One generator (`backend/onnx_forge/guide.py`) builds numbered steps for two targets, and the result screen, the bundle `README.md` and the two scripts all come from it. The schema must already exist; the
steps never create it.


- **Oracle AI Database (on-premises, 23ai or 26ai):** unpack; copy the model files to a server folder; as a DBA, check the release and grant `DB_DEVELOPER_ROLE` and `CREATE MINING MODEL` and create a directory object with READ for the schema; load with `DBMS_VECTOR.LOAD_ONNX_MODEL`; test; delete the copies; optionally grant other schemas access. [Oracle docs]
- **Autonomous AI Database:** unpack; upload the files to Object Storage; as ADMIN, grant `DWROLE` (it includes `CREATE MINING MODEL`, READ/WRITE on `DATA_PUMP_DIR` and EXECUTE on `DBMS_CLOUD`); create a `DBMS_CLOUD` credential; copy the files into `DATA_PUMP_DIR` with `DBMS_CLOUD.GET_OBJECT`; load with `LOAD_ONNX_MODEL`; test; delete the copies with `DBMS_CLOUD.DELETE_FILE`; optionally grant other schemas access. [Oracle docs]
- **External data** is loaded by `LOAD_ONNX_MODEL` when the external-data JSON and data files sit in the same directory as the `.onnx` file. [Oracle docs, 26ai] The generated call passes `external_data_file_name` with the JSON's real name from the archive, so it does not rely on Oracle's naming convention. External data stays the default: it is what lets the database share the
model's load. **[Tested]** on 26ai Free 23.26.4: `LOAD_ONNX_MODEL` has `external_data_file_name` (its directory overload is
`directory, file_name, model_name, metadata, external_data_file_name`) and accepts the generated call. Its built-in ONNX
Runtime refuses ONNX's standard external-data files ("File access is disabled"), so only OML4Py's own external-data layout can be
loaded; a real OML4Py bundle with external data has **not** been loaded yet. **[Unverified]**: which 23ai release update first
accepts `external_data_file_name`; the load step tells 23ai users to apply a newer update or convert with External data off if
the call fails with PLS-00306.
- **Cleanup** deletes the copied files after the test passes and runs the dimension check again, which confirms the model no
longer needs them. **[Unverified]** that it doesn't; Oracle's documentation doesn't say either way.
- **Other schemas** get `GRANT SELECT ON MINING MODEL` and then name the model with the owner's schema in front. [Oracle docs: GRANT]
- **The test** lists the model in `user_mining_models`, checks the dimension count with `VECTOR_DIMENSION_COUNT`, and checks that "a cat" is closer to "a kitten" than to "a tax return" with the conversion's distance metric.

**Tested on a live database (2026-12-11, Oracle AI Database 26ai Free 23.26.4 in a container, with Oracle's own OML4Py-converted
all-MiniLM-L12-v2 as a single `.onnx`):** every on-premises step as generated, run in SQL*Plus. The DBA step works as SYS or
SYSTEM; READ on the directory is enough (no WRITE); `DROP_ONNX_MODEL(force => TRUE)` is harmless when the model doesn't exist;
the load, the listing, a 384-dimension check and the similarity check ("a cat" vs "a kitten" 0.18, vs "a tax return" 0.78,
cosine) pass; loading again replaces the model; another schema gets ORA-40284 before `GRANT SELECT ON MINING MODEL` and works
after it. ONNX Forge's own database import ran against the same database: staged import, dimension check, rename, and a backup on
re-import, plus the plain-English messages for ORA-01017, an unknown service, an unreachable port and ORA-01031. **Still
untested:** a real external-data bundle, Autonomous AI Database (DBMS_CLOUD, DATA_PUMP_DIR, the uploaded wallet). Each target's
`tested` note in `guide.py` says exactly this on the result screen, in the bundle README and in each `.sql` header.

## 8. Screens

Built to the mockup. The browser screen's search and filters are replaced by a model-id entry plus eligibility verdict.

| Screen | Archetype | Notes |
|---|---|---|
| Home (`/`) | Launch page | Model id entry and three featured shortcuts, which hand over to the Model screen; links to Models, History and Settings; the four newest jobs; the running one shows its step, one mark per real step and a timer, and one that ends while Home is open is marked Just forged. Only real job data: no statistics or progress estimates. See below. [Decision D27] |
| Sign-in | Form | The access-token form over the same forge with the fire banked. A correct token lights it. |
| Model | Master-detail (mockup "Models") | Id entry, featured shortcuts, a verdict band that stays in view with the answer, what to review and the Configure action (absent when Not eligible), and the checks list. A model with nothing to review also gets **Convert now** (D30). Models checked before are listed under "Checked models", remembered on the server (`/data/checked-models.json`, the 50 newest), each with a × to remove it and a "Remove not eligible" link for all Not eligible ones at once. The stored result is only for display: starting a conversion always checks the model again. [Owner request] |
| Configure | Form | Section 6.2 fields, live conversion summary. While Start conversion is unavailable, a list under it says what is missing and leads to each field. Read-only Output model file field follows the External data choice, with the bundle name beneath it. |
| Progress | Operational view | A five-part bar (one part per step, no percentage), each step's own time, the live log (beside the steps on wide windows), how long the same model took last time, the desktop-notice choice, Cancel. |
| Failed or cancelled | Brief | What happened in plain words with the error code in small print, what is known to help, the settings used, steps, log with Copy log (beside the steps on wide windows), and Try again. |
| Success | Brief | One band with the model name, Download, and the measured results (smoke test, dimensions, output norm with an honest note, D26). (A failed smoke test ends the job as failed, so it never reaches this screen.) With it, database import and the manual steps: beside the band on wide windows, below it otherwise. Under the band, a comparison with other versions of the same model, when there are any (16.2). |
| History | Dashboard | Past jobs by day, status, download, log; filters with counts; 15 rows first, then 20 more at a time. Retention fixed at 5 bundles. |
| Settings | Form | HF token, proxy, theme, storage (download cache size, limit and a Clear button). |

- On the Model screen's report, checks that block or warn are drawn as boxed rows (red with a "Blocks conversion" tag, yellow with a "Warning" tag), listed before the checks that passed, so the reason a model is not eligible cannot be missed. The tag text means colour is not the only cue. (Owner request after `Qwen/Qwen3-Embedding-8B` came back Not eligible with an easily missed reason: its tokenizer class `Qwen2Tokenizer` is not in any family Oracle documents.)
- **The forge scene** (`frontend/src/forge/`). A 13-second loop: a white-hot billet, six hammer blows that flatten it and open it into the logo's oval O (each blow heats a line of the headline), the finished piece held up at Oracle red, a quench, and a new billet. `cycle.ts` holds the timing, `shape.ts` the steel, `scene.ts` the drawing, `pace.ts` the frame-rate decisions.
  - The hammer is a smith's cross-peen: its handle is square to the head, level when the face lands flat, and swung from the side so that the angle can be seen.
  - Everything is made in the browser: geometry, textures and sounds are code, so the Content Security Policy is unchanged and nothing is fetched from outside.
  - It never gets in the way of the task. The page is complete without it: a still picture (`still.jpg`) shows first, and stays if there is no WebGL 2, the graphics context is lost, or the machine can't keep up at the lowest resolution.
  - It can be paused (remembered in the browser), pauses itself when the tab is hidden, and doesn't start for people whose system asks for reduced motion unless they start it. Sound is off until turned on. Fast clicking dims the flashes, so it can't strobe.
  - Home and sign-in are always dark, whatever the theme setting.
- The theme follows the operating system by default (System); Light and Dark can be chosen in Settings or with the sidebar toggle, which saves an explicit choice. Colours as in the mockup. Tokens are the mockup's CSS variables, ported directly.
- Oracle oval-O logo from the mockup's embedded SVG, also as favicon.
- Footer text kept from the mockup. [Decision D8]
- Stack: React, TypeScript, Vite. No Tailwind, shadcn or Oracle JET. [Decision D19]
- The README carries screenshots of the screens (`docs/images/`: 9 PNGs, quantized to about 1 MB in total, plus JPEGs of the home and sign-in pages). They were captured at 1280 or 1440 px wide (2x) from the running app with the **placeholder converter**, because no real OML4Py client exists in the build environment. The mock-only banner is hidden (a real install never shows it); the progress, success and history captures still carry placeholder values (dimensions `~8`, smoke test not run). The failed run is a placeholder conversion whose converter process was killed. The version comparison shows sample figures, not measurements. The README captions say all this. Replace them with real-run captures once a real conversion has been done. [Owner request]
- The mockup's Privacy screen and its footer Privacy link are dropped with telemetry. [Decision D21]

## 9. Security model

### 9.1 Owner requirements [Decision D14]

1. **One port.** The container listens on 7860 and nothing else. The Dockerfile `EXPOSE`s only 7860. An acceptance test lists listening sockets inside the running container and fails if there is more than one.
2. **No security problems in the code.** This cannot be proven, so it is enforced and evidenced: dependency audit (`pip-audit`, `npm audit`) with no known high or critical findings, Python static analysis (`bandit`, plus Ruff security rules), a frontend lint with security rules, secrets scan, and a review pass against the OWASP Top 10 before each release. Findings are fixed, not suppressed. Pinned dependency versions.
3. **Never root.** The container runs as a non-privileged user with a fixed UID. The documented run commands also drop all Linux capabilities (`--cap-drop ALL`) and set `no-new-privileges`, and the root filesystem can be read-only with `/data` and a temp dir as the only writable paths. [Proposal for the hardening flags] Works the same under rootless Podman.

### 9.2 Controls (access token, Origin/Host checks, headers and CSP are confirmed [Decision D16]; the rest are proposals)

- App binds `0.0.0.0` inside the container (required for Docker port publishing), and the documented run command publishes `127.0.0.1:7860:7860` only.
- A random access token is generated on first start (or set via env var), kept in the data volume (`/data/access-token.json`, mode 0600) so the sign-in link survives restarts, and printed in the container logs and by `python -m onnx_forge link`. Every API call and the SSE stream require it. Token compared in constant time.
- Origin and Host checks on state-changing requests. Strict security headers and a Content Security Policy. No inline scripts.
- Strict validation of the HF id and target name. Download endpoint serves only files recorded in the job store. No path built from user input.
- HF token and proxy settings stored on the `/data` volume. Masked in API responses. Never logged.
- Outbound HTTP only to Hugging Face and the configured proxy. No URL fields that accept arbitrary hosts.
- The converter executes custom model code only with the per-job opt-in, under the containment in section 5.5.

## 10. Database import (v1) [Decision D10]

- **Where:** the result screen's **Load it into Oracle** section has two tabs, **Database import** (first) and **Manual steps**. The import tab holds the connection fields (database alias or connect string, user, optional wallet upload), the passwords and the Import button. The connection is saved in settings when it changes; passwords never are. There is no on/off switch: nothing connects until the user presses Import. [Decision, issue #86]
- **Errors in plain English:** the server turns database and driver errors into one sentence that says what went wrong and what to do (`backend/onnx_forge/db_errors.py`: wrong password, locked or expired account, unknown alias or service, unreachable host, refused by an access list, wallet problems, missing privilege or quota, out of memory, a release without ONNX or external-data support). The raw driver message is returned separately and shown folded under **Details**. Errors with no rule say so and name the error code.
- **Flow, as proven in the demo:** read the saved artifact (`.onnx` or the external-data `.zip`), upload its graph and data files as BLOBs, import under a temporary staging name with `DBMS_DATA_MINING.IMPORT_ONNX_MODEL`, check the embedding dimension with `VECTOR_EMBEDDING`, then rename the model into place and keep any previous model under a printed backup name. [Demo] The importer accepts the artifact exactly as created. [Decision D12]
- **Caveats the demo itself records:** the direct BLOB import and replacement path "must be tested in the target database". SHA-256 values identify the uploaded bytes, not a database readback. Do not use it for models managed by `DBMS_VECTOR_DATABASE`. Replacing a model does not regenerate stored embeddings. A failed validation can leave a temporary model behind. The database user needs `CREATE MINING MODEL`. [Demo]
- **Connection:** `oracledb` thin mode, TNS alias or connect string, and an optional uploaded wallet. The database password is typed per import, sent over the existing channel, held in memory only for that call, and never stored or logged. [Demo for wallet and prompt-at-runtime; the rest is a Proposal]
- **Wallet upload:** the browser keeps the wallet `.zip` in the tab's memory only (never in browser storage) and sends it, base64, with each import. The server checks it (a real zip, at most 512 KB, at most 30 files and 4 MB unpacked, file names only, an `ewallet.pem`), unpacks it into a private `0700` folder under `/tmp` (tmpfs in the shipped container), passes that folder to the driver, and deletes it when the import ends, whether it worked or not (`backend/onnx_forge/wallet.py`). It is never written under `/data` or saved in settings. Only the import route accepts a body that large (2 MB); every other API body stays capped at 64 KB. Mounting a wallet folder into the container is no longer supported. [Decision, user request]
- **Security:** the importer takes only a recorded job id (never a file path), validates the target model name with the same strict Oracle-identifier pattern as the Configure screen, uses bind variables for all values, and exposes no free-form SQL. (The demo's `create_demo_user.py --sql` option is deliberately not carried over.) Outbound connections go only to the configured database host.
- **Out of scope:** creating database users, which stays in the demo repo's `create_demo_user.py`.

## 11. Telemetry (removed from v1) [Decision D21]

- There is **no telemetry in v1**. No heartbeat, no install id, no Privacy screen, no Settings toggle, no setting, no environment variable, and no code that makes a telemetry network call.
- There is no stub module either: a file with nothing behind it would only be dead code. Whether to build telemetry later, and against what endpoint, is a future owner decision.
- The v1.5 spec's heartbeat design is preserved in `docs/archive/` for reference. Its `telemetry.oracle.com` endpoint was a placeholder that does not exist as a configured service.

## 12. References

- Oracle, ONNX pipeline models, text embedding: https://docs.oracle.com/en/database/oracle/oracle-database/26/vecse/onnx-pipeline-models-text-embedding.html
- Oracle, OML4Py client install for Linux on-premises databases: https://docs.oracle.com/en/database/oracle/machine-learning/oml4py/2-23ai/mlpug/install-oml4py-client-linux-premises-databases.html
- Oracle, OML4Py client container (fallback): https://docs.oracle.com/en/database/oracle/machine-learning/oml4py/2-23ai/mlpug/install-oml4py-client-container.html
- Demo repo: https://github.com/NoSQLKnowHow/hf-to-onnx-oracle-demo

## 13. Corrections to the v1.5 spec

| v1.5 said | Now |
|---|---|
| Base image `oml4py-client:2.1`, Python 3.12 | Plain Python 3.13 base, with the OML4Py 2.1.1 client installed from Oracle's downloaded zip (D23). The registry image `oml4py-client:2.1.1.0.0` (Python 3.13.5) is only a fallback. |
| Editable ONNX opset, default 14 | Fixed at 17, not a user setting |
| Size thresholds 800 and 950 MB | Oracle recommends quantization above 400 MB. Other thresholds are unsourced. |
| `ONNXPipelineModels` / `EmbeddingModel` | `ONNXPipeline` / `ONNXPipelineConfig` |
| Quantization as one none/int8/fp16 setting | `quantize_model` and `use_float16` are separate options in OML4Py. FP16 deferred. |
| Download always contains one `.onnx`; no external-data option | The artifact is `.onnx` or `.zip` depending on `use_external_data`, and the choice is a UI setting. The first draft of this spec wrongly forced a single `.onnx`. |
| Cancel via thread flag | Subprocess per job, cancel kills it |
| "Binds to localhost by default" with `0.0.0.0` in the Dockerfile | Bind inside the container, publish to host loopback only, plus token auth |
| Oracle JET theme together with Tailwind/shadcn | Mockup CSS tokens ported to plain CSS |
| Telemetry on by default to a placeholder URL | Removed from v1 |
| Eligibility from architecture and pooling heuristics | Tokenizer family from Oracle's docs is the gate |

## 14. Open items to verify with a real OML4Py client

A. **RESOLVED (2026-12-02): yes.** The self-contained build completed on the owner's Oracle Linux machine, and the build's last step is the `ONNXPipeline` import. *Original question:* **Does Oracle's manual client install include the ONNX pipeline?** Does `from oml.utils import ONNXPipeline, ONNXPipelineConfig` work after installing `oml-2.1.1-cp313-cp313-linux_x86_64.whl` on Python 3.13 (D23)? The build checks this and fails clearly if not; the answer decides whether the registry-image fallback can be removed.
B. **Partly resolved:** `import oml` and `ONNXPipelineConfig.show_preconfigured()` work **without** Instant Client. Whether a conversion needs it is still unknown. *Original question:* does `import oml` and a conversion need Oracle Instant Client, or only database connections?
C. **Partly resolved:** it installs cleanly next to Oracle's pinned libraries and imports as UID 10001. Writing to `/data` during a conversion is untested. *Original question:* does the wheel install cleanly next to Oracle's pinned libraries (`backend/requirements-oml4py.txt`), and does it run as an unprivileged user with only `/data` writable?
0. **Partly resolved (2026-12-02):** the custom-code approval prompt *is* answered by feeding `y` to the worker's stdin; a real run printed the prompt, went on to execute the model's code and failed only on a missing package (`einops`, now added). Still unknown: whether a full Nomic conversion then succeeds, and what other packages custom-code models need.
1. **RESOLVED (2026-12-02).** Output of `show_templates()`, `show_preconfigured()` (38 models) and `help(from_template)` was captured on the real client and is stored as a test snapshot.
2. **Partly resolved.** The class-to-family table now covers every text and CLIP model on OML4Py's preconfigured list. Classes outside that list stay unmapped until evidence arrives.
3. **Partly resolved.** `export2file` with `use_external_data=true` yields a zip with `<NAME>.onnx`, `<NAME>_0.data` and `*_external_data.json` (observed with `all-MiniLM-L12-v2`). A single `.onnx` file loads into 26ai Free with `LOAD_ONNX_MODEL` (section 7). Still unknown: whether a real external-data bundle loads, and what the single-file export looks like on the real client.
4. Whether pooling other than mean and FP16 are usable.
5. (Resolved by D23: the image is our own, so the user, pip index and our dependencies are ours.)
6. Whether local `onnxruntime` smoke inference works on the augmented graph (needs a run on the fixed build: result PASS, or NOT RUN with a reason).
6a. Whether the Normalize post-processor is applied (`mean_pooling,mean_pooling` in the summary); the smoke test's output norm will show it (D26).
7. **RESOLVED (2026-12-26):** the project license is UPL 1.0. [Decision D22]

## 15. Acceptance criteria (v1)

- `docker compose up --build` (or `podman-compose`, or `docker build` / `podman build`) from a clone succeeds once Oracle's client zip is in `vendor/` (no Oracle registry login), and the container starts with the UI reachable on `127.0.0.1:7860` using the printed token.
- A model with an unsupported tokenizer shows Not eligible with the reason, and Configure cannot be reached.
- A supported model such as `BAAI/bge-base-en-v1.5` converts, passes validation, and the downloaded bundle contains the model artifact (`.onnx` or `.zip`, matching the External data setting) plus `load_model_onprem.sql`, `load_model_adb.sql`, `README.md` and `manifest.json`. Both settings are tested. The Configure screen's Output model file field shows `.zip` or `.onnx` to match the External data choice, and the default target name uses only the part of the model id after the slash (D24, D25).
- The success screen says "L2 verified" only when the measured output norm is about 1 and normalization was on; otherwise it shows what was measured, and the log carries a WARN (D26).
- **Convert now** appears only for a model with no warnings, no custom code and no changed settings, and starts exactly the standard conversion (D30).
- Changed settings survive stepping back and reloading; the custom-code opt-in never does (D30).
- Cancel conversion asks first (D29). Confirming it stops the running conversion within a few seconds and leaves no partial output.
- A second concurrent conversion returns 409.
- A model that needs custom code cannot be converted unless the opt-in is ticked, and the opt-in is recorded in the job and manifest.
- History shows completed, failed and cancelled jobs, and keeps at most 5 bundles.
- When the server stops answering, the app says so and catches up once it is back, without losing sight of the running conversion.
- The finished page compares completed runs of the same model that used different settings, by size, latency and output norm, from measured values only.
- The app contains no telemetry: no setting for it, and no outbound call other than to Hugging Face, the configured proxy, and (when someone presses Import) the database they entered.
- Inside the running container, exactly one port is listening (7860), and the process user id is not 0. Starting the app as root makes it exit with a clear error.
- Database import needs no switch: given valid details, it imports the artifact under a staging name, validates the embedding dimension, and renames it into place. (Owner-verified, since it needs a database.)
- A failed import says why in plain English under the button and, when a form field is at fault, marks it and moves the cursor there.
- Security checks in section 9.1 pass in CI with no high or critical findings.
- The bundle loads into Oracle AI Database via the generated SQL and returns an embedding of the expected dimension. (Owner-verified, since it needs a database.)


## 16. Implementation notes

### 16.1 What the build changed or found

Findings from running the code against the real Hugging Face API, a real browser and a real container build.

| Topic | What happened | What was done |
|---|---|---|
| Flagship model size | `BAAI/bge-base-en-v1.5` is **418 MB** on Hugging Face. The old mockup and spec said 208 MB. | Oracle's 400 MB guidance applies, so it shows "Eligible, review". Quantization still **defaults to None** (matches the demo); Int8 is only badged as recommended. |
| Missing repos | Hugging Face answers **401** for a repo that does not exist, the same as for a gated one. | The message names both causes and the browser receives a 404. |
| Licenses | The first license pattern let `cc-by-nc-*` (non-commercial) count as permissive. A test caught it. | Only `cc-by-<version>` and `cc-by-sa-<version>` are pre-approved. |
| Tokenizer evidence | Real repos declare classes such as `BertTokenizer`, `XLMRobertaTokenizer`, `RobertaTokenizer`, `GPT2Tokenizer`, `T5Tokenizer`, `MPNetTokenizer` and the ambiguous `PreTrainedTokenizerFast`. CLIP repos may declare no class at all. | The table first mapped only unambiguous classes. **The real client then showed it was too strict:** of the 27 text/CLIP models on OML4Py's own preconfigured list, 25 passed, but `all-mpnet-base-v2` (`MPNetTokenizer`) and `distiluse-base-multilingual-cased-v2` (no class, `model_type: distilbert`) would have been rejected although Oracle validates them. Those classes are now accepted, labelled BERT (our inference), with the evidence written into the data file and a regression test over the whole snapshot (`tests/test_oml4py_evidence.py`). Electra, ALBERT, generic fast tokenizers and everything else stay **not eligible until evidence arrives**. |
| Smoke test on the default path | With External data on (the default), the first build never ran inference, so dimensions were only an estimate. | The archive is now extracted and run through onnxruntime on a best-effort basis. Layout acceptance is still unverified for real OML4Py output. |
| Dockerfile | `ARG` used in a later `FROM` must be declared before the first `FROM`. The first build failed on it. | Fixed. The image now builds, runs as UID 10001, passes all checks in `scripts/container-smoke.sh`, and also runs with `--read-only`. |
| ONNX checker on external data | The first build ran `onnx.checker` on the loaded model, so it looked for `<NAME>_0.data` in the working directory and rejected valid OML4Py output ("onnx checker rejected the graph"). The owner's real `all-MiniLM-L12-v2` run exposed it; the mock converter had written no external weights, so no test saw it. | The checker now gets the graph's file path. The mock converter writes real external weights, and a test fails with the owner's exact error if the old call returns (checked by mutation). |
| Normalization unknown | The real pipeline summary says `mean_pooling,mean_pooling`, and the success screen always printed "L2 verified" under the output norm. | Honest label and WARN (D26), with tests on both sides. |
| Custom-code run | Converting `nomic-ai/nomic-embed-text-v1.5` failed for a missing package (`einops`), and the log first claimed the model had loaded. | `einops` added, log messages corrected, tokenizer check pinned to the reviewed revision. |
| Bind address | A default of `0.0.0.0` in code is a finding for scanners and a footgun outside Docker. | Code defaults to `127.0.0.1`. The image sets `0.0.0.0`; the documented run command publishes on loopback only. |

### 16.2 Deviations from the sections above, and behaviour in detail

- **Steps.** Five steps, not the eight in the mockup: eligibility check, build pipeline and check the tokenizer (dry run), download, convert and export, validate, package. OML4Py does the download, load and augmentation together inside `export2file`, so finer steps would be invented.
- **Hugging Face token and custom code.** The token is passed to the converter **unless** custom model code is allowed for that job; then it is withheld. Spec 5.5 wanted download in the parent process; that needs OML4Py to accept a local path, which is unverified. As a result, gated models that also need custom code cannot be converted.
- **Revision pinning is partial.** The tokenizer check is pinned to the revision the eligibility check reviewed (bandit's B615 rule flagged the unpinned version). OML4Py downloads the model itself inside `export2file` and cannot be forced to use a revision, so for custom code the model files may differ from what was reviewed. The reviewed revision is recorded in the manifest.
- **Environment for the converter** is the app's environment minus anything matching TOKEN, PASSWORD, SECRET, CREDENTIAL, API_KEY, WALLET or TNS_ADMIN (a deny-list, because OML4Py may need variables an allow-list would drop).
- **Custom-code prompt.** When the opt-in is ticked, the worker's stdin is fed `y` lines so transformers' approval prompts are answered. **Observed working** on the real client (see open item 0).
- **Preconfigured badge.** Read at startup by a subprocess that calls `ONNXPipelineConfig.show_preconfigured()`. Until that works (it needs OML4Py), no model is labelled preconfigured.
- **Settings storage.** The Hugging Face token is stored in `settings.json` (mode 0600) on the data volume, masked in every API response.
- **The four stages.** Model, Configure, Progress and Success carry a band with the stages Check the model, Configure, Convert and Load into Oracle, in place of the crumb trail. The finished stages before the current one are links: Check the model opens the report, and Configure opens the form with the same settings (after checking the model again). A failed or cancelled run keeps the band, with Convert marked as stopped. The sidebar stays on Models throughout and marks the open job.
- **While a check runs,** the report area shows the new model's name and what is being looked at, with nothing ticked, since the answers arrive together. If the user picks another model meanwhile, a late answer updates the list only.
- **Trying again.** Try again and Convert again check the model again and open Configure with the earlier run's settings (kept in the tab's memory). The custom-code opt-in is always asked again. A model that is no longer eligible goes to its report.
- **A running conversion** shows in the sidebar on every working screen, with its step and time, and in the browser tab's title. When it ends while another screen is open, a notice stays until it is opened or dismissed; cancelled runs say nothing. It uses the job list the app already refreshes. **Tell me when it's done** on the progress screen adds a desktop notice, shown only while the tab is hidden; it is off until ticked, needs the browser's permission and a secure origin (localhost or https), and is hidden where that isn't available.
- **Convert now.** Shown on a report with no warnings, no custom code and no changed settings. It posts the same request the untouched Configure form would, so the server's own checks apply unchanged.
- **Kept settings.** Changed Configure settings are kept per model in `sessionStorage` until the conversion starts or the tab closes. A record with a missing or wrong field is ignored. Try again and Convert again replace it with the earlier run's settings.
- **Typing a name.** Letters become capitals, and spaces, dots, dashes and slashes become `_`, so a model's own spelling can be pasted. The server still accepts only the finished form.
- **The same name twice.** Since D24 drops the organisation, two models can suggest one target name. Configure says so when a completed conversion of a *different* model used it. It is a warning, not a block.
- **How long it takes.** The progress screen names the last duration for the same model and precision when there is one, and otherwise only says a few minutes.
- **When the server doesn't answer,** a notice says so, asks `/api/session` every 3 seconds, and catches up when it is back. It appears when a request fails; an idle page does not poll.
- **When a screen faults,** an error page offers Reload and History instead of a blank window.
- **After a failure** the page adds what is known to help (an exit code that means out of memory, a restart, a package that needs a rebuild), and makes Try again the main button only where another try could go better.
- **The finished page.** At 1240 px and wider the bundle sits beside the ways to load it and stays in view through the steps. At 720 px and below Download comes before the buttons for converting again.
- **A stopped run.** On wide windows a failed or cancelled run shows its log beside its steps, as the progress screen does, so the error line needs no scrolling.
- **History keeps its place.** The search, filter, open rows and list length are kept with the browser's history entry, so Back from a result returns to them. A new visit starts fresh.
- **Versions of one model.** The finished page compares this run with the newest completed run of the same model for each other combination of precision, length, normalization and external data (up to three): size, latency and norm, as measured. It says that none of this measures search quality.
- **A failed import** names the form field to look at when there is one (`field` in the error's details, from `db_errors.py`). The form marks it, moves the cursor there and shows the message under the button. An error nothing in the form would fix, such as a missing privilege, marks nothing.
- **Loading over a slow link.** A reload shows the app's frame, with a working sidebar, while the first answers are on their way. `/assets` is compressed and cached for good, since the build puts a content hash in each name. Pages and API answers stay `no-store`, and API answers are not compressed. The job list leaves out each run's load guide and scripts, which were about 90% of it; `GET /api/conversions/{id}` has them. **Export history** saves that list, so its file doesn't have them either. While a conversion runs, other screens ask only about that job, and re-read the list when it ends. The 3D scene is fetched at once but started only after the page's own content is on screen.
- **Narrow windows.** At 1080 px and below, History rows stack and picking a model scrolls to its report. At 880 px and below the sidebar becomes a top bar.
- **Stopping a run.** Cancel conversion opens a question in the page; Keep converting has the focus and Escape closes it. Nothing is sent to the server until Stop it.
- **What a finished run claims.** Ready for Oracle; Converted, but not test-run; Converted, with one thing to check (L2 was asked for and the length isn't 1); placeholder; or bundle no longer on disk. Once the database has run the model, the page stops saying it never ran, but still says when the vector length was not measured.
- **After an import** the title is Your model is in Oracle, from the import record the backend already keeps. The form is put away, and the page moves to the result with the focus on it. Import again brings the form back, moves to the first field to fill in, and doesn't take the statement back. The server reports the import's steps only at the end, so the page shows elapsed time and no step progress.
- **The log** (`components/Log.tsx`) groups lines under the step that was running. It follows new lines only while the reader is at the end.
- **Keyboard and screen readers.** Changing screens moves the focus to the new title, as does a run that ends in place. There is a skip link, arrow keys in choice groups (skipping disabled options), Escape for help bubbles, and table roles in History with a button per row. Checked by keyboard and by reading the page structure, not with a real screen reader.
- **Movement.** Where the browser supports view transitions, the forge dims and the model id travels to the Models screen, and the step marker slides to the next step; other changes are a short cross-fade, as is any change from a scrolled page. With reduced motion turned on, nothing moves.

### 16.3 Verification status

| Verified here | How |
|---|---|
| Eligibility rules, security layer, job lifecycle, cancel-by-kill, retention, bundles, importer SQL flow (fake cursor) | 491 backend tests |
| UI logic, token handling, SSE parsing, SQL highlighter is HTML-safe | 230 frontend tests |
| Full flow in a real browser: login, eligibility against the real Hugging Face API, Configure, progress, success, download, history, settings, dark theme, no CSP violations | Playwright run against the server running as an unprivileged user |
| Image builds, non-root, one port, no capabilities, read-only root filesystem, health check, `--user 0` refused | Docker build on a stand-in base plus `scripts/container-smoke.sh` |
| The ten refinements (D29): asking before a stop, keyboard focus and Tab count, Home while a run ends, links back, the finished page in each state, an import (simulated answer), a 43-job History, dark theme, widths from 320 to 1920 px, no CSP violations and no outside requests | Playwright against the real server with the placeholder converter; the states it can't produce were fed in as sample records |
| The polish pass (D30): pasted links, Convert now, kept and reset settings, a second conversion while one runs, the token link and Back, the lost-connection notice, the desktop-notice choice, 320 to 1920 px, light, dark and high contrast, a real server stop and restart, Home to a finished bundle by keyboard alone | Driven in Chromium against the placeholder converter. An automated accessibility scan (axe, WCAG 2.1 A and AA plus best practice) of sign-in, Home, Models, Configure, History and Settings in both themes reports nothing. The desktop notice itself is covered by unit tests with a simulated browser API, not seen on a real desktop |
| The ten interface changes (D28) together: check, custom-code opt-in, Configure, progress, the running card and end notice from another screen, success, cancel, Try again, dark theme, widths from 320 to 1920 px, no CSP violations and no outside requests | Playwright against the real server with the placeholder converter |
| Home page and sign-in: token to home, model id to the check, keyboard use, five trips between home and Models, widths from 320 to 2560 px, reduced motion, fallback to the still picture, no CSP violations and no outside requests | Playwright against the real server. The scene was drawn by a **software renderer** (no GPU here), so its smoothness on real graphics hardware has not been measured |
| **On the owner's Oracle Linux machine (Podman, SELinux enforcing), 2026-12-02:** the build installs Oracle's real OML4Py 2.1.1 client from the downloaded zip, `ONNXPipeline` and `ONNXPipelineConfig` import, the client runs as UID 10001, `show_templates()` returns `image_convnext, image_vit, multimodal_clip, text` and `show_preconfigured()` returns 38 models | The owner ran the build and the probe command. Found on the way: a bind mount unreadable under SELinux (fixed) and a harmless Matplotlib warning because the app user has no home folder (fixed with `MPLCONFIGDIR`). `oml.automl` and `oml.mlx` also print an "import failed" warning; they are not used by the ONNX pipeline. |
| **A real conversion through OML4Py on the owner's machine, 2026-12-02:** `sentence-transformers/all-MiniLM-L12-v2` ran to completion and wrote the external-data zip (graph, `_0.data`, `*_external_data.json`); the app's validation then rejected it because of the checker bug above, since fixed | The owner's job log. The fixed build still has to be run on the real client. |
| Lint and security tooling | `ruff`, `bandit` (0 findings, 2 justified suppressions), `pip-audit` and `npm audit` (0 vulnerabilities), secret scan |

| **Needs your environment** | Why it cannot be checked here |
|---|---|
| A full real conversion through the fixed app: validation, smoke test PASS or NOT RUN, the measured output norm, the bundle contents, and the single-file layout | Needs Oracle's real client, which cannot be downloaded here (licensed); the owner is retrying on the fixed build |
| Whether a conversion needs Oracle Instant Client, and whether it works with only `/data` and `/tmp` writable (the read-only root filesystem is now on by default; a mock conversion passes with it) | Needs a real conversion on the owner's machine |
| Which tokenizer classes OML4Py accepts beyond its own preconfigured list (to grow the mapping table) | Same |
| Whether a custom-code model such as Nomic converts to the end (the approval prompt itself was seen working, open item 0) | Same |
| Database import and the generated SQL against a real Autonomous Database | No database here |
| Whether onnxruntime can run an Oracle-augmented graph locally (custom tokenizer ops) | Needs a real OML4Py output |

Nothing in the second table has been guessed into working: where the code depends on it, the code reports a clear error or skips with a stated reason.
