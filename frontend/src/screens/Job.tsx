import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useApp } from "../app-context";
import { Runs } from "../components/Runs";
import { PageHeader, Shell } from "../components/Shell";
import { Button, Callout, Help, Icon, MetricBand, Tabs } from "../components/ui";
import { api, ApiError, downloadBundle, followEvents, onConnection } from "../lib/api";
import { useCopy } from "../lib/copy";
import { countWord, durationSeconds, FAILURE, formatBytes, formatDate, formatDuration, longDuration, normNote, precision, whatNext } from "../lib/format";
import { useNarrow } from "../lib/narrow";
import { canNotify, notifyOn, setNotify } from "../lib/notify";
import { useRetry } from "../lib/retry";
import { glide, useRouter } from "../lib/router";
import { highlightSql } from "../lib/sql";
import { whatWasProved } from "../lib/proof";
import { heldWallet, holdWallet, walletBase64, walletProblem } from "../lib/wallet";
import { LoadGuide } from "../components/LoadGuide";
import { LogView } from "../components/Log";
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
  const [error, setError] = useState<{ gone: boolean; text: string } | null>(null);
  const job = useMemo(() => record && withStepEvents(record, stepEvents), [record, stepEvents]);

  const fail = (e: unknown) => setError({ gone: e instanceof ApiError && e.status === 404, text: e instanceof ApiError ? e.message : "Could not load this conversion." });
  const load = useCallback(() => api.job(id).then(setRecord, fail), [id]);

  // The server was away and is answering again: whatever this screen last heard may be out of date.
  useEffect(() => onConnection((online) => {
    if (!online) return;
    void api.job(id).then((r) => { setError(null); setRecord(r); }, fail);
  }), [id]);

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
  // The running screen gives way to the result in place. If the focus went with it, start again at the new title.
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running && document.activeElement === document.body) document.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
    wasRunning.current = running;
  }, [running]);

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
      const ended = await api.job(id).catch(fail);
      if (ended && !ctl.signal.aborted) glide(() => flushSync(() => setRecord(ended))); // the marker moves on to the last step
      await refreshJobs();
    });
    return () => ctl.abort();
  }, [id, refreshJobs]);

  // While the server is away, what is already on screen stays there; the connection notice says what is going on.
  if (error && (error.gone || !job)) {
    return (
      <Shell active="models">
        <PageHeader
          crumbs={["Models", "Conversion"]}
          title={error.gone ? "Conversion not found" : "This conversion can't be shown right now"}
          actions={<><Button variant="secondary" onClick={() => navigate("/models")}>Back to models</Button><Button variant="primary" onClick={() => navigate("/history")}>Open History</Button></>}
        />
        <div className="workspace narrow"><Callout kind="danger" title="Could not open this conversion">{error.text}</Callout></div>
      </Shell>
    );
  }
  if (!job) {
    return (
      <Shell active="models">
        <PageHeader crumbs={["Models", "Conversion"]} title="Loading…" />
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
  const { jobs } = useApp();
  const before = lastTime(job, jobs);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const cancelBtn = useRef<HTMLButtonElement>(null);
  const keep = () => {
    setAsking(false);
    requestAnimationFrame(() => cancelBtn.current?.focus()); // back to where the question was asked
  };
  const startedAt = job.started_at ?? job.created_at;
  const elapsed = useElapsed(startedAt, true);
  const now = elapsed === null ? undefined : Date.parse(startedAt) + elapsed * 1000;
  const done = job.steps.filter((s) => s.status === "done").length;
  const current = job.steps.find((s) => s.status === "running");
  const heading = `Step ${Math.min(done + 1, job.steps.length)} of ${job.steps.length} · ${current?.label ?? "Starting"}`;
  const cancel = async () => {
    setAsking(false);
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
        sub={`${job.request.model_id} · ${before === null ? "this usually takes a few minutes" : `this took ${longDuration(before)} last time`}. You can leave this page; it keeps going.`}
        actions={<Button variant="secondary" ref={cancelBtn} onClick={() => setAsking(true)} disabled={busy || asking}>{busy ? "Stopping…" : "Cancel conversion"}</Button>}
      />
      {asking && (
        <div className="ask" role="alertdialog" aria-labelledby="ask-t" aria-describedby="ask-d" onKeyDown={(e) => e.key === "Escape" && keep()}>
          <Icon name="warn" />
          <div className="ask-body">
            <div className="ask-t" id="ask-t">Stop this conversion?</div>
            <div id="ask-d">It has been running for {longDuration(elapsed)}. Nothing from this run is kept, and starting again begins at step 1.</div>
          </div>
          <Button variant="secondary" autoFocus onClick={keep}>Keep converting</Button>
          <Button variant="danger" onClick={() => void cancel()}>Stop it</Button>
        </div>
      )}
      <div className="workspace">
        <NotifyChoice />
        <div className="live">
        <div className="content">
          <div className="section">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: "var(--ink)" }}>
                {heading}
              </div>
              <div className="mono muted" style={{ fontSize: 12, whiteSpace: "nowrap", marginLeft: 14 }}>{elapsed === null ? "" : `${formatDuration(elapsed)} elapsed`}</div>
            </div>
            <div className="track" role="progressbar" aria-label="Conversion progress" aria-valuetext={heading}>
              {job.steps.map((s) => <span key={s.key} className={`tr-seg ${STEP_CLASS[s.status]}`} />)}
            </div>
            <div className="field-help">The bar moves on when a step finishes. OML4Py doesn't report how far along it is within a step; downloading and converting is usually the longest.</div>
          </div>
          <div className="section"><Stepper job={job} now={now} /></div>
        </div>
        <div className="content live-log">
          <div className="section">
            <div className="section-h">Live log</div>
            <LogView events={events} steps={job.steps} />
          </div>
        </div>
        </div>
        <div style={{ marginTop: 14 }}><Button variant="ghost" small onClick={() => navigate("/models")}>Check another model meanwhile <Icon name="arrow" /></Button></div>
      </div>
    </Shell>
  );
}

