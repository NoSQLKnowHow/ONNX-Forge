import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useApp } from "../app-context";
import { PageHeader, Shell } from "../components/Shell";
import { Button, Callout, CheckIcon, Icon, PreconfiguredChip, Skeleton, VerdictChip } from "../components/ui";
import { api, ApiError } from "../lib/api";
import { defaults, dropDraft, loadDraft, targetName, toRequest } from "../lib/draft";
import { compactNumber, formatBytes, relativeTime, TARGET_RE } from "../lib/format";
import { isHfLink, notAModel, toModelId } from "../lib/paste";
import { clearRetry } from "../lib/retry";
import { useRouter } from "../lib/router";
import type { FeaturedModel, Report } from "../lib/types";
import { CustomCodeFiles, CustomCodeMoreInfo } from "../components/CustomCode";

function activate(e: KeyboardEvent, fn: () => void) {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    fn();
  }
}

const NOT_CHECKED = "Could not check this model";
interface CheckProblem { title: string; text: string; id?: string; fix?: "token" | "retry" | null }

/** What would help after a failed check: a Hugging Face token, another try, or neither. */
function fixFor(e: unknown): CheckProblem["fix"] {
  if (!(e instanceof ApiError)) return "retry";
  if (e.code === "hf_no_access" || e.code === "hf_token_invalid" || e.code === "hf_rate_limited") return "token";
  return e.status === 0 || e.status >= 500 || e.status === 429 ? "retry" : null;
}

