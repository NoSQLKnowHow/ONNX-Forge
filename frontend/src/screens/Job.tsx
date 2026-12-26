import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useApp } from "../app-context";
import { PageHeader, Shell } from "../components/Shell";
import { Button, Callout, Help, Icon, MetricBand, Tabs } from "../components/ui";
import { api, ApiError, downloadBundle, followEvents } from "../lib/api";
import { clockTime, countWord, durationSeconds, formatBytes, formatDuration, longDuration, normNote } from "../lib/format";
import { useRetry } from "../lib/retry";
import { useRouter } from "../lib/router";
import { highlightSql } from "../lib/sql";
import { heldWallet, holdWallet, walletBase64, walletProblem } from "../lib/wallet";
import { LoadGuide } from "../components/LoadGuide";
import type { DbImportResult, Job, JobEvent, StepStatus } from "../lib/types";

const isActive = (j: Job) => j.status === "queued" || j.status === "running";

/**
 * The record as the stream says it is now. The stream carries every step change from the first event, so folding
 * them over the loaded record keeps the stepper current without polling, whichever of the two arrived first.
 */
export function withStepEvents(job: Job, stepEvents: JobEvent[]): Job {
  if (!isActive(job) || stepEvents.length === 0) return job; // a finished record is final
  const steps = job.steps.map((s) => ({ ...s }));
  for (const e of stepEvents) {
    const s = steps.find((x) => x.key === e.key);
    if (!s) continue;
    s.status = e.status as StepStatus;
    if (e.status === "running") s.started_at = e.ts;
    if (e.status === "done" || e.status === "error" || e.status === "cancelled") s.ended_at = e.ts;
  }
  return { ...job, status: "running", started_at: job.started_at ?? stepEvents[0].ts, steps };
}

export function JobScreen({ id }: { id: string }) {
  const { jobs, refreshJobs, noteJob } = useApp();
  const { navigate } = useRouter();
  // The app already holds every job, so show it at once; the request below only brings it up to date.
  const [record, setRecord] = useState<Job | null>(() => jobs.find((j) => j.id === id) ?? null);
  const [events, setEvents] = useState<JobEvent[]>([]);
  const [stepEvents, setStepEvents] = useState<JobEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const job = useMemo(() => record && withStepEvents(record, stepEvents), [record, stepEvents]);

  const fail = (e: unknown) => setError(e instanceof ApiError ? e.message : "Could not load this conversion.");
  const load = useCallback(() => api.job(id).then(setRecord, fail), [id]);

  // First load. App renders this screen with key={id}, so each job starts with fresh state.
  useEffect(() => {
    let current = true;
    api.job(id).then((r) => current && setRecord(r), (e) => current && fail(e));
    return () => {
      current = false;
    };
  }, [id]);

  const running = job !== null && isActive(job);
  useEffect(() => { if (job) noteJob?.(job); }, [job, noteJob]);

  // Follow the log and the step changes; followEvents reconnects if the connection drops mid-job.
  // When the job ends, reload the full record (result, error) and the app's job list once.
  useEffect(() => {
    const ctl = new AbortController();
    const onEvent = (e: JobEvent) => {
      setEvents((prev) => [...prev, e]);
      if (e.type === "step") setStepEvents((prev) => [...prev, e]);
    };
    void followEvents(id, onEvent, ctl.signal).then(async () => {
      if (ctl.signal.aborted) return;
      await load();
      await refreshJobs();
    });
    return () => ctl.abort();
  }, [id, load, refreshJobs]);

  if (error) {
    return (
      <Shell active="history">
        <PageHeader
          crumbs={["History", "Conversion"]}
          title="Conversion not found"
          actions={<><Button variant="secondary" onClick={() => navigate("/models")}>Back to models</Button><Button variant="primary" onClick={() => navigate("/history")}>Open History</Button></>}
        />
        <div className="workspace narrow"><Callout kind="danger" title="Could not open this conversion">{error}</Callout></div>
      </Shell>
    );
  }
  if (!job) {
    return (
      <Shell active="history">
        <PageHeader crumbs={["History", "Conversion"]} title="Loading…" />
        <div className="workspace narrow" />
      </Shell>
    );
  }
  if (running) return <Progress job={job} events={events} reload={load} />;
  if (job.status === "completed") return <Success job={job} />;
  return <Ended job={job} events={events} />;
}

