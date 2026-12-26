import { sanitizeTarget } from "./format";
import type { ConversionRequest, Job, Report } from "./types";

/** What the Configure form holds. The custom code opt-in is deliberately not part of it: it is given per conversion. */
export interface Draft {
  /** Null while the name still follows the model and quantization. */
  name: string | null;
  maxLen: string;
  normalize: boolean;
  quant: "none" | "int8";
  external: boolean;
  metric: string;
  lower: boolean;
  langs: string;
  smoke: string;
}

/** What a conversion uses when nothing is changed. Configure starts here, and Convert now sends exactly this. */
export function defaults(report: Report): Draft {
  const est = report.estimates;
  return {
    name: null, maxLen: String(Math.min(est.max_tokens ?? 512, 512)), normalize: true, quant: "none", external: true,
    metric: "COSINE", lower: est.do_lower_case ?? true, langs: "", smoke: "Hello, Oracle AI Database",
  };
}

export function fromRun(job: Job): Draft {
  const r = job.request;
  return {
    name: r.target_name === sanitizeTarget(r.model_id, r.quantization === "int8") ? null : r.target_name, maxLen: String(r.max_sequence_length), normalize: r.normalize, quant: r.quantization, external: r.external_data,
    metric: r.distance_metric, lower: r.do_lower_case, langs: r.languages.join(", "), smoke: r.smoke_text,
  };
}

export const targetName = (report: Report, d: Draft): string => d.name ?? sanitizeTarget(report.model_id, d.quant === "int8");
export const languageList = (langs: string): string[] => langs.split(/[\s,]+/).filter(Boolean);

export function toRequest(report: Report, d: Draft, optIn = false): ConversionRequest {
  return {
    model_id: report.model_id, target_name: targetName(report, d), max_sequence_length: Number(d.maxLen), normalize: d.normalize,
    quantization: d.quant, external_data: d.external, distance_metric: d.metric, do_lower_case: d.lower, languages: languageList(d.langs),
    smoke_text: d.smoke.trim(), trust_remote_code: report.requires_opt_in && optIn,
  };
}

// Unfinished settings, one per model, kept for this browser tab so stepping back or reloading loses nothing.
const KEY = "onnxforge.drafts";
type Drafts = Record<string, Draft>;

function readAll(): Drafts {
  try {
    const all: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "{}");
    return all && typeof all === "object" && !Array.isArray(all) ? (all as Drafts) : {};
  } catch {
    return {};
  }
}
function writeAll(all: Drafts): void {
  try { sessionStorage.setItem(KEY, JSON.stringify(all)); } catch { /* the form then simply starts from its defaults */ }
}

export function loadDraft(report: Report): Draft | null {
  const base = defaults(report);
  const d = readAll()[report.model_id];
  // Written by another version of the app: every field has to be there with the right type, or it isn't used.
  const same = d && typeof d === "object" && (Object.keys(base) as (keyof Draft)[]).every((k) => (k === "name" && d[k] === null) || typeof d[k] === (k === "name" ? "string" : typeof base[k]));
  return same ? d : null;
}
/** Keep the form as it is now. Standard settings are not kept, so a record always means the user changed something. */
export function saveDraft(report: Report, d: Draft): void {
  const base = defaults(report);
  if ((Object.keys(base) as (keyof Draft)[]).every((k) => d[k] === base[k])) return dropDraft(report.model_id);
  writeAll({ ...readAll(), [report.model_id]: d });
}
export function dropDraft(modelId: string): void {
  const all = readAll();
  delete all[modelId];
  writeAll(all);
}
