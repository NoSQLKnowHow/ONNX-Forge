import { clearToken } from "./token";
import type { CacheUsage, ConversionRequest, DbImportResult, FeaturedModel, Job, JobEvent, Report, Session, Settings } from "./types";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

let token = "";
let onUnauthorized: () => void = () => {};

export function configureApi(t: string, unauthorized: () => void): void {
  token = t;
  onUnauthorized = unauthorized;
}

// Whether the server answered the last time it was asked. A refusal is an answer; no reply at all is not.
let online = true;
const watchers = new Set<(online: boolean) => void>();
export const isOnline = (): boolean => online;
export function onConnection(fn: (online: boolean) => void): () => void {
  watchers.add(fn);
  return () => { watchers.delete(fn); };
}
function heard(answered: boolean): void {
  if (answered === online) return;
  online = answered;
  watchers.forEach((fn) => fn(answered));
}

function headers(json = false): HeadersInit {
  const h: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (json) h["Content-Type"] = "application/json";
  return h;
}

async function parseError(res: Response): Promise<ApiError> {
  try {
    const body = await res.json();
    const e = body?.error;
    return new ApiError(res.status, String(e?.code ?? "error"), String(e?.message ?? res.statusText), e?.details ?? {});
  } catch {
    return new ApiError(res.status, "error", res.statusText || "Request failed");
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method, headers: headers(body !== undefined), body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    heard(false);
    throw new ApiError(0, "network", "Could not reach the ONNX Forge server.");
  }
  heard(true);
  if (res.status === 401) {
    clearToken();
    onUnauthorized();
    throw new ApiError(401, "unauthorized", "The access token was not accepted.");
  }
  if (!res.ok) throw await parseError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  session: () => request<Session>("GET", "/api/session"),
  settings: () => request<Settings>("GET", "/api/settings"),
  patchSettings: (patch: Record<string, unknown>) => request<Settings>("PATCH", "/api/settings", patch),
  /** Validate a typed token (not saved), else the saved one; with neither, only check that Hugging Face is reachable. */
  testHf: (hfToken?: string) =>
    request<{ ok: boolean; message: string; account: string | null }>("POST", "/api/settings/test-hf", hfToken ? { hf_token: hfToken } : undefined),
  cache: () => request<CacheUsage>("GET", "/api/cache"),
  /** Delete every downloaded model. Refused (409) while a conversion runs. */
  clearCache: () => request<CacheUsage>("DELETE", "/api/cache"),
  featured: () => request<{ models: FeaturedModel[] }>("GET", "/api/featured"),
  eligibility: (model_id: string) => request<Report>("POST", "/api/eligibility", { model_id }),
  /** Models checked before, newest first; remembered on the server. */
  checked: () => request<{ models: Report[] }>("GET", "/api/checked"),
  forgetChecked: (model_id: string) => request<void>("DELETE", `/api/checked/${model_id.split("/").map(encodeURIComponent).join("/")}`),
  forgetNotEligible: () => request<{ removed: number }>("DELETE", "/api/checked?verdict=not_eligible"),
  start: (req: ConversionRequest) => request<Job>("POST", "/api/conversions", req),
  jobs: () => request<{ jobs: Job[]; running_job: string | null }>("GET", "/api/conversions"),
  job: (id: string) => request<Job>("GET", `/api/conversions/${id}`),
  cancel: (id: string) => request<{ ok: boolean }>("POST", `/api/conversions/${id}/cancel`),
  remove: (id: string) => request<void>("DELETE", `/api/conversions/${id}`),
  ticket: (id: string) => request<{ ticket: string; expires_in: number }>("POST", `/api/conversions/${id}/download-ticket`),
  /** The wallet (base64 .zip) is used for this import only; the server deletes it as soon as the import ends. */
  importDb: (id: string, password: string, wallet?: { zip: string; password?: string }) =>
    request<DbImportResult>("POST", `/api/conversions/${id}/import`, {
      password,
      ...(wallet ? { wallet_zip: wallet.zip, ...(wallet.password ? { wallet_password: wallet.password } : {}) } : {}),
    }),
};

