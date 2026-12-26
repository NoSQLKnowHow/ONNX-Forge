import { useEffect, useState, type ReactNode } from "react";
import { useApp } from "../app-context";
import { durationSeconds, formatDuration, longDuration, shortAge } from "../lib/format";
import { isReady } from "../lib/proof";
import { useRouter } from "../lib/router";
import type { Job } from "../lib/types";
import { Button, Icon, OracleO, Skeleton } from "./ui";

export function Crumbs({ items }: { items: string[] }) {
  return (
    <div className="crumbs">
      {items.map((c, i) => (
        <span key={`${c}-${i}`} className="crumb-item">
          {i > 0 && <span className="sep"> / </span>}
          <span className={i === items.length - 1 ? "here" : undefined}>{c}</span>
        </span>
      ))}
    </div>
  );
}

const STAGES = ["Check the model", "Configure", "Convert", "Load into Oracle"];

/** Where you are on the way from a Hugging Face id to a model in the database. */
export function Journey({ stage, stopped, links = [] }: { stage: number; stopped?: "failed" | "cancelled"; links?: (() => void)[] }) {
  return (
    <ol className="journey" aria-label="Steps from model id to database">
      {STAGES.map((label, i) => {
        const n = i + 1;
        const state = n < stage ? "done" : n > stage ? "next" : stopped ? "stopped" : "here";
        const go = state === "done" ? links[i] : undefined;
        const body = (
          <>
            <span className="j-n">{state === "done" ? <Icon name="check" /> : state === "stopped" ? <Icon name="x" /> : n}</span>
            <span className="j-l">{label}{state === "stopped" && <span className="j-s"> {stopped}</span>}</span>
            {state === "done" && <span className="sr-only">done</span>}
          </>
        );
        return (
          <li key={label} className={state} aria-current={n === stage ? "step" : undefined}>
            {go ? <button type="button" onClick={go}>{body}</button> : body}
            {state === "here" && <span className="j-bar" aria-hidden="true" />}
          </li>
        );
      })}
    </ol>
  );
}

export function PageHeader({ crumbs, stage, stopped, links, title, sub, actions }: { crumbs: string[]; stage?: number; stopped?: "failed" | "cancelled"; links?: (() => void)[]; title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <>
    {stage !== undefined && <Journey stage={stage} stopped={stopped} links={links} />}
    <header className="page-header">
      <div>
        {stage === undefined && <Crumbs items={crumbs} />}
        <h1 className="ph-title" tabIndex={-1}>{title}</h1>
        {sub && <div className="ph-sub">{sub}</div>}
      </div>
      {actions && <div className="ph-actions">{actions}</div>}
    </header>
    </>
  );
}

/** The conversion in progress, on every screen: which step, for how long, and one click back to it. */
function RunningJob({ job }: { job: Job }) {
  const { navigate } = useRouter();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const done = job.steps.filter((s) => s.status === "done").length;
  const current = job.steps.find((s) => s.status === "running");
  const n = Math.min(done + 1, job.steps.length);
  return (
    <button type="button" className="run-card" onClick={() => navigate(`/jobs/${job.id}`)} title={current?.label}>
      <span className="rc-top"><span className="rc-nm">{job.request.target_name}</span></span>
      <span className="rc-sub"><span>Step {n} of {job.steps.length}</span><span className="rc-time">{formatDuration(Math.max(0, (now - Date.parse(job.started_at ?? job.created_at)) / 1000))}</span></span>
      <span className="rc-track" aria-hidden="true">{job.steps.map((s) => <span key={s.key} className={s.status} />)}</span>
    </button>
  );
}

/** Said once, on whatever screen the user is on, when a conversion ends. Stays until opened or dismissed. */
function EndedNotice() {
  const { justEnded: job, dismissEnded } = useApp();
  const { navigate } = useRouter();
  if (!job) return <div role="status" />;
  const ok = job.status === "completed";
  const ready = isReady(job);
  return (
    <div role="status">
      <div className={`ended ${ok ? "ok" : "bad"}`}>
        <Icon name={ok ? "check" : "warn"} />
        <span className="en-text">
          <b>{job.request.target_name}</b> {ok ? `${ready ? "is ready. Converted" : "was converted"} in ${longDuration(durationSeconds(job.started_at, job.finished_at))}.` : "could not be converted."}
        </span>
        <Button variant="primary" small onClick={() => navigate(`/jobs/${job.id}`)}>{ready ? "Load it into Oracle" : ok ? "See the result" : "See what happened"} <Icon name="arrow" /></Button>
        <button type="button" className="en-x" aria-label="Dismiss" onClick={dismissEnded}><Icon name="x" /></button>
      </div>
    </div>
  );
}

