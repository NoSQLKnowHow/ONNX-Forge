import { useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode, type Ref } from "react";
import type { CheckStatus, JobStatus, Verdict } from "../lib/types";

/* ---------- icons (paths from the mockup's sprite) ---------- */
type IconName =
  | "check" | "warn" | "block" | "search" | "chevron-down" | "download" | "history" | "settings" | "grid"
  | "arrow" | "moon" | "sun" | "star" | "x" | "dot" | "info" | "home" | "pause" | "play" | "sound" | "mute";

const S = { fill: "none", stroke: "currentColor", strokeLinecap: "round", strokeLinejoin: "round" } as const;
const ICONS: Record<IconName, { props: Record<string, unknown>; body: ReactNode }> = {
  check: { props: { ...S, strokeWidth: 2 }, body: <polyline points="3.5 8.5 6.5 11.5 12.5 4.5" /> },
  warn: {
    props: { ...S, strokeWidth: 1.6 },
    body: (<><path d="M8 2 L14.5 13.5 L1.5 13.5 Z" /><line x1="8" y1="6.5" x2="8" y2="9.5" /><circle cx="8" cy="11.5" r="0.6" fill="currentColor" /></>),
  },
  block: { props: { fill: "none", stroke: "currentColor", strokeWidth: 1.6 }, body: (<><circle cx="8" cy="8" r="6" /><line x1="4" y1="4" x2="12" y2="12" /></>) },
  search: { props: { ...S, strokeWidth: 1.6 }, body: (<><circle cx="7" cy="7" r="4.5" /><line x1="10.5" y1="10.5" x2="14" y2="14" /></>) },
  "chevron-down": { props: { ...S, strokeWidth: 1.8 }, body: <polyline points="3.5 6 8 10.5 12.5 6" /> },
  download: { props: { ...S, strokeWidth: 1.6 }, body: (<><line x1="8" y1="2.5" x2="8" y2="10.5" /><polyline points="4.5 7 8 10.5 11.5 7" /><line x1="3" y1="13.5" x2="13" y2="13.5" /></>) },
  history: { props: { ...S, strokeWidth: 1.5 }, body: (<><path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9" /><polyline points="2 3 2 6 5 6" /><polyline points="8 5 8 8 10.5 9.5" /></>) },
  settings: {
    props: { ...S, strokeWidth: 1.4 },
    body: (<><circle cx="8" cy="8" r="2.2" /><path d="M8 1.5v1.8M8 12.7v1.8M14.5 8h-1.8M3.3 8H1.5M12.6 3.4l-1.3 1.3M4.7 11.3l-1.3 1.3M12.6 12.6l-1.3-1.3M4.7 4.7 3.4 3.4" /></>),
  },
  grid: { props: { fill: "none", stroke: "currentColor", strokeWidth: 1.5 }, body: (<><rect x="2" y="2" width="5" height="5" rx="1" /><rect x="9" y="2" width="5" height="5" rx="1" /><rect x="2" y="9" width="5" height="5" rx="1" /><rect x="9" y="9" width="5" height="5" rx="1" /></>) },
  arrow: { props: { ...S, strokeWidth: 1.6 }, body: (<><line x1="3" y1="8" x2="12" y2="8" /><polyline points="8 4 12 8 8 12" /></>) },
  moon: { props: { fill: "none", stroke: "currentColor", strokeWidth: 1.4 }, body: <path d="M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5z" /> },
  sun: { props: { ...S, strokeWidth: 1.4 }, body: (<><circle cx="8" cy="8" r="3" /><path d="M8 1v1.5M8 13.5V15M15 8h-1.5M2.5 8H1M12.9 3.1l-1 1M4.1 11.9l-1 1M12.9 12.9l-1-1M4.1 4.1l-1-1" /></>) },
  star: { props: { fill: "currentColor" }, body: <path d="M8 1.5l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.3 4.2 13.3l.7-4.3-3.1-3 4.3-.6z" /> },
  home: { props: { ...S, strokeWidth: 1.5 }, body: (<><path d="M2 5h9.5c1.4 0 2.5-.6 3-1.5v3.2c0 1-1.6 1.8-3.5 1.8H9.5v2l2 2.5h-7l2-2.5v-2C4 8.5 2.5 7 2 5z" /></>) },
  pause: { props: { ...S, strokeWidth: 1.8 }, body: (<><line x1="5.5" y1="3.5" x2="5.5" y2="12.5" /><line x1="10.5" y1="3.5" x2="10.5" y2="12.5" /></>) },
  play: { props: { ...S, strokeWidth: 1.5 }, body: <path d="M4.5 3l8 5-8 5z" /> },
  sound: { props: { ...S, strokeWidth: 1.5 }, body: (<><path d="M2.5 6h2.5l3-2.5v9L5 10H2.5z" /><path d="M10.5 6a3 3 0 0 1 0 4M12.5 4.2a5.5 5.5 0 0 1 0 7.6" /></>) },
  mute: { props: { ...S, strokeWidth: 1.5 }, body: (<><path d="M2.5 6h2.5l3-2.5v9L5 10H2.5z" /><line x1="10.5" y1="6.2" x2="14" y2="9.8" /><line x1="14" y1="6.2" x2="10.5" y2="9.8" /></>) },
  x: { props: { ...S, strokeWidth: 1.6 }, body: (<><line x1="4" y1="4" x2="12" y2="12" /><line x1="12" y1="4" x2="4" y2="12" /></>) },
  dot: { props: { fill: "currentColor" }, body: <circle cx="8" cy="8" r="2.5" /> },
  info: { props: { fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round" }, body: (<><circle cx="8" cy="8" r="6" /><line x1="8" y1="7.2" x2="8" y2="11" /><circle cx="8" cy="5" r="0.5" fill="currentColor" /></>) },
};

export function Icon({ name, className }: { name: IconName; className?: string }) {
  const def = ICONS[name];
  return (
    <svg viewBox="0 0 16 16" className={className} aria-hidden="true" focusable="false" {...def.props}>
      {def.body}
    </svg>
  );
}

/** The Oracle oval O, from the mockup. The red is the only use of Oracle Red in the UI. */
export function OracleO({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 32" className={className} role="img" aria-label="Oracle">
      <path
        fill="var(--oracle-red)"
        d="M20.4 4C11.9 4 5 10.3 5 18s6.9 14 15.4 14h23.2C52.1 32 59 25.7 59 18S52.1 4 43.6 4H20.4zm0 6h23.2c4.8 0 8.4 3.6 8.4 8s-3.6 8-8.4 8H20.4C15.6 26 12 22.4 12 18s3.6-8 8.4-8z"
      />
    </svg>
  );
}

/* ---------- rich, interactive tooltip (pure CSS, keyboard accessible) ---------- */
export function Help({
  label,
  children,
  up = false,
  right = false,
  wide = false,
}: {
  label: ReactNode;
  children: ReactNode;
  up?: boolean;
  right?: boolean;
  /** A larger bubble for longer explanations; it scrolls if taller than the window. */
  wide?: boolean;
}) {
  // Escape closes the bubble without moving the focus; leaving the label arms it again.
  const [shut, setShut] = useState(false);
  const arm = () => setShut(false);
  return (
    <span onKeyDown={(e) => e.key === "Escape" && setShut(true)} onBlur={arm} onMouseEnter={arm} className={`help${shut ? " shut" : ""}${up ? " tip-up" : ""}${right ? " tip-right" : ""}${wide ? " tip-wide" : ""}`} tabIndex={0}>
      {label} <span className="q" aria-hidden="true">?</span>
      <span className="tip" role="tooltip">{children}</span>
    </span>
  );
}

export function DocLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <>
      <span className="tip-div" />
      <span className="tip-doc">Oracle docs</span>
      <p><a href={href} target="_blank" rel="noopener noreferrer">{children}</a></p>
    </>
  );
}

/* ---------- status chips ---------- */
export function VerdictChip({ verdict }: { verdict: Verdict }) {
  if (verdict === "eligible") return <span className="status ok"><Icon name="check" />Eligible</span>;
  if (verdict === "eligible_with_warnings") return <span className="status warn"><Icon name="warn" />Eligible, review</span>;
  return <span className="status block"><Icon name="block" />Not eligible</span>;
}

export function PreconfiguredChip() {
  return <span className="status preconfigured"><Icon name="star" />Preconfigured</span>;
}

export function JobChip({ status, evicted }: { status: JobStatus; evicted?: boolean }) {
  if (status === "completed" && evicted) return <span className="status neutral"><Icon name="history" />Bundle removed</span>;
  if (status === "completed") return <span className="status ok"><Icon name="check" />Completed</span>;
  if (status === "failed") return <span className="status block"><Icon name="block" />Failed</span>;
  if (status === "cancelled") return <span className="status neutral"><Icon name="x" />Cancelled</span>;
  return <span className="status running"><Icon name="dot" />Running</span>;
}

export function CheckIcon({ status }: { status: CheckStatus }) {
  if (status === "pass") return <Icon name="check" className="ci ok" />;
  if (status === "warn") return <Icon name="warn" className="ci warn" />;
  if (status === "block") return <Icon name="block" className="ci block" />;
  return <Icon name="info" className="ci" />;
}

/* ---------- form primitives ---------- */
export function Segmented<T extends string>({
  value, options, onChange, label,
}: {
  value: T;
  options: { value: T; label: string; sub?: string; rec?: boolean; disabled?: boolean }[];
  onChange: (v: T) => void;
  label: string;
}) {
  // One Tab stop for the group; the arrow keys choose, as in any set of radio buttons.
  const move = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
    let n = i;
    do n = (n + by + options.length) % options.length; while (options[n].disabled && n !== i);
    if (n === i) return;
    onChange(options[n].value);
    (e.currentTarget.parentElement?.children[n] as HTMLElement | undefined)?.focus();
  };
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          tabIndex={value === o.value ? 0 : -1}
          onKeyDown={(e) => move(e, i)}
          aria-checked={value === o.value}
          disabled={o.disabled}
          className={`seg${value === o.value ? " active" : ""}`}
          onClick={() => onChange(o.value)}
        >
          {o.rec && <span className="rec">Rec</span>}
          {o.label}
          {o.sub && <span className="seg-sub">{o.sub}</span>}
        </button>
      ))}
    </div>
  );
}