/** Start a bundle download using a short-lived single-use ticket. */
export async function downloadBundle(jobId: string): Promise<void> {
  const { ticket } = await api.ticket(jobId);
  window.location.assign(`/api/download/${encodeURIComponent(ticket)}`);
}

/** Parse a server-sent-events byte stream. Exported for tests. */
export function parseSse(buffer: string): { events: JobEvent[]; rest: string } {
  const events: JobEvent[] = [];
  const parts = buffer.split("\n\n");
  const rest = parts.pop() ?? "";
  for (const part of parts) {
    const data = part
      .split("\n")
      .filter((l) => l.startsWith("data: "))
      .map((l) => l.slice(6))
      .join("");
    if (!data) continue;
    try {
      events.push(JSON.parse(data) as JobEvent);
    } catch {
      /* ignore a malformed frame */
    }
  }
  return { events, rest };
}

/** Stream job events with fetch so the Authorization header can be used (EventSource cannot set headers). */
export async function streamEvents(jobId: string, after: number, onEvent: (e: JobEvent) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch(`/api/conversions/${jobId}/events?after=${after}`, { headers: headers(), signal });
  if (res.status === 401) {
    clearToken();
    onUnauthorized();
    return;
  }
  if (!res.ok || !res.body) throw await parseError(res);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parsed = parseSse(buffer);
    buffer = parsed.rest;
    parsed.events.forEach(onEvent);
  }
}

export const RECONNECT_DELAYS_MS = [1000, 2000, 5000];

/**
 * Follow a job's events until it ends, calling onEvent once per event in order.
 * If the connection drops while the job is still queued or running (or the server
 * can't be reached), reconnect from the last event seen, backing off through
 * `delays` and staying on the last one. If it dropped as the job ended, make one
 * last pass so the final lines aren't lost. Resolves when the job is over, when
 * the server refuses (404, 401...), or when the signal aborts.
 */
export async function followEvents(
  jobId: string, onEvent: (e: JobEvent) => void, signal: AbortSignal, delays: number[] = RECONNECT_DELAYS_MS,
): Promise<void> {
  let last = 0;
  let failures = 0;
  let caughtUp = false;
  for (;;) {
    let finished = false;
    try {
      await streamEvents(jobId, last, (e) => {
        if (e.type === "done") finished = true;
        if (e.seq <= last) return; // already shown before a reconnect
        last = e.seq;
        failures = 0;
        onEvent(e);
      }, signal);
    } catch {
      /* dropped or refused: decide below whether to try again */
    }
    if (signal.aborted || finished) return;
    const active = await stillActive(jobId);
    if (signal.aborted) return;
    if (active) {
      if (!(await pause(delays[Math.min(failures++, delays.length - 1)], signal))) return;
    } else if (caughtUp) {
      return;
    } else {
      caughtUp = true;
    }
  }
}

/**
 * True while the job is queued or running. Also true when the server can't be
 * reached or answers 5xx (a restart, a proxy in between), so we keep trying;
 * false on a 4xx such as 404 or 401, which another attempt won't change.
 */
async function stillActive(jobId: string): Promise<boolean> {
  try {
    const job = await api.job(jobId);
    return job.status === "queued" || job.status === "running";
  } catch (e) {
    return !(e instanceof ApiError) || e.status === 0 || e.status >= 500;
  }
}

/** Wait ms, or stop early when the signal aborts. Resolves true if the wait ran its course. */
function pause(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    const stop = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve(true);
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

export async function fetchAllEvents(jobId: string): Promise<JobEvent[]> {
  const out: JobEvent[] = [];
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    await streamEvents(jobId, 0, (e) => out.push(e), ctl.signal);
  } catch {
    /* return what arrived */
  } finally {
    clearTimeout(timer);
  }
  return out;
}
