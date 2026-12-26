import { useEffect, useMemo, useState } from "react";
import { useApp } from "../app-context";
import { PageHeader, Shell } from "../components/Shell";
import { Button, Callout, DocLink, Help, Icon, PreconfiguredChip, Segmented, Toggle, VerdictChip } from "../components/ui";
import { api, ApiError } from "../lib/api";
import * as docs from "../lib/docs";
import { countWord, formatBytes, formatDate, modelFileName, isLangCode, precision, sanitizeTarget, TARGET_RE } from "../lib/format";
import { clearRetry, retrySource } from "../lib/retry";
import { useRouter } from "../lib/router";
import type { ConversionRequest } from "../lib/types";
import { CustomCodeFiles, CustomCodeMoreInfo, WHAT_IT_CAN_REACH, WHERE_IT_RUNS } from "../components/CustomCode";

const METRICS = ["COSINE", "DOT", "EUCLIDEAN", "EUCLIDEAN_SQUARED", "MANHATTAN"];

export function Configure() {
  const { report, session } = useApp();
  const { navigate } = useRouter();
  if (!report || report.verdict === "not_eligible") {
    // Reached without an eligible model (a refresh, or a typed URL). Send the user back to choose one.
    return <Redirect to="/models" />;
  }
  return <Form key={report.model_id} sessionMock={session.mock} onCancel={() => navigate("/models")} />;
}

function Redirect({ to }: { to: string }) {
  const { navigate } = useRouter();
  useEffect(() => navigate(to, { replace: true }), [navigate, to]);
  return null;
}