/* ---------------- running ---------------- */
function useElapsed(start: string | null, active: boolean): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  if (!start) return null;
  return Math.max(0, (now - Date.parse(start)) / 1000);
}

function LogView({ events, tall }: { events: JobEvent[]; tall?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const logs = events.filter((e) => e.type === "log");
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [logs.length]);
  return (
    <div className={`log${tall ? " tall" : ""}`} ref={ref} role="log" aria-label="Conversion log">
      {logs.length === 0 && <div className="muted">Waiting for output…</div>}
      {logs.map((e) => (
        <div key={e.seq} className={e.level === "ERROR" ? "row-error" : undefined}>
          <span className="ts">{clockTime(e.ts)}</span>
          <span className={`lv-${(e.level ?? "INFO").toLowerCase()}`}>{e.level}</span>
          {e.msg}
        </div>
      ))}
    </div>
  );
}

const STEP_CLASS: Record<StepStatus, string> = { pending: "", running: "active", done: "done", error: "error", cancelled: "cancelled" };

export function Stepper({ job, now }: { job: Job; now?: number }) {
  return (
    <div className="stepper">
      {job.steps.map((s, i) => {
        const running = s.status === "running";
        const secs = running && s.started_at && now ? Math.max(0, (now - Date.parse(s.started_at)) / 1000) : durationSeconds(s.started_at, s.ended_at);
        return (
          <div key={s.key} className={`step ${STEP_CLASS[s.status] ?? ""}`}>
            <span className="s-mark">{s.status === "done" ? <Icon name="check" /> : s.status === "error" ? <Icon name="x" /> : s.status === "cancelled" ? "–" : i + 1}</span>
            <span className="s-label">{s.label}{s.status === "cancelled" && <span className="s-note"> · cancelled</span>}</span>
            <span className="s-time">{running && secs === null ? "…" : formatDuration(secs) === "-" ? "" : formatDuration(secs)}</span>
          </div>
        );
      })}
    </div>
  );
}

function Progress({ job, events, reload }: { job: Job; events: JobEvent[]; reload: () => Promise<void> }) {
  const { navigate } = useRouter();
  const [busy, setBusy] = useState(false);
  const startedAt = job.started_at ?? job.created_at;
  const elapsed = useElapsed(startedAt, true);
  const now = elapsed === null ? undefined : Date.parse(startedAt) + elapsed * 1000;
  const done = job.steps.filter((s) => s.status === "done").length;
  const current = job.steps.find((s) => s.status === "running");
  const heading = `Step ${Math.min(done + 1, job.steps.length)} of ${job.steps.length} · ${current?.label ?? "Starting"}`;
  const cancel = async () => {
    setBusy(true);
    try {
      await api.cancel(job.id);
    } catch {
      /* it may have just finished */
    }
    await reload();
    setBusy(false);
  };
  return (
    <Shell active="models">
      <PageHeader
        crumbs={["Models", "Converting"]}
        stage={3}
        title={`Converting ${job.request.target_name}`}
        sub={`${job.request.model_id} · running in this container. This usually takes a few minutes on CPU.`}
        actions={<Button variant="ghost" onClick={cancel} disabled={busy}>{busy ? "Cancelling…" : "Cancel"}</Button>}
      />
      <div className="workspace narrow">
        {job.mock && <Callout kind="warn" title="Mock converter">This output is a placeholder, not a real model.</Callout>}
        <div className="content">
          <div className="section">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: "var(--ink)" }}>
                {heading}
              </div>
              <div className="mono muted" style={{ fontSize: 12 }}>{elapsed === null ? "" : `${formatDuration(elapsed)} elapsed`}</div>
            </div>
            <div className="track" role="progressbar" aria-label="Conversion progress" aria-valuetext={heading}>
              {job.steps.map((s) => <span key={s.key} className={`tr-seg ${STEP_CLASS[s.status]}`} />)}
            </div>
            <div className="field-help">The bar moves on when a step finishes. OML4Py doesn't report how far along it is within a step; downloading and converting is usually the longest.</div>
          </div>
          <div className="section"><Stepper job={job} now={now} /></div>
          <div className="section">
            <div className="section-h">Live log</div>
            <LogView events={events} />
          </div>
        </div>
        <div style={{ marginTop: 14 }}><Button variant="ghost" small onClick={() => navigate("/history")}>Leave this page (the job keeps running)</Button></div>
      </div>
    </Shell>
  );
}

