# ONNX Forge: Functional Specification

**Version:** 1.4 (Draft for Implementation)
**Status:** Proposed
**Audience:** Engineers implementing the tool, and AI coding agents (Claude Code, Codex) generating its code.
**Author:** Kirk Kirkconnell (Oracle) with design assistance
**Last updated:** May 2026

---

---

## 1. Purpose and One-Line Summary

ONNX Forge is a containerized, single-user web application that lets a developer or DBA browse embedding models on Hugging Face, pre-flight check them for compatibility with Oracle AI Database, convert a chosen model into an Oracle-augmented ONNX file, and download a zipped bundle containing the ONNX file, a README, and a templated SQL script that loads the model into Oracle Database 23ai/26ai or Autonomous Database via `DBMS_VECTOR.LOAD_ONNX_MODEL`.

The output is drop-in loadable. No further surgery, no figuring out tokenizer wrapping, no manual pooling-layer assembly.

## 2. Goals and Non-Goals

### 2.1 Goals (in scope for v1)

1. Browse Hugging Face embedding models via the public Hub REST API, with filters for name, dimensions, max tokens, language, domain, and size on disk.
2. Surface a small bundled list of featured/recommended models for fast onboarding.
3. Pre-flight compatibility check before conversion, driven by configurable allowlist and denylist files.
4. Convert a selected model to Oracle-augmented ONNX format (tokenizer baked in, mean pooling, optional L2 normalization, optional quantization), via Oracle's OML4Py `ONNXPipelineModels` tooling running in-process.
5. Output a downloadable zip containing the `.onnx` file, a README, and a templated SQL script ready for execution against Oracle Database 23ai/26ai or Autonomous Database.
6. Operate fully inside a single Docker/Podman image, with persistent state on a mounted volume.
7. Support direct network, HTTP/HTTPS proxy, pluggable mirror URL, and air-gapped sideloading.
8. Web UI styled with Oracle's Redwood color palette as a proper design token system, dark mode default, light mode supported.

### 2.2 Non-Goals (explicitly out of scope for v1)

1. **Reranker and sparse encoder support.** Architecture must accommodate these in v2, but they are not implemented in v1. UI must hide reranker/sparse-encoder filters or grey them out with "Coming in v2".
2. **Recommendation engine / chat sidebar.** No LLM-driven model suggestion. Filters only.
3. **MTEB benchmark scores in the UI.** Not surfaced. Plan to add in a later version.
4. **Advanced conversion options surface.** Knobs are present in v1 but advanced/expert flags (custom layer insertion, ONNX graph editing, custom tokenizers) are deferred to v2 behind an "Advanced" disclosure.
5. **Multi-user / authentication / RBAC.** Single-user tool, binds to localhost by default.
6. **Job queue / background workers.** Conversion runs in-process, synchronously from the user's perspective, with a streaming progress UI.
7. **Direct push into Oracle Database from the UI.** v1 outputs a zip; the user runs the SQL script themselves. Direct push may be revisited in v2.
8. **GPU-accelerated conversion.** GPU support is optional but not required. v1 ships CPU-only paths; GPU is a future enhancement.

### 2.3 Future-facing scaffolding

The following are not built in v1 but the architecture must leave clean seams for them:

- Reranker conversion pipeline (separate `convert_reranker.py` module path)
- Sparse encoder pipeline (separate module path)
- Advanced conversion options panel (collapsed disclosure section in the conversion UI)
- MTEB score display (an empty column reserved in the model table, hidden via a feature flag)
- Optional GPU support (env var `ONNX_FORGE_GPU=true`, no-op in v1)

## 3. Personas and Primary User Flow

### 3.1 Personas

- **Oracle Developer Evangelist / SA**: needs to produce ONNX models quickly for demos, customer POCs, and conference content. Wants speed and zero friction.
- **Customer Developer / DBA**: building a RAG pipeline on Oracle AI Database, knows their domain but not the embedding-model landscape. Wants help narrowing the choice and confidence the output will just work.
- **Workshop Participant (LiveLabs)**: meeting embedding models for the first time. Wants a guided, foolproof path.

### 3.2 Primary User Flow

1. User starts the container (`docker run` or `compose up`).
2. On first access to the UI, a one-time setup screen captures retention count, network mode (direct / proxy / mirror / air-gapped), and HF token (optional).
3. User lands on the **Model Browser**. Featured models render first.
4. User filters or searches for a model. Each model card shows key metadata: dimensions, max tokens, language, downloads, license, size on disk, and a compatibility badge (`Compatible` / `Warning` / `Blocked`).
5. User clicks a model. Detail panel opens with full metadata and a **Pre-flight Report**.
6. If pre-flight passes (or warns), user clicks **Convert**. The **Conversion Panel** opens with knobs (max sequence length, pooling, normalization, quantization, opset, target model name).
7. User clicks **Start Conversion**. Progress streams in real time. UI shows current step (download → load → augment → export → quantize → package).
8. On success, a download button surfaces the zip bundle. The conversion is recorded in **History** (retained per the configured count).
9. User downloads the zip and runs the included SQL script against their database.

## 4. Architecture Overview

### 4.1 High-Level Component Diagram

```
+----------------------------------------------------------+
|                 Container: oracle/onnx-forge             |
|                                                          |
|  +---------------------+    +-------------------------+  |
|  |  React SPA (built)  |    |  FastAPI app            |  |
|  |  served as static   |<-->|  REST API at /api/*     |  |
|  |  files at /         |    |  SSE at /api/events/*   |  |
|  +---------------------+    +-----------+-------------+  |
|                                         |                |
|                          +--------------+----------+     |
|                          |                         |     |
|                  +-------v-------+        +--------v---+ |
|                  | HF Catalog    |        | Conversion | |
|                  | Service       |        | Service    | |
|                  | (HTTP client, |        | (OML4Py    | |
|                  |  cache)       |        |  in-proc)  | |
|                  +-------+-------+        +-----+------+ |
|                          |                      |        |
|                  +-------v----------------------v------+ |
|                  | Storage Layer (JSON files + locks)  | |
|                  |  settings.json, jobs.json,          | |
|                  |  featured_models.json,              | |
|                  |  allowlist.json, denylist.json      | |
|                  +-------+-----------------------------+ |
|                          |                               |
+--------------------------|-------------------------------+
                           |
                  +--------v---------+
                  | Mounted volume   |
                  | /data            |
                  |  ├── settings/   |
                  |  ├── outputs/    |
                  |  └── cache/      |
                  +------------------+
```

### 4.2 Single-Process Model

Everything runs as one Python process inside the container. FastAPI serves both the static frontend and the API. Conversion runs in a thread pool (FastAPI background tasks or `asyncio.run_in_executor` with a `ThreadPoolExecutor` of size 1) so the event loop stays responsive while a long-running conversion executes. Progress events are pushed to the UI over Server-Sent Events (SSE).

No external job queue. No worker container. No Redis. No Celery.

### 4.3 Why these choices

- **FastAPI** because the conversion stack (OML4Py, transformers, onnx, onnxruntime) is Python, so keeping the whole runtime Python eliminates IPC complexity.
- **Static React frontend** because Open-WebUI-/ChatGPT-style interfaces are hard to deliver with server-rendered HTML alone, and modern coding agents handle React + TypeScript + Tailwind well.
- **JSON file storage** because the data volume is tiny (settings, ~5 jobs, ~30 model catalog entries), the optics of "no embedded SQLite inside an Oracle tool" are good, and human-readable state files are debuggable and survive container rebuilds.
- **SSE over WebSockets** because we only need server-to-client streaming for progress, and SSE is dead-simple with FastAPI's `StreamingResponse`.

## 5. Tech Stack (authoritative)

### 5.1 Backend
- **Language:** Python 3.11
- **Web framework:** FastAPI
- **ASGI server:** Uvicorn
- **HTTP client:** httpx (async, supports proxies natively)
- **HF SDK:** `huggingface_hub` for model downloads and metadata; raw httpx for catalog listing where we want fine control
- **Conversion stack:** OML4Py (`oracle-ml-py`) providing `ONNXPipelineModels` / `EmbeddingModel`, plus `transformers`, `sentence-transformers`, `onnx`, `onnxruntime`, `optimum`
- **File locking:** `filelock` library for JSON file write safety
- **Logging:** standard `logging` module, structured JSON output

### 5.2 Frontend
- **Language:** TypeScript
- **Framework:** React 18
- **Build tool:** Vite
- **Styling:** Tailwind CSS with a Redwood-token theme
- **Component primitives:** shadcn/ui (Radix-based, customizable, owns its own source)
- **Icons:** lucide-react
- **State:** TanStack Query for server state, Zustand for local UI state
- **Forms:** react-hook-form with zod for validation
- **SSE client:** native `EventSource`

### 5.3 Container
- **Base image:** `python:3.11-slim`
- **Build:** multi-stage. Stage 1 builds the React app with Node 20. Stage 2 installs Python deps and copies the built frontend assets in.
- **User:** non-root (`appuser`, UID 1000)
- **Exposed port:** 7860 (Hugging-Face-Spaces-friendly convention)
- **Mount point:** `/data`

### 5.4 Why not other choices

- **Not HTMX + Jinja2.** Would be more Python-shop friendly but cannot achieve the Open-WebUI/ChatGPT feel cleanly.
- **Not Next.js.** Server-side rendering and routing complexity are unjustified for a single-user local tool.
- **Not Oracle Linux base.** OL is more on-brand for Oracle but adds image size and friction for community contributors. Documented as a future swap for internal/enterprise builds.
- **Not WebSockets.** SSE is simpler and sufficient.

## 6. UI Design

### 6.1 Layout

```
+-------------------------------------------------------------------+
|  [ONNX Forge logo]                              [theme] [settings]|
+-----+-------------------------------------------------------------+
|     |                                                             |
|  M  |                    MAIN PANE                                |
|  o  |                                                             |
|  d  |   (Model Browser, Conversion Panel, or History)             |
|  e  |                                                             |
|  l  |                                                             |
|  s  |                                                             |
|     |                                                             |
|  H  |                                                             |
|  i  |                                                             |
|  s  |                                                             |
|  t  |                                                             |
|  o  |                                                             |
|  r  |                                                             |
|  y  |                                                             |
|     |                                                             |
+-----+-------------------------------------------------------------+
```

- **Left sidebar (collapsible, ~240px expanded, ~64px collapsed):**
  - Brand mark at top
  - Primary nav: `Models` (browser), `History` (past conversions), `Settings`
  - Recent jobs list (last 5, mini-cards showing model name and status)
  - Theme toggle and version indicator at bottom

- **Main pane:**
  - Top bar with breadcrumbs and contextual actions
  - Routed content area

- **Modal/drawer system** for model detail, conversion configuration, and settings forms

### 6.2 Theme

- **Default:** dark mode
- **Light mode** fully supported, toggle in sidebar
- **Implementation:** CSS custom properties (design tokens) on `:root` and `[data-theme="light"]`, consumed by Tailwind via `theme.extend.colors` referencing the CSS variables

### 6.3 Pages / Views

#### 6.3.1 First-Run Setup (one-time)
Triggered when `/data/settings/settings.json` does not exist. Modal-overlay wizard, 3 steps:
1. **Retention:** "How many past conversions should ONNX Forge keep?" Default: 5. Range: 1-50.
2. **Network mode:** Direct / HTTP(S) Proxy / Mirror URL / Air-gapped. If proxy or mirror, capture URL(s).
3. **Hugging Face token (optional):** for gated/private models.

On finish, writes `settings.json` and routes to Model Browser.

#### 6.3.2 Model Browser
- **Filter bar** (sticky, top of main pane):
  - Text search (matches `id`, `author`)
  - Dimensions (multi-select: 384, 512, 768, 1024, 1536, 2048+, custom range)
  - Max tokens (multi-select: ≤256, 512, 1024, 2048, 4096+)
  - Language (multi-select including "multilingual")
  - Domain (multi-select: general, code, scientific, legal, medical, finance, multilingual): derived from tags
  - Size on disk (range slider: <100MB, 100-500MB, 500MB-1GB, >1GB)
  - "Compatible only" toggle (default on)
- **Model grid/table** with columns: Model, Dimensions, Tokens, Size, License, Downloads, Status (compatibility badge)
- **Featured section** at the top before any filter is applied: shows the ~5 bundled featured models prominently, marked with a star icon
- **Empty state:** when filters return zero results, show a clear message and a "Clear filters" button
- **Loading state:** skeleton rows
- **Error state:** if Hugging Face API is unreachable, fall back to featured + cached + air-gapped models with a banner explaining the degraded mode

##### 6.3.2.0 Selection Affordances (every model surface must be obviously clickable)

**Both featured cards and catalog table rows are interactive surfaces that open the Model Detail drawer** when activated. The UI must make this obvious, not discoverable-only-by-trial. Two patterns:

- **Featured cards** include a `<div class="card-cta">` footer row below the metrics with the text "Select this model" (or "Review & select" for warned models) and a circular arrow icon. At rest the CTA is rendered in muted text; on card hover it animates to the accent color and the arrow circle gains an accent-tinted background and a 2px right translate.
- **Catalog table rows** include an 8th narrow column containing a right-arrow chevron. The chevron is hidden by default (opacity 0) and fades in plus translates 2px right on row hover, signaling the row is actionable. The grid template adds `0.3fr` for this column.

**Activation behavior:**
- Both cards and rows have `onclick="openDrawer()"`-equivalent handlers wired to the model id.
- Both have `tabindex="0"` and `role="button"` so they're focusable for keyboard users.
- A global keyboard listener triggers the click on the focused card/row when Enter or Space is pressed.
- Cards and rows have `cursor: pointer` to make pointer-device interactivity unambiguous.
- A visible `:focus-visible` outline (using `--color-focus`) appears on either surface when keyboard-focused.