function Form({ onCancel, sessionMock }: { onCancel: () => void; sessionMock: boolean }) {
  const { report: r, refreshJobs, session } = useApp();
  const { navigate } = useRouter();
  const report = r!;
  const est = report.estimates;

  // "Try again" on an earlier run: start from its settings. The custom code opt-in is per conversion, so it is never copied.
  const [from] = useState(() => retrySource(report.model_id));
  const kept = from?.request;

  // Default is unquantized, like the demo's config.toml. Int8 is only badged as recommended for large models.
  const [quant, setQuant] = useState<"none" | "int8">(kept?.quantization ?? "none");
  // The name follows the model and quantization until the user types their own.
  const [customName, setCustomName] = useState<string | null>(kept?.target_name ?? null);
  const [maxLen, setMaxLen] = useState(String(kept?.max_sequence_length ?? Math.min(est.max_tokens ?? 512, 512)));
  const [normalize, setNormalize] = useState(kept?.normalize ?? true);
  const [external, setExternal] = useState(kept?.external_data ?? true);
  const [metric, setMetric] = useState(kept?.distance_metric ?? "COSINE");
  const [lower, setLower] = useState(kept?.do_lower_case ?? est.do_lower_case ?? true);
  const [langs, setLangs] = useState(kept?.languages.join(", ") ?? "");
  const [smoke, setSmoke] = useState(kept?.smoke_text ?? "Hello, Oracle AI Database");
  const [optIn, setOptIn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const name = customName ?? sanitizeTarget(report.model_id, quant === "int8");

  const nameOk = TARGET_RE.test(name);
  const lenNum = Number(maxLen);
  const lenOk = /^\d+$/.test(maxLen) && lenNum >= 1 && lenNum <= 8192;
  const langList = useMemo(() => langs.split(/[\s,]+/).filter(Boolean), [langs]);
  const langsOk = langList.length <= 20 && langList.every(isLangCode);
  const smokeOk = smoke.trim().length >= 1 && smoke.length <= 500; // the server strips spaces before checking
  const optInOk = !report.requires_opt_in || optIn;
  const valid = nameOk && lenOk && langsOk && smokeOk && optInOk;
  // What still stops the conversion, in the order it appears on the page, each with the field to go to.
  const todo = [
    !optInOk && { text: "Review the custom code and tick the box to allow it", field: "allow-code" },
    !nameOk && { text: "Fix the target model name", field: "target-name" },
    !lenOk && { text: "Fix the max sequence length", field: "max-length" },
    !langsOk && { text: "Fix the language codes (Advanced)", field: "languages" },
    !smokeOk && { text: "Enter a smoke-test text (Advanced)", field: "smoke-text" },
  ].filter((t) => t !== false);
  const goTo = (field: string) => {
    const el = document.getElementById(field);
    el?.closest("details")?.setAttribute("open", "");
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el?.scrollIntoView?.({ behavior: reduce ? "auto" : "smooth", block: "center" });
    el?.focus({ preventScroll: true });
  };
  const overModel = lenOk && est.max_tokens !== null && lenNum > est.max_tokens;

  /** Which of the two Start buttons was pressed, so a refusal is shown beside that one. */
  const [pressed, setPressed] = useState<"top" | "summary">("top");
  async function start(where: "top" | "summary") {
    setPressed(where);
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    const req: ConversionRequest = {
      model_id: report.model_id, target_name: name, max_sequence_length: lenNum, normalize, quantization: quant,
      external_data: external, distance_metric: metric, do_lower_case: lower, languages: langList, smoke_text: smoke.trim(),
      trust_remote_code: report.requires_opt_in && optIn,
    };
    try {
      const job = await api.start(req);
      clearRetry();
      await refreshJobs();
      navigate(`/jobs/${job.id}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not start the conversion.");
      setBusy(false);
    }
  }

  const artifact = modelFileName(name, external);
  const short = report.model_id.split("/").pop() ?? report.model_id;
  const startBtn = (full = false) => (
    <Button variant="primary" onClick={() => void start(full ? "summary" : "top")} disabled={!valid || busy} style={full ? { width: "100%", justifyContent: "center" } : undefined}>
      {busy ? "Starting…" : "Start conversion"} <Icon name="arrow" />
    </Button>
  );

  return (
    <Shell active="models">
      <PageHeader
        crumbs={["Models", report.model_id, "Configure"]}
        stage={2}
        links={[onCancel]}
        title="Configure conversion"
        sub="Set the conversion parameters. Defaults match the proven demo settings; most people only change the target name."
        actions={<><Button variant="ghost" onClick={onCancel} disabled={busy}>Cancel</Button>{startBtn()}</>}
      />
      <div className="workspace">
        <div className="context-band">
          <div>
            <div className="cb-name">{report.model_id}</div>
            <div className="cb-meta">{report.license ?? "license not declared"} · tokenizer {report.tokenizer.class ?? "unknown"} ({report.tokenizer.family ?? "unknown"})</div>
          </div>
          <div style={{ display: "flex", gap: 6, marginLeft: 12 }}>
            <VerdictChip verdict={report.verdict} />
            {report.preconfigured === true && <PreconfiguredChip />}
          </div>
          <div className="cb-inline">
            <span>dim<b>{est.dimensions ?? "?"}</b></span><span>tokens<b>{est.max_tokens ?? "?"}</b></span><span>size<b>{formatBytes(est.size_bytes)}</b></span>
          </div>
        </div>

        {sessionMock && <Callout kind="warn" title="Mock converter">This run will produce a placeholder bundle, not a real model.</Callout>}
        {from && (
          <Callout kind="info" title={`Settings copied from the run on ${formatDate(from.created_at)}`}>
            Change what you need, then start.{report.requires_opt_in && " The custom code has to be allowed again for this run."}
          </Callout>
        )}
        {error && pressed === "top" && <Callout kind="danger" title="Could not start">{error}</Callout>}

        <div className="split-layout">
          <div className="content">
            {report.requires_opt_in && (
              <div className="section">
                <Callout kind="warn" title="This model runs custom Python code">
                  <div className="co-p">
                    It isn't part of the standard Hugging Face libraries: the model's authors wrote it to describe the model's design, and the converter
                    needs it to load the model and turn it into ONNX. <CustomCodeMoreInfo />
                  </div>
                  <p><b>Where it runs.</b> {WHERE_IT_RUNS}</p>
                  <p><b>What it can reach.</b> {WHAT_IT_CAN_REACH}</p>
                  <p><b>Review these files before you allow it:</b></p>
                  {report.custom_code && report.custom_code.length > 0 ? (
                    <CustomCodeFiles files={report.custom_code} />
                  ) : (
                    <p>
                      <a href={`https://huggingface.co/${report.model_id}/tree/${report.revision}`} target="_blank" rel="noopener noreferrer">
                        The model's files at revision {report.revision.slice(0, 10)}
                      </a>{" "}
                      (check the model again to list the exact code files).
                    </p>
                  )}
                </Callout>
                <label className="check-row">
                  <input id="allow-code" type="checkbox" checked={optIn} onChange={(e) => setOptIn(e.target.checked)} />
                  <span>I reviewed the code listed above and allow it to run in the ONNX Forge container for this conversion only.</span>
                </label>
              </div>
            )}

            <div className="section">
              <div className="section-h"><span className="num">1</span> Identity</div>
              <div className="field">
                <div className="field-label">
                  <Help label="Target model name">
                    <p>The name your Oracle database stores this model under. Used as the <code>model_name</code> argument when loading and in every <code>VECTOR_EMBEDDING(...)</code> call.</p>
                    <p>Must be a valid Oracle identifier: uppercase letters, digits and underscores, starting with a letter, 128 characters or fewer.</p>
                    <DocLink href={docs.DOCS_ONNX_PIPELINE_26}>ONNX Pipeline Models for text embedding</DocLink>
                  </Help>
                  <span className="opt">required</span>
                </div>
                <div className={`field-input${nameOk ? "" : " invalid"}`}>
                  <input id="target-name" aria-label="Target model name" value={name} spellCheck={false} maxLength={128} onChange={(e) => setCustomName(e.target.value.toUpperCase())} />
                </div>
                {nameOk ? <div className="field-help">{customName === null ? "Derived from the Hugging Face id. You can rename it." : "Your own name for it."}</div> : <div className="field-error">Use uppercase letters, digits, _ $ #. Start with a letter.</div>}
              </div>
            </div>

            <div className="section">
              <div className="section-h"><span className="num">2</span> Tokenization &amp; pooling</div>
              <div className="field-row">
                <div className="field">
                  <div className="field-label">
                    <Help label="Max sequence length">
                      <p>The longest text the model reads per call. Longer input is truncated. Shorter limits force tighter chunking, which usually sharpens retrieval; longer limits embed bigger units but blur the vector.</p>
                      <p>Oracle's docs say there is no default for models that are not preconfigured, so this is always sent.</p>
                      <DocLink href={docs.DOCS_VECTOR_SQL_23}>VECTOR_CHUNKS &amp; VECTOR_EMBEDDING</DocLink>
                    </Help>
                    <span className="opt">tokens</span>
                  </div>
                  <div className={`field-input${lenOk ? "" : " invalid"}`}>
                    <input id="max-length" aria-label="Max sequence length" inputMode="numeric" value={maxLen} onChange={(e) => setMaxLen(e.target.value.trim())} />
                    <span className="suffix">tokens</span>
                  </div>
                  {!lenOk ? <div className="field-error">Enter a whole number from 1 to 8192.</div>
                    : overModel ? <div className="field-help" style={{ color: "var(--warn)" }}>The model's own limit looks like {est.max_tokens}. Longer input may not work well.</div>
                    : est.max_tokens ? <div className="field-help">Model limit: {est.max_tokens} tokens.</div> : null}
                </div>
                <div className="field">
                  <div className="field-label">
                    <Help label="Pooling strategy">
                      <p>How per-token vectors collapse into one. <b>Mean</b> is the default for sentence-transformer models and is what OML4Py's text template bakes into the Oracle graph.</p>
                      <p>Mean is the only option in this version. CLS and Max can be added once they are proven in the OML4Py container.</p>
                      <DocLink href={docs.DOCS_ONNX_PIPELINE_26}>ONNX Pipeline Models</DocLink>
                    </Help>
                    <span className="opt">fixed</span>
                  </div>
                  <div className="field-input" style={{ opacity: 0.8 }}><input aria-label="Pooling strategy" value="Mean" readOnly /></div>
                  <div className="field-help">Mean pooling is fixed in this version.</div>
                </div>
              </div>
              <div className="field" style={{ marginTop: 16 }}>
                <div className="toggle-field">
                  <div>
                    <div className="tf-t">
                      <Help label="L2 normalization">
                        <p>Scales each vector to unit length. Afterward, cosine similarity equals dot product, which is what <code>VECTOR_DISTANCE(..., COSINE)</code> relies on. The step is baked into the ONNX graph.</p>
                        <p>Leave on for almost all retrieval workloads.</p>
                        <DocLink href={docs.DOCS_VECSE_26}>AI Vector Search User's Guide (26ai)</DocLink>
                      </Help>
                    </div>
                    <div className="tf-d">Recommended for cosine similarity searches in Oracle AI Database.</div>
                  </div>
                  <Toggle on={normalize} onChange={setNormalize} label="L2 normalization" />
                </div>
              </div>
            </div>

            <div className="section">
              <div className="section-h"><span className="num">3</span> Quantization &amp; export</div>
              <div className="field">
                <div className="field-label">
                  <Help label="Quantization">
                    <p>Compresses weights to INT8 for a smaller, faster model at a small accuracy cost. <b>None</b> keeps full precision. <b>Int8</b> is roughly 75% smaller.</p>
                    <p>Oracle recommends quantization for models over 400 MB. {report.recommended_quantization === "int8" ? "This model is over that size, so Int8 is recommended." : "This model is under that size, so None is recommended."} Quantized embeddings can differ from the original, so compare them on your data.</p>
                    <DocLink href={docs.DOCS_ONNX_PIPELINE_26}>ONNX Pipeline Models</DocLink>
                  </Help>
                  <span className="opt">{report.recommended_quantization === "int8" ? "Int8 recommended" : "None recommended"}</span>
                </div>
                <Segmented
                  label="Quantization"
                  value={quant}
                  onChange={setQuant}
                  options={[
                    { value: "none", label: "None", sub: "FP32 · full precision", rec: report.recommended_quantization === "none" },
                    { value: "int8", label: "Int8", sub: "~75% smaller", rec: report.recommended_quantization === "int8" },
                  ]}
                />
              </div>
              <div className="field" style={{ marginTop: 16 }}>
                <div className="field-label">
                  <Help label="External data" up>
                    <p>Controls the file OML4Py produces. <b>With external data</b> makes a <code>.zip</code> holding the ONNX graph plus its weight files. The demo repo's setting says this enables memory sharing once the model is in an Oracle database. <b>Single file</b> makes one <code>.onnx</code>.</p>
                    <p>The file is kept exactly as OML4Py creates it. Loading a zip needs the database import (or the demo's <code>import-db</code>); a plain SQL script can only load a single file.</p>
                    <DocLink href={docs.DOCS_ONNX_PIPELINE_26}>ONNX Pipeline Models</DocLink>
                  </Help>
                  <span className="opt">default: with external data</span>
                </div>
                <Segmented
                  label="External data"
                  value={external ? "yes" : "no"}
                  onChange={(v) => setExternal(v === "yes")}
                  options={[
                    { value: "yes", label: "With external data", sub: ".zip · graph + weight files" },
                    { value: "no", label: "Single file", sub: ".onnx" },
                  ]}
                />
              </div>
              <div className="field" style={{ marginTop: 16, maxWidth: 520 }}>
                <div className="field-label">
                  <Help label="Output model file" up>
                    <p>The model file OML4Py writes. It follows the <b>External data</b> choice above: <code>.zip</code> (graph plus weight files) with external data, <code>.onnx</code> for a single file. It is delivered inside the download bundle, a zip that also holds a README with step-by-step load instructions, a SQL script for each kind of database and a <code>manifest.json</code>. The bundle is named with the target name and the time, so repeat conversions never overwrite each other. The {countWord(session.retention_count)} newest bundles are kept.</p>
                  </Help>
                  <span className="opt">read-only</span>
                </div>
                <div className="field-input" style={{ opacity: 0.7 }}><input aria-label="Output model file" value={artifact} readOnly /></div>
                <div className="field-help">Downloads as the bundle <code>{`${name}_YYYYMMDD-HHMMSS.zip`}</code>, stamped in UTC when the bundle is made.</div>
              </div>
            </div>

            <div className="section">
              <details className="disclosure">
                <summary>
                  <div className="section-h" style={{ margin: 0 }}><span className="num">4</span> Advanced</div>
                  {!(langsOk && smokeOk) && <span className="field-error" style={{ margin: 0 }}>Check the highlighted field</span>}
                  <Icon name="chevron-down" className="chev-d" />
                </summary>
                <div className="disc-body">
                  <div className="field-row">
                    <div className="field">
                      <div className="field-label"><Help label="Distance metric"><p>The metric OML4Py records for this model. Cosine is right for normalized text embeddings.</p><DocLink href={docs.DOCS_VECTOR_SQL_23}>VECTOR_DISTANCE</DocLink></Help></div>
                      <div className="field-input">
                        <select aria-label="Distance metric" value={metric} onChange={(e) => setMetric(e.target.value)}>
                          {METRICS.map((m) => <option key={m}>{m}</option>)}
                        </select>
                      </div>
                    </div>
                    <div className="field">
                      <div className="field-label"><Help label="Languages"><p>Optional language codes (for example <code>en, fr</code>) recorded with the model. Leave empty if unsure.</p></Help><span className="opt">optional</span></div>
                      <div className={`field-input${langsOk ? "" : " invalid"}`}><input id="languages" aria-label="Languages" placeholder="en, fr" value={langs} onChange={(e) => setLangs(e.target.value)} spellCheck={false} /></div>
                      {!langsOk && <div className="field-error">Use codes like en or pt-BR, separated by commas.</div>}
                    </div>
                  </div>
                  <div className="field" style={{ marginTop: 16 }}>
                    <div className="toggle-field">
                      <div>
                        <div className="tf-t"><Help label="Lowercase input"><p>Lowercase text before tokenizing. Prefilled from the model's tokenizer config when it says. Uncased BERT models need this on.</p></Help></div>
                        <div className="tf-d">{est.do_lower_case === null ? "The model did not say; the demo default is on." : `Taken from the model's tokenizer config (${est.do_lower_case ? "on" : "off"}).`}</div>
                      </div>
                      <Toggle on={lower} onChange={setLower} label="Lowercase input" />
                    </div>
                  </div>
                  <div className="field" style={{ marginTop: 16 }}>
                    <div className="field-label"><Help label="Smoke-test text" up><p>The sentence used to check the converted model, and in the generated SQL smoke test.</p></Help><span className="opt">{smoke.length}/500</span></div>
                    <div className={`field-input${smokeOk ? "" : " invalid"}`}><input id="smoke-text" aria-label="Smoke-test text" value={smoke} maxLength={500} onChange={(e) => setSmoke(e.target.value)} /></div>
                    {!smokeOk && <div className="field-error">Enter some text to test the model with; spaces alone don't count.</div>}
                  </div>
                </div>
              </details>
            </div>
          </div>

          <aside className="summary-rail" aria-label="Conversion summary">
            <div className="sr-head">Conversion summary</div>
            <div className="sr-body">
              <div className="kv">
                <div className="kvr"><span className="k">Source</span><span className="v">{short}</span></div>
                <div className="kvr"><span className="k">Target</span><span className="v">{name || "-"}</span></div>
                <div className="kvr"><span className="k">Dimensions</span><span className="v">{est.dimensions ? `~${est.dimensions}` : "?"}</span></div>
                <div className="kvr"><span className="k">Max tokens</span><span className="v">{lenOk ? lenNum : "-"}</span></div>
                <div className="kvr"><span className="k">Pooling</span><span className="v">Mean</span></div>
                <div className="kvr"><span className="k">Normalize</span><span className="v">{normalize ? "L2" : "Off"}</span></div>
                <div className="kvr"><span className="k">Quantization</span><span className="v">{precision(quant)}</span></div>
                <div className="kvr"><span className="k">Model file</span><span className="v">{artifact}</span></div>
                <div className="kvr"><span className="k">Distance</span><span className="v">{metric}</span></div>
              </div>
              <div className="sr-note">Conversion runs on CPU and can take a few minutes. You can cancel at any time; nothing is kept from a cancelled run.</div>
            </div>
            <div className="sr-foot">
              {startBtn(true)}
              {error && pressed === "summary" && <div className="start-refused"><Callout kind="danger" title="Could not start">{error}</Callout></div>}
              {todo.length > 0 && (
                <div className="todo" role="status">
                  <div className="todo-t">Before you can start</div>
                  {todo.map((t) => <button key={t.field} type="button" onClick={() => goTo(t.field)}>{t.text} <Icon name="arrow" /></button>)}
                </div>
              )}
            </div>
          </aside>
        </div>
      </div>
    </Shell>
  );
}