/* ---------------- finished without a bundle ---------------- */
/** What went wrong in a few words. The server's message explains it; the code is shown small, for a bug report. */
const FAILURE: Record<string, string> = {
  timeout: "It ran out of time",
  missing_package: "A Python package is missing",
  dry_run_failed: "The tokenizer could not be loaded",
  validation_failed: "The output did not pass its checks",
  converter_unavailable: "The converter is not installed",
  interrupted: "ONNX Forge restarted during the run",
  worker_failed: "The converter stopped unexpectedly",
  conversion_failed: "OML4Py could not convert this model",
};

function Ended({ job, events }: { job: Job; events: JobEvent[] }) {
  const { navigate } = useRouter();
  const { retry, busy, problem } = useRetry(job);
  const [copied, setCopied] = useState(false);
  const failed = job.status === "failed";
  const req = job.request;
  const at = job.steps.findIndex((s) => s.status === "error") + 1;
  const ran = formatDuration(durationSeconds(job.started_at, job.finished_at));
  const copyLog = async () => {
    const text = events.filter((e) => e.type === "log").map((e) => `${e.ts} ${e.level} ${e.msg}`).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch { /* the text stays selectable */ }
  };
  return (
    <Shell active="history">
      <PageHeader
        crumbs={["History", req.target_name]}
        title={failed ? "The conversion failed" : "The conversion was cancelled"}
        sub={failed ? `${req.model_id} stopped${at ? ` at step ${at} of ${job.steps.length}` : ""} after ${ran}.` : "No bundle was produced and nothing was kept."}
        actions={<>
          <Button variant="secondary" onClick={() => navigate("/models")}>Back to models</Button>
          <Button variant="primary" onClick={retry} disabled={busy}>{busy ? "Checking the model…" : "Try again"} <Icon name="arrow" /></Button>
        </>}
      />
      <div className="workspace narrow">
        {problem && <Callout kind="danger" title="Could not try again">{problem}</Callout>}
        {failed && job.error && (
          <Callout kind="danger" title={FAILURE[job.error.code] ?? "Something went wrong"}>
            {job.error.message}
            <div className="err-code">Error code: <code>{job.error.code}</code></div>
          </Callout>
        )}
        {!failed && <Callout kind="info" title="Cancelled">The converter was stopped and its partial files were removed.</Callout>}
        <div className="ran-with">
          <span className="rw-l">Settings used</span>
          <span><b>{req.target_name}</b></span>
          <span>{req.quantization === "int8" ? "Int8" : "FP32"}</span>
          <span>{req.max_sequence_length} tokens</span>
          <span>{req.normalize ? "L2 normalized" : "not normalized"}</span>
          <span>{req.external_data ? "with external data" : "single file"}</span>
          <span className="rw-r">Try again keeps these</span>
        </div>
        <div className="content">
          <div className="section"><div className="section-h">Steps</div><Stepper job={job} /></div>
          <div className="section">
            <div className="section-h">Log<Button variant="ghost" small className="copy-btn" onClick={copyLog}>{copied ? "Copied" : "Copy log"}</Button></div>
            <LogView events={events} tall />
          </div>
        </div>
      </div>
    </Shell>
  );
}