type Place = "models" | "history" | "settings";

function Places({ active }: { active: Place }) {
  const { navigate } = useRouter();
  return (
    <>
        <div className="nav-label">Workspace</div>
        <button type="button" className="nav-item" onClick={() => navigate("/")}>
          <Icon name="home" /> Home
        </button>
        <button type="button" className={`nav-item${active === "models" ? " active" : ""}`} aria-current={active === "models" ? "page" : undefined} onClick={() => navigate("/models")}>
          <Icon name="grid" /> Models
        </button>
        <button type="button" className={`nav-item${active === "history" ? " active" : ""}`} aria-current={active === "history" ? "page" : undefined} onClick={() => navigate("/history")}>
          <Icon name="history" /> History
        </button>
        <button type="button" className={`nav-item${active === "settings" ? " active" : ""}`} aria-current={active === "settings" ? "page" : undefined} onClick={() => navigate("/settings")}>
          <Icon name="settings" /> Settings
        </button>
    </>
  );
}

/** The app's frame while the server's first answers are on their way, so a slow link doesn't look like a broken page. */
export function ShellWaiting({ active }: { active: Place }) {
  return (
    <div className="shell">
      <nav className="rail" aria-label="Main">
        <div className="brand"><OracleO className="oval-o" /><span className="wordmark">ONNX Forge</span></div>
        <Places active={active} />
      </nav>
      <main className="main" id="work" aria-busy="true">
        <div className="strip" />
        <header className="page-header"><div className="muted" role="status">Connecting…</div></header>
        <div className="workspace narrow waiting" aria-hidden="true">
          <Skeleton width="38%" /><Skeleton width="72%" /><Skeleton width="64%" />
        </div>
      </main>
    </div>
  );
}

function Rail({ active }: { active: Place }) {
  const { route, navigate } = useRouter();
  const open = route.name === "job" ? route.id : null;
  const { session, jobs, theme, setTheme } = useApp();
  const running = jobs.find((j) => j.status === "queued" || j.status === "running");
  const recent = jobs.filter((j) => j !== running).slice(0, 3);
  const dot = (s: string) => (s === "failed" ? "dot fail" : s === "completed" ? "dot" : "dot warn");
  return (
    <nav className="rail" aria-label="Main">
      <div className="brand">
        <OracleO className="oval-o" />
        <span className="wordmark">ONNX Forge</span>
        <span className="tag">v{session.version}</span>
      </div>
      <Places active={active} />
      {running && <><div className="nav-label">Converting now</div><RunningJob job={running} /></>}
      {recent.length > 0 && (
        <>
          <div className="nav-label">Recent jobs</div>
          <div className="rail-jobs">
            {recent.map((j) => (
              <div key={j.id} className={`job${j.id === open ? " open" : ""}`} role="link" aria-current={j.id === open ? "page" : undefined} tabIndex={0} onClick={() => navigate(`/jobs/${j.id}`)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && navigate(`/jobs/${j.id}`)}>
                <span className={dot(j.status)} />
                <span className="nm">{j.request.target_name}</span>
                <span className="age">{shortAge(j.created_at)}</span>
              </div>
            ))}
          </div>
        </>
      )}
      <div className="rail-foot">
        <button type="button" className="theme-btn" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
          <Icon name={theme === "dark" ? "sun" : "moon"} /> {theme === "dark" ? "Light" : "Dark"}
        </button>
      </div>
    </nav>
  );
}

export function Footer() {
  const { session } = useApp();
  return (
    <footer className="footer">
      <span>&copy; 2026 Oracle.</span>
      <span className="dot">·</span>
      <span>Independent project, not endorsed by Oracle</span>
      <span className="dot">·</span>
      <span>ONNX Forge v{session.version}</span>
      <span className="dot">·</span>
      <a href={session.source_url} target="_blank" rel="noopener noreferrer">Source</a>
    </footer>
  );
}

export function Shell({ active, children }: { active: Place; children: ReactNode }) {
  const { session } = useApp();
  return (
    <div className="shell">
      <a className="skip" href="#work" onClick={(e) => { e.preventDefault(); document.querySelector<HTMLElement>("h1")?.focus(); }}>Skip the sidebar</a>
      <Rail active={active} />
      <main className="main" id="work">
        <div className="strip" />
        <EndedNotice />
        {session.mock && (
          <div className="mock-banner" role="status">
            <b>Mock converter.</b> Bundles made in this mode are placeholders, not usable embedding models. Run the OML4Py image for real conversions.
          </div>
        )}
        {children}
        <Footer />
      </main>
    </div>
  );
}
