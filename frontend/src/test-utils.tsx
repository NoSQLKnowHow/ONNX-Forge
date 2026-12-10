// Shared fixtures for screen tests: a signed-in app state, sample records, and a fetch stand-in that
// answers by method and path.
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { vi } from "vitest";
import { AppCtx, type AppState } from "./app-context";
import { RouterProvider } from "./lib/router";
import type { Job, Report, Session, Settings } from "./lib/types";

export const TOKEN = "t".repeat(40);

export const session = (over: Partial<Session> = {}): Session => ({
  ok: true, version: "0.1.0", converter: "mock", mock: true, preconfigured_known: false,
  db_import_enabled: false, source_url: "https://example.invalid", running_job: null, retention_count: 5, ...over,
});

export const settings = (over: Partial<Settings> = {}): Settings => ({
  theme: "light", proxy_url: "", hf_token_set: false, hf_token_hint: "", cache_limit_gb: 10,
  db_import: { enabled: false, dsn: "", user: "", wallet_dir: "" }, ...over,
});

export const report = (over: Partial<Report> = {}): Report => ({
  model_id: "sentence-transformers/all-MiniLM-L12-v2", revision: "r".repeat(40), author: "sentence-transformers",
  license: "apache-2.0", downloads: 1, likes: 1, last_modified: null,
  hf_url: "https://huggingface.co/sentence-transformers/all-MiniLM-L12-v2",
  verdict: "eligible", requires_opt_in: false, preconfigured: null,
  tokenizer: { class: "BertTokenizer", family: "bert", inferred: false, supported_families: ["bert"], docs_url: "", docs_last_verified: "" },
  estimates: { dimensions: 384, max_tokens: 512, size_bytes: 133_000_000, do_lower_case: true },
  recommended_quantization: "none", checks: [], ...over,
});

export const job = (over: Partial<Job> = {}): Job => ({
  id: "a".repeat(32), status: "completed", mock: true, bundle_deleted: false, db_import: null, error: null,
  created_at: "2026-12-10T10:00:00.000Z", started_at: "2026-12-10T10:00:00.000Z", finished_at: "2026-12-10T10:01:00.000Z",
  steps: [], eligibility: report(), // real records always carry the eligibility report
  request: {
    model_id: "sentence-transformers/all-MiniLM-L12-v2", target_name: "ALL_MINILM_L12_V2", max_sequence_length: 256,
    normalize: true, quantization: "none", external_data: false, distance_metric: "COSINE", do_lower_case: true,
    languages: [], smoke_text: "hello", trust_remote_code: false,
  },
  result: {
    bundle_name: "ALL_MINILM_L12_V2_20261210-100100.zip", bundle_bytes: 3300, bundle_sha256: "b".repeat(64),
    artifact_name: "ALL_MINILM_L12_V2.onnx", artifact_bytes: 3000, artifact_sha256: "c".repeat(64),
    dimensions: 384, dimensions_source: "mock", smoke: { status: "skipped", reason: "mock" }, sql: "SELECT 1 FROM dual;",
  },
  ...over,
});

export function appState(over: Partial<AppState> = {}): AppState {
  return {
    session: session(), settings: settings(), jobs: [], theme: "light", report: null, setReport: () => {},
    refreshJobs: async () => {}, refreshSettings: async () => {}, refreshSession: async () => {}, setTheme: () => {}, logout: () => {},
    ...over,
  };
}

export function renderWithApp(ui: ReactNode, state: AppState = appState()) {
  return render(
    <RouterProvider>
      <AppCtx.Provider value={state}>{ui}</AppCtx.Provider>
    </RouterProvider>,
  );
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const apiError = (status: number, code: string, message: string) => json({ error: { code, message } }, status);

type Answer = Response | ((init: RequestInit, url: string) => Response | Promise<Response>);

/**
 * Stubs fetch. Each key is "METHOD /path" (query string ignored); of the keys the request's path starts
 * with, the longest answers. Anything unlisted fails the test loudly. Returns the mock for call checks.
 */
export function mockApi(routes: Record<string, Answer>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const path = url.split("?")[0];
    const method = (init.method ?? "GET").toUpperCase();
    const key = Object.keys(routes)
      .filter((k) => k.split(" ")[0] === method && path.startsWith(k.split(" ")[1]))
      .sort((a, b) => b.length - a.length)[0];
    if (!key) throw new Error(`unexpected request: ${method} ${url}`);
    const answer = routes[key];
    return typeof answer === "function" ? answer(init, url) : answer.clone();
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
