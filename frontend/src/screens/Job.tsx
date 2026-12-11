import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../app-context";
import { PageHeader, Shell } from "../components/Shell";
import { Button, Callout, Icon, MetricBand } from "../components/ui";
import { api, ApiError, downloadBundle, followEvents } from "../lib/api";
import { clockTime, countWord, durationSeconds, formatBytes, formatDuration, longDuration, normNote } from "../lib/format";
import { useRouter } from "../lib/router";
import { highlightSql } from "../lib/sql";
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
  const { refreshJobs } = useApp();
  const [record, setRecord] = useState<Job | null>(null);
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
        <PageHeader crumbs={["History", "Conversion"]} title="Conversion not found" />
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

export function Stepper({ job }: { job: Job }) {
  return (
    <div className="stepper">
      {job.steps.map((s, i) => {
        const secs = durationSeconds(s.started_at, s.ended_at);
        return (
          <div key={s.key} className={`step ${STEP_CLASS[s.status] ?? ""}`}>
            <span className="s-mark">{s.status === "done" ? <Icon name="check" /> : s.status === "error" ? <Icon name="x" /> : s.status === "cancelled" ? "–" : i + 1}</span>
            <span className="s-label">{s.label}{s.status === "cancelled" && <span className="s-note"> · cancelled</span>}</span>
            <span className="s-time">{s.status === "running" ? "…" : formatDuration(secs) === "-" ? "" : formatDuration(secs)}</span>
          </div>
        );
      })}
    </div>
  );
}