/** Tabs with the keyboard behaviour screen readers expect: arrow keys move between tabs, Home and End jump. */
export function Tabs<T extends string>({
  value, options, onChange, label, idPrefix,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
  idPrefix: string;
}) {
  const move = (e: KeyboardEvent, i: number) => {
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: options.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    const o = options[(next + options.length) % options.length];
    onChange(o.value);
    document.getElementById(`${idPrefix}-tab-${o.value}`)?.focus();
  };
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {options.map((o, i) => (
        <button
          key={o.value}
          id={`${idPrefix}-tab-${o.value}`}
          type="button"
          role="tab"
          aria-selected={value === o.value}
          aria-controls={`${idPrefix}-panel`}
          tabIndex={value === o.value ? 0 : -1}
          className={`tab${value === o.value ? " active" : ""}`}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => move(e, i)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={`toggle${on ? "" : " off"}`} onClick={() => onChange(!on)} />;
}

export function Callout({ kind, title, children }: { kind: "warn" | "danger" | "info"; title?: string; children: ReactNode }) {
  return (
    <div className={`callout ${kind}`} role={kind === "danger" ? "alert" : "status"}>
      <Icon name={kind === "info" ? "info" : "warn"} />
      <div>
        {title && <div className="co-t">{title}</div>}
        {children}
      </div>
    </div>
  );
}

export function Button({ variant = "secondary", small, icon, children, ...rest }: {
  variant?: "primary" | "secondary" | "ghost" | "danger"; small?: boolean; icon?: IconName; children: ReactNode; ref?: Ref<HTMLButtonElement>;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...rest} className={`btn btn-${variant}${small ? " btn-sm" : ""}${rest.className ? ` ${rest.className}` : ""}`}>
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}

export function Skeleton({ width = "100%" }: { width?: string }) {
  return <div className="skeleton" style={{ width }} />;
}

export function MetricBand({ items }: { items: { label: string; value: ReactNode; sub?: string; ok?: boolean; warn?: boolean }[] }) {
  return (
    <div className="metric-band">
      {items.map((m) => (
        <div className="metric" key={m.label}>
          <div className="l">{m.label}</div>
          <div className={`v${m.ok ? " ok" : m.warn ? " warn" : ""}`}>{m.value}</div>
          {m.sub && <div className="sub">{m.sub}</div>}
        </div>
      ))}
    </div>
  );
}