export function Models({ initialModel }: { initialModel: string | null }) {
  const { report, setReport } = useApp();
  const { navigate } = useRouter();
  const [featured, setFeatured] = useState<FeaturedModel[] | null>(null); // null while loading
  const [input, setInput] = useState(initialModel ?? "");
  const [checked, setChecked] = useState<Record<string, Report>>(() => (report ? { [report.model_id]: report } : {}));
  const [loading, setLoading] = useState<string | null>(null);
  const [featuredFailed, setFeaturedFailed] = useState(false);
  const [error, setError] = useState<CheckProblem | null>(null);
  const requested = useRef<string | null>(null);
  /** The newest choice wins: an answer for a model the user has already moved on from only updates the list. */
  const turn = useRef(0);
  const field = useRef<HTMLInputElement>(null);
  const listPane = useRef<HTMLDivElement>(null);
  const detailPane = useRef<HTMLDivElement>(null);
  /** Set when the user picks a model, until its report is up. */
  const picked = useRef(false);
  /** In one column the report sits below the list, so bring it into view when a model is picked. */
  const reveal = (el: HTMLElement | null) => {
    if (!window.matchMedia?.("(max-width: 1080px)").matches) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    requestAnimationFrame(() => el?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" }));
  };

  const loadFeatured = useCallback(() => {
    api.featured().then((r) => { setFeatured(r.models); setFeaturedFailed(false); }).catch(() => setFeaturedFailed(true));
  }, []);

  // Again once the answer is in: the list above grows by a line when a model gets its numbers, which moves the report.
  useEffect(() => {
    if (!picked.current) return;
    reveal(detailPane.current);
    if (!loading) picked.current = false;
  }, [loading, report]);

  useEffect(() => {
    loadFeatured();
    // Models checked before, remembered on the server. A check made in this visit is fresher, so it wins.
    api
      .checked()
      .then((r) =>
        setChecked((c) => {
          const merged = { ...c };
          for (const m of r.models) merged[m.model_id] = merged[m.model_id] ? { checked_at: m.checked_at, ...merged[m.model_id] } : m;
          return merged;
        }),
      )
      .catch(() => {}); // without the stored list the screen still works; it just starts empty
  }, [loadFeatured]);

  const check = useCallback(
    async (rawId: string) => {
      const id = toModelId(rawId);
      const mine = ++turn.current;
      setError(null);
      if (!id) {
        setLoading(null);
        setError({ title: NOT_CHECKED, text: notAModel(rawId) });
        return;
      }
      setInput(id); // a pasted link becomes the id it leads to
      setLoading(id);
      setReport(null); // never leave another model's verdict on screen while this one is being checked
      try {
        const r = await api.eligibility(id);
        setChecked((c) => ({ [id]: { ...r, checked_at: new Date().toISOString() }, ...without(c, [id]) })); // newest first, as the server keeps it
        if (mine === turn.current) setReport(r);
      } catch (e) {
        if (mine === turn.current) setError({ title: NOT_CHECKED, text: e instanceof ApiError ? e.message : "The check failed.", id, fix: fixFor(e) });
      } finally {
        if (mine === turn.current) setLoading(null);
      }
    },
    [setReport],
  );

  useEffect(() => {
    if (initialModel && requested.current !== initialModel) {
      requested.current = initialModel;
      // The link has done its job. Coming back to this page should show what was on it, not run the check again.
      window.history.replaceState(null, "", "/models");
      void check(initialModel);
    }
  }, [initialModel, check]);

  const featuredIds = new Set((featured ?? []).map((f) => f.id));
  const extra = Object.values(checked).filter((r) => !featuredIds.has(r.model_id));
  const notEligible = Object.values(checked).filter((r) => r.verdict === "not_eligible").map((r) => r.model_id);

  /** Take models off the list now, and put them back if the server refuses. */
  const forget = async (ids: string[], call: () => Promise<unknown>) => {
    const before = checked;
    setChecked((c) => without(c, ids));
    if (report && ids.includes(report.model_id)) setReport(null);
    try {
      await call();
    } catch (e) {
      setChecked(before);
      setError({ title: "Could not remove it from the list", text: e instanceof ApiError ? e.message : "ONNX Forge could not be reached." });
    }
  };

  const pick = (id: string, r: Report | undefined) => {
    picked.current = true;
    if (r) { turn.current += 1; setLoading(null); setReport(r); setError(null); }
    else { setInput(id); void check(id); }
    if (r && r === report) reveal(detailPane.current); // already up, so nothing changes to bring it into view
  };

  const row = (id: string, meta: string, r: Report | undefined) => (
    <div
      key={id}
      className={`record${(loading ?? report?.model_id) === id ? " selected" : ""}`}
      role="button"
      tabIndex={0}
      aria-pressed={report?.model_id === id}
      onClick={() => pick(id, r)}
      onKeyDown={(e) => activate(e, () => pick(id, r))}
    >
      <div className="r-main">
        <div className="r-name">{id}</div>
        <div className="r-meta">{meta}</div>
        {r && (
          <div className="r-inline">
            <span>dim <b>{r.estimates.dimensions ?? "?"}</b></span>
            <span>tok <b>{r.estimates.max_tokens ?? "?"}</b></span>
            <span>size <b>{formatBytes(r.estimates.size_bytes)}</b></span>
            <span>↓ <b>{compactNumber(r.downloads)}</b></span>
          </div>
        )}
      </div>
      <div className="r-right">
        {loading === id ? <span className="status running">Checking…</span> : r ? <VerdictChip verdict={r.verdict} /> : <span className="status neutral">Not checked</span>}
        <Icon name="arrow" className="chev-right" />
      </div>
    </div>
  );

  /** Back to the field, with the old id selected so typing or pasting replaces it. */
  const another = () => {
    reveal(listPane.current);
    field.current?.focus({ preventScroll: window.matchMedia?.("(max-width: 1080px)").matches });
    field.current?.select();
  };
  /** Off to Settings for a token. Back then checks the same model again. */
  const addToken = (id: string) => {
    window.history.replaceState(null, "", `/models?model=${encodeURIComponent(id)}`);
    navigate("/settings#huggingface");
  };

  return (
    <Shell active="models">
      <PageHeader
        crumbs={["Models", "Check"]}
        stage={1}
        title="Convert an embedding model for Oracle"
        sub="Pick a model below, or enter the id or link of any embedding model on Hugging Face. ONNX Forge checks that Oracle can load it before anything is converted."
      />
      <div className="workspace">
        <div className="split-layout">
          <div className="list-pane" ref={listPane}>
            <form
              className="toolbar"
              onSubmit={(e) => {
                e.preventDefault();
                picked.current = toModelId(input) !== null;
                void check(input);
              }}
            >
              <label className="search">
                <Icon name="search" />
                <input
                  ref={field}
                  aria-label="Hugging Face model id"
                  placeholder="organisation/model-name or link"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onPaste={(e) => {
                    const text = e.clipboardData.getData("text");
                    const id = isHfLink(text) ? toModelId(text) : null;
                    if (id) { e.preventDefault(); setInput(id); }
                  }}
                  spellCheck={false}
                  autoComplete="off"
                  maxLength={200}
                />
              </label>
              <Button type="submit" variant="primary" small disabled={loading !== null || !input.trim()}>
                {loading ? "Checking…" : "Check model"}
              </Button>
            </form>
            {error && (
              <div style={{ padding: "12px 16px 0" }}>
                <Callout kind="danger" title={error.title}>
                  {error.text}
                  {error.id && error.fix && (
                    <div className="co-fix">
                      {error.fix === "token" && <Button small onClick={() => addToken(error.id!)}>Add a token in Settings</Button>}
                      <Button small variant={error.fix === "token" ? "ghost" : "secondary"} onClick={() => { picked.current = true; void check(error.id!); }}>Try again</Button>
                    </div>
                  )}
                </Callout>
              </div>
            )}
            <div className="group-label">Featured shortcuts</div>
            {featuredFailed ? (
              <div className="list-note" role="status">The shortcuts could not be loaded. You can still type a model id. <button type="button" className="group-action" onClick={loadFeatured}>Try again</button></div>
            ) : featured === null && <div style={{ padding: "6px 16px 14px" }}><Skeleton width="60%" /></div>}
            {(featured ?? []).map((f) => row(f.id, f.summary, checked[f.id]))}
            {extra.length > 0 && (
              <div className="group-label">
                Checked models
                {notEligible.length > 0 && (
                  <button type="button" className="group-action" onClick={() => void forget(notEligible, api.forgetNotEligible)}>
                    Remove not eligible ({notEligible.length})
                  </button>
                )}
              </div>
            )}
            {extra.map((r) => (
              <div key={r.model_id} className="record-wrap">
                {row(r.model_id, [r.author ?? "Hugging Face", r.license ?? "license not declared", r.checked_at && `checked ${relativeTime(r.checked_at).toLowerCase()}`].filter(Boolean).join(" · "), r)}
                <button
                  type="button"
                  className="record-remove"
                  aria-label={`Remove ${r.model_id} from the list`}
                  title="Remove from the list"
                  onClick={() => void forget([r.model_id], () => api.forgetChecked(r.model_id))}
                >
                  <Icon name="x" />
                </button>
              </div>
            ))}
          </div>

          <div className="sr-only" role="status">{loading ? `Checking ${loading}` : report ? `${report.model_id}: ${verdictOf(report).title}` : ""}</div>
          <div className="detail-pane" ref={detailPane}>
            {(report || loading) && <button type="button" className="to-list" onClick={() => reveal(listPane.current)}>↑ Back to the list</button>}
            {loading ? (
              <Checking id={loading} />
            ) : report ? (
              <Detail key={report.model_id} report={report} onConfigure={() => { clearRetry(); navigate("/configure"); }} onAnother={another} />
            ) : (
              <Welcome />
            )}
          </div>
        </div>
      </div>
    </Shell>
  );
}

/** Problems first: what blocks the model, then warnings, then the checks that passed. Order is otherwise kept. */
function sortChecks<T extends { status: string }>(checks: T[]): T[] {
  const rank = (s: string) => (s === "block" ? 0 : s === "warn" ? 1 : 2);
  return checks.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c.status) - rank(b.c.status) || a.i - b.i).map((x) => x.c);
}

