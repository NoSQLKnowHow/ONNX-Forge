import { useEffect, useRef, useState } from "react";
import { clockTime } from "../lib/format";
import type { Job, JobEvent } from "../lib/types";
import { Icon } from "./ui";

export function LogRow({ e }: { e: JobEvent }) {
  const level = e.level ?? "INFO";
  return (
    <div className={`log-row${level === "ERROR" ? " row-error" : level === "WARN" ? " row-warn" : ""}`}>
      <span className="ts">{clockTime(e.ts)}</span>
      <span className={`lv-${level.toLowerCase()}`}>{level}</span>
      <span className="msg">{e.msg}</span>
    </div>
  );
}

/** The log, in columns and under the step each line belongs to. It follows new lines until the reader scrolls up. */
export function LogView({ events, steps, tall }: { events: JobEvent[]; steps: Job["steps"]; tall?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [seen, setSeen] = useState<number | null>(null); // lines there were when the reader scrolled up; null while following
  const count = events.filter((e) => e.type === "log").length;
  const started = events.filter((e) => e.type === "log" || (e.type === "step" && e.status === "running"));
  const toEnd = () => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  useEffect(() => {
    if (following.current) toEnd();
  }, [events.length]);
  const onScroll = () => {
    const el = box.current;
    if (!el) return;
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 12;
    if (atEnd === following.current) return;
    following.current = atEnd;
    setSeen(atEnd ? null : count);
  };
  const fresh = seen === null ? 0 : count - seen;
  return (
    <div className="log-wrap">
      <div className={`log${tall ? " tall" : ""}`} ref={box} role="log" aria-label="Conversion log" tabIndex={0} onScroll={onScroll}>
        {count === 0 && <div className="muted">Waiting for output…</div>}
        {started.map((e) => {
          if (e.type === "log") return <LogRow key={e.seq} e={e} />;
          const i = steps.findIndex((s) => s.key === e.key);
          return i < 0 ? null : <div key={e.seq} className="log-step">Step {i + 1} · {steps[i].label}</div>;
        })}
      </div>
      {seen !== null && (
        <button type="button" className="log-end" onClick={toEnd}>
          {fresh > 0 ? `${fresh} new ${fresh === 1 ? "line" : "lines"}` : "Latest"} <Icon name="chevron-down" />
        </button>
      )}
    </div>
  );
}
