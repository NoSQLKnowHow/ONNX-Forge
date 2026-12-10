import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AppCtx, type AppState } from "../app-context";
import { RouterProvider } from "../lib/router";
import type { Report, Session, Settings } from "../lib/types";
import { Configure } from "./Configure";

const session: Session = {
  ok: true, version: "0.1.0", converter: "mock", mock: true, preconfigured_known: false,
  db_import_enabled: false, source_url: "https://example.invalid", running_job: null, retention_count: 5,
};
const report = {
  model_id: "sentence-transformers/all-MiniLM-L12-v2", revision: "r".repeat(40), author: "sentence-transformers", license: "apache-2.0",
  downloads: 1, likes: 1, last_modified: null, hf_url: "https://huggingface.co/sentence-transformers/all-MiniLM-L12-v2",
  verdict: "eligible", requires_opt_in: false, preconfigured: null,
  tokenizer: { class: "BertTokenizer", family: "bert", inferred: false, supported_families: ["bert"], docs_url: "", docs_last_verified: "" },
  estimates: { dimensions: 384, max_tokens: 512, size_bytes: 133_000_000, do_lower_case: true },
  recommended_quantization: "none", checks: [],
} as unknown as Report;
const state: AppState = {
  session, settings: {} as Settings, jobs: [], theme: "light", report, setReport: () => {},
  refreshJobs: async () => {}, refreshSettings: async () => {}, refreshSession: async () => {}, setTheme: () => {}, logout: () => {},
};

describe("Configure: bundle name preview (issue #11)", () => {
  it("shows the name pattern the server uses, not a made-up local timestamp", () => {
    render(
      <RouterProvider>
        <AppCtx.Provider value={state}>
          <Configure />
        </AppCtx.Provider>
      </RouterProvider>,
    );
    const help = screen.getByText((_, el) => el?.className === "field-help" && /Downloads as the bundle/.test(el.textContent ?? ""));
    expect(help.textContent).toBe("Downloads as the bundle ALL_MINILM_L12_V2_YYYYMMDD-HHMMSS.zip, stamped in UTC when the bundle is made.");
    expect(help.textContent).not.toMatch(/_\d{8}-\d{6}\.zip/);
  });
});