/** How long the same model took before, for the same kind of output. The best guide there is to how long this run will take. */
export function lastTime(job: Job, jobs: Job[]): number | null {
  const same = jobs.filter((j) => j.id !== job.id && j.status === "completed" && j.mock === job.mock && j.request.model_id === job.request.model_id && j.request.quantization === job.request.quantization);
  const newest = same.reduce<Job | null>((a, b) => (a && a.created_at > b.created_at ? a : b), null);
  return newest && durationSeconds(newest.started_at, newest.finished_at);
}

/** A desktop notice when the conversion ends, for when the tab is in the background. Hidden where the browser can't do it. */
function NotifyChoice() {
  const [on, setOn] = useState(notifyOn);
  const [possible, setPossible] = useState(canNotify);
  if (!possible) return null;
  const change = async (want: boolean) => {
    setOn(await setNotify(want));
    setPossible(canNotify()); // the user may just have said no to the browser
  };
  return (
    <div className="notify">
      <label><input type="checkbox" checked={on} onChange={(e) => void change(e.target.checked)} /> <b>Tell me when it's done</b></label>
      <span>{on ? "Your browser will show a notice if you are in another tab or window. Keep this one open." : "Get a desktop notice, so you can get on with something else."}</span>
    </div>
  );
}

/* ---------------- finished without a bundle ---------------- */
function Ended({ job, events }: { job: Job; events: JobEvent[] }) {
  const { navigate } = useRouter();
  const { retry, busy, problem } = useRetry(job);
  const [copied, setCopied] = useState(false);
  const failed = job.status === "failed";
  const next = whatNext(failed ? job.error : null);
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
    <Shell active="models">
      <PageHeader
        crumbs={["Models", req.target_name]}
        stage={3}
        stopped={failed ? "failed" : "cancelled"}
        links={[() => navigate(`/models?model=${encodeURIComponent(req.model_id)}`), () => void retry()]}
        title={failed ? "The conversion failed" : "The conversion was cancelled"}
        sub={failed ? `${req.model_id} stopped${at ? ` at step ${at} of ${job.steps.length}` : ""} after ${ran}.` : "No bundle was produced and nothing was kept."}
        actions={<>
          <Button variant={next.again ? "secondary" : "primary"} onClick={() => navigate("/models")}>{next.again ? "Back to models" : "Check another model"}</Button>
          <Button variant={next.again ? "primary" : "secondary"} onClick={retry} disabled={busy}>{busy ? "Checking the model…" : "Try again"} {next.again && <Icon name="arrow" />}</Button>
        </>}
      />
      <div className="workspace">
        {problem && <Callout kind="danger" title="Could not try again">{problem}</Callout>}
        {failed && job.error && (
          <Callout kind="danger" title={FAILURE[job.error.code] ?? "Something went wrong"}>
            {job.error.message}
            {next.text && <p>{next.text}</p>}
            <div className="err-code">Error code: <code>{job.error.code}</code></div>
          </Callout>
        )}
        {!failed && <Callout kind="info" title="Cancelled">The converter was stopped and its partial files were removed.</Callout>}
        <div className="ran-with">
          <span className="rw-l">Settings used</span>
          <span><b>{req.target_name}</b></span>
          <span>{precision(req.quantization)}</span>
          <span>{req.max_sequence_length} tokens</span>
          <span>{req.normalize ? "L2 normalized" : "not normalized"}</span>
          <span>{req.external_data ? "with external data" : "single file"}</span>
          <span className="rw-r">Try again keeps these</span>
        </div>
        <div className="live">
        <div className="content">
          <div className="section"><div className="section-h">Steps</div><Stepper job={job} /></div>
        </div>
        <div className="content live-log">
          <div className="section">
            <div className="section-h">Log<Button variant="ghost" small className="copy-btn" onClick={copyLog}>{copied ? "Copied" : "Copy log"}</Button></div>
            <LogView events={events} steps={job.steps} tall />
          </div>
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
  const [tab, setTab] = useState<"db" | "manual">(job.bundle_deleted ? "manual" : "db");
  const [landed, setLanded] = useState<Landed | null>(() => landedBefore(job));
  const [again, setAgain] = useState(false); // the form is open for another import; the model stays "in Oracle" meanwhile
  const [arrived, setArrived] = useState(false); // imported just now, not on an earlier visit
  // The form opens further down, out of sight on a phone: go to the first field that needs filling in.
  useEffect(() => {
    if (!again) return;
    const dsn = document.getElementById("import-dsn");
    const el = dsn instanceof HTMLInputElement && !dsn.value ? dsn : document.getElementById("import-password");
    el?.scrollIntoView({ block: "center" });
    el?.focus({ preventScroll: true });
  }, [again]);
  const res = job.result!;
  const req = job.request;
  const [dlError, setDlError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const sha = useCopy();
  const secs = durationSeconds(job.started_at, job.finished_at);
  const smoke = res.smoke;
  const measured = res.dimensions_source === "smoke_test";
  const norm = normNote(smoke.status === "passed" ? smoke.norm : undefined, req.normalize);
  const claim = whatWasProved(job);
  // The database has run the model since, so only the length is still open.
  const check = landed && smoke.status !== "passed" && claim.check
    ? req.normalize ? { title: "The vector's length has not been checked", text: "The model ran in the database, but ONNX Forge could not measure the length of its vectors. You asked for L2 normalization: check it before you rely on its distances." } : undefined
    : claim.check;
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
  const loading = !landed || again; // the ways to load it are on the page
  const narrow = useNarrow();
  const actions = (
    <>
      {checking && !job.bundle_deleted && <span className="muted" role="status">Checking the model…</span>}
      <Button variant="secondary" onClick={() => navigate("/models")}>Convert another</Button>
      {job.bundle_deleted
        ? <Button variant="primary" onClick={retry} disabled={checking}>{checking ? "Checking the model…" : "Convert again"}</Button>
        : <Button variant="secondary" onClick={retry} disabled={checking}>Change settings and convert again</Button>}
    </>
  );
  // On a phone these would push the download off the first screen, so they wait below it, unless converting again is all there is to do.
  const later = narrow && !job.bundle_deleted;

  return (
    <Shell active="models">
      <PageHeader
        crumbs={["Models", req.target_name]}
        stage={landed ? 5 : 4}
        links={[() => navigate(`/models?model=${encodeURIComponent(req.model_id)}`), () => void retry()]}
        title={landed ? "Your model is in Oracle" : claim.title}
        sub={`Converted in ${longDuration(secs)}${landed ? ", loaded, and checked in the database with a test sentence." : `. ${claim.next}`}`}
        actions={later ? undefined : actions}
      />
      <div className={`workspace narrow${loading ? " result" : ""}`}>
        {problem && <Callout kind="danger" title="Could not check the model again">{problem}</Callout>}
        {job.mock && <Callout kind="warn" title="Mock output">This bundle came from the mock converter. It is a placeholder, not a usable model.</Callout>}
        {dlError && <Callout kind="danger" title="Something went wrong">{dlError}</Callout>}
        {req.trust_remote_code && <Callout kind="warn" title="Custom model code was allowed">You opted in to running this model's own code for this conversion.</Callout>}
        {check && <Callout kind="warn" title={check.title}>{check.text}</Callout>}
        {job.bundle_deleted && <Callout kind="warn" title="Bundle removed">This bundle was removed by the retention limit (the {countWord(session.retention_count)} newest are kept). Convert again to recreate it.</Callout>}

        {landed && <InOracle landed={landed} arrived={arrived} onAgain={again ? undefined : () => { setAgain(true); setTab("db"); }} />}

        <div className="result-grid">
        <div className="result-side">
        <section className="finish" aria-label="The finished bundle">
          <div className="fi-top">
            <span className={`fi-mark${claim.proved ? "" : " open"}`}><Icon name={claim.proved ? "check" : job.bundle_deleted ? "history" : "warn"} /></span>
            <div className="fi-main">
              <div className="fi-name">{req.target_name}</div>
              <div className="fi-from">from {req.model_id} · {precision(req.quantization)} · {req.max_sequence_length} tokens</div>
            </div>
            {job.bundle_deleted
              ? <span className="fi-gone">The bundle is no longer on disk</span>
              : <Button variant="primary" icon="download" onClick={download}>Download bundle · {formatBytes(res.bundle_bytes)}</Button>}
          </div>
          <MetricBand
            items={[
              { label: "Dimensions", value: measured ? dimsText : `~${dimsText}`, sub: measured ? "measured" : res.dimensions_source === "mock" ? "placeholder value" : "estimated from config" },
              { label: "Output norm", value: smoke.status === "passed" ? String(smoke.norm) : "-", sub: norm.text, ok: norm.ok, warn: smoke.status === "passed" && req.normalize && !norm.ok },
              { label: "Latency", value: smoke.status === "passed" ? <>{smoke.latency_ms}<span className="fi-unit"> ms</span></> : "-", sub: "CPU" },
              { label: "Smoke test", value: smoke.status === "passed" ? "PASS" : smoke.status === "failed" ? "FAIL" : "NOT RUN", sub: smoke.status === "skipped" ? smoke.reason : undefined, ok: smoke.status === "passed", warn: smoke.status !== "passed" },
            ]}
          />
          <div className="fi-file">
            <span>{res.bundle_name}</span>
            <span>{res.scripts ? 3 + Object.keys(res.scripts).length : 4} files, model file {res.artifact_name}</span>
            <button type="button" title="Copy the model file's full SHA-256" onClick={() => void sha.copy(res.artifact_sha256)}>
              {sha.copied ? "SHA-256 copied" : <>SHA-256 {res.artifact_sha256.slice(0, 8)}…{res.artifact_sha256.slice(-4)} <u>Copy</u></>}
            </button>
          </div>
        </section>
        {later && <div className="later-actions">{actions}</div>}
        <Runs job={job} />
        </div>

        {loading && <div className="content" style={{ marginBottom: 18 }}>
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
                job.bundle_deleted
                  ? <div className="gone-note">Importing needs the bundle, which is no longer on disk. Convert the model again to import it from here. If you downloaded the bundle earlier, <button type="button" className="linkish plain" onClick={() => setTab("manual")}>the manual steps</button> still work with it.</div>
                  : <ImportPanel job={job} onDone={(l) => { setArrived(true); setLanded(l); setAgain(false); }} />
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
        </div>}
        </div>
      </div>
    </Shell>
  );
}

/* ---------------- the model is in the database ---------------- */
type Landed = Omit<DbImportResult, "ok"> & { where: string };

/** A successful import is kept with the job, so opening it later still says so. */
function landedBefore(job: Job): Landed | null {
  const d = job.db_import;
  if (d?.status !== "completed" || !d.model_name || !d.dimensions) return null;
  return { model_name: d.model_name, backup_name: d.backup_name ?? null, dimensions: d.dimensions, steps: d.steps ?? [], where: formatDate(d.at) };
}

function InOracle({ landed, arrived, onAgain }: { landed: Landed; arrived: boolean; onAgain?: () => void }) {
  const [copied, setCopied] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  // The Import button that had the focus is gone, so carry on from the result.
  useEffect(() => {
    title.current?.scrollIntoView({ block: "nearest" });
    if (arrived) title.current?.focus({ preventScroll: true });
  }, [landed, arrived]);
  const sql = `SELECT VECTOR_EMBEDDING(\n  ${landed.model_name} USING 'Hello' AS data)\nFROM dual;`;
  const copy = () => navigator.clipboard.writeText(sql).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1800); }, () => undefined);
  return (
    <section className="landed" aria-label="Imported">
      <div className="ld-top">
        <span className="ld-mark"><Icon name="check" /></span>
        <div className="ld-main">
          <h2 ref={title} role="status" tabIndex={-1}>Imported as {landed.model_name}</h2>
          <div>{landed.where} · {landed.dimensions} dimensions, checked in the database{landed.backup_name && <> · the model that had this name is kept as <code>{landed.backup_name}</code></>}</div>
        </div>
        {onAgain && <Button variant="ghost" small onClick={onAgain}>Import again</Button>}
      </div>
      <div className="ld-body">
        <div>
          <h3>What was done</h3>
          <ol>{landed.steps.map((s, i) => <li key={i}><Icon name="check" /><span>{s}</span></li>)}</ol>
        </div>
        <div>
          <h3>Try it in SQL</h3>
          <div className="guide-code">
            <div className="note-block" tabIndex={0} aria-label="SQL to try the model">{highlightSql(sql).map((s, i) => (s.cls ? <span key={i} className={s.cls}>{s.text}</span> : s.text))}</div>
            <Button variant="secondary" small className="copy-btn" onClick={() => void copy()}>{copied ? "Copied" : "Copy"}</Button>
          </div>
          <p>Run it as the user that owns the model. It returns the word as a vector.</p>
        </div>
      </div>
    </section>
  );
}

