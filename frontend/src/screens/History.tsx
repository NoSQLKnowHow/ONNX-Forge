import { Fragment, useEffect, useMemo, useState } from "react";
import { useApp } from "../app-context";
import { LogRow } from "../components/Log";
import { PageHeader, Shell } from "../components/Shell";
import { Button, Callout, Icon, JobChip, MetricBand } from "../components/ui";
import { api, ApiError, downloadBundle, fetchAllEvents } from "../lib/api";
import { clockTime, countWord, dayLabel, durationSeconds, FAILURE, formatBytes, formatDate, formatDuration, precision, relativeTime } from "../lib/format";
import { useRetry } from "../lib/retry";
import { keepView, keptView, useRouter } from "../lib/router";
import type { Job, JobEvent } from "../lib/types";

type Filter = "all" | "completed" | "failed" | "cancelled" | "disk";
const PAGE = 15;
const FILTERS: [Filter, string, (j: Job) => boolean][] = [
  ["all", "All", () => true],
  ["completed", "Completed", (j) => j.status === "completed"],
  ["failed", "Failed", (j) => j.status === "failed"],
  ["cancelled", "Cancelled", (j) => j.status === "cancelled"],
  ["disk", "Bundle on disk", onDisk],
];

function onDisk(j: Job): boolean {
  return j.status === "completed" && !j.bundle_deleted;
}

