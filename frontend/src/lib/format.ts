const SMALL = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

/** A count as a word in running text ("five"), or digits above ten. */
export function countWord(n: number): string {
  return SMALL[n] ?? String(n);
}

export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return "unknown";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

export function compactNumber(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k`;
  return String(n);
}

export function durationSeconds(start: string | null, end: string | null): number | null {
  if (!start || !end) return null;
  const s = Date.parse(start);
  const e = Date.parse(end);
  return Number.isFinite(s) && Number.isFinite(e) && e >= s ? (e - s) / 1000 : null;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null) return "-";
  const total = Math.round(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function longDuration(seconds: number | null): string {
  if (seconds === null) return "a moment";
  const total = Math.round(seconds);
  if (total < 60) return `${total} second${total === 1 ? "" : "s"}`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m} minute${m === 1 ? "" : "s"}${s ? ` ${s} second${s === 1 ? "" : "s"}` : ""}`;
}

export function relativeTime(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? "Yesterday" : `${d} days ago`;
}

export function shortAge(iso: string, now: number = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return "now";
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${MONTHS[d.getMonth()]} ${d.getDate()} · ${hh}:${mm}`;
}

/** "Today", "Yesterday", or "Tuesday, Dec 22" (with the year when it isn't this one), in the browser's own time zone. */
export function dayLabel(iso: string, now: number = Date.now()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const today = new Date(now);
  const midnight = (x: Date) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate());
  const ago = (midnight(today) - midnight(d)) / 86400000;
  if (ago === 0) return "Today";
  if (ago === 1) return "Yesterday";
  const weekday = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][d.getDay()];
  return `${weekday}, ${MONTHS[d.getMonth()]} ${d.getDate()}${d.getFullYear() === today.getFullYear() ? "" : ` ${d.getFullYear()}`}`;
}

export function clockTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

/** Same rule as the server: simple uppercase Oracle identifier. */
export const TARGET_RE = /^[A-Z][A-Z0-9_$#]{0,127}$/;
const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;

/** Same rule as the server: optional "org/" prefix, then a name. Checked piecewise so no regex can backtrack badly. */
export function isModelId(value: string): boolean {
  if (value.length > 200 || value.includes("..")) return false;
  const parts = value.split("/");
  return parts.length <= 2 && parts.every((p) => SEGMENT_RE.test(p));
}

/** Language codes such as en, fra, pt-BR. */
export function isLangCode(value: string): boolean {
  const parts = value.split("-");
  if (parts.length > 2) return false;
  const [lang, region] = parts;
  return /^[A-Za-z]{2,3}$/.test(lang) && (region === undefined || /^[A-Za-z0-9]{2,8}$/.test(region));
}

/** What to say under the measured output length. "L2 verified" only when it really is 1.0 and normalization was asked for. */
export function normNote(norm: number | undefined, normalize: boolean): { text: string; ok: boolean } {
  if (norm === undefined) return { text: "not measured", ok: false };
  const unit = Math.abs(norm - 1) <= 0.01;
  if (normalize) return unit ? { text: "L2 verified", ok: true } : { text: "expected 1.0: not normalized?", ok: false };
  return { text: unit ? "L2 off, unit length" : "L2 off", ok: false };
}

/** The model file OML4Py writes, which sits inside the downloaded bundle: a .zip with external data, else a single .onnx. */
export function modelFileName(target: string, externalData: boolean): string {
  return `${target}.${externalData ? "zip" : "onnx"}`;
}

export function sanitizeTarget(modelId: string, int8: boolean): string {
  const suffix = int8 ? "_INT8" : "";
  let base = (modelId.split("/").pop() ?? modelId).replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase();
  if (!base || !/^[A-Z]/.test(base)) base = `M_${base}`.replace(/_+$/, "");
  base = base.slice(0, 128 - suffix.length).replace(/_+$/, "");
  return base + suffix;
}

/** What went wrong in a few words. The server's message explains it; the code is shown small, for a bug report. */
export const FAILURE: Record<string, string> = {
  timeout: "It ran out of time",
  missing_package: "A Python package is missing",
  dry_run_failed: "The tokenizer could not be loaded",
  validation_failed: "The output did not pass its checks",
  converter_unavailable: "The converter is not installed",
  interrupted: "ONNX Forge restarted during the run",
  worker_failed: "The converter stopped unexpectedly",
  conversion_failed: "OML4Py could not convert this model",
};

/** What to do about a failure, where that is known, and whether the same run could go better a second time. */
export function whatNext(error: { code: string; message: string } | null): { text?: string; again: boolean } {
  switch (error?.code) {
    case "interrupted": return { text: "Nothing was wrong with the model. Try again starts it over with the same settings.", again: true };
    case "missing_package":
    case "converter_unavailable": return { text: "Trying again gives the same result until the image has been rebuilt.", again: false };
    case "worker_failed":
      return /exit code (-9|137)\b/.test(error.message)
        ? { text: "This exit code usually means the machine ran out of memory. Close other programs or give the container more memory, then try again.", again: true }
        : { again: true };
    case "conversion_failed":
    case "validation_failed": return { text: "The log below shows what the converter reported. Copy log takes all of it, for a bug report.", again: true };
    default: return { again: true };
  }
}

/** The one way the screens name a model's precision. */
export function precision(q: "none" | "int8"): string {
  return q === "int8" ? "Int8" : "FP32";
}
