import { useMemo, useState, type ReactNode } from "react";
import type { GuideStep, LoadGuide as Guide } from "../lib/types";
import { highlightSql } from "../lib/sql";
import { Button, Segmented } from "./ui";

/** What a field must look like before it is put into the SQL. Anything else leaves the placeholder in place. */
const VALID: Record<string, RegExp> = {
  "<YOUR_SCHEMA>": /^[A-Za-z][A-Za-z0-9_$#]{0,127}$/,
  "<SERVER_FOLDER>": /^\/[^'\n]*$/,
  "<BUCKET_URL>": /^https:\/\/[^'\s]+$/,
};

/** Text with `backticks` shown as inline code. */
function Rich({ text }: { text: string }) {
  return <>{text.split(/(`[^`]+`)/).map((part, i) => (part.startsWith("`") ? <span key={i} className="inline-code">{part.slice(1, -1)}</span> : part))}</>;
}

function CodeBlock({ code, lang, label, scroll }: { code: string; lang: string; label: string; scroll?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* the text stays selectable; nothing else to do */
    }
  };
  const body: ReactNode = lang === "sql" ? highlightSql(code).map((s, i) => (s.cls ? <span key={i} className={s.cls}>{s.text}</span> : s.text)) : code;
  return (
    <div className="guide-code">
      <Button variant="ghost" small className="copy-btn" onClick={copy} aria-label={`Copy: ${label}`}>{copied ? "Copied" : "Copy"}</Button>
      <div className={`note-block${scroll ? " scroll" : ""}`} tabIndex={0} aria-label={label}>{body}</div>
    </div>
  );
}

function Step({ n, step }: { n: number; step: GuideStep }) {
  return (
    <li className="guide-step">
      <span className="sn" aria-hidden="true">{n}</span>
      <div className="guide-body">
        <div className="guide-title">{step.title} <span className="guide-who">{step.who}</span></div>
        <p><Rich text={step.text} /></p>
        {step.code && <CodeBlock code={step.code} lang={step.lang} label={`Step ${n}, ${step.title}`} />}
        {step.links.length > 0 && (
          <div className="guide-links">
            {step.links.map((l) => <a key={l.url} href={l.url} target="_blank" rel="noopener noreferrer">{l.label}</a>)}
          </div>
        )}
      </div>
    </li>
  );
}

export function LoadGuide({ guide, metric, scripts = {} }: { guide: Guide; metric: string; scripts?: Record<string, string> }) {
  const [target, setTarget] = useState(guide.targets[0].id);
  const [values, setValues] = useState<Record<string, string>>({});
  const current = guide.targets.find((t) => t.id === target) ?? guide.targets[0];
  const fields = guide.fields.filter((f) => f.targets.includes(current.id));
  const fill = useMemo(
    () => (s: string) =>
      Object.entries(values).reduce((acc, [token, v]) => (VALID[token]?.test(v.trim()) ? acc.split(token).join(v.trim()) : acc), s),
    [values],
  );
  const steps = useMemo(() => current.steps.map((s) => ({ ...s, who: fill(s.who), text: fill(s.text), code: fill(s.code) })), [current, fill]);
  const script = current.script && scripts[current.script] !== undefined ? { name: current.script, text: fill(scripts[current.script]) } : null;

  return (
    <div className="content" style={{ marginBottom: 18 }}>
      <div className="section">
        <div className="section-h">Load it into Oracle</div>
        <p className="guide-intro">
          Follow these steps in order. Type your own values below and the commands fill themselves in. Everything here is also in
          the bundle's <span className="inline-code">README.md</span>, and each database's SQL in its own <span className="inline-code">.sql</span> file.
        </p>
        <Segmented
          label="Your database"
          value={current.id}
          options={guide.targets.map((t) => ({ value: t.id, label: t.label, sub: t.detail }))}
          onChange={setTarget}
        />
        <div className="guide-fields">
          {fields.map((f) => {
            const v = values[f.token] ?? "";
            const bad = v.trim() !== "" && !VALID[f.token]?.test(v.trim());
            return (
              <label key={f.token} className="field">
                <div className="field-label">{f.label}</div>
                <div className={`field-input${bad ? " invalid" : ""}`}>
                  <input value={v} placeholder={f.token} spellCheck={false} onChange={(e) => setValues({ ...values, [f.token]: e.target.value })} />
                </div>
              </label>
            );
          })}
        </div>
        <ol className="guide-steps">
          {steps.map((s, i) => <Step key={`${current.id}-${i}`} n={i + 1} step={s} />)}
        </ol>
        <p className="guide-note">
          Then use it in your own SQL with <span className="inline-code">VECTOR_EMBEDDING(...)</span> and{" "}
          <span className="inline-code">VECTOR_DISTANCE(..., {metric})</span>. These steps follow Oracle's documentation but have not yet been
          run against a live database; tell us if one fails.
        </p>
        {script && (
          <details className="full-script">
            <summary>Show the full script (<span className="inline-code">{script.name}</span>, also in the zip)</summary>
            <CodeBlock code={script.text} lang="sql" label={`${script.name} contents`} scroll />
          </details>
        )}
      </div>
    </div>
  );
}