/* ---------------- success ---------------- */
export function Success({ job }: { job: Job }) {
  const { navigate } = useRouter();
  const { session } = useApp();
  const { retry, busy: checking, problem } = useRetry(job);
  const [tab, setTab] = useState<"db" | "manual">("db");
  const res = job.result!;
  const req = job.request;
  const [dlError, setDlError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const secs = durationSeconds(job.started_at, job.finished_at);
  const smoke = res.smoke;
  const measured = res.dimensions_source === "smoke_test";
  const norm = normNote(smoke.status === "passed" ? smoke.norm : undefined, req.normalize);
  const download = async () => {
    setDlError(null);
    try {
      await downloadBundle(job.id);
    } catch (e) {
      setDlError(e instanceof ApiError ? e.message : "The download could not start.");
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(res.sql ?? "");
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setDlError("Copying is blocked by the browser. Select the text and copy it by hand.");
    }
  };
  const segs = useMemo(() => highlightSql(res.sql ?? ""), [res.sql]);
  const fullScript = (
    <>
      <div className="section-h">
        <span>SQL script · load_model.sql</span>
        <Button variant="ghost" small className="copy-btn" onClick={copy}>{copied ? "Copied" : "Copy"}</Button>
      </div>
      <div className="note-block scroll" tabIndex={0} aria-label="load_model.sql contents">
        {segs.map((s, i) => (s.cls ? <span key={i} className={s.cls}>{s.text}</span> : s.text))}
      </div>
    </>
  );
  const dimsText = res.dimensions ? `${res.dimensions}` : "?";

  return (
    <Shell active="history">
      <PageHeader
        crumbs={["History", `${req.target_name} · Complete`]}
        stage={4}
        title="Your model is ready for Oracle"
        sub={`Converted in ${longDuration(secs)}. Import it straight into your database below, or download it and follow the manual steps.`}
        actions={<>
          <Button variant="secondary" onClick={() => navigate("/models")}>Convert another</Button>
          {job.bundle_deleted
            ? <Button variant="primary" onClick={retry} disabled={checking}>{checking ? "Checking the model…" : "Re-convert from source"}</Button>
            : null}
        </>}
      />
      <div className="workspace narrow">
        {problem && <Callout kind="danger" title="Could not check the model again">{problem}</Callout>}
        {job.mock && <Callout kind="warn" title="Mock output">This bundle came from the mock converter. It is a placeholder, not a usable model.</Callout>}
        {dlError && <Callout kind="danger" title="Something went wrong">{dlError}</Callout>}
        {req.trust_remote_code && <Callout kind="warn" title="Custom model code was allowed">You opted in to running this model's own code for this conversion.</Callout>}
        {job.bundle_deleted && <Callout kind="warn" title="Bundle removed">This bundle was removed by the retention limit (the {countWord(session.retention_count)} newest are kept). Convert again to recreate it.</Callout>}

        <section className="finish" aria-label="The finished bundle">
          <div className="fi-top">
            <span className="fi-mark"><Icon name="check" /></span>
            <div className="fi-main">
              <div className="fi-name">{req.target_name}</div>
              <div className="fi-from">from {req.model_id} · {req.quantization === "int8" ? "INT8" : "FP32"} · {req.max_sequence_length} tokens</div>
            </div>
            {job.bundle_deleted
              ? <span className="fi-gone">The bundle is no longer on disk</span>
              : <Button variant="primary" icon="download" onClick={download}>Download bundle · {formatBytes(res.bundle_bytes)}</Button>}
          </div>
          <MetricBand
            items={[
              { label: "Dimensions", value: measured ? dimsText : `~${dimsText}`, sub: measured ? "measured" : res.dimensions_source === "mock" ? "placeholder value" : "estimated from config" },
              { label: "Output norm", value: smoke.status === "passed" ? String(smoke.norm) : "-", sub: norm.text, ok: norm.ok },
              { label: "Latency", value: smoke.status === "passed" ? <>{smoke.latency_ms}<span className="fi-unit"> ms</span></> : "-", sub: "CPU" },
              { label: "Smoke test", value: smoke.status === "passed" ? "PASS" : smoke.status === "failed" ? "FAIL" : "SKIPPED", sub: smoke.status === "skipped" ? smoke.reason : undefined, ok: smoke.status === "passed" },
            ]}
          />
          <div className="fi-file">
            <span>{res.bundle_name}</span>
            <span>{res.scripts ? 3 + Object.keys(res.scripts).length : 4} files, model file {res.artifact_name}</span>
            <span>SHA-256 {res.artifact_sha256.slice(0, 8)}…{res.artifact_sha256.slice(-4)}</span>
          </div>
        </section>

        <div className="content" style={{ marginBottom: 18 }}>
          <div className="section">
            <div className="section-h">Load it into Oracle</div>
            <Tabs
              label="How to load it"
              idPrefix="load"
              value={tab}
              onChange={setTab}
              options={[{ value: "db", label: "Database import" }, { value: "manual", label: "Manual steps" }]}
            />
            <div id="load-panel" role="tabpanel" aria-labelledby={`load-tab-${tab}`}>
              {tab === "db" ? (
                <ImportPanel job={job} />
              ) : res.guide ? (
                <LoadGuide guide={res.guide} metric={req.distance_metric} scripts={res.scripts} />
              ) : (
                <>
                  {fullScript}
                  <div className="steps-list" style={{ marginTop: 14 }}>
                    <div className="step-row"><span className="sn">1</span><span className="sb"><b>Download and extract</b> the zip on a machine that can reach your Oracle database.</span></div>
                    {req.external_data ? (
                      <div className="step-row"><span className="sn">2</span><span className="sb">The model is a <span className="inline-code">.zip</span> with external data. Use the <b>Database import</b> tab; a plain SQL script cannot load it.</span></div>
                    ) : (
                      <div className="step-row"><span className="sn">2</span><span className="sb"><b>On-prem:</b> place the <span className="inline-code">.onnx</span> file in a directory the database can read, then run <span className="inline-code">load_model.sql</span>. <b>ADB:</b> upload it to Object Storage and use the ADB block.</span></div>
                    )}
                    <div className="step-row"><span className="sn">3</span><span className="sb"><b>Run the smoke test</b> at the bottom of the script to confirm a {measured ? dimsText : `about ${dimsText}`}-dimension vector comes back.</span></div>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </Shell>
  );
}

/* ---------------- database import tab ---------------- */
/** What the server said when an import failed: a plain sentence, plus the database's own message when there is one. */
type ImportError = { message: string; technical?: string };

function ImportPanel({ job }: { job: Job }) {
  const { settings, session, refreshJobs, refreshSettings } = useApp();
  const saved = settings.db_import;
  const [conn, setConn] = useState({ dsn: saved.dsn, user: saved.user });
  const [password, setPassword] = useState("");
  const [wallet, setWallet] = useState<File | null>(heldWallet);
  const [walletPw, setWalletPw] = useState("");
  const [walletIssue, setWalletIssue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DbImportResult | null>(null);
  const [error, setError] = useState<ImportError | null>(null);
  const blocked = job.mock || job.bundle_deleted;
  const ready = conn.dsn.trim() !== "" && conn.user.trim() !== "" && password !== "";

  const run = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const next = { dsn: conn.dsn.trim(), user: conn.user.trim() };
      if (next.dsn !== saved.dsn || next.user !== saved.user) {
        await api.patchSettings({ db_import: next }); // remembered for next time; passwords and the wallet never are
        void refreshSettings();
      }
      const walletArg = wallet ? { zip: await walletBase64(wallet), password: walletPw || undefined } : undefined;
      setResult(await api.importDb(job.id, password, walletArg));
      setPassword("");
      setWalletPw("");
      void refreshJobs();
    } catch (e) {
      if (e instanceof ApiError) {
        const technical = typeof e.details.technical === "string" ? e.details.technical : undefined;
        setError({ message: e.message, technical });
      } else {
        setError({ message: "The import could not start. Reload the page and try again." });
      }
    } finally {
      setBusy(false);
    }
  };

  const pickWallet = (file: File | null) => {
    const problem = file ? walletProblem(file) : null;
    setWalletIssue(problem);
    const keep = problem ? null : file;
    setWallet(keep);
    holdWallet(keep);
  };

  const field = (key: keyof typeof conn, label: string, placeholder: string, help: ReactNode) => (
    <div className="field">
      <div className="field-label"><Help label={label}>{help}</Help></div>
      <div className="field-input">
        <input aria-label={label} placeholder={placeholder} value={conn[key]} spellCheck={false} autoComplete="off" onChange={(e) => setConn({ ...conn, [key]: e.target.value })} />
      </div>
    </div>
  );

  return (
    <>
      {blocked && (
        <Callout kind="warn" title="This bundle can't be imported">
          {job.mock ? "It came from the placeholder converter, so it isn't a real model. Bundles from real conversions can be imported." : "The bundle is no longer on disk. Convert the model again to import it."}
        </Callout>
      )}
      <form className="import-form" onSubmit={(e) => { e.preventDefault(); if (ready && !busy && !blocked) void run(); }}>
        <div>
          <div className="field-row">
            {field("dsn", "Database", "mydb_low or host:1521/svc", "A name from your wallet's tnsnames.ora, such as mydb_low, or a connect string: host:port/service.")}
            {field("user", "Database user", "VECTOR_APP", <>The schema that will own the model. It needs the <code>CREATE MINING MODEL</code> privilege. On Autonomous AI Database the <code>DWROLE</code> role includes it.</>)}
            <div className="field">
              <div className="field-label">Database password</div>
              <div className="field-input"><input type="password" aria-label="Database password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
            </div>
            <div className="field">
              <div className="field-label">
                <Help label="Wallet" right>
                  Only if your database needs one (Autonomous AI Database with mutual TLS). Choose the wallet .zip exactly as you downloaded it from
                  the database console. <strong>It stays in this browser tab:</strong> it is sent with each import, unpacked into memory on the ONNX Forge
                  server for that import only, and deleted as soon as the import finishes, whether it worked or not. It is never saved on the server.
                  Reloading or closing this tab forgets it.
                </Help>
                <span className="opt">optional</span>
              </div>
              {wallet ? (
                <div className="wallet-box chosen">
                  <Icon name="check" />
                  <span className="wb-name">{wallet.name}</span>
                  <button type="button" className="wb-x" aria-label="Remove" onClick={() => pickWallet(null)}><Icon name="x" /></button>
                </div>
              ) : (
                <label className="wallet-box">
                  <input type="file" className="sr-only" aria-label="Wallet" accept=".zip,application/zip" onChange={(e) => { pickWallet(e.target.files?.[0] ?? null); e.target.value = ""; }} />
                  <span className="wb-pick">Choose wallet .zip</span>
                </label>
              )}
              {walletIssue && <div className="field-error" role="alert">{walletIssue}</div>}
            </div>
            {wallet && <div className="field">
              <div className="field-label">
                <Help label="Wallet password" up>If your wallet has one: on Autonomous AI Database, the password you chose when you downloaded it.</Help>
                <span className="opt">optional</span>
              </div>
              <div className="field-input"><input type="password" aria-label="Wallet password" autoComplete="new-password" value={walletPw} onChange={(e) => setWalletPw(e.target.value)} /></div>
            </div>}
          </div>
          <div className="import-go">
            <Button type="submit" variant="primary" disabled={busy || blocked || !ready}>{busy ? "Importing…" : "Import into database"}</Button>
            <a href={`${session.source_url}#step-11-database-import-optional`} target="_blank" rel="noopener noreferrer">How to set up a wallet</a>
          </div>
          <div className="field-help">Passwords and the wallet are used for this import only. The server never saves them.</div>
        </div>
        <div className="import-does">
          <div className="id-h">What Import does</div>
          <ol>
            <li>Connects as the user you enter.</li>
            <li>Loads the model under a temporary name.</li>
            <li>Checks that it returns an embedding.</li>
            <li>Renames it to <code>{job.request.target_name}</code>. A model that already has this name is kept as a backup.</li>
          </ol>
          <p>Oracle AI Database 23ai or 26ai, and Autonomous AI Database.</p>
        </div>
      </form>
      <div aria-live="polite" style={{ marginTop: 14 }}>
        {error && (
          <div className="import-error">
            <Callout kind="danger" title="The import didn't work">
              {error.message}
              {error.technical && (
                <details className="details">
                  <summary>Details</summary>
                  <pre>{error.technical}</pre>
                </details>
              )}
            </Callout>
          </div>
        )}
        {result && (
          <Callout kind="info" title={`Imported as ${result.model_name}`}>
            {result.dimensions}-dimensional embedding verified.{result.backup_name ? ` Previous model kept as ${result.backup_name}.` : ""}
            <ul style={{ margin: "6px 0 0 16px" }}>{result.steps.map((step, i) => <li key={i}>{step}</li>)}</ul>
          </Callout>
        )}
      </div>
      {job.db_import && !result && !error && (
        <div className="field-help">Last import attempt: {job.db_import.status}{job.db_import.message ? ` · ${job.db_import.message}` : ""}</div>
      )}
    </>
  );
}