function verdictOf(report: Report): { blocked: boolean; kind: "block" | "warn" | "ok"; title: string } {
  const warnings = report.checks.filter((c) => c.status === "warn").length;
  const blocked = report.verdict === "not_eligible";
  return { blocked, kind: blocked ? "block" : warnings > 0 ? "warn" : "ok", title: blocked ? "Not eligible" : warnings > 0 ? `Eligible, ${warnings} to review` : "Eligible" };
}

/** The answer first: can this model be converted, what stands out, and the next action. Stays in view while the checks scroll. */
function VerdictBand({ report, onConfigure, onAnother }: { report: Report; onConfigure: () => void; onAnother: () => void }) {
  const blockers = report.checks.filter((c) => c.status === "block");
  const warnings = report.checks.filter((c) => c.status === "warn");
  const { blocked, kind, title } = verdictOf(report);
  const why = blocked
    ? `This model cannot be converted.${blockers.some((c) => c.key === "tokenizer") ? " There is no override for the tokenizer rule." : ""}`
    : warnings.length > 0 ? warnings.map((c) => c.title).join(" · ") : "No problems found before conversion.";
  const { jobs, refreshJobs } = useApp();
  const { navigate } = useRouter();
  const [starting, setStarting] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const plan = defaults(report);
  const name = targetName(report, plan);
  const busy = jobs.find((j) => j.status === "queued" || j.status === "running");
  // Only where there is nothing to weigh up: a warning is a reason to look at the settings first.
  const changed = !blocked && loadDraft(report) !== null; // settings of the user's own are waiting in Configure, so don't offer to skip them
  const quick = kind === "ok" && !report.requires_opt_in && !changed && TARGET_RE.test(name);
  const convertNow = async () => {
    setStarting(true);
    setRefused(null);
    try {
      const job = await api.start(toRequest(report, plan));
      clearRetry();
      dropDraft(report.model_id);
      await refreshJobs();
      navigate(`/jobs/${job.id}`);
    } catch (e) {
      setRefused(e instanceof ApiError ? e.message : "Could not start the conversion.");
      setStarting(false);
    }
  };
  return (
    <>
    <div className={`verdict-band ${kind}`}>
      <Icon name={blocked ? "block" : kind === "warn" ? "warn" : "check"} />
      <div className="vb-body">
        <div className="vb-t">{title}</div>
        <div className="vb-s">{blocked ? <><b>{blockers.map((c) => c.title).join(" · ")}.</b> {why}</> : why}</div>
      </div>
      {blocked ? <div className="vb-go"><Button onClick={onAnother}>Check another model</Button></div> : (
        <div className="vb-go">
          <Button variant={quick ? "secondary" : "primary"} disabled={starting} onClick={onConfigure}>Configure {!quick && <Icon name="arrow" />}</Button>
          {quick && <Button variant="primary" disabled={starting || busy !== undefined} aria-describedby="quick-note" onClick={() => void convertNow()}>{starting ? "Starting…" : "Convert now"} <Icon name="arrow" /></Button>}
        </div>
      )}
    </div>
    {quick && (
      <div className="quick-note" id="quick-note">
        {busy
          ? <>Convert now is available once <button type="button" className="linkish" onClick={() => navigate(`/jobs/${busy.id}`)}>{busy.request.target_name}</button> has finished.</>
          : <>Convert now uses the standard settings and names the model <b>{name}</b>.</>}
      </div>
    )}
    {changed && <div className="quick-note">The settings you changed for this model are still there. Configure picks up where you left off.</div>}
    {refused && <div className="quick-refused"><Callout kind="danger" title="Could not start">{refused}</Callout></div>}
    </>
  );
}