/* ---------------- database import tab ---------------- */
/** What the server said when an import failed: a plain sentence, plus the database's own message when there is one. */
type ImportError = { message: string; technical?: string; field?: string };

function ImportPanel({ job, onDone }: { job: Job; onDone: (l: Landed) => void }) {
  const { settings, session, refreshJobs, refreshSettings } = useApp();
  const saved = settings.db_import;
  const [conn, setConn] = useState({ dsn: saved.dsn, user: saved.user });
  const [password, setPassword] = useState("");
  const [wallet, setWallet] = useState<File | null>(heldWallet);
  const [walletPw, setWalletPw] = useState("");
  const [over, setOver] = useState(false); // a file is being dragged over the box
  // A file dropped beside the box would make the browser open it and leave this page.
  useEffect(() => {
    const stay = (e: DragEvent) => e.preventDefault();
    window.addEventListener("dragover", stay);
    window.addEventListener("drop", stay);
    return () => { window.removeEventListener("dragover", stay); window.removeEventListener("drop", stay); };
  }, []);
  const [walletIssue, setWalletIssue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [startedAt, setStartedAt] = useState<string | null>(null);
  const elapsed = useElapsed(startedAt, busy);
  const [error, setError] = useState<ImportError | null>(null);
  // Go to the field the database had trouble with, ready to be typed over.
  const failedField = error?.field;
  useEffect(() => {
    const el = failedField ? document.getElementById(`import-${failedField}`) : null;
    el?.focus();
    if (el instanceof HTMLInputElement && el.type !== "file") el.select();
  }, [failedField]);
  /** For the field that needs another look: marked, and tied to the message for screen readers. */
  const mark = (key: string) => (failedField === key ? { "aria-invalid": true, "aria-describedby": "import-problem" } : {});
  const bad = (key: string) => (failedField === key ? " invalid" : "");
  const touched = (key: string) => { if (failedField === key) setError((e) => e && { ...e, field: undefined }); };
  const blocked = job.mock || job.bundle_deleted;
  const ready = conn.dsn.trim() !== "" && conn.user.trim() !== "" && password !== "";

  const run = async () => {
    setBusy(true);
    setError(null);
    setStartedAt(new Date().toISOString());
    try {
      const next = { dsn: conn.dsn.trim(), user: conn.user.trim() };
      if (next.dsn !== saved.dsn || next.user !== saved.user) {
        await api.patchSettings({ db_import: next }); // remembered for next time; passwords and the wallet never are
        void refreshSettings();
      }
      const walletArg = wallet ? { zip: await walletBase64(wallet), password: walletPw || undefined } : undefined;
      const done = await api.importDb(job.id, password, walletArg);
      onDone({ ...done, where: `${next.dsn}, as ${next.user}` });
      setPassword("");
      setWalletPw("");
      void refreshJobs();
    } catch (e) {
      if (e instanceof ApiError) {
        const technical = typeof e.details.technical === "string" ? e.details.technical : undefined;
        setError({ message: e.message, technical, field: typeof e.details.field === "string" ? e.details.field : undefined });
      } else {
        setError({ message: "The import could not start. Reload the page and try again." });
      }
    } finally {
      setBusy(false);
    }
  };

  const pickWallet = (file: File | null) => {
    touched("wallet");
    const problem = file ? walletProblem(file) : null;
    setWalletIssue(problem);
    const keep = problem ? null : file;
    setWallet(keep);
    holdWallet(keep);
  };

  const field = (key: keyof typeof conn, label: string, placeholder: string, help: ReactNode) => (
    <div className="field">
      <div className="field-label"><Help label={label}>{help}</Help></div>
      <div className={`field-input${bad(key)}`}>
        <input id={`import-${key}`} {...mark(key)} aria-label={label} placeholder={placeholder} value={conn[key]} spellCheck={false} autoComplete="off" onChange={(e) => { touched(key); setConn({ ...conn, [key]: e.target.value }); }} />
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
              <div className={`field-input${bad("password")}`}><input id="import-password" {...mark("password")} type="password" aria-label="Database password" autoComplete="new-password" value={password} onChange={(e) => { touched("password"); setPassword(e.target.value); }} /></div>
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
                <div className={`wallet-box chosen${bad("wallet")}`}>
                  <Icon name="check" />
                  <span className="wb-name">{wallet.name}</span>
                  <button id="import-wallet" aria-describedby={failedField === "wallet" ? "import-problem" : undefined} type="button" className="wb-x" aria-label="Remove" onClick={() => pickWallet(null)}><Icon name="x" /></button>
                </div>
              ) : (
                <label className={`wallet-box${over ? " over" : ""}${bad("wallet")}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); pickWallet(e.dataTransfer.files[0] ?? null); }}>
                  <input id="import-wallet" {...mark("wallet")} type="file" className="sr-only" aria-label="Wallet" accept=".zip,application/zip" onChange={(e) => { pickWallet(e.target.files?.[0] ?? null); e.target.value = ""; }} />
                  <span className="wb-pick">{over ? "Drop it here" : "Choose or drop wallet .zip"}</span>
                </label>
              )}
              {walletIssue && <div className="field-error" role="alert">{walletIssue}</div>}
            </div>
            {wallet && <div className="field">
              <div className="field-label">
                <Help label="Wallet password" up>If your wallet has one: on Autonomous AI Database, the password you chose when you downloaded it.</Help>
                <span className="opt">optional</span>
              </div>
              <div className={`field-input${bad("wallet_password")}`}><input id="import-wallet_password" {...mark("wallet_password")} type="password" aria-label="Wallet password" autoComplete="new-password" value={walletPw} onChange={(e) => { touched("wallet_password"); setWalletPw(e.target.value); }} /></div>
            </div>}
          </div>
          <div className="import-go">
            <Button type="submit" variant="primary" disabled={busy || blocked || !ready}>{busy ? "Importing…" : "Import into database"}</Button>
            <a href={`${session.source_url}#step-11-database-import-optional`} target="_blank" rel="noopener noreferrer">How to set up a wallet</a>
          </div>
          <div aria-live="polite" id="import-problem">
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
          </div>
          <div className="field-help">Passwords and the wallet are used for this import only. The server never saves them.</div>
        </div>
        <div className={`import-does${busy ? " busy" : ""}`}>
          {busy ? (
            <div role="status">
              <div className="id-h">Importing into {conn.dsn.trim()}<span className="id-time" aria-hidden="true">{formatDuration(elapsed)}</span></div>
              <div className="sweep" />
              <div className="id-now">All four steps run in one go. The database answers when the last one is done.</div>
            </div>
          ) : <div className="id-h">What Import does</div>}
          <ol>
            <li>Connects as the user you enter.</li>
            <li>Loads the model under a temporary name.</li>
            <li>Checks that it returns an embedding.</li>
            <li>Renames it to <code>{job.request.target_name}</code>. A model that already has this name is kept as a backup.</li>
          </ol>
          <p>Oracle AI Database 23ai or 26ai, and Autonomous AI Database.</p>
        </div>
      </form>
      {job.db_import && !error && (
        <div className="field-help">Last import attempt: {job.db_import.status}{job.db_import.message ? ` · ${job.db_import.message}` : ""}</div>
      )}
    </>
  );
}