function Progress({ job, events, reload }: { job: Job; events: JobEvent[]; reload: () => Promise<void> }) {
  const { navigate } = useRouter();
  const [busy, setBusy] = useState(false);
  const elapsed = useElapsed(job.started_at ?? job.created_at, true);
  const done = job.steps.filter((s) => s.status === "done").length;
  const current = job.steps.find((s) => s.status === "running");
  const pct = Math.min(100, Math.round(((done + (current ? 0.5 : 0)) / job.steps.length) * 100));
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
                Step {Math.min(done + 1, job.steps.length)} of {job.steps.length} · {current?.label ?? "Starting"}
              </div>
              <div className="mono muted" style={{ fontSize: 12 }}>{elapsed === null ? "" : `${formatDuration(elapsed)} elapsed`}</div>
            </div>
            <div className="pbar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Conversion progress">
              <div className="fill" style={{ width: `${pct}%` }} />
            </div>
          </div>
          <div className="section"><Stepper job={job} /></div>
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
function Ended({ job, events }: { job: Job; events: JobEvent[] }) {
  const { navigate } = useRouter();
  const failed = job.status === "failed";
  return (
    <Shell active="history">
      <PageHeader
        crumbs={["History", job.request.target_name]}
        title={failed ? "The conversion failed" : "The conversion was cancelled"}
        sub={failed ? `${job.request.model_id} could not be converted.` : "No bundle was produced and nothing was kept."}
        actions={<Button variant="secondary" onClick={() => navigate(`/?model=${encodeURIComponent(job.request.model_id)}`)}>Back to models</Button>}
      />
      <div className="workspace narrow">
        {failed && job.error && <Callout kind="danger" title={`Error: ${job.error.code}`}>{job.error.message}</Callout>}
        {!failed && <Callout kind="info" title="Cancelled">The converter was stopped and its partial files were removed.</Callout>}
        <div className="content">
          <div className="section"><div className="section-h">Steps</div><Stepper job={job} /></div>
          <div className="section"><div className="section-h">Log</div><LogView events={events} tall /></div>
        </div>
      </div>
    </Shell>
  );
}

/* ---------------- success ---------------- */
export function Success({ job }: { job: Job }) {
  const { navigate } = useRouter();
  const { session } = useApp();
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
        title="Your model is ready for Oracle"
        sub={`Converted in ${longDuration(secs)}. ${res.guide ? "Download it, then follow the steps below to load it into Oracle." : req.external_data ? "It has external data, so load it with the database import below." : "Load it with the generated SQL script."}`}
        actions={<>
          <Button variant="secondary" onClick={() => navigate("/")}>Convert another</Button>
          {job.bundle_deleted
            ? <Button variant="primary" onClick={() => navigate(`/?model=${encodeURIComponent(req.model_id)}`)}>Re-convert from source</Button>
            : <Button variant="primary" icon="download" onClick={download}>Download bundle</Button>}
        </>}
      />
      <div className="workspace narrow">
        {job.mock && <Callout kind="warn" title="Mock output">This bundle came from the mock converter. It is a placeholder, not a usable model.</Callout>}
        {dlError && <Callout kind="danger" title="Something went wrong">{dlError}</Callout>}
        {req.trust_remote_code && <Callout kind="warn" title="Custom model code was allowed">You opted in to running this model's own code for this conversion.</Callout>}
        {job.bundle_deleted && <Callout kind="warn" title="Bundle removed">This bundle was removed by the retention limit (the {countWord(session.retention_count)} newest are kept). Convert again to recreate it.</Callout>}

        <div className="content" style={{ marginBottom: 18 }}>
          <div className="section dl-band" style={{ borderBottom: 0 }}>
            <div className="zip-glyph">ZIP</div>
            <div className="dl-main">
              <div className="dl-name">{res.bundle_name}</div>
              <div className="dl-meta">{formatBytes(res.bundle_bytes)} · {res.scripts ? 3 + Object.keys(res.scripts).length : 4} files · model file {res.artifact_name} · SHA-256 {res.artifact_sha256.slice(0, 8)}…{res.artifact_sha256.slice(-4)}</div>
            </div>
            <Button variant="primary" icon="download" onClick={download} disabled={job.bundle_deleted}>Download</Button>
          </div>
        </div>

        <div style={{ marginBottom: 18 }}>
          <MetricBand
            items={[
              { label: "Dimensions", value: measured ? dimsText : `~${dimsText}`, sub: measured ? "measured" : res.dimensions_source === "mock" ? "placeholder value" : "estimated from config" },
              { label: "Output norm", value: smoke.status === "passed" ? String(smoke.norm) : "-", sub: norm.text, ok: norm.ok },
              { label: "Latency", value: smoke.status === "passed" ? <>{smoke.latency_ms}<span style={{ fontSize: 12 }}> ms</span></> : "-", sub: "CPU" },
              { label: "Smoke test", value: smoke.status === "passed" ? "PASS" : smoke.status === "failed" ? "FAIL" : "SKIPPED", sub: smoke.status === "skipped" ? smoke.reason : undefined, ok: smoke.status === "passed" },
            ]}
          />
        </div>

        {res.guide && <LoadGuide guide={res.guide} metric={req.distance_metric} scripts={res.scripts} />}

        {res.sql !== undefined && (
          <div className="content" style={{ marginBottom: 18 }}>
            <div className="section">
              {res.guide ? (
                <details className="full-script">
                  <summary>Show the full script (<span className="inline-code">load_model.sql</span>, also in the zip)</summary>
                  {fullScript}
                </details>
              ) : fullScript}
            </div>
          </div>
        )}

        <ImportPanel job={job} />

        {!res.guide && <div className="content">
          <div className="section">
            <div className="section-h">What's next</div>
            <div className="steps-list">
              <div className="step-row"><span className="sn">1</span><span className="sb"><b>Download and extract</b> the zip on a machine that can reach your Oracle database.</span></div>
              {req.external_data ? (
                <div className="step-row"><span className="sn">2</span><span className="sb">The model is a <span className="inline-code">.zip</span> with external data. <b>Import it</b> with the database import above, or the <span className="inline-code">import-db</span> step of the demo repo. A plain SQL script cannot load it.</span></div>
              ) : (
                <div className="step-row"><span className="sn">2</span><span className="sb"><b>On-prem:</b> place the <span className="inline-code">.onnx</span> file in a directory the database can read, then run <span className="inline-code">load_model.sql</span>. <b>ADB:</b> upload it to Object Storage and use the ADB block.</span></div>
              )}
              <div className="step-row"><span className="sn">3</span><span className="sb"><b>Run the smoke test</b> at the bottom of the script to confirm a {measured ? dimsText : `about ${dimsText}`}-dimension vector comes back.</span></div>
              <div className="step-row"><span className="sn">4</span><span className="sb"><b>Use it</b> with <span className="inline-code">VECTOR_EMBEDDING(...)</span> and <span className="inline-code">VECTOR_DISTANCE(..., {req.distance_metric})</span>.</span></div>
            </div>
          </div>
        </div>}
      </div>
    </Shell>
  );
}

/* ---------------- database import (off by default) ---------------- */
function ImportPanel({ job }: { job: Job }) {
  const { settings, session, refreshJobs } = useApp();
  const { navigate } = useRouter();
  const [password, setPassword] = useState("");
  const [walletPw, setWalletPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DbImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const enabled = session.db_import_enabled && settings.db_import.enabled;
  const cfg = settings.db_import;
  const blocked = job.mock || job.bundle_deleted;

  const run = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await api.importDb(job.id, password, walletPw || undefined));
      setPassword("");
      setWalletPw("");
      void refreshJobs();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The import failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="content" style={{ marginBottom: 18 }}>
      <div className="section">
        <div className="section-h">Database import</div>
        {!enabled ? (
          <>
            <Callout kind="info" title="Database import is off">
              Turn it on in Settings to upload this model straight into Oracle Autonomous AI Database. It is off by default.
            </Callout>
            <div style={{ display: "flex", gap: 9 }}>
              <Button variant="secondary" disabled>Import into database</Button>
              <Button variant="ghost" onClick={() => navigate("/settings")}>Open Settings</Button>
            </div>
          </>
        ) : (
          <>
            <div className="field-help" style={{ marginTop: 0, marginBottom: 12 }}>
              Imports <span className="inline-code">{job.request.target_name}</span> as <span className="inline-code">{cfg.user || "(user not set)"}</span> via{" "}
              <span className="inline-code">{cfg.dsn || "(alias not set)"}</span>. The model is staged under a temporary name, checked, then renamed into place. Any previous model is kept as a backup.
              The password is used for this one request and never stored.
            </div>
            {blocked && <Callout kind="warn" title="Not available">{job.mock ? "Mock bundles cannot be imported." : "The bundle is no longer on disk."}</Callout>}
            {error && <Callout kind="danger" title="Import failed">{error}</Callout>}
            {result && (
              <Callout kind="info" title={`Imported as ${result.model_name}`}>
                {result.dimensions}-dimensional embedding verified.{result.backup_name ? ` Previous model kept as ${result.backup_name}.` : ""}
                <ul style={{ margin: "6px 0 0 16px" }}>{result.steps.map((s, i) => <li key={i}>{s}</li>)}</ul>
              </Callout>
            )}
            <div className="field-row">
              <div className="field">
                <div className="field-label">Database password</div>
                <div className="field-input"><input type="password" aria-label="Database password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
              </div>
              <div className="field">
                <div className="field-label">Wallet password <span className="opt">optional</span></div>
                <div className="field-input"><input type="password" aria-label="Wallet password" autoComplete="new-password" value={walletPw} onChange={(e) => setWalletPw(e.target.value)} /></div>
              </div>
            </div>
            <Button variant="primary" onClick={run} disabled={busy || blocked || !password || !cfg.dsn || !cfg.user}>{busy ? "Importing…" : "Import into database"}</Button>
          </>
        )}
        {job.db_import && !result && (
          <div className="field-help">Last import attempt: {job.db_import.status}{job.db_import.message ? ` · ${job.db_import.message}` : ""}</div>
        )}
      </div>
    </div>
  );
}