function Detail({ report, onConfigure, onAnother }: { report: Report; onConfigure: () => void; onAnother: () => void }) {
  const t = report.tokenizer;
  return (
    <div className="arrive">
      <div className="detail-top">
        <div className="detail-head">
          <div>
            <div className="dh-name">{report.model_id}</div>
            <div className="dh-author">
              {report.author ?? "Hugging Face"} · {report.license ?? "license not declared"} ·{" "}
              <a href={report.hf_url} target="_blank" rel="noopener noreferrer">View on Hugging Face</a>
            </div>
          </div>
          {report.preconfigured === true && <PreconfiguredChip />}
        </div>
        <VerdictBand report={report} onConfigure={onConfigure} onAnother={onAnother} />
      </div>
      <div className="mini-band">
        <div className="m"><div className="l">Dim (est.)</div><div className="v">{report.estimates.dimensions ?? "?"}</div></div>
        <div className="m"><div className="l">Tokens</div><div className="v">{report.estimates.max_tokens ?? "?"}</div></div>
        <div className="m"><div className="l">Size</div><div className="v">{formatBytes(report.estimates.size_bytes)}</div></div>
        <div className="m"><div className="l">↓ 30d</div><div className="v">{compactNumber(report.downloads)}</div></div>
      </div>
      <div className="checks">
        {sortChecks(report.checks).map((c) => (
          <div className={`check ${c.status}`} key={c.key} role={c.status === "block" ? "alert" : undefined}>
            <CheckIcon status={c.status} />
            <div className="c-body">
              <div className="c-t">
                {c.title}
                {c.status === "block" && <span className="c-tag">Blocks conversion</span>}
                {c.status === "warn" && <span className="c-tag">Warning</span>}
              </div>
              <div className="c-d">
                {c.detail}
                {c.link_text && c.link_url && (
                  <>
                    {" "}
                    <a href={c.link_url} target="_blank" rel="noopener noreferrer">{c.link_text}</a>
                  </>
                )}
                {c.key === "custom_code" && (
                  <>
                    {" "}
                    <CustomCodeMoreInfo />
                    {(report.custom_code?.length ?? 0) > 0 && (
                      <details className="code-review">
                        <summary>{report.custom_code!.length === 1 ? "The code file to review" : `The ${report.custom_code!.length} code files to review`}</summary>
                        <CustomCodeFiles files={report.custom_code!} />
                      </details>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className="tok-line">
        Supported tokenizers come from{" "}
        <a href={t.docs_url} target="_blank" rel="noopener noreferrer">Oracle's documentation</a> (checked {t.docs_last_verified}).
      </div>
    </div>
  );
}

function without(c: Record<string, Report>, ids: string[]): Record<string, Report> {
  return Object.fromEntries(Object.entries(c).filter(([id]) => !ids.includes(id)));
}

/** Before anything is picked: what happens from here, so the first visit needs no manual. */
function Welcome() {
  return (
    <div className="welcome">
      <h2>From a model's name to vectors in your database</h2>
      <ol>
        <li><b>Check.</b> Reads the model's files on Hugging Face and tells you whether Oracle can load it. Takes seconds and downloads no weights.</li>
        <li><b>Convert.</b> Turns it into an ONNX file on this machine. Usually a few minutes, and you can leave the page.</li>
        <li><b>Load.</b> Puts it in your Oracle database for you, or gives you the bundle and the exact commands.</li>
      </ol>
      <p>Nothing in particular in mind? Pick any model in the list to see what a check looks like.</p>
    </div>
  );
}

/** What the check looks at, while it runs. The answers all arrive together, so nothing is ticked early. */
const CHECKING = ["Model and its files", "Tokenizer family", "Architecture", "Custom code", "Size and license"];
function Checking({ id }: { id: string }) {
  return (
    <div className="checking">
      <div className="detail-head">
        <div>
          <div className="dh-name">{id}</div>
          <div className="dh-author">Reading its files on Hugging Face. No weights are downloaded.</div>
        </div>
        <span className="status running">Checking…</span>
      </div>
      <div className="sweep" />
      {CHECKING.map((label) => (
        <div className="checking-row" key={label}><span className="ring" /><span>{label}</span><Skeleton /></div>
      ))}
    </div>
  );
}