**Why this matters:** an earlier draft of the mockup left rows without an obvious selection affordance and users had no idea clicking was the path forward. The CTA footer on cards and the chevron column on rows are not decorative; they are the primary discoverability mechanism for the entire conversion flow.

##### 6.3.2.1 Column Headers and Tooltips

**Every column header in the catalog table carries an inline help tooltip.** The tooltip explains what the column represents and why a developer or DBA would care about it. This is the single biggest piece of self-teaching the UI does for first-time users; it must not be skipped.

**Header label rules:**
- Column labels are spelled out in full, not abbreviated. Use `Dimensions`, not `Dim`. Use `Tokens` rather than `Tok`, etc.
- Each header label is followed by a small question-mark indicator (a 13px circular `?` glyph) styled with the muted text color and a Sky-blue ring on hover/focus.
- The tooltip is keyboard-accessible: the wrapper has `tabindex="0"` and renders the same tooltip on `:focus-visible` as on `:hover`.
- Tooltips animate in with the standard motion tokens (220ms ease-out, opacity + slight upward translate) and respect `prefers-reduced-motion`.
- Tooltips near the right edge of the table (Status column) anchor to the right of their trigger to avoid overflowing the viewport.
- Tooltip width: ~280px. Tooltip surface: `--color-surface-3` with a strong border and a shadow at low alpha.

**Required tooltip content per column** (the implementer may copy these verbatim or paraphrase, but the *substance* must match):

| Column | Tooltip substance | Oracle docs link |
|---|---|---|
| **Model** | The Hugging Face model identifier (author/model-name) and the publishing organization. This is the canonical reference used to download the model and to fill the `source` field in the generated `manifest.json` and SQL script. Clicking a row opens the detail drawer with the pre-flight report. | `DOCS_ONNX_PIPELINE_26` |
| **Dimensions** | The size of the embedding vector this model produces, in floating-point numbers. Larger dimensions capture finer semantic distinctions but consume more storage and memory. Common values: 384, 768, 1024, 1536. Note that Oracle's `VECTOR` data type encodes dimensions in the column definition (`VECTOR(1024, FLOAT32)`), so picking dimensions early matters for your schema. | `DOCS_AI_CONCEPTS_26` |
| **Tokens** | The longest piece of text the model can read in a single embedding call. Anything longer is silently truncated. Most models cap at 512 tokens (~350 words); long-context models go to 8192 or 32k. Shorter limits force more aggressive chunking, which often produces sharper retrieval; longer limits let you embed bigger semantic units at the cost of fuzzier vectors. Mention `VECTOR_CHUNKS` as the SQL function for chunking. | `DOCS_VECTOR_SQL_23` |
| **Size** | Total size of the model weights on disk. Oracle's `DBMS_VECTOR.LOAD_ONNX_MODEL` caps loadable files at 1 GB; ONNX Forge blocks anything over 950 MB without quantization. Mention that Int8 quantization typically reduces size by ~75%. | `DOCS_ONNX_PIPELINE_26` |
| **License** | The legal license under which the model is published. ONNX Forge passes the original license through into the bundle's `README.md` verbatim. Permissive licenses (MIT, Apache-2.0, BSD-*, CC-BY-*, OpenRAIL) are pre-approved; unrecognized licenses produce a pre-flight warning. | `DOCS_AI_VECTOR_SEARCH_MARKETING` (general overview) |
| **Downloads** | Hugging Face download count over the last 30 days. A rough proxy for community trust and production usage. High-download models are more likely to have been battle-tested. Not a substitute for evaluating quality on your own corpus, but a reasonable first filter. | none (no external link; this is a Hugging Face metric, not an Oracle concept) |
| **Status** | The result of ONNX Forge's pre-flight check against Oracle AI Database. *Compatible* = passes every check, ready to convert. *Quantize* = over size threshold but will fit with Int8/FP16. *Custom code* = `trust_remote_code` required. *>1 GB* = exceeds Oracle's `LOAD_ONNX_MODEL` hard cap. | `DOCS_ONNX_PIPELINE_26` |

All catalog header tooltips use the **rich variant** of `<ColumnHelp>` so the Oracle documentation links are clickable.

**Implementation:** a single reusable `<ColumnHelp>` component wraps each header label, accepting a label string and a tooltip payload. Two rendering variants exist:

- **Simple variant:** the tooltip body is a plain string passed via a `data-tip` attribute and rendered through a CSS `::after` pseudo-element. No JavaScript required. Reserved for any future tooltips that are pure text (none in v1).
- **Rich variant:** the tooltip body is a child element (`<span class="tip-rich">`) containing real HTML, supporting clickable links, inline `<code>` snippets, and structured layout. Used everywhere in v1, catalog headers (this section), Configure screen fields (§6.3.4.1), and Settings fields (§6.3.7.1).

Both variants share styling, motion, accessibility, and positioning logic. Keyboard focus uses `:focus-visible` (simple variant) or `:focus-within` (rich variant, so focus inside the tooltip itself keeps it open).

#### 6.3.3 Model Detail Drawer
Right-side drawer (60% screen width on desktop, full screen on narrow). Sections:
- Header: model ID, author, links to HF page, license
- Metadata: dimensions, max tokens, languages, downloads, likes, last modified, size on disk
- README excerpt (first 1500 chars of model card, with a "View full on Hugging Face" link)
- **Pre-flight Report** (see §9): pass/warn/block per check, expandable details
- Action buttons: `Convert →` (primary, enabled unless blocked), `Cancel`

#### 6.3.4 Conversion Panel (Configure Conversion screen)

When the user clicks `Convert →` in the Model Detail drawer, the drawer closes and the app routes to a dedicated full-pane Configure screen at `/convert/<hf_model_id>`. The screen is the configuration step that sits between picking a model and watching it convert; it is the "I am about to generate my ONNX bundle" interface.

**Layout: two columns** (single column under 1080px viewport):

- **Left column (main content):** a hero header, a source-model context strip, then a single Configure card with four numbered sections and a footer CTA.
- **Right column (sticky summary panel, ~320px wide):** a live Conversion Summary card, a Bundle Contents card, and a small reassurance card noting expected duration and cancellation behavior.

**Source-model context strip** (top of left column): a compact card showing the chosen HF model. Includes a square glyph (first 2-3 letters of the model name on a soft Pine/Sky gradient), the full HF id, a one-line meta string (dimensions, tokens, architecture, license, size on disk), a link to the HF page, and a green "Pre-flight passed" badge confirming the user isn't about to waste time. If pre-flight produced warnings, the badge reflects them and remains here for visibility.

**Configure card, four numbered sections:**

1. **Identity**
   - **Target model name** (text input): defaults to a sanitized version of the HF id (e.g. `BAAI_BGE_LARGE_EN_V1_5`). This is what Oracle stores as the model name and what the generated SQL script references. Help text below the input explains the auto-sanitization rule.

2. **Tokenization & Pooling** (two-column field grid)
   - **Max sequence length** (numeric input with stepper buttons, `tokens` suffix): defaults to the model's native max, capped at 512 in v1. Help text: "Inputs longer than this are truncated. Defaults to the model's native max."
   - **Pooling strategy** (segmented control with three options: Mean / CLS / Max): defaults to mean and auto-detects from the model card when available. Each option has a small subtitle clarifying its semantics. Help text below references the source model's card.
   - **L2 normalization** (full-width toggle field with title + description, default ON): title "L2 normalization", description "Normalizes output vectors to unit length. Recommended for cosine similarity searches in Oracle AI Database."

3. **Quantization & Export**
   - **Quantization** (segmented control: None / Int8 / FP16): defaults to None. The recommended option for the current model carries a small accent-colored "Rec" badge in the corner, computed from pre-flight (size-aware): if the model fits comfortably under 950 MB, None gets the badge; if it approaches the cap, Int8 gets it. Each option has a small subtitle: "FP32 · full precision", "~75% smaller", "~50% smaller".
   - **ONNX opset version** (numeric input with steppers): default 14. Help text: "Oracle AI Database supports opset 14+. Don't change unless you have a reason."
   - **Output bundle filename** (read-only display): a preview of the auto-generated zip filename (`<target_name>_<timestamp>.zip`), styled at reduced opacity to indicate non-editable.

4. **Advanced**
   - A disabled disclosure row with a `v2` pill on the right edge, signaling that custom graph editing, layer insertion, custom tokenizers, and per-layer opset overrides are deferred per §2.3. Visual treatment: dashed border, muted text, `cursor: not-allowed`. This is the architectural seam the spec calls for; do not omit it.

**Configure card footer:**
A horizontal bar at the bottom of the card with:
- Left: a live one-line summary in muted text ("Output: `BAAI_BGE_LARGE_EN_V1_5.onnx` · ~438 MB · 1024-dim") that updates as the user changes knobs.
- Right: Cancel button (returns to browser) and the primary "Start conversion →" button with a soft Sky-blue glow underneath.

**Right-side Summary panel (sticky):**

- **Conversion Summary card**: eight key/value rows in monospace, refreshed live as the user adjusts the form. Rows: Target name, Dimensions, Max tokens, Pooling, Normalize, Quantization, ONNX opset, Target DB.
- **Bundle Contents card**: a monospace tree view showing exactly what's about to be in the zip: `BAAI_BGE_LARGE_EN_V1_5.onnx`, `README.md`, `load_model.sql`, `manifest.json`, with file sizes. Below it, an "Estimated zip" callout in a larger Sky-blue numeric value.
- **Reassurance card**: a short paragraph in muted text: "Conversion typically takes 1-3 minutes on a developer laptop. You can cancel mid-flight; no partial output is written."

**Behavioral notes:**
- All form state lives client-side until the user clicks Start. Cancelling discards it.
- Changing the target name updates the Bundle Contents tree filename live.
- Changing quantization updates the estimated zip size live (None ≈ file size; Int8 ≈ 25%; FP16 ≈ 50%). Implementer should treat these as rough estimates and label them as such in the UI.
- On click "Start conversion →", POST `/api/conversions` with the `ConversionRequest` payload, receive `{job_id}`, then route to `/convert/<hf_model_id>/progress/<job_id>` (Conversion Progress view).

##### 6.3.4.1 Field-level Tooltips

**Every form field on the Configure screen carries an inline help tooltip on its label.** These reuse the same `<ColumnHelp>` component pattern as the catalog table (§6.3.2.1), but render a richer payload because field tooltips need clickable links to Oracle documentation. The implementation uses a child `<span class="tip-rich">` with real HTML rather than a CSS `::after` pseudo-element, so links are interactive once the tooltip is visible.