export function History() {
  const { jobs, refreshJobs, session } = useApp();
  const kept = countWord(session.retention_count);
  const { navigate } = useRouter();
  const [was] = useState(() => keptView<{ q: string; filter: Filter; open: string[]; limit: number }>());
  const [q, setQ] = useState(was.q ?? "");
  const [filter, setFilter] = useState<Filter>(was.filter ?? "all");
  const [open, setOpen] = useState<Set<string>>(() => new Set(was.open));
  const [limit, setLimit] = useState(was.limit ?? PAGE);
  useEffect(() => keepView({ q, filter, open: [...open], limit }), [q, filter, open, limit]);

  useEffect(() => {
    void refreshJobs();
  }, [refreshJobs]);

  const stats = useMemo(() => {
    const finished = jobs.filter((j) => ["completed", "failed", "cancelled"].includes(j.status));
    const ok = jobs.filter((j) => j.status === "completed");
    const disk = jobs.filter(onDisk);
    const durations = ok.map((j) => durationSeconds(j.started_at, j.finished_at)).filter((d): d is number => d !== null);
    return {
      total: jobs.length,
      rate: finished.length ? Math.round((ok.length / finished.length) * 100) : null,
      ok: ok.length,
      finished: finished.length,
      bytes: disk.reduce((n, j) => n + (j.result?.bundle_bytes ?? 0), 0),
      kept: disk.length,
      avg: durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null,
    };
  }, [jobs]);

  const found = jobs.filter((j) => !q || `${j.request.model_id} ${j.request.target_name}`.toLowerCase().includes(q.toLowerCase()));
  const matching = found.filter(FILTERS.find(([k]) => k === filter)![2]);
  const days = new Map<string, Job[]>();
  for (const j of matching.slice(0, limit)) {
    const day = dayLabel(j.created_at);
    days.set(day, [...(days.get(day) ?? []), j]);
  }
  const left = matching.length - limit;

  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const exportLog = () => {
    const blob = new Blob([JSON.stringify(jobs, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "onnx-forge-history.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <Shell active="history">
      <PageHeader
        crumbs={["History", "All conversions"]}
        title="History"
        sub={`Every conversion made here. The ${kept} newest bundles are kept on disk; the records and logs stay.`}
        actions={<>
          <Button variant="ghost" icon="download" onClick={exportLog} disabled={jobs.length === 0}>Export history</Button>
          <Button variant="secondary" icon="grid" onClick={() => navigate("/models")}>Browse models</Button>
        </>}
      />
      <div className="workspace medium">
        {jobs.length === 0 ? (
          <div className="empty">
            <div className="eg"><Icon name="history" /></div>
            <div className="et">No conversions yet</div>
            <div className="es">Once you convert a model it appears here with its bundle, log, and SQL script. The {kept} newest bundles are kept on disk; records and logs stay.</div>
            <Button variant="primary" icon="grid" onClick={() => navigate("/models")}>Browse models</Button>
          </div>
        ) : (
          <>
            <div style={{ marginBottom: 18 }}>
              <MetricBand
                items={[
                  { label: "Total conversions", value: stats.total, sub: "All time" },
                  { label: "Success rate", value: stats.rate === null ? "-" : `${stats.rate}%`, sub: `${stats.ok} of ${stats.finished} completed`, ok: stats.rate !== null && stats.rate >= 50 },
                  { label: "Disk used", value: formatBytes(stats.bytes), sub: `${stats.kept} of ${session.retention_count} bundles kept` },
                  { label: "Avg. duration", value: formatDuration(stats.avg), sub: "Successful runs" },
                ]}
              />
            </div>
            <div className="content">
              <div className="toolbar">
                <label className="search"><Icon name="search" /><input aria-label="Search history" placeholder="Search by model or target name..." value={q} onChange={(e) => setQ(e.target.value)} /></label>
                {FILTERS.map(([k, label, test]) => (
                  <button key={k} type="button" className={`chip${filter === k ? " active" : ""}`} aria-pressed={filter === k} onClick={() => { setFilter(k); setLimit(PAGE); }}>{label} <span className="chip-n">{found.filter(test).length}</span></button>
                ))}
              </div>
              <div className="table" role="table" aria-label="Conversions">
                <div className="tr head hist-cols" role="row">
                  <div role="columnheader">Time</div><div role="columnheader">Model · target</div><div role="columnheader">Parameters</div><div role="columnheader">Duration</div><div role="columnheader">Size</div><div role="columnheader">Status</div><div role="columnheader">Action</div><div role="columnheader"><span className="sr-only">Details</span></div>
                </div>
                {matching.length === 0 && <div style={{ padding: 22, color: "var(--muted)", fontSize: 13 }}>No conversions match. <button type="button" className="chip" onClick={() => { setQ(""); setFilter("all"); }}>Clear filters</button></div>}
                {[...days].map(([day, list]) => (
                  <Fragment key={day}>
                    <div className="day" role="row"><div role="cell"><h2>{day}</h2></div></div>
                    {list.map((j) => <Row key={j.id} job={j} expanded={open.has(j.id)} onToggle={() => toggle(j.id)} />)}
                  </Fragment>
                ))}
              </div>
              {left > 0 && (
                <div className="more">
                  <Button variant="secondary" onClick={() => setLimit(limit + 20)}>Show {Math.min(20, left)} older</Button>
                  <span className="muted">Showing {limit} of {matching.length}</span>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </Shell>
  );
}

function Row({ job, expanded, onToggle }: { job: Job; expanded: boolean; onToggle: () => void }) {
  const { navigate } = useRouter();
  const { refreshJobs } = useApp();
  const { retry, busy, problem: retryProblem } = useRetry(job);
  const secs = durationSeconds(job.started_at, job.finished_at);
  const res = job.result;
  const req = job.request;
  const evicted = job.status === "completed" && job.bundle_deleted;
  const [events, setEvents] = useState<JobEvent[] | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (expanded && events === null) void fetchAllEvents(job.id).then(setEvents);
  }, [expanded, events, job.id]);

  const stop = (fn: () => void) => (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
    fn();
  };
  const fail = (e: unknown, fallback: string) => {
    setProblem(e instanceof ApiError ? e.message : fallback);
    if (e instanceof ApiError && e.status === 404) void refreshJobs(); // already gone: show the current state
  };
  const dl = () => {
    setProblem(null);
    downloadBundle(job.id).catch((e) => fail(e, "The download could not start."));
  };
  const remove = () => {
    setProblem(null);
    api.remove(job.id).then(refreshJobs, (e) => {
      setConfirm(false);
      fail(e, "The conversion could not be deleted.");
    });
  };
  const logTail = (events ?? []).filter((e) => e.type === "log").slice(-8);

  const action =
    job.status === "completed" && !evicted ? <Button variant="secondary" small icon="download" onClick={stop(dl)}>Download</Button>
    : job.status === "failed" ? <Button variant="secondary" small onClick={stop(onToggle)}>View log</Button>
    : job.status === "queued" || job.status === "running" ? <Button variant="secondary" small onClick={stop(() => navigate(`/jobs/${job.id}`))}>Open</Button>
    : <Button variant="secondary" small disabled={busy} onClick={stop(() => void retry())}>{busy ? "Checking…" : job.status === "cancelled" ? "Try again" : "Convert again"}</Button>;

  return (
    <>
      <div
        className={`tr body hist-cols${expanded ? " expanded" : ""}`}
        role="row"
        onClick={onToggle}
      >
        <div className="cell" role="cell"><div className="c1">{clockTime(job.created_at).slice(0, 5)}</div>{dayLabel(job.created_at) === "Today" && <div className="c2">{relativeTime(job.created_at)}</div>}</div>
        <div className="cell" role="cell"><div className="c1 mono">{req.target_name}</div><div className="c2">from {req.model_id}{job.mock ? " · mock" : ""}</div></div>
        <div className="cell" role="cell"><div className="c1">{res?.dimensions ?? job.eligibility.estimates.dimensions ?? "?"} · {req.max_sequence_length}</div><div className="c2">mean · {req.normalize ? "L2" : "L2 off"} · {precision(req.quantization)}</div></div>
        <div className="cell" role="cell"><div className="c1 mono">{formatDuration(secs)}</div></div>
        <div className="cell" role="cell">
          {res && !evicted ? <div className="c1 mono">{formatBytes(res.bundle_bytes)}</div> : <><div className="c1 mono">-</div><div className="c2">{evicted ? "Removed" : "No bundle"}</div></>}
        </div>
        <div className="cell" role="cell"><JobChip status={job.status} evicted={evicted} />{job.status === "failed" && job.error && <div className="c2" style={{ marginTop: 3 }}>{FAILURE[job.error.code] ?? "Something went wrong"}</div>}</div>
        <div className="cell" role="cell">
          {action}
          {(problem ?? retryProblem) && !expanded && <div className="c2" role="alert" style={{ color: "var(--danger)", marginTop: 3 }}>{problem ?? retryProblem}</div>}
        </div>
        <div className="chev" role="cell">
          <button type="button" aria-expanded={expanded} aria-label={`Details of ${req.target_name}, ${formatDate(job.created_at)}`} onClick={stop(onToggle)}><Icon name="chevron-down" /></button>
        </div>
      </div>
      {expanded && (
        <div className="tr-detail open" role="row"><div role="cell">
          {job.status === "failed" && job.error && (
            <div className="dbox" style={{ borderColor: "color-mix(in srgb, var(--danger) 30%, transparent)", marginBottom: 14 }}>
              <h5 style={{ color: "var(--danger)" }}>Error</h5>
              <div style={{ fontSize: 12.5 }}>{job.error.message}</div>
            </div>
          )}
          <div className="dgrid">
            <div className="dbox">
              <h5>Bundle</h5>
              <div className="kv">
                <div className="kvr"><span className="k">Filename</span><span className="v" style={{ fontSize: 10.5 }}>{res?.bundle_name ?? "No bundle produced"}</span></div>
                <div className="kvr"><span className="k">Model file</span><span className="v">{res?.artifact_name ?? "-"}</span></div>
                <div className="kvr"><span className="k">SHA-256</span><span className="v">{res ? `${res.artifact_sha256.slice(0, 8)}…${res.artifact_sha256.slice(-4)}` : "-"}</span></div>
                <div className="kvr"><span className="k">On disk</span><span className="v">{res && !evicted ? "Yes" : evicted ? "Removed by retention" : "No"}</span></div>
              </div>
            </div>
            <div className="dbox">
              <h5>Smoke test</h5>
              <div className="kv">
                <div className="kvr"><span className="k">Result</span><span className={`v${res?.smoke.status === "passed" ? " ok" : ""}`}>{res ? { passed: "PASS", failed: "FAIL", skipped: "NOT RUN" }[res.smoke.status] : "-"}</span></div>
                <div className="kvr"><span className="k">Output</span><span className="v">{res?.dimensions ? `[1, ${res.dimensions}]${res.dimensions_source === "smoke_test" ? "" : " est."}` : "-"}</span></div>
                <div className="kvr"><span className="k">Norm</span><span className="v">{res?.smoke.status === "passed" ? `${res.smoke.norm}` : "-"}</span></div>
                <div className="kvr"><span className="k">Source</span><span className="v">{job.eligibility.revision.slice(0, 10)}</span></div>
              </div>
            </div>
          </div>
          <div className="dbox" style={{ marginTop: 14 }}>
            <h5>Log (last lines)</h5>
            {events === null ? <div className="muted" style={{ fontSize: 12 }}>Loading…</div> : (
              <div className="log" style={{ maxHeight: 150 }}>
                {logTail.length === 0 && <div className="muted">No log lines.</div>}
                {logTail.map((e) => <LogRow key={e.seq} e={e} />)}
              </div>
            )}
          </div>
          {(problem ?? retryProblem) && <div style={{ marginTop: 14 }}><Callout kind="danger">{problem ?? retryProblem}</Callout></div>}
          <div className="dactions hist-actions">
            {job.status === "completed" && !evicted && <Button variant="primary" small icon="download" onClick={dl}>Download bundle</Button>}
            {job.status === "completed" && !evicted && <Button variant="secondary" small onClick={() => navigate(`/jobs/${job.id}`)}>Open result</Button>}
            {job.status !== "completed" && job.status !== "queued" && job.status !== "running" && <Button variant="secondary" small disabled={busy} onClick={() => void retry()}>Try again</Button>}
            {job.status === "completed" && <Button variant="secondary" small disabled={busy} onClick={() => void retry()}>{busy ? "Checking…" : "Convert again"}</Button>}
            {job.status !== "queued" && job.status !== "running" && (confirm ? (
              <span className="confirm">Delete this record and its bundle?
                <Button variant="danger" small onClick={remove}>Yes, delete</Button>
                <Button variant="ghost" small onClick={() => setConfirm(false)}>Keep</Button>
              </span>
            ) : <Button variant="danger" small className="spacer" onClick={() => setConfirm(true)}>Delete</Button>)}
          </div>
        </div></div>
      )}
    </>
  );
}
