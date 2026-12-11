import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useApp } from "../app-context";
import { PageHeader, Shell } from "../components/Shell";
import { Button, Callout, CheckIcon, Icon, PreconfiguredChip, Skeleton, VerdictChip } from "../components/ui";
import { api, ApiError } from "../lib/api";
import { compactNumber, formatBytes, isModelId, relativeTime } from "../lib/format";
import { useRouter } from "../lib/router";
import type { FeaturedModel, Report } from "../lib/types";
import { CustomCodeFiles, CustomCodeMoreInfo } from "../components/CustomCode";

function activate(e: KeyboardEvent, fn: () => void) {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    fn();
  }
}

export function Models({ initialModel }: { initialModel: string | null }) {
  const { report, setReport } = useApp();
  const { navigate } = useRouter();
  const [featured, setFeatured] = useState<FeaturedModel[]>([]);
  const [input, setInput] = useState(initialModel ?? "");
  const [checked, setChecked] = useState<Record<string, Report>>(() => (report ? { [report.model_id]: report } : {}));
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requested = useRef<string | null>(null);

  useEffect(() => {
    api.featured().then((r) => setFeatured(r.models)).catch(() => setFeatured([]));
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
  }, []);

  const check = useCallback(
    async (rawId: string) => {
      const id = rawId.trim();
      setError(null);
      if (!isModelId(id)) {
        setError("That does not look like a Hugging Face model id. Use the form organisation/model-name.");
        return;
      }
      setLoading(id);
      try {
        const r = await api.eligibility(id);
        setChecked((c) => ({ [id]: { ...r, checked_at: new Date().toISOString() }, ...without(c, [id]) })); // newest first, as the server keeps it
        setReport(r);
      } catch (e) {
        setReport(null);
        setError(e instanceof ApiError ? e.message : "The check failed.");
      } finally {
        setLoading(null);
      }
    },
    [setReport],
  );

  useEffect(() => {
    if (initialModel && requested.current !== initialModel) {
      requested.current = initialModel;
      void check(initialModel);
    }
  }, [initialModel, check]);

  const featuredIds = new Set(featured.map((f) => f.id));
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
      setError(e instanceof ApiError ? `Could not remove it from the list: ${e.message}` : "Could not remove it from the list.");
    }
  };

  const row = (id: string, meta: string, r: Report | undefined) => (
    <div
      key={id}
      className={`record${report?.model_id === id ? " selected" : ""}`}
      role="button"
      tabIndex={0}
      aria-pressed={report?.model_id === id}
      onClick={() => (r ? (setReport(r), setError(null)) : (setInput(id), void check(id)))}
      onKeyDown={(e) => activate(e, () => (r ? (setReport(r), setError(null)) : (setInput(id), void check(id))))}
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
        {loading === id ? <span className="status neutral">Checking…</span> : r ? <VerdictChip verdict={r.verdict} /> : <span className="status neutral">Not checked</span>}
        <Icon name="arrow" className="chev-right" />
      </div>
    </div>
  );

  return (
    <Shell active="models">
      <PageHeader
        crumbs={["Models", "Check"]}
        title="Convert an embedding model for Oracle"
        sub="Enter a Hugging Face embedding model id. ONNX Forge checks whether Oracle can load it, then converts it to an ONNX bundle. A model is eligible only if its tokenizer is one Oracle documents as supported."
      />
      <div className="workspace">
        <div className="split-layout">
          <div className="list-pane">
            <form
              className="toolbar"
              onSubmit={(e) => {
                e.preventDefault();
                void check(input);
              }}
            >
              <label className="search">
                <Icon name="search" />
                <input
                  aria-label="Hugging Face model id"
                  placeholder="organisation/model-name"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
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
                <Callout kind="danger" title="Could not check this model">{error}</Callout>
              </div>
            )}
            <div className="group-label">Featured shortcuts</div>
            {featured.length === 0 && <div style={{ padding: "6px 16px 14px" }}><Skeleton width="60%" /></div>}
            {featured.map((f) => row(f.id, f.summary, checked[f.id]))}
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

          <div className="detail-pane" aria-live="polite">
            {loading && !report ? (
              <div style={{ padding: 22, display: "grid", gap: 14 }}>
                <Skeleton width="55%" /><Skeleton /><Skeleton width="80%" /><Skeleton width="70%" />
              </div>
            ) : report ? (
              <Detail report={report} onConfigure={() => navigate("/configure")} />
            ) : (
              <div className="detail-empty">
                <Icon name="grid" />
                <div>Pick a featured model or type an id, then press <b>Check model</b>.</div>
              </div>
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

function Detail({ report, onConfigure }: { report: Report; onConfigure: () => void }) {
  const blocked = report.verdict === "not_eligible";
  const t = report.tokenizer;
  return (
    <>
      <div className="detail-head">
        <div>
          <div className="dh-name">{report.model_id}</div>
          <div className="dh-author">{report.author ?? "Hugging Face"} · {report.license ?? "license not declared"}</div>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
          <VerdictChip verdict={report.verdict} />
          {report.preconfigured === true && <PreconfiguredChip />}
        </div>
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
                    <CustomCodeFiles files={report.custom_code ?? []} />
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
      {blocked && (
        <div className="verdict-note">
          This model cannot be converted. There is no override for the tokenizer rule.
        </div>
      )}
      <div className="detail-foot">
        <a className="btn btn-secondary btn-sm" href={report.hf_url} target="_blank" rel="noopener noreferrer">View on Hugging Face</a>
        <Button variant="primary" small disabled={blocked} onClick={onConfigure}>
          Configure conversion <Icon name="arrow" />
        </Button>
      </div>
    </>
  );
}

function without(c: Record<string, Report>, ids: string[]): Record<string, Report> {
  return Object.fromEntries(Object.entries(c).filter(([id]) => !ids.includes(id)));
}