**Trigger placement:** the `?` indicator sits inline next to each field label (and on the L2 normalization toggle, next to the toggle's title). Trigger styling matches the catalog header tooltips.

**Positioning:** fields near the top of the card render tooltips downward (default). Fields in the lower half of the card use the `tip-up` variant to render upward, avoiding clipping by the card footer.

**Tooltip content structure:** each tooltip contains
1. A 2-4 sentence explanation aimed at a developer or DBA who has not used this knob before
2. Concrete guidance on when to change the default
3. (For Oracle-specific concepts) a thin-rule divider followed by an "Oracle docs" label and a clickable link to the canonical Oracle documentation page

**Required tooltip content per field:**

| Field | Tooltip substance | Oracle docs link |
|---|---|---|
| **Target model name** | What it is (the `model_name` parameter passed to `DBMS_VECTOR.LOAD_ONNX_MODEL`), what it must satisfy (valid Oracle identifier, ≤128 chars, uppercase letters/digits/underscores), and how ONNX Forge sanitizes. | `https://docs.oracle.com/en/database/oracle/oracle-database/26/vecse/onnx-pipeline-models-text-embedding.html` |
| **Max sequence length** | What it represents (the truncation cap), the trade-off (shorter limits → sharper retrieval vectors; longer limits → bigger semantic units but fuzzier), and the v1 cap of 512 tokens with a note that long-context support is on the v2 roadmap. | `https://docs.oracle.com/en/database/oracle/oracle-database/23/vecse/oracle-ai-vector-search-sql-functions.html` |
| **Pooling strategy** | What pooling does (collapses per-token embeddings into a single vector), and what each of Mean / CLS / Max means with brief guidance. Note that the strategy is auto-detected from the model's `1_Pooling/config.json` when present. | `https://docs.oracle.com/en/database/oracle/oracle-database/26/vecse/onnx-pipeline-models-text-embedding.html` |
| **L2 normalization** | Why it matters in Oracle (after L2 normalization, cosine similarity equals dot product, which is what `VECTOR_DISTANCE(..., COSINE)` uses), when to leave it on (almost always), and the fact that the normalization step is baked into the ONNX graph. | `https://docs.oracle.com/en/database/oracle/oracle-database/26/vecse/` |
| **Quantization** | What quantization does (weight compression for size and speed at a small accuracy cost), and the practical trade-offs of None (FP32) / Int8 / FP16 with rough quality and size impact estimates. | `https://docs.oracle.com/en/database/oracle/oracle-database/26/vecse/onnx-pipeline-models-text-embedding.html` |
| **ONNX opset version** | What an opset is, why 14 is the default (covers the operators the augmented graph needs and is universally supported by Oracle AI Database), and when to change. | `https://onnx.ai/onnx/intro/` (general ONNX docs; not Oracle-specific) |
| **Output bundle filename** | The zip's naming convention, what the bundle contains (`.onnx`, `README.md`, `load_model.sql`, `manifest.json`), and the local retention behavior. No external docs link; this is purely about ONNX Forge's own behavior. | none |

**Implementer notes:**
- The `<ColumnHelp>` component should accept a `slot` prop (or children) carrying the tooltip body as JSX, so links and inline `<code>` can be rendered naturally.
- A `placement` prop controls upward vs downward rendering. Default: downward; pass `placement="up"` for fields below the card's vertical midpoint.
- Tooltip surface uses Surface-3, with a thin-rule divider between the explanatory body and the docs link. Doc links use the accent color with a subtle bottom-border-as-underline that hardens on hover.
- Tooltips must remain interactive (`pointer-events: auto`) once visible so users can click the doc link without the tooltip vanishing on mouseout. This is the reason the rich variant exists at all.

#### 6.3.5 Conversion Progress
Full-pane live view with:
- Step-by-step progress (each step has pending/running/success/error state):
  1. Download model from Hugging Face
  2. Load model and tokenizer
  3. Apply Oracle augmentation (pooling, normalization)
  4. Export to ONNX
  5. Quantize (if selected)
  6. Validate ONNX file
  7. Generate SQL script and README
  8. Package zip bundle
- Live log tail (last ~100 lines, scrollable)
- Cancel button (sends a cancel signal; cleanup happens server-side)
- On success: the screen automatically transitions to the **Conversion Success** view (§6.3.5.1) within ~500ms after step 8 completes.

##### 6.3.5.1 Conversion Success Screen

The success screen is the moment of payoff in the entire product. It must feel like a clear, well-earned win, not a sterile "operation completed" page. Layout is single-column, centered, max-width ~760px:

1. **Success hero:** a green check glyph (48-64px) with a soft pulsing ring, an Instrument-Serif headline ("Your model is *ready for Oracle.*" with the second clause in italic Pine-green), and a one-sentence summary mentioning the target name, conversion duration, and what's in the bundle. Top of the card has a subtle Pine-tinted horizontal gradient line; the card background uses a radial gradient (Pine at low alpha) to make the success state feel atmospheric rather than chrome-ish.

2. **Big download row:** a prominent card with a `.ZIP` glyph on the left (in soft Sky/Pine gradient), the auto-generated zip filename in monospace, a metadata strip below it (file size, file count, SHA-256 prefix), and a glowing primary "Download bundle" button on the right with the download icon.

3. **Manifest + Smoke test grid (two columns):** left card shows the `manifest.json` contents as a key/value list (source HF id, target name, dimensions, max tokens, pooling, normalization, quantization, opset, target DB), right card shows the validation results: a green "Validation succeeded" pill, a short paragraph explaining that the ONNX file loaded with `onnx.checker` and produced a vector for "Hello, Oracle AI Database", and a key/value list of the smoke test specifics (output shape, output norm, inference latency, file integrity).

4. **SQL preview card:** a header with "SQL script · load_model.sql" and a Copy inline-action button on the right, and below it a syntax-highlighted preview of the actual `load_model.sql` contents (truncated to fit comfortably in ~12 lines, scrollable for longer). Colors: SQL keywords in Sky-blue, function names in Sienna, string literals in Pine, comments in muted text. The full script is in the downloaded bundle; this is a preview.

5. **What's next card:** four numbered steps in compact cards explaining: (1) Download and extract on a server with DB access, (2) on-prem vs ADB load paths, (3) running the smoke-test query, (4) using `VECTOR_EMBEDDING(...)` going forward. Each step has a small monospace step number circle.

6. **Final action row** (centered, three buttons): "Convert another model" (ghost), "View in History" (secondary), and a second "Download bundle" (primary, glowing) so users don't have to scroll back up.

**Behavioral notes:**
- Both Download buttons trigger the same `GET /api/conversions/{job_id}/download` endpoint.
- "Convert another model" routes to `/` (Model Browser).
- "View in History" routes to `/history?selected={job_id}`, scrolling the relevant row into view and highlighting it briefly.
- The pulsing ring on the success glyph respects `prefers-reduced-motion` and is dropped to instant when set.
- If the conversion produced any warnings (e.g. the user picked a non-Oracle-recommended pooling strategy and the smoke test still passed), they appear as a yellow callout between the hero and the download row, not hidden in the log.

#### 6.3.6 History

The History screen is where someone who's done several conversions lands when they come back to the app a day, week, or month later. Two real use cases drive the design:

1. **"I converted that thing a while ago, where's the zip?":** needs a fast download path with a clear filename and date.
2. **"That conversion failed, what went wrong?":** needs access to the full conversion log.

**Layout:** single column, centered, max-width ~1080px, four sections stacked vertically.

**1. Header strip:** Title ("History"), one-line description ("Every conversion ONNX Forge has run on this install. Bundles are retained per your settings; logs are kept indefinitely.").

**2. Stats strip:** Four equal-width cards in a row showing:
   - Total conversions (all-time count)
   - Success rate (percentage, with `X of Y completed` underneath; the value is rendered in Pine-green)
   - Disk used (size with `X of N bundles retained` subtitle pointing at the retention setting)
   - Average duration (across successful runs)

   On narrow viewports the strip collapses to 2x2.

**3. Filter toolbar:** A sticky bar with:
   - Search box (matches against model id and target name)
   - Filter chips: All / Completed only / Failed only / With bundle on disk
   - A right-aligned sort indicator (default: "Most recent ↓")

**4. Conversions table:** Eight-column grid:

| Column | Content |
|---|---|
| Date | Friendly date + time (`May 12 · 6:42 PM`) with relative time below (`12 minutes ago`) |
| Model · target | Target name in monospace + source HF id below in muted text |
| Parameters | Dimensions and tokens on top, then pooling/normalize/quantization in a sub-line |
| Duration | Conversion duration in monospace |
| Size | Bundle size in monospace; for evicted or failed runs, em-dash with a "No bundle" or "Bundle evicted" subtitle |
| Status | Pill in one of four states (see below) |
| Actions | Primary contextual action for the row (Download / Retry / View log / Re-convert) |
| Toggle | Chevron indicating the row is expandable |

**Row states (each with a distinctly colored pill):**

- **Completed** (Pine-green): finished successfully, bundle on disk
- **Cancelled** (Sienna-yellow): user cancelled mid-flight, no bundle produced
- **Failed** (Rose-red): conversion errored out; subtitle on the pill shows a short reason (e.g. `trust_remote_code`, `architecture unsupported`, `download timeout`)
- **Evicted** (muted neutral): completed successfully at the time but the bundle has since been removed by retention policy. Record persists in `jobs.json` with `bundle_deleted: true`.

**5. Expandable row detail:** Clicking any row expands it inline (smooth animation, ~220ms) to reveal a detail panel below the row containing:
   - Two side-by-side cards: **Bundle** (filename, SHA-256, on-disk status, created-at timestamp) and **Smoke test** (output shape, output norm, latency, integrity result).
   - Below them, a third card with the last ~6 lines of the conversion log in monospace, color-coded by level (INFO, OK, WARN, ERROR).
   - An action row at the bottom with: Download bundle (primary), Copy SQL script, View full log, Open success view (which routes to the §6.3.5.1 Success screen for this job), and a destructive Delete on the far right (red, requires confirmation).

   For Failed rows, the detail panel emphasizes the log and surfaces the error message in a callout at the top; the Bundle card shows "No bundle produced".

   For Evicted rows, the Bundle card shows "Removed by retention on YYYY-MM-DD" and the Download button is replaced with "Re-convert from source".

**6. Empty state:** When the install has zero conversions:
   - A centered card with a clock-rewind glyph
   - Title in Instrument Serif: "No conversions yet."
   - Subtitle: "Once you convert a model, it'll show up here with its bundle, log, and SQL script. Bundles are kept on disk per your retention setting; logs are kept forever."
   - Primary CTA: "Browse models" routing to the Model Browser.

   For demo and review purposes, the implementation should also expose a way to preview the empty state when conversions exist (e.g. an admin/debug flag), so reviewers don't have to clear state to see it.

**Behaviors:**
- Rows are keyboard-focusable (`tabindex="0"`, `role="button"`) and toggle on Enter/Space.
- Only one row can be expanded at a time? **No:** multiple rows can be expanded simultaneously, since users often compare two conversions side by side. The implementer should not enforce single-expansion.
- The Export log button in the top bar produces a JSON dump of `jobs.json` for support purposes.
- Filter chips can be combined (e.g. Completed only + With bundle on disk).
- Clicking a "Recent jobs" item in the sidebar of any screen routes here and scrolls the corresponding row into view with a brief highlight pulse.

#### 6.3.7 Settings

**Layout:** two-column. A sticky in-page section nav on the left (~220px), a column of section cards on the right. The nav anchors to section ids (`#sec-general`, `#sec-network`, `#sec-hf`, `#sec-privacy`, `#sec-compat`, `#sec-about`) and highlights the currently visible section as the user scrolls. Below 900px viewport, the layout collapses to a single column and the nav becomes a non-sticky pill row at the top.

Each section is a separate card (Surface-1, 12px radius, 1px subtle border) with a header (title + one-line description) and a body containing the fields. Sections, in order:

1. **General:** Theme (segmented control: Dark/Light, defaults Dark), Retention count (numeric input with stepper, 1-50, default 5). Help text below retention shows current disk usage under `/data/outputs/`.

2. **Network:** Mode selector (segmented control: Direct/Proxy/Mirror/Air-gapped) plus conditional fields:
   - Proxy URL appears when mode is Proxy (or as a fallback when `HTTP_PROXY` env var is unset)
   - Mirror URL appears (and is required) when mode is Mirror
   - Air-gapped directory path appears as a read-only display when mode is Air-gapped (set via env var or initial setup, not editable in the UI)

3. **Hugging Face:** Access token (password-masked input with a `Test connection` inline action button). Help text indicates the token is stored masked.

4. **Privacy & Telemetry:** Cross-referenced from §12.8. Includes:
   - Telemetry toggle (the master switch)
   - Live payload preview (read-only, monospace, syntax-highlighted JSON, updates live)
   - Anonymous install ID display with `Copy` and `Regenerate` actions
   - Status row showing the last successful heartbeat timestamp
   - Two privacy links: Oracle Privacy Statement (external) and ONNX Forge telemetry details (`PRIVACY.md`)

5. **Compatibility:** Read-only summary of `allowlist.json` and `denylist.json` showing entry counts, file paths, and enforcement state. v1 doesn't expose editing; users edit the files in their mounted volume directly, and ONNX Forge picks up changes within 60 seconds.

6. **About:** Card with the Oracle oval O at 56-80px, "ONNX Forge" wordmark in large weight, version and build number in monospace, the long-form copyright, license declaration, and a list of curated outbound links (AI Vector Search guide, ONNX Pipeline Models, Oracle AI Vector Search marketing page, source repository).

##### 6.3.7.1 Field-level Tooltips on the Settings page

**Every form field in Settings carries an inline help tooltip** on its label using the rich variant of `<ColumnHelp>`. Same trigger styling, motion, and accessibility behavior as Configure (§6.3.4.1) and the catalog (§6.3.2.1).

**Positioning:** the lower fields in the Privacy section (install ID, allowlist/denylist) use `tip-up` to render upward and avoid clipping by the section card footer or the next section's border.

**Required tooltip content per field:**

| Field | Tooltip substance | Docs link |
|---|---|---|
| **Theme** | What switching does (swaps design-token CSS variables, applies instantly, no page reload), and that preference is persisted in `settings.json`. | none |
| **Conversion retention** | What it controls (count of past bundles kept on disk), the eviction policy (oldest first; history record stays in `jobs.json`), default of 5, range of 1-50, and a note that bundles live under `/data/outputs/` and deletion is permanent. | none |
| **Network mode** | What each of Direct / Proxy / Mirror / Air-gapped does, with the air-gapped mode's automatic disabling of telemetry called out explicitly. | none |
| **Mirror URL** | What an HF-compatible mirror is, that the URL follows Hugging Face's `HF_ENDPOINT` convention, what API surface the mirror must implement (`/api/models`, `/api/models/{id}`, file downloads), and the conditional applicability (only when mode is Mirror). | none |
| **Hugging Face access token** | What an HF user access token is, when one is required (gated or private models only; public models work without one), how to create a fine-grained read-only token, that the token is stored masked, and a security note about shared installs. | `https://huggingface.co/docs/hub/en/security-tokens` (this URL is named `HF_DOCS_TOKENS` in `docs.ts`) |
| **Send anonymous usage heartbeats** | What's in the payload, what's explicitly NOT in the payload, the 24-hour cadence, and the unconditional disabling under Air-gapped mode. Links to Oracle Privacy Statement. | `https://www.oracle.com/legal/privacy/` |
| **Live payload preview** | That this is the exact JSON ONNX Forge will send next, that it updates live as settings change, and that it is the auditable surface, if a field surprises the user, it's a bug. | none |
| **Anonymous install ID** | That this is a per-installation UUID generated at first run (not a per-user identifier), that two installs on the same machine generate different IDs, and what Regenerate does (Oracle sees a brand-new install from now on; previous ID is unrecoverable). | none |
| **Allowlist & denylist** | What each file does, where they live (`/data/config/`), how often they're reloaded (every 60 seconds, no restart needed), that the denylist is always enforced and the allowlist is opt-in. | `DOCS_ONNX_PIPELINE_26` (for the supported-architectures context) |

**About section** does not carry tooltips; everything in it is self-explanatory and the curated outbound links are the documentation in themselves.

### 6.4 Component Inventory

Coding agents implementing this should produce these reusable components:

- `<AppShell>`, sidebar + main pane scaffolding, theme provider
- `<Sidebar>`, collapsible nav
- `<TopBar>`, breadcrumbs, theme toggle
- `<Footer>`, copyright, Privacy link, version, Source link
- `<BrandMark>`. Oracle oval O + ONNX Forge wordmark
- `<ModelCard>` and `<ModelTableRow>`, two presentations of the same data
- `<FilterBar>`, composable filter controls
- `<ColumnHelp>`, header label + `?` indicator with hover/focus tooltip, used in any table or form where a column or field benefits from inline explanation (catalog table is the primary consumer; see §6.3.2.1)
- `<CompatibilityBadge>`, three states with tooltips
- `<PreflightReport>`, expandable list of checks
- `<ConversionForm>`, react-hook-form + zod, drives the Configure Conversion screen (§6.3.4)
- `<SegmentedControl>`, replacement for radio groups; used for Pooling and Quantization. Accepts an optional "recommended" badge on one option.
- `<ToggleField>`, full-width row with title + description + toggle, used for L2 normalization and similar settings
- `<SourceStrip>`, compact context card showing the chosen HF model on the Configure screen
- `<SummaryPanel>`, right-side sticky panel on the Configure screen, composed of a Conversion Summary card, a Bundle Contents card, and a reassurance card
- `<BundleTree>`, monospace tree view of zip contents with per-file size; used inside SummaryPanel
- `<ProgressStepper>`, step list with live status
- `<LogTail>`, virtualized log lines
- `<JsonViewer>` (read-only, for advanced/debug)
- `<SettingsForm>`
- `<PrivacyPanel>`, `<TelemetryPreview>`. Settings → Privacy components (see §12.8)
- `<EmptyState>`, `<ErrorState>`, `<LoadingSkeleton>`

## 7. Redwood Design Token System

### 7.1 Approach

Implement Redwood as CSS custom properties on `:root` (dark mode default) and `[data-theme="light"]`. Tailwind reads them via `theme.extend.colors`. Component code references semantic tokens (e.g. `bg-surface-1`, `text-primary`), never raw color names.

### 7.2 Token Layers

**Layer 1. Palette (literal Redwood colors)**

The full Redwood palette is bundled as `tokens-palette.css`. Sample literal tokens (full set in code):

```css
:root {
  /* Neutrals */
  --rw-neutral-10:  #FBF9F8;
  --rw-neutral-20:  #F5F4F2;
  --rw-neutral-30:  #FBF9F8;
  --rw-neutral-40:  #E4E1DD;
  --rw-neutral-50:  #D4CFCA;
  --rw-neutral-60:  #BCB6B1;
  --rw-neutral-70:  #AEA8A2;
  --rw-neutral-80:  #9E9892;
  --rw-neutral-90:  #8B8580;
  --rw-neutral-100: #7A736E;
  --rw-neutral-110: #6F6964;
  --rw-neutral-120: #665F5B;
  --rw-neutral-130: #5C5651;
  --rw-neutral-140: #514C47;
  --rw-neutral-150: #47423E;
  --rw-neutral-160: #3A3632;
  --rw-neutral-170: #312D2A; /* Oracle Bark */
  --rw-neutral-180: #201E1C;
  --rw-neutral-190: #161513;

  /* Pine (success / positive signals) */
  --rw-pine-50: #B7D9C2;
  --rw-pine-80: #74A683;
  --rw-pine-100: #4C825C;
  --rw-pine-120: #3F6B4B;

  /* Sky (informational / links) */
  --rw-sky-60: #8FBFD0;
  --rw-sky-80: #5FA2BA;
  --rw-sky-100: #227E9E;
  --rw-sky-120: #00688C;

  /* Sienna (warnings) */
  --rw-sienna-60: #DEB068;
  --rw-sienna-100: #AA643B;
  --rw-sienna-110: #9B5734;

  /* Rose (errors / destructive) */
  --rw-rose-60: #D9ABB6;
  --rw-rose-100: #A36472;
  --rw-rose-110: #925865;
  --rw-rose-130: #7A4753;

  /* Brand accents */
  --rw-oracle-red:     #C74634;
  --rw-brand-yellow:   #F1B13F;
  --rw-brand-green:    #5F7D4F;
}
```

**Layer 2. Semantic tokens (dark mode default)**

```css
:root {
  /* Surfaces */
  --color-surface-0:  var(--rw-neutral-190); /* deepest background */
  --color-surface-1:  var(--rw-neutral-180); /* app shell */
  --color-surface-2:  var(--rw-neutral-170); /* cards */
  --color-surface-3:  var(--rw-neutral-160); /* elevated */

  /* Text */
  --color-text-primary:   var(--rw-neutral-10);
  --color-text-secondary: var(--rw-neutral-60);
  --color-text-muted:     var(--rw-neutral-90);
  --color-text-inverse:   var(--rw-neutral-190);

  /* Borders */
  --color-border-subtle: var(--rw-neutral-150);
  --color-border-strong: var(--rw-neutral-130);

  /* Brand / accent */
  --color-accent:         var(--rw-sky-80);
  --color-accent-hover:   var(--rw-sky-60);
  --color-accent-pressed: var(--rw-sky-100);

  /* Status */
  --color-success:  var(--rw-pine-80);
  --color-warning:  var(--rw-sienna-60);
  --color-danger:   var(--rw-rose-100);
  --color-info:     var(--rw-sky-80);

  /* Focus ring */
  --color-focus: var(--rw-sky-60);
}

[data-theme="light"] {
  --color-surface-0:  var(--rw-neutral-10);
  --color-surface-1:  var(--rw-neutral-20);
  --color-surface-2:  #FFFFFF;
  --color-surface-3:  var(--rw-neutral-30);

  --color-text-primary:   var(--rw-neutral-180);
  --color-text-secondary: var(--rw-neutral-120);
  --color-text-muted:     var(--rw-neutral-100);
  --color-text-inverse:   var(--rw-neutral-10);

  --color-border-subtle: var(--rw-neutral-40);
  --color-border-strong: var(--rw-neutral-60);

  --color-accent:         var(--rw-sky-100);
  --color-accent-hover:   var(--rw-sky-120);
  --color-accent-pressed: var(--rw-sky-80);

  --color-success:  var(--rw-pine-100);
  --color-warning:  var(--rw-sienna-100);
  --color-danger:   var(--rw-rose-110);
  --color-info:     var(--rw-sky-100);

  --color-focus: var(--rw-sky-80);
}
```

**Layer 3. Tailwind theme**

In `tailwind.config.ts`:

```ts
theme: {
  extend: {
    colors: {
      surface: {
        0: 'var(--color-surface-0)',
        1: 'var(--color-surface-1)',
        2: 'var(--color-surface-2)',
        3: 'var(--color-surface-3)',
      },
      text: {
        primary: 'var(--color-text-primary)',
        secondary: 'var(--color-text-secondary)',
        muted: 'var(--color-text-muted)',
        inverse: 'var(--color-text-inverse)',
      },
      border: {
        subtle: 'var(--color-border-subtle)',
        strong: 'var(--color-border-strong)',
      },
      accent: {
        DEFAULT: 'var(--color-accent)',
        hover: 'var(--color-accent-hover)',
        pressed: 'var(--color-accent-pressed)',
      },
      success: 'var(--color-success)',
      warning: 'var(--color-warning)',
      danger: 'var(--color-danger)',
      info: 'var(--color-info)',
    },
  },
}
```

### 7.3 Typography

- **Font family:** Oracle Sans where available, falling back to `Inter, system-ui, -apple-system, sans-serif`
- **Code/mono:** `JetBrains Mono, ui-monospace, monospace`
- **Type scale:** 12 / 14 / 16 / 18 / 20 / 24 / 30 / 36 px
- **Base size:** 14px on dense screens (settings, tables), 16px on conversational screens

### 7.4 Spacing, radius, elevation

- **Spacing scale:** Tailwind defaults (4px base)
- **Border radius:** 6px (small), 8px (default), 12px (large), 999px (pill)
- **Elevation:** shadows use neutral-190 at low alpha in dark mode, neutral-90 in light mode (3 levels: subtle, raised, overlay)

### 7.5 Visual Direction: Fresh and Modern

**The product must feel current, not corporate-stodgy.** Reference points: Linear, Vercel, Raycast, Open WebUI, modern ChatGPT, Arc browser. Anti-reference points: classic enterprise Java admin consoles, mid-2000s web portals, anything that screams "internal tool."

**Do:**
- Generous whitespace; let elements breathe rather than packing density everywhere
- Soft gradients and subtle glows on accent surfaces (e.g. a faint Sky-tinted gradient behind the Convert CTA, low alpha)
- Rounded corners (8px default, 12px on large surfaces and cards)
- Crisp typography with tight line-heights on display text (1.2) and comfortable on body (1.5)
- Smooth motion: 150-200ms ease-out for hover and focus transitions, 250-300ms for panel slides
- Tasteful microinteractions: progress steps that animate in, the compatibility badge that subtly pulses if the model is still being analyzed
- Monochrome line icons (lucide-react), never colored cartoon icons
- Compact, modern data tables with hover row highlight and zebra-free design
- Generous use of muted text (`text-secondary`, `text-muted`) for hierarchy rather than rules and borders everywhere

**Don't:**
- No heavy 1px borders dividing every section; rely on surface elevation and spacing instead
- No 3D shadows, gradients, or skeuomorphic textures
- No clipart-style icons or emoji-as-decoration
- No tight, dense form layouts with everything left-aligned in a single column. Use grid layouts and let forms breathe.
- No "Oracle blue" gradients, no swooping decorative arcs, no spinning gears
- No fixed header that takes up a third of the viewport
- No dense tabular layouts where row height is ≤24px

**Default density:** comfortable, not compact. Buttons are 36-40px tall, inputs 40px, list rows 56-72px. This makes the app feel modern at the cost of a few more pixels per row, which is the right trade for a developer tool used by humans, not for back-office data entry.

**Motion philosophy:** purposeful, not decorative. Every animation must answer a question (where did this come from, what happened, what's next). No animations that exist purely for delight.

### 7.6 Branding and Attribution

**Identity model: Option B, tool-branded with Oracle attribution.** ONNX Forge is the product name; Oracle is the publisher, present but not dominant.

**Logo and wordmark:**
- **Primary mark:** the **Oracle oval O** rendered alongside the "ONNX Forge" wordmark. The oval O is the canonical Oracle red (`#C74634`).
- **Sidebar header (top-left, always visible):** Oracle oval O at 28px, immediately followed by the "ONNX Forge" wordmark in `text-primary`, weight 600. Wordmark hides when the sidebar is collapsed; the O remains.
- **Top bar:** breadcrumb-only, no logo (avoids redundancy with the sidebar).
- **Browser tab title:** `ONNX Forge. Oracle` (e.g. `Browse models. ONNX Forge. Oracle`).
- **Favicon:** the Oracle oval O on a transparent background, 32x32 and 16x16 ICO + a 180x180 Apple touch icon and 512x512 maskable PNG.
- **About screen:** larger Oracle oval O at 56px above the wordmark, with version number, copyright, and links to Oracle AI Database docs and the project repo.

**Oracle Red usage rule:** Oracle Red (`#C74634`) is **reserved for the Oracle oval O and the About screen**. It does not appear as a UI accent, button color, or destructive-action color. Destructive uses the Rose-based `--color-danger` token. This protects Oracle Red as a brand mark rather than diluting it into UI chrome.

**Brand Yellow and Brand Green** from the Redwood palette are not used in v1 UI surfaces. They are bundled in `tokens-palette.css` for future use.

**Token additions:**
```css
:root {
  --color-brand-oracle:    var(--rw-oracle-red);  /* logo only */
  --color-brand-wordmark:  var(--color-text-primary);
}
```

**Logo asset delivery:**
- `frontend/src/assets/oracle-o.svg`, the Oracle oval O as a clean SVG, currentColor-driven where possible so it inherits the brand red from CSS
- `frontend/src/assets/onnx-forge-wordmark.svg`, the "ONNX Forge" wordmark in the chosen typeface as a static SVG (avoids font-loading flash)

The implementation team should obtain the official Oracle oval O SVG from Oracle's brand assets repository rather than recreating it. If unavailable at build time, use a placeholder oval that gets swapped before release.

### 7.7 Copyright and Legal Notices

Two copyright strings are used in the product, matching the convention on oracle.com itself: a short visual form for footers and a full legally-complete form for source headers, the About screen, and other formal placements.

**Short form (used in the app footer to match oracle.com's footer style):**

> © 2026 Oracle.

**Long form (used in source file headers, About screen, README, and bundle attribution):**

> Copyright © 2026, Oracle and/or its affiliates.

**Placements:**

1. **App footer (always visible, every page):** a thin, non-sticky footer at the bottom of the main pane in `text-muted` at 12px. Footer items are separated by a small middle-dot. Reads:
   > `© 2026 Oracle.    ·    Privacy    ·    ONNX Forge v1.0.0    ·    Source`

   - **"Privacy"** is an external link to `https://www.oracle.com/legal/privacy/` (Oracle's public privacy statement). Opens in a new tab. The same link is referenced from the in-app Settings → Privacy page (see §12.8) so users have one canonical privacy destination.
   - **"Source"** links to the project repository.
   - **Version** displays the current build version, sourced from `tool_version` in the same place the telemetry payload reads from.
   - Footer text is unselectable in flow but copyable if the user explicitly selects it (no `user-select: none`).

2. **About screen:** copyright displayed in the long form prominently below the version number, along with the project license (see below) and acknowledgments for major open-source dependencies (Hugging Face Hub, sentence-transformers, ONNX, FastAPI, React). Includes the same Privacy link.

3. **Source file headers:** every Python and TypeScript source file begins with:
   ```
   # Copyright © 2026, Oracle and/or its affiliates.
   # Licensed under the Universal Permissive License v 1.0 as shown at https://oss.oracle.com/licenses/upl.
   ```
   (or `//` for TypeScript). Implementation team can swap the license to whatever Oracle legal blesses for this project.

4. **README.md (project root):** long-form copyright and license at the top, before any other content.

5. **Generated output bundle's README.md:** the bundle README produced by a conversion job includes its own copyright footer (long form) noting both the tool's copyright and the source model's license (parsed from the HF model card and reproduced verbatim).

**License of the project itself:** to be confirmed by Oracle legal. Default assumption is **Universal Permissive License v1.0 (UPL)**, which is Oracle's standard for open-sourced internal tools. The implementer should not finalize the license header until confirmed.

**Third-party attributions:** the About screen includes a "Built with" section listing major dependencies with their respective licenses. A `NOTICES.md` file at the project root enumerates all transitive dependencies with their license texts, generated automatically at build time (`pip-licenses` and `license-checker` for the Python and JS sides respectively).

### 7.8 Accessibility Baseline

Modern look does not mean low contrast. The token system above is calibrated so:
- Body text on every surface meets WCAG AA contrast (≥4.5:1)
- Focus rings (`--color-focus`) are visible against every surface, never removed for aesthetic reasons
- Interactive elements have a minimum 44x44 tap target on touch
- All icons used as buttons have a `aria-label`
- The app is fully keyboard-navigable; the tab order matches visual order
- `prefers-reduced-motion` is respected: all transitions drop to instant when set

## 8. The Hugging Face Catalog Layer

### 8.1 Catalog Sources (in priority order)

1. **Featured models** (always shown, from bundled `featured_models.json`)
2. **Hugging Face live API** results (when network is available)
3. **Cached catalog** (`/data/cache/hf_catalog.json`, populated from prior live calls)
4. **Air-gapped models** (a directory of pre-downloaded HF snapshots, listed when network is unavailable or air-gapped mode is on)

### 8.2 Hugging Face API Usage

- **Endpoint:** `GET https://huggingface.co/api/models`
- **Default query for the browser:**
  ```
  pipeline_tag=feature-extraction
  &library=sentence-transformers
  &filter=onnx              (preferred but optional, see compatibility below)
  &sort=downloads
  &direction=-1
  &limit=100
  &full=true
  &config=true
  ```
- **Pagination:** parse `Link` response header for `rel="next"`; follow up to a configurable max page count (default 3, exposing top 300 results) to keep the UI snappy.
- **Authentication:** if a HF token is set in settings, include `Authorization: Bearer <token>` on all calls.
- **Proxy:** httpx client honors `HTTP_PROXY` / `HTTPS_PROXY` env vars, overridden by per-request proxy config from settings.

### 8.3 Cache Behavior

- **In-memory cache:** keyed by full query string, TTL 1 hour (configurable in settings, range 5min-24h).
- **Persistent cache:** every successful list response is also written to `/data/cache/hf_catalog.json` (append/merge by `id`), so subsequent cold starts have something to show.
- **Invalidation:** manual "Refresh catalog" button in the Model Browser; otherwise time-based.

### 8.4 Mirror URL Mode

If `settings.network.mode == "mirror"`, all Hugging Face URLs are rewritten to point at the configured mirror base URL. The mirror is assumed to expose a compatible API surface (Hugging Face's `HF_ENDPOINT` env var convention).

### 8.5 Air-Gapped Mode

If `settings.network.mode == "airgapped"`:
- No outbound network calls are attempted.
- The catalog is populated by scanning `/data/airgapped_models/` for directories that look like HF snapshots (presence of `config.json`, `tokenizer.json` or `tokenizer_config.json`, and at least one weight file).
- Each discovered model is presented in the browser with a `local` badge.

## 9. Compatibility Pre-Flight

### 9.1 Inputs to the Check

For a given HF model id, the pre-flight checker fetches `config.json` and the file list (`/api/models/{id}` and `/api/models/{id}/tree/main`), then evaluates the following:

| Check | Result mapping |
|------|----------------|
| Denylist match (by `id` or by regex) | **Block** |
| Allowlist match (when allowlist enforcement is enabled) | **Pass** (overrides other warnings only when configured) |
| Architecture recognized (`bert`, `distilbert`, `roberta`, `mpnet`, `xlm-roberta`, `e5`, `bge`, `gte`, `nomic-bert`, etc.) | **Pass** / **Warn** if unknown |
| Pooling info present (model card mentions mean/cls/max OR `1_Pooling/config.json` sibling file) | **Pass** / **Warn** if missing (user must select pooling manually) |
| Tokenizer present (`tokenizer.json` or `tokenizer_config.json` + `vocab.txt`) | **Pass** / **Block** if missing |
| Total file size of weight files < 950 MB (safety margin under the 1 GB `LOAD_ONNX_MODEL` cap) | **Pass** / **Warn** at 800-950 MB / **Block** above 950 MB without quantization. If user enables int8 or fp16, threshold relaxes. |
| Custom code required (`trust_remote_code: true` in model card) | **Warn** (security advisory shown; user must explicitly confirm) |
| License is permissive (allowlisted licenses: `apache-2.0`, `mit`, `bsd-*`, `cc-by-*`, `openrail`, etc.) | **Pass** / **Warn** if unrecognized / **Block** if explicitly denylisted |

### 9.2 Configurable Lists

- `/data/config/allowlist.json`, a list of `{ "id": "BAAI/bge-large-en-v1.5", "reason": "validated", "added": "2026-01-15" }` entries. Empty by default; allowlist enforcement is off by default.
- `/data/config/denylist.json`, a list of `{ "id_pattern": "...", "reason": "...", "added": "..." }` entries. Used to block known-broken or licensing-problematic models.

Both files are watched (poll every 60s) so edits take effect without restart.

### 9.3 Report Shape

```ts
type PreflightReport = {
  overall: 'pass' | 'warn' | 'block';
  checks: Array<{
    name: string;
    status: 'pass' | 'warn' | 'block';
    message: string;
    details?: string;
  }>;
  estimated_output_size_mb: number;
  recommended_quantization?: 'none' | 'int8' | 'fp16';
};
```

The UI displays `overall` as a badge on the model card and renders the full `checks` list in the detail drawer.

## 10. Conversion Pipeline

### 10.1 Steps

For a given HF model id and conversion options, the conversion service executes:

1. **Download** the model via `huggingface_hub.snapshot_download(repo_id=..., local_dir=...)`. Honors proxy/mirror/token.
2. **Load** model and tokenizer via `sentence_transformers.SentenceTransformer` or `transformers.AutoModel` + `AutoTokenizer` depending on the model type.
3. **Augment** for Oracle: wrap with tokenizer-in-model pattern using OML4Py's `ONNXPipelineModels` / `EmbeddingModel`. Set pooling and normalization per user input. This is the step that produces the Oracle-loadable graph (tokenizer baked in as ONNX ops).
4. **Export** the augmented model to ONNX at the requested opset.
5. **Quantize** if requested, using `onnxruntime.quantization` (dynamic int8) or Optimum (fp16). Quantization is optional and gated on conversion options.
6. **Validate** the resulting ONNX file:
   - Loads with `onnx.checker.check_model`
   - Runs a smoke inference with `onnxruntime.InferenceSession` on a sample string ("Hello world")
   - Confirms output shape matches expected (`[1, <dimensions>]`)
   - Confirms file size is under 1 GB
7. **Generate artifacts:**
   - `<target_name>.onnx`
   - `README.md`
   - `load_model.sql`
   - `manifest.json` (machine-readable record of source model, parameters, hashes)
8. **Package** into `<target_name>_<timestamp>.zip` under `/data/outputs/`.
9. **Record** the job in `jobs.json` with status, timestamps, and bundle path.

### 10.2 Cancellation

Each conversion runs in a separate thread with a `threading.Event` cancel flag. Long-running steps (download, export, quantize) check the flag periodically. On cancel, partial files are cleaned up and the job is marked `cancelled`.

### 10.3 Concurrency

v1 enforces a single concurrent conversion. A second `POST /api/conversions` while one is running returns `409 Conflict`.

### 10.4 Output Retention

After a successful conversion, evict oldest bundles from `/data/outputs/` until the count is ≤ `settings.retention.count`. Bundle metadata stays in `jobs.json` with a `bundle_deleted: true` flag so History can still show what happened.

## 11. The Output Bundle

### 11.1 Zip Contents

```
<target_name>_<timestamp>.zip
├── <target_name>.onnx
├── README.md
├── load_model.sql
└── manifest.json
```

### 11.2 README.md (templated)

The README is generated from a Jinja2 template and includes:
- Title and one-paragraph description of the model and what's inside the bundle
- The source HF model id and revision hash
- Conversion parameters (pooling, normalization, quantization, opset, max sequence length)
- Embedding dimensions and recommended distance metric
- **Quickstart for Oracle Database 23ai/26ai on-prem**
- **Quickstart for Autonomous Database (ADB)**
- Troubleshooting: common errors (`ORA-22288`, `ORA-65535`, missing privileges) with one-line fixes
- Link to Oracle docs for `DBMS_VECTOR.LOAD_ONNX_MODEL`

### 11.3 load_model.sql (templated)

```sql
-- ============================================================
-- ONNX Forge generated SQL
-- Model: {{ target_name }}
-- Source: {{ hf_model_id }} @ {{ hf_revision }}
-- Dimensions: {{ dimensions }}
-- Generated: {{ generated_at }}
-- ============================================================

-- 1. Optional: drop existing model with the same name
BEGIN
  DBMS_VECTOR.DROP_ONNX_MODEL(model_name => '{{ target_name }}', force => TRUE);
EXCEPTION WHEN OTHERS THEN NULL;
END;
/

-- 2. Load the ONNX model. Two variants are provided; uncomment the one that applies.

-- 2a. ON-PREM 23ai/26ai: load from a directory object
--    Prereq (run as SYS or a privileged DBA, once):
--    CREATE OR REPLACE DIRECTORY ONNX_DIR AS '/path/on/db/server/to/models';
--    GRANT READ ON DIRECTORY ONNX_DIR TO {{ schema_placeholder }};
--
-- BEGIN
--   DBMS_VECTOR.LOAD_ONNX_MODEL(
--     directory => 'ONNX_DIR',
--     file_name => '{{ target_name }}.onnx',
--     model_name => '{{ target_name }}',
--     metadata => JSON('{"function":"embedding","embeddingOutput":"embedding","input":{"input":["DATA"]}}')
--   );
-- END;
-- /

-- 2b. AUTONOMOUS DATABASE: load from object storage credential
--    Prereq: upload the ONNX file to OCI Object Storage and create a credential.
--
-- BEGIN
--   DBMS_CLOUD.GET_OBJECT(
--     credential_name => '{{ credential_placeholder }}',
--     object_uri => '{{ object_uri_placeholder }}',
--     directory_name => 'DATA_PUMP_DIR'
--   );
--   DBMS_VECTOR.LOAD_ONNX_MODEL(
--     directory => 'DATA_PUMP_DIR',
--     file_name => '{{ target_name }}.onnx',
--     model_name => '{{ target_name }}',
--     metadata => JSON('{"function":"embedding","embeddingOutput":"embedding","input":{"input":["DATA"]}}')
--   );
-- END;
-- /

-- 3. Grant usage to application schemas (uncomment and edit)
-- GRANT MINING MODEL SELECT ON {{ target_name }} TO {{ schema_placeholder }};

-- 4. Smoke test: generate an embedding
SELECT VECTOR_EMBEDDING({{ target_name }} USING 'Hello, Oracle AI Database' AS DATA) AS embedding
FROM dual;
```

### 11.4 manifest.json

```json
{
  "tool": "onnx-forge",
  "tool_version": "1.0.0",
  "generated_at": "2026-05-12T18:00:00Z",
  "source": {
    "hf_model_id": "BAAI/bge-large-en-v1.5",
    "hf_revision": "<commit_sha>"
  },
  "target_name": "BAAI_BGE_LARGE_EN_V1_5",
  "parameters": {
    "max_sequence_length": 512,
    "pooling": "mean",
    "normalize": true,
    "quantization": "none",
    "onnx_opset": 14
  },
  "output": {
    "dimensions": 1024,
    "size_bytes": 412345678,
    "sha256": "<hash>"
  }
}
```

## 12. Telemetry: Anonymous Usage Heartbeats

ONNX Forge sends a minimal, anonymous heartbeat to Oracle so the team can answer one question: **is anyone using this tool?** Without that signal, continued investment is hard to justify. With it, we get just enough to count installs and active usage, and nothing more.

This section is the authoritative description of what is sent, when, why, and how to turn it off. It exists so a user, a privacy reviewer, or a security-conscious customer can audit telemetry behavior in five minutes.

### 12.1 Principles (binding)

Every aspect of telemetry must conform to these rules. If any is violated, the implementation is wrong.

1. **Transparent.** The exact payload is visible in the first-run setup wizard and in Settings → Privacy. Users see what will be sent before it is sent.
2. **Trivially opt-out.** A single toggle in Settings disables it. The toggle is labeled clearly. No buried flags, no nested menus.
3. **Anonymous and minimal.** No usernames, hostnames, IP-as-payload, model names, file contents, tokens, proxy URLs, mirror URLs, or any commercially or personally identifying information.
4. **Inspectable in real time.** Settings → Privacy shows the most recent heartbeat payload that was sent (or would be sent). The user can copy it.
5. **Air-gapped means air-gapped.** When `settings.network.mode == "airgapped"`, telemetry is unconditionally disabled, no exceptions.
6. **Failure is silent.** A failed heartbeat never blocks, retries within the session, or surfaces an error to the user. The tool works identically whether or not the heartbeat lands.

### 12.2 Payload Schema

The complete payload, exactly as sent:

```json
{
  "tool": "onnx-forge",
  "tool_version": "1.0.0",
  "event": "heartbeat",
  "install_id": "8f3a2b1e-9c4d-4f6a-b1e2-3c4d5e6f7a8b",
  "first_seen_iso_week": "2026-W19",
  "os_family": "linux",
  "container_runtime": "docker"
}
```

**Field definitions:**

| Field | Type | Purpose | Notes |
|---|---|---|---|
| `tool` | string | Distinguishes this tool from others Oracle may publish | Constant: `"onnx-forge"` |
| `tool_version` | string | Build version | Helps the team understand upgrade adoption |
| `event` | string | Event type for forward compatibility | v1 only sends `"heartbeat"` |
| `install_id` | string (UUID v4) | Anonymous installation identifier | Generated once at first run, stored in `settings.json`, regenerable by the user from Settings |
| `first_seen_iso_week` | string | ISO 8601 week of first install | Coarse enough to prevent precise timing, fine enough to compute cohort retention |
| `os_family` | string | Coarse OS identifier | One of: `"linux"`, `"macos"`, `"windows"`, `"unknown"`. Detected via `platform.system()` |
| `container_runtime` | string | Runtime detection | One of: `"docker"`, `"podman"`, `"kubernetes"`, `"unknown"`. Detected by checking known env vars and `/.dockerenv` |

**Fields that are explicitly NOT sent (and never will be in v1):**

- IP address (the receiving endpoint will see one in its web-server logs, but it is not in the payload and is not logged with the payload at the application layer)
- Hostname or container name
- HF model IDs browsed, downloaded, or converted
- Conversion parameters
- Hugging Face token, proxy URL, mirror URL, or any other configuration value
- File paths or file contents
- Precise timestamps (only the ISO week of first install is sent; the receive timestamp is recorded server-side at coarse granularity)
- Geographic region (server-side geo lookups on the IP are also prohibited by the receiving service contract)

### 12.3 Cadence

- **First heartbeat:** sent on the first successful app start after telemetry is enabled.
- **Subsequent heartbeats:** sent on app start *if and only if* >24 hours have elapsed since the last successful heartbeat (tracked in `settings.json` as `telemetry.last_sent_at`).
- **Retries:** none within the same session. If the heartbeat fails (network error, non-2xx response, timeout), the failure is logged at DEBUG level and silently swallowed. The next attempt is at the next app start that satisfies the 24h rule.
- **Maximum frequency:** at most one heartbeat per 24h per install, regardless of how often the app restarts.

### 12.4 Endpoint

```
POST {telemetry_endpoint}/onnx-forge/v1/heartbeat
Content-Type: application/json
User-Agent: onnx-forge/1.0.0
```

Expected response: `204 No Content`. Any other response is treated as failure and silently swallowed.

> **⚠ PLACEHOLDER:** The endpoint URL is **not yet finalized**. The spec uses `https://telemetry.oracle.com/onnx-forge/v1/heartbeat` as a working placeholder. The implementation must read the endpoint from a build-time constant in `backend/app/config.py` (`TELEMETRY_ENDPOINT`) so it can be swapped without code changes. **Standing up the receiving endpoint is a prerequisite for v1 launch** and is the responsibility of Oracle infrastructure, not the application team. If no endpoint is configured at build time, telemetry is hard-disabled (the toggle in Settings is greyed out with a tooltip explaining why).

### 12.5 Proxy and Mirror Behavior

- **Proxy mode:** the heartbeat respects `HTTP_PROXY` / `HTTPS_PROXY` env vars and the in-app proxy configuration. This is the same httpx client used elsewhere.
- **Mirror mode:** does NOT affect telemetry. The mirror only redirects Hugging Face traffic. Telemetry continues to use the canonical endpoint.
- **Air-gapped mode:** telemetry is disabled, period. No call is even attempted. The toggle in Settings still exists but is greyed out, with a tooltip: *"Telemetry is disabled in air-gapped mode."*

### 12.6 Default State

**Telemetry is ON by default in v1.** The default state must be reinforced by an unmissable disclosure in the first-run setup wizard. Specifically:

- The first-run wizard's privacy step is **not skippable** (the user must see it; the Continue button advances them past it, but the page is rendered for at least one interaction cycle).
- The toggle on this step is **pre-checked**, with the exact payload visible on the same screen and a clear "what we send / what we do NOT send" two-column layout.
- The page contains a single, large, plainly-worded opt-out: *"Don't send anything. I'll still get the full tool, no features locked."* Clicking this toggles the checkbox off.
- A reaffirmation in Settings → Privacy makes it equally easy to turn off later. There is no friction, no "are you sure," no retention attempt.

The decision to default ON is intentional: with the level of transparency required by this spec, default-ON is justifiable, and default-OFF would reduce the signal to a level that doesn't answer the question we're asking. **If Oracle privacy or legal review requires default-OFF**, the implementation should accommodate that with a single config change in `backend/app/config.py` (`TELEMETRY_DEFAULT_ENABLED = False`).

### 12.7 First-Run Privacy Step (UX Copy)

The first-run wizard gains a step inserted between "Network mode" and the existing final step. Exact copy:

> ### Help us know ONNX Forge is being used
>
> We'd like to know if anyone is using ONNX Forge so we can justify continuing to invest in it. With your permission, ONNX Forge sends a small, anonymous heartbeat to Oracle once per day. No model names, no file contents, no personal information.
>
> **What we send:**
> ```json
> {
>   "tool": "onnx-forge",
>   "tool_version": "1.0.0",
>   "event": "heartbeat",
>   "install_id": "8f3a2b1e-...",
>   "first_seen_iso_week": "2026-W19",
>   "os_family": "linux",
>   "container_runtime": "docker"
> }
> ```
>
> **What we do NOT send:** your IP (beyond standard web-server logs), your hostname, the models you browse or convert, your Hugging Face token, your proxy or mirror configuration, any file contents, or any other identifying information.
>
> **☑ Send anonymous usage heartbeats (recommended)**
>
> You can change this anytime in Settings → Privacy. You can also regenerate your anonymous install ID whenever you want.
>
> [Don't send anything]   [Continue]

The "Don't send anything" button is a secondary-styled action that flips the toggle off and advances. The "Continue" button is the primary action and respects whatever state the toggle is in.

### 12.8 Settings → Privacy Page

A dedicated section in Settings (own page or own section), containing:

- **Telemetry toggle** with the label *"Send anonymous usage heartbeats"* and a one-line description
- **Live preview of the payload** that would be sent right now (read-only, monospace block)
- **Last heartbeat status:** timestamp of last successful send, or "Never sent" / "Last attempt failed at..." with the error code
- **Regenerate install ID** button, with a confirmation modal explaining what this does ("Oracle will see your installation as a brand-new one from now on")
- **Endpoint** field, read-only, showing the destination URL
- **Cadence** statement: *"Heartbeats are sent at most once every 24 hours, on app start."*
- **Air-gapped notice** (only visible when in air-gapped mode): *"Telemetry is disabled in air-gapped mode."*
- **Two privacy links:**
  - **"Oracle Privacy Statement"** → external link to `https://www.oracle.com/legal/privacy/` (the canonical Oracle privacy policy, same target as the footer Privacy link). Opens in a new tab.
  - **"ONNX Forge telemetry details"** → link to the project's `PRIVACY.md` (in-product, also served via `/api/privacy`). This page describes specifically what ONNX Forge sends and how, complementing the broader Oracle statement.

### 12.9 Settings Schema Additions

```ts
type Settings = {
  // ... existing fields ...
  telemetry: {
    enabled: boolean;              // default true (or false if TELEMETRY_DEFAULT_ENABLED=false)
    install_id: string;            // UUID v4, generated at first run
    first_seen_iso_week: string;   // captured at install_id generation
    last_sent_at?: string;         // ISO timestamp of last successful POST
    last_attempt_at?: string;      // ISO timestamp of last attempt (success or failure)
    last_error?: string;           // brief error code if last attempt failed
  };
};
```

### 12.10 Implementation Notes

- **Module:** `backend/app/services/telemetry.py`. Exposes `async def maybe_send_heartbeat() -> None`. Called once at app startup after settings are loaded. Returns immediately if disabled, air-gapped, within the 24h window, or if the endpoint is not configured.
- **Timeout:** 5 seconds total (connect + read). Never block startup; the call runs as a fire-and-forget asyncio task that the main app does not await.
- **No third-party telemetry SDK.** Plain httpx call. Adding Segment, Mixpanel, PostHog, etc., is explicitly prohibited because they introduce data flows that violate the principles in §12.1.
- **Logging:** every heartbeat attempt (success or failure) is logged at INFO level with the exact payload that was sent. This means a curious operator can verify what's going out by checking the container logs.

### 12.11 Privacy Notice (project repo)

A `PRIVACY.md` file at the project root contains the full plain-language statement covering everything in this section, plus contact information for privacy questions. This file is linked from the app footer, the Settings page, and the README.

### 12.12 Telemetry-related Acceptance Criteria

- [ ] First-run wizard shows the privacy step with payload preview before completing setup
- [ ] Default state is ON (or configurable via `TELEMETRY_DEFAULT_ENABLED`)
- [ ] Toggling off in Settings prevents any further heartbeat for the lifetime of the install
- [ ] Air-gapped mode unconditionally suppresses heartbeats; the toggle is visibly disabled
- [ ] Verified with a network sniffer (or a logging proxy) that no payload fields beyond those in §12.2 are sent
- [ ] Heartbeat respects HTTP_PROXY / HTTPS_PROXY env vars
- [ ] Regenerating the install ID changes the value in `settings.json` and the next heartbeat carries the new value
- [ ] Endpoint failure is silent; the app behaves identically whether the endpoint is reachable or not
- [ ] At most one heartbeat per 24h per install (verified by inspecting `last_sent_at` after multiple restarts)
- [ ] Settings → Privacy shows the most recent payload accurately

## 13. REST API

All endpoints are under `/api`. JSON request/response unless noted. Errors follow:

```json
{ "error": { "code": "STRING_CODE", "message": "human-readable", "details": {} } }
```

### 13.1 Endpoints

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/api/health` | liveness; returns `{status:"ok", version:"..."}` |
| `GET` | `/api/setup/status` | returns `{ first_run: bool }` |
| `POST` | `/api/setup/complete` | accepts initial settings, writes `settings.json` |
| `GET` | `/api/settings` | returns current settings (telemetry section returned with `install_id` exposed and `huggingface.token` masked) |
| `PATCH` | `/api/settings` | partial update of settings |
| `GET` | `/api/models` | lists models with query params: `q`, `dim`, `max_tokens`, `language`, `domain`, `size`, `compatible_only`, `cursor` |
| `GET` | `/api/models/featured` | returns the bundled featured list |
| `GET` | `/api/models/{id_b64}` | full detail + preflight report. `id_b64` is base64url of the HF id (slashes confuse path routing) |
| `POST` | `/api/conversions` | start a conversion. Body: `ConversionRequest`. Returns `{job_id}`. Returns 409 if one is already running. |
| `GET` | `/api/conversions` | list past jobs (paginated) |
| `GET` | `/api/conversions/{job_id}` | job detail |
| `DELETE` | `/api/conversions/{job_id}` | delete bundle and (optionally) record |
| `POST` | `/api/conversions/{job_id}/cancel` | request cancellation |
| `GET` | `/api/conversions/{job_id}/download` | stream the zip bundle |
| `GET` | `/api/events/conversions/{job_id}` | **SSE stream** of progress events |
| `GET` | `/api/compatibility/allowlist` | read-only view |
| `GET` | `/api/compatibility/denylist` | read-only view |
| `POST` | `/api/catalog/refresh` | clear cache, refetch from HF |
| `GET` | `/api/telemetry/preview` | returns the exact payload that would be sent if a heartbeat fired right now |
| `POST` | `/api/telemetry/regenerate-id` | generates a new `install_id` and persists it |
| `GET` | `/api/privacy` | returns the contents of `PRIVACY.md` as Markdown |

### 13.2 Key Schemas

```ts
type Settings = {
  retention: { count: number };  // 1..50
  theme: 'dark' | 'light';
  network: {
    mode: 'direct' | 'proxy' | 'mirror' | 'airgapped';
    proxy_url?: string;
    mirror_url?: string;
  };
  huggingface: {
    token?: string;  // masked in responses
  };
  catalog: {
    cache_ttl_seconds: number; // default 3600
    max_pages: number;         // default 3
  };
  telemetry: {
    enabled: boolean;              // default true (or false if TELEMETRY_DEFAULT_ENABLED=false)
    install_id: string;            // UUID v4
    first_seen_iso_week: string;
    last_sent_at?: string;
    last_attempt_at?: string;
    last_error?: string;
  };
};

type ModelSummary = {
  id: string;
  author: string;
  dimensions?: number;
  max_tokens?: number;
  languages: string[];
  domains: string[];
  license?: string;
  size_bytes?: number;
  downloads: number;
  likes: number;
  last_modified: string;
  featured: boolean;
  compatibility: 'pass' | 'warn' | 'block' | 'unknown';
  has_onnx: boolean;
};

type ConversionRequest = {
  hf_model_id: string;
  target_name: string;
  max_sequence_length: number;
  pooling: 'mean' | 'cls' | 'max';
  normalize: boolean;
  quantization: 'none' | 'int8' | 'fp16';
  onnx_opset: number;
};

type ConversionEvent =
  | { type: 'step_start'; step: string; index: number }
  | { type: 'step_progress'; step: string; pct: number; note?: string }
  | { type: 'step_end'; step: string; status: 'success' | 'error' }
  | { type: 'log'; line: string }
  | { type: 'completed'; bundle_path: string; manifest: object }
  | { type: 'error'; code: string; message: string }
  | { type: 'cancelled' };
```

## 14. Storage Layer

### 14.1 Files on Disk

```
/data
├── settings/
│   └── settings.json
├── config/
│   ├── featured_models.json     (read-only, baked into image; can be overridden)
│   ├── allowlist.json
│   └── denylist.json
├── cache/
│   └── hf_catalog.json
├── jobs/
│   └── jobs.json                (append-only log of all conversion records)
├── outputs/
│   └── <target_name>_<ts>.zip
└── airgapped_models/            (user-mounted, optional)
    └── <model_dir>/
```

### 14.2 Persistence Module (`storage.py`)

A single Python module with the following surface:

```python
class JsonStore:
    def __init__(self, path: Path, default: Any): ...
    def read(self) -> Any: ...                       # atomic read under shared lock
    def write(self, data: Any) -> None: ...          # atomic write under exclusive lock
    def update(self, mutator: Callable[[Any], Any]) -> Any: ...  # read-modify-write under exclusive lock
```

Backed by `filelock.FileLock`. All writes go to a sibling tempfile and atomic-rename to avoid torn writes.

There is one `JsonStore` instance per file. They are instantiated at app startup and held on a small `Storage` facade object.

### 14.3 `featured_models.json` (bundled, ~5 entries)

Editable example structure:

```json
{
  "version": 1,
  "updated_at": "2026-05-01",
  "models": [
    {
      "hf_id": "sentence-transformers/all-MiniLM-L12-v2",
      "display_name": "all-MiniLM-L12-v2",
      "summary": "Compact general-purpose English embedding model. Good default.",
      "dimensions": 384,
      "max_tokens": 256,
      "languages": ["en"],
      "domains": ["general"],
      "size_bytes": 134000000,
      "recommended_quantization": "none",
      "rationale": "Small footprint, broad applicability, Oracle-validated."
    },
    { "hf_id": "BAAI/bge-base-en-v1.5", "...": "..." },
    { "hf_id": "BAAI/bge-large-en-v1.5", "...": "..." },
    { "hf_id": "intfloat/multilingual-e5-base", "...": "..." },
    { "hf_id": "intfloat/e5-large-v2", "...": "..." }
  ]
}
```

## 15. Container Packaging

### 15.1 Dockerfile (multi-stage)

```dockerfile
# Stage 1: build the React frontend
FROM node:20-slim AS frontend
WORKDIR /app
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# Stage 2: Python runtime
FROM python:3.11-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgomp1 ca-certificates && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home --uid 1000 appuser
WORKDIR /app
COPY backend/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/ ./
COPY --from=frontend /app/dist ./static
RUN mkdir -p /data && chown -R appuser:appuser /data /app
USER appuser
EXPOSE 7860
ENV ONNX_FORGE_DATA_DIR=/data
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "7860"]
```

### 15.2 docker run example

```bash
docker run -d \
  --name onnx-forge \
  -p 7860:7860 \
  -v onnx-forge-data:/data \
  -e ONNX_FORGE_DATA_DIR=/data \
  oracle/onnx-forge:1.0
```

With proxy:

```bash
docker run -d \
  --name onnx-forge \
  -p 7860:7860 \
  -v onnx-forge-data:/data \
  -e HTTP_PROXY=http://proxy.example.com:3128 \
  -e HTTPS_PROXY=http://proxy.example.com:3128 \
  -e NO_PROXY=localhost,127.0.0.1 \
  oracle/onnx-forge:1.0
```

Air-gapped:

```bash
docker run -d \
  --name onnx-forge \
  -p 7860:7860 \
  -v onnx-forge-data:/data \
  -v /opt/local-hf-models:/data/airgapped_models:ro \
  -e ONNX_FORGE_NETWORK_MODE=airgapped \
  oracle/onnx-forge:1.0
```

### 15.3 docker-compose.yml example

```yaml
services:
  onnx-forge:
    image: oracle/onnx-forge:1.0
    container_name: onnx-forge
    ports:
      - "7860:7860"
    volumes:
      - onnx-forge-data:/data
      # Optional: mount local HF snapshots for air-gapped mode
      # - /opt/local-hf-models:/data/airgapped_models:ro
    environment:
      ONNX_FORGE_DATA_DIR: /data
      # Optional proxy
      # HTTP_PROXY: http://proxy.example.com:3128
      # HTTPS_PROXY: http://proxy.example.com:3128
      # Optional network mode
      # ONNX_FORGE_NETWORK_MODE: direct  # direct | proxy | mirror | airgapped
    restart: unless-stopped

volumes:
  onnx-forge-data:
```

Equivalent Podman invocations are identical, substituting `podman` for `docker` and `podman-compose` for `docker compose`.

### 15.4 Environment Variables

| Variable | Purpose | Default |
|---|---|---|
| `ONNX_FORGE_DATA_DIR` | Root of persistent storage | `/data` |
| `ONNX_FORGE_HOST` | Bind host | `0.0.0.0` |
| `ONNX_FORGE_PORT` | Bind port | `7860` |
| `ONNX_FORGE_NETWORK_MODE` | Override network mode at boot | unset (UI default) |
| `ONNX_FORGE_MIRROR_URL` | Override HF mirror URL | unset |
| `ONNX_FORGE_LOG_LEVEL` | INFO / DEBUG / WARNING | `INFO` |
| `ONNX_FORGE_GPU` | Reserved for future GPU support | `false` |
| `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` | Standard proxy env vars | unset |
| `HF_TOKEN` | Hugging Face access token override | unset |

Env vars override settings.json values at startup but do not persist back to the file.

## 16. Project Structure

```
onnx-forge/
├── README.md
├── PRIVACY.md
├── NOTICES.md
├── LICENSE
├── docker-compose.yml
├── Dockerfile
├── .dockerignore
├── frontend/
│   ├── index.html
│   ├── package.json
│   ├── tsconfig.json
│   ├── vite.config.ts
│   ├── tailwind.config.ts
│   ├── postcss.config.js
│   └── src/
│       ├── main.tsx
│       ├── App.tsx
│       ├── assets/
│       │   ├── oracle-o.svg
│       │   ├── onnx-forge-wordmark.svg
│       │   └── favicon/             # ico, png, apple-touch-icon
│       ├── styles/
│       │   ├── tokens-palette.css
│       │   ├── tokens-semantic.css
│       │   └── globals.css
│       ├── components/
│       │   ├── AppShell.tsx
│       │   ├── Sidebar.tsx
│       │   ├── TopBar.tsx
│       │   ├── Footer.tsx
│       │   ├── BrandMark.tsx
│       │   ├── ModelCard.tsx
│       │   ├── ModelTableRow.tsx
│       │   ├── FilterBar.tsx
│       │   ├── CompatibilityBadge.tsx
│       │   ├── PreflightReport.tsx
│       │   ├── ConversionForm.tsx
│       │   ├── ProgressStepper.tsx
│       │   ├── LogTail.tsx
│       │   ├── SettingsForm.tsx
│       │   ├── PrivacyPanel.tsx
│       │   ├── TelemetryPreview.tsx
│       │   ├── EmptyState.tsx
│       │   ├── ErrorState.tsx
│       │   └── LoadingSkeleton.tsx
│       ├── routes/
│       │   ├── ModelBrowser.tsx
│       │   ├── ModelDetail.tsx
│       │   ├── ConvertModel.tsx
│       │   ├── ConversionProgress.tsx
│       │   ├── History.tsx
│       │   ├── Settings.tsx
│       │   ├── About.tsx
│       │   └── FirstRunSetup.tsx
│       ├── hooks/
│       │   ├── useSettings.ts
│       │   ├── useModels.ts
│       │   ├── useConversion.ts
│       │   ├── useTelemetryPreview.ts
│       │   └── useEventStream.ts
│       ├── lib/
│       │   ├── api.ts
│       │   ├── theme.ts
│       │   └── format.ts
│       └── store/
│           └── uiStore.ts
└── backend/
    ├── requirements.txt
    ├── pyproject.toml
    └── app/
        ├── main.py                  # FastAPI app, mounts static, routes /api
        ├── config.py                # env var loading, paths, TELEMETRY_ENDPOINT, TELEMETRY_DEFAULT_ENABLED
        ├── storage/
        │   ├── __init__.py
        │   ├── json_store.py        # JsonStore class with file locking
        │   └── facade.py            # Storage facade with named stores
        ├── routers/
        │   ├── setup.py
        │   ├── settings.py
        │   ├── models.py
        │   ├── conversions.py
        │   ├── compatibility.py
        │   ├── catalog.py
        │   ├── telemetry.py
        │   └── privacy.py
        ├── services/
        │   ├── hf_catalog.py        # listing, caching, mirror/airgapped routing
        │   ├── preflight.py         # compatibility checks
        │   ├── conversion.py        # orchestrator, threading, SSE event bus
        │   ├── augmentation.py      # OML4Py wrapping (mean pooling, norm, tokenizer-in-graph)
        │   ├── quantization.py
        │   ├── packaging.py         # zip, README, SQL template rendering
        │   ├── retention.py
        │   └── telemetry.py         # heartbeat send, payload preview, install_id mgmt
        ├── models/                  # Pydantic models
        │   ├── settings.py
        │   ├── catalog.py
        │   ├── conversion.py
        │   ├── preflight.py
        │   └── telemetry.py
        ├── templates/
        │   ├── README.md.j2
        │   └── load_model.sql.j2
        ├── data/                    # bundled defaults, copied to /data on first run if missing
        │   ├── featured_models.json
        │   ├── allowlist.json
        │   └── denylist.json
        └── tests/
            ├── test_preflight.py
            ├── test_conversion_smoke.py
            ├── test_storage.py
            ├── test_telemetry.py
            └── test_api_contracts.py
```

## 17. Acceptance Criteria

The v1 build is complete when all of the following are true.

### 17.1 Container

- [ ] `docker build -t oracle/onnx-forge:1.0 .` succeeds with no warnings beyond informational.
- [ ] `docker run -p 7860:7860 -v onnx-forge-data:/data oracle/onnx-forge:1.0` brings up the app, and `http://localhost:7860` responds with the SPA.
- [ ] Container runs as non-root user (UID 1000).
- [ ] Image size is documented in the README, recorded at build time.
- [ ] The same image runs under Podman (`podman run`) with identical commands.

### 17.2 First-Run

- [ ] First load with empty `/data` shows the setup wizard.
- [ ] After setup completes, `/data/settings/settings.json` exists with the provided values.
- [ ] Subsequent loads route directly to the Model Browser.

### 17.3 Model Browser

- [ ] Featured models load from bundled `featured_models.json` and render before any network call returns.
- [ ] Live HF API results merge in once available.
- [ ] All six filters (name, dimensions, max tokens, language, domain, size) work and can be combined.
- [ ] Compatible-only toggle filters by preflight result.
- [ ] Empty state, loading state, and error state are all distinguishable visually.
- [ ] Catalog refresh clears the cache and refetches.
- [ ] All seven catalog column headers (Model, Dimensions, Tokens, Size, License, Downloads, Status) display a `?` indicator and reveal a tooltip on hover and on keyboard focus. Tooltip content matches the substance of the table in §6.3.2.1.
- [ ] Catalog header tooltips use the rich variant and embed clickable Oracle documentation links matching the URLs in Appendix A.
- [ ] Catalog header tooltips remain interactive once visible (mouse can move from the trigger onto the tooltip without it disappearing) so the user can click the docs link.
- [ ] No catalog column label is abbreviated (`Dim`, `Tok`, etc.); every label is spelled out in full.
- [ ] Tooltips animate per the standard motion tokens and respect `prefers-reduced-motion`.
- [ ] Tooltips near the right edge of the table anchor to the right of their trigger and remain on-screen.
- [ ] Every featured card has a visible "Select this model" (or "Review & select" for warnings) CTA footer with an arrow indicator, and every catalog table row has a chevron column that fades in on hover.
- [ ] All featured cards and all catalog table rows are wired to open the Model Detail drawer when clicked.
- [ ] All featured cards and all catalog table rows are keyboard-focusable (`tabindex="0"`, `role="button"`) and trigger the drawer on Enter or Space.
- [ ] Both featured cards and catalog rows show `cursor: pointer` on hover and a visible focus outline when keyboard-focused.

### 17.4 Pre-flight

- [ ] Every model card displays a compatibility badge derived from a real preflight evaluation.
- [ ] Denylist matches produce `Block` and prevent the Convert button from being enabled.
- [ ] Allowlist matches are reflected in the report.
- [ ] Files >950MB without quantization produce `Block`; with int8 selected later in conversion, the user is informed they may proceed.
- [ ] Unknown architectures produce `Warn`, never `Block`.

### 17.5 Conversion

- [ ] A featured model can be converted end-to-end without user intervention beyond clicking Convert and accepting defaults.
- [ ] Clicking `Convert →` in the Model Detail drawer routes to the dedicated Configure Conversion screen described in §6.3.4 (not a drawer-replacement form).
- [ ] The Configure screen renders the two-column layout (form + sticky summary panel) on viewports ≥1080px and collapses to single-column below.
- [ ] The source-model context strip, all four numbered form sections (Identity, Tokenization & Pooling, Quantization & Export, Advanced), and the summary side panel are all present.
- [ ] Every form field on the Configure screen (Target model name, Max sequence length, Pooling strategy, L2 normalization, Quantization, ONNX opset version, Output bundle filename) carries a `?` indicator next to its label and reveals a rich tooltip on hover and on keyboard focus.
- [ ] Tooltip content for each field substantively matches §6.3.4.1, including the canonical Oracle documentation link where specified.
- [ ] Tooltips remain interactive while visible (a user can move the mouse onto the tooltip and click the docs link without the tooltip disappearing).
- [ ] Fields below the vertical midpoint of the configure card render tooltips upward (`tip-up`) rather than downward to avoid clipping.
- [ ] All documentation URLs in tooltips come from a single `frontend/src/lib/docs.ts` constants file (see Appendix A).
- [ ] The Advanced disclosure is visibly disabled with a `v2` pill.
- [ ] The summary panel's Conversion Summary and Bundle Contents update live as the user changes form values.
- [ ] The "Recommended" badge on quantization is computed from pre-flight: it appears on `None` for models comfortably under 950 MB and on `Int8` for models approaching the cap.
- [ ] The progress UI shows live step transitions via SSE.
- [ ] Cancellation stops the conversion within ~5 seconds and cleans up partial files.
- [ ] A second concurrent conversion attempt returns 409.
- [ ] The resulting `.onnx` file loads cleanly into Oracle Database 23ai via `DBMS_VECTOR.LOAD_ONNX_MODEL` and produces an embedding for the smoke-test query in the generated SQL script. **This is the headline acceptance criterion.**
- [ ] When step 8 of the conversion completes, the UI automatically transitions to the Conversion Success screen described in §6.3.5.1.
- [ ] The Success screen displays the success hero, the prominent download row with zip filename and metadata, the manifest + smoke-test grid, the SQL preview card with syntax-highlighted `load_model.sql`, the "What's next" steps card, and the three-button final action row.
- [ ] Both Download buttons on the Success screen trigger `GET /api/conversions/{job_id}/download`.
- [ ] "Convert another model" navigates to the Model Browser; "View in History" navigates to the History view with the conversion's row highlighted.
- [ ] The pulsing success glyph respects `prefers-reduced-motion` (no animation when set).

### 17.6 Output Bundle

- [ ] The zip contains exactly `<target_name>.onnx`, `README.md`, `load_model.sql`, `manifest.json`.
- [ ] The SQL script runs without modification against on-prem 23ai/26ai (with the on-prem block uncommented) and against ADB (with the ADB block uncommented).
- [ ] The smoke-test `VECTOR_EMBEDDING` query in the SQL produces a vector of the expected dimensionality.

### 17.7 History

- [ ] The History screen displays the stats strip with the four cards described in §6.3.6 (Total conversions, Success rate, Disk used, Avg. duration), and the values are derived from real data in `jobs.json`.
- [ ] The filter toolbar's chips (All / Completed only / Failed only / With bundle on disk) work and can be combined.
- [ ] The search box filters rows by model id and target name (case-insensitive, substring match).
- [ ] Each row carries a status pill matching one of four states (Completed / Cancelled / Failed / Evicted) styled per §6.3.6.
- [ ] Clicking or activating any row toggles an inline detail panel containing Bundle info, Smoke test results, and a log tail, plus an action row.
- [ ] Multiple rows can be expanded simultaneously.
- [ ] The Download action triggers `GET /api/conversions/{job_id}/download`; the Open success view action routes to the §6.3.5.1 success screen for that job; the Delete action prompts for confirmation before calling `DELETE /api/conversions/{job_id}`.
- [ ] For Failed rows the detail panel surfaces the error message in a top callout; for Evicted rows the Download button is replaced with "Re-convert from source" which pre-fills the Configure screen with the original parameters.
- [ ] The empty state appears when `jobs.json` contains zero records, with the CTA routing to the Model Browser.
- [ ] Recent jobs items in any screen's sidebar route here and scroll the corresponding row into view with a brief highlight pulse.

### 17.8 Storage

- [ ] All persisted state is in JSON files under `/data`.
- [ ] Concurrent reads do not corrupt files (verified by stress test).
- [ ] Atomic writes verified by killing the process mid-write and confirming no half-written file remains.

### 17.9 Network Modes

- [ ] Direct mode hits HF live.
- [ ] Proxy mode routes through configured proxy (verified with a logging proxy).
- [ ] Mirror mode routes to configured mirror base URL.
- [ ] Air-gapped mode makes zero outbound calls and lists locally mounted models.

### 17.10 Theming

- [ ] Dark mode is the default; toggling to light mode swaps tokens without page reload.
- [ ] No hardcoded color hex values appear in component source files; only token references via Tailwind classes.
- [ ] Focus rings are visible in both themes.
- [ ] Contrast ratios meet WCAG AA for body text in both themes.

### 17.11 Retention

- [ ] After N+1 successful conversions, the oldest bundle is deleted from `/data/outputs/` while its record persists in `jobs.json` with `bundle_deleted: true`.
- [ ] Retention count is adjustable in Settings and takes effect on the next conversion.

### 17.12 Settings

- [ ] The Settings screen renders the two-column layout (sticky in-page section nav + section cards) on viewports ≥900px and collapses to single-column below.
- [ ] All six sections are present: General, Network, Hugging Face, Privacy & Telemetry, Compatibility, About.
- [ ] Every form field across all sections carries a `?` indicator with a rich tooltip on hover and keyboard focus, matching the content in §6.3.7.1.
- [ ] The Hugging Face token field's tooltip links to `HF_DOCS_TOKENS`; the telemetry toggle tooltip links to `ORACLE_PRIVACY_STATEMENT`.
- [ ] The Privacy & Telemetry section's "Live payload preview" displays the exact JSON ONNX Forge will send on the next heartbeat, updates live when settings change, and matches the field set in §12.2.
- [ ] The Anonymous install ID display includes `Copy` and `Regenerate` actions; Regenerate prompts for confirmation per §12.8.
- [ ] The Compatibility section shows entry counts and file paths for allowlist and denylist, with the allowlist marked as opt-in and the denylist as always-enforced.
- [ ] The About card displays the Oracle oval O at 56-80px, the wordmark, version/build, the long-form copyright, license declaration, and outbound links to canonical Oracle documentation per Appendix A.
- [ ] In-page section nav highlights the currently visible section as the user scrolls.

### 17.13 Branding, Copyright, and Telemetry

- [ ] The Oracle oval O appears in the sidebar header and as the favicon, in canonical Oracle Red.
- [ ] Oracle Red appears only on the oval O and on the About screen; no other UI surface uses it.
- [ ] The "ONNX Forge" wordmark appears next to the oval O when the sidebar is expanded.
- [ ] The app footer shows on every page with the short copyright string `© 2026 Oracle.`, the Privacy link, the version, and the Source link.
- [ ] The footer Privacy link opens `https://www.oracle.com/legal/privacy/` in a new tab.
- [ ] Settings → Privacy includes both the Oracle Privacy Statement link and the ONNX Forge telemetry details link.
- [ ] The About screen uses the long copyright form (`Copyright © 2026, Oracle and/or its affiliates.`) along with the oval O, wordmark, version, license, and a "Built with" attributions list.
- [ ] Every Python and TypeScript source file begins with the long copyright form plus the license header.
- [ ] `NOTICES.md` is generated at build time and ships with the image.
- [ ] The output bundle's `README.md` includes the long copyright form plus the source model's license verbatim.
- [ ] The browser tab title is `<page name>. ONNX Forge. Oracle`.
- [ ] Telemetry acceptance criteria from §12.12 are all satisfied.
- [ ] The visual direction matches §7.5: a UX designer who knows Linear, Vercel, or Open WebUI would not describe the result as "looks like an enterprise admin console."

## 18. Risks and Mitigations

| Risk | Mitigation |
|---|---|
| OML4Py dependency churn / version pinning | Pin exact versions in `requirements.txt`; document the supported matrix in the README; add a CI job that builds the image weekly to catch upstream breakage early. |
| Hugging Face API rate limiting under heavy use | Aggressive caching (in-mem + on-disk), authenticated requests when token provided, paginate to a max of 3 pages by default. |
| Models >1GB even after quantization | Surface this in preflight as `Block` with a clear message; document Oracle's `LOAD_ONNX_MODEL` limit. |
| User picks a model the augmentation pipeline silently mishandles | Smoke inference in step 6 of the conversion catches this before the bundle is delivered. |
| Tokenizer-in-ONNX-graph compatibility issues across architectures | Allowlist of known-good architectures starts permissive; denylist accumulates as issues are reported; allowlist enforcement can be turned on for stricter customer environments. |
| Container image grows too large to distribute conveniently | Use slim base, single-stage Python after frontend build, no model weights baked in. Documented size budget: aim ≤4GB compressed for v1. |
| Single concurrent conversion is too restrictive | Documented limitation; v2 can introduce a small in-process queue. |

## 19. Glossary

- **Augmentation:** the Oracle-specific step of wrapping a sentence-transformers model with a tokenizer-in-graph, pooling layer, and optional L2 normalization so the resulting ONNX file is directly loadable by `DBMS_VECTOR.LOAD_ONNX_MODEL`.
- **OML4Py:** Oracle Machine Learning for Python. Provides the `ONNXPipelineModels` / `EmbeddingModel` helpers that produce Oracle-augmented ONNX files.
- **Featured model:** a model curated by ONNX Forge maintainers as a sensible default. Lives in `featured_models.json`.
- **Allowlist / Denylist:** configurable JSON files governing pre-flight outcomes.
- **Air-gapped mode:** operation with zero outbound network calls; models come from a mounted directory of pre-downloaded HF snapshots.
- **Mirror URL:** an internal or self-hosted Hugging Face API-compatible endpoint.

## 20. Open Questions for Implementation Team

These were intentionally left for the build team to resolve as part of the work.

1. Exact OML4Py version pin and whether to depend on it via pip or by installing from an Oracle-hosted wheel.
2. Whether to ship Oracle Sans font files in the image (licensing) or rely on the Inter fallback.
3. Whether History should be filterable/searchable in v1 (low effort) or deferred (v2).
4. Whether to support GitHub-style "share a model preset" URLs that pre-fill the Conversion form (probably v2).
5. Whether the SQL template should include privilege-check `SELECT` queries to help DBAs diagnose missing grants.

## 21. Out-of-Scope Roadmap (for context)

- **v1.1:** History search/filter, downloadable preset URLs, expanded SQL template variants.
- **v1.2:** Advanced conversion options surface (custom layer insertion, opset override per layer, fp16 mixed precision).
- **v2.0:** Reranker model support, sparse encoder support, MTEB score column, optional GPU acceleration.
- **v2.1:** Recommendation/chat sidebar driven by an LLM (local or API-based).
- **v3.0:** Direct push into Oracle Database via configured connection, replacing the manual SQL step.

## Appendix A. Canonical Documentation References

The tooltips in §6.3.2.1 and §6.3.4.1 link to Oracle documentation. To keep these maintainable, all external URLs are centralized below. The frontend should import these from a single `frontend/src/lib/docs.ts` constants file rather than scattering URL strings across components.

| Constant | URL | What it covers |
|---|---|---|
| `DOCS_VECSE_26` | `https://docs.oracle.com/en/database/oracle/oracle-database/26/vecse/` | AI Vector Search User's Guide (Oracle Database 26ai). Main entry point for vector search documentation. |
| `DOCS_ONNX_PIPELINE_26` | `https://docs.oracle.com/en/database/oracle/oracle-database/26/vecse/onnx-pipeline-models-text-embedding.html` | ONNX Pipeline Models: Text Embedding. The authoritative page for `DBMS_VECTOR.LOAD_ONNX_MODEL`, OML4Py's `ONNXPipelineModels`, pooling, and the augmented-graph requirements. Linked from multiple tooltips. |
| `DOCS_VECTOR_SQL_23` | `https://docs.oracle.com/en/database/oracle/oracle-database/23/vecse/oracle-ai-vector-search-sql-functions.html` | AI Vector Search SQL Functions (23ai). Covers `VECTOR_EMBEDDING`, `VECTOR_DISTANCE`, `VECTOR_CHUNKS`. |
| `DOCS_AI_CONCEPTS_26` | `https://docs.oracle.com/en/database/oracle/oracle-database/26/cncpt/artificial-intelligence-oracle-database.html` | Artificial Intelligence in Oracle AI Database (Concepts guide). Background reading for first-time users. |
| `DOCS_AI_VECTOR_SEARCH_MARKETING` | `https://www.oracle.com/database/ai-vector-search/` | Oracle AI Vector Search marketing page. Used in the About screen's "Learn more" section and as the general-overview link on the License column tooltip. |
| `ORACLE_PRIVACY_STATEMENT` | `https://www.oracle.com/legal/privacy/` | Oracle's public privacy statement. Linked from the app footer, the Settings → Privacy section, and the telemetry toggle tooltip. |
| `HF_DOCS_TOKENS` | `https://huggingface.co/docs/hub/en/security-tokens` | Hugging Face User Access Tokens documentation. Linked from the Settings → Hugging Face access token tooltip. |
| `ONNX_OPSET_INTRO` | `https://onnx.ai/onnx/intro/` | ONNX project's introduction to opsets. Linked from the ONNX opset version tooltip on the Configure screen. |

**Maintenance:** when Oracle ships a new database version, these URLs typically gain a sibling path (e.g. `/27/vecse/`). The implementation team should bump the constants in `docs.ts` and that's it; no component changes required. The URLs above are pinned to 23ai / 26ai because those are the targets ONNX Forge's output bundles are validated against.

## Appendix B. Revision History

| Version | Changes |
|---|---|
| **1.0** | Initial specification. Defined scope, goals, architecture, tech stack, the seven-screen UI, the Redwood token system, the conversion pipeline, the output bundle, the REST API, the storage layer, container packaging, project structure, and acceptance criteria. |
| **1.1** | Footer copyright switched to short form `© 2026 Oracle.` with Privacy link to `https://www.oracle.com/legal/privacy/`. Added branding rules (§7.6), copyright placements (§7.7), visual direction (§7.5), telemetry section (§12). Expanded Conversion Panel (§6.3.4) into a dedicated two-column Configure screen. Added catalog column tooltip requirements (§6.3.2.1) with full-word column labels. |
| **1.2** | Added field-level tooltips on the Configure screen (§6.3.4.1) with required content per field and links to canonical Oracle documentation. Extended the `<ColumnHelp>` component spec to describe both simple (text-only) and rich (interactive HTML, with links) variants. Added Appendix A centralizing all external doc URLs. |
| **1.3** | Upgraded catalog header tooltips (§6.3.2.1) to the rich variant with embedded Oracle doc links. Expanded the Settings section (§6.3.7) with a full two-column layout specification and added §6.3.7.1 for Settings field tooltips. Extended Appendix A with `HF_DOCS_TOKENS` and `ORACLE_PRIVACY_STATEMENT` constants. Added §17.12 Settings acceptance criteria (Branding renumbered to §17.13). |
| **1.4** | Corrected author name. Added §6.3.2.0 mandating explicit selection affordances on featured cards (CTA footer with arrow) and catalog rows (chevron column on hover), with keyboard support. Promoted the "on success" line to a full §6.3.5.1 Conversion Success screen specification covering the success hero, download row, manifest + smoke test grid, SQL preview, what's next steps, and final action row. Expanded §6.3.6 History into a complete specification covering the stats strip, filter toolbar, eight-column table, four row states, expandable detail panel, empty state, and multi-expansion behavior. Added matching acceptance criteria for the Success and History screens. |

---

*End of specification.*
