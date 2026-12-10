import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppCtx, type AppState } from "../app-context";
import { configureApi } from "../lib/api";
import { RouterProvider } from "../lib/router";
import type { Job, Session, Settings } from "../lib/types";
import { Success } from "./Job";

const session: Session = {
  ok: true, version: "0.1.0", converter: "mock", mock: true, preconfigured_known: false,
  db_import_enabled: false, source_url: "https://example.invalid", running_job: null, retention_count: 5,
};
const settings = { theme: "light", proxy_url: "", hf_token_set: false, hf_token_hint: "", db_import: { enabled: false, dsn: "", user: "", wallet_dir: "" } } as unknown as Settings;
const state: AppState = {
  session, settings, jobs: [], theme: "light", report: null, setReport: () => {},
  refreshJobs: async () => {}, refreshSettings: async () => {}, refreshSession: async () => {}, setTheme: () => {}, logout: () => {},
};

function completedJob(bundleDeleted: boolean): Job {
  return {
    id: "a".repeat(32), status: "completed", mock: true, bundle_deleted: bundleDeleted, db_import: null, error: null,
    created_at: "2026-12-10T10:00:00.000Z", started_at: "2026-12-10T10:00:00.000Z", finished_at: "2026-12-10T10:01:00.000Z",
    steps: [], eligibility: {} as Job["eligibility"],
    request: {
      model_id: "sentence-transformers/all-MiniLM-L12-v2", target_name: "ALL_MINILM_L12_V2", max_sequence_length: 256,
      normalize: true, quantization: "none", external_data: false, distance_metric: "COSINE", do_lower_case: true,
      languages: ["us"], smoke_text: "hello", trust_remote_code: false,
    },
    result: {
      bundle_name: "ALL_MINILM_L12_V2_20261210-100100.zip", bundle_bytes: 3300, bundle_sha256: "b".repeat(64),
      artifact_name: "ALL_MINILM_L12_V2.onnx", artifact_bytes: 3000, artifact_sha256: "c".repeat(64),
      dimensions: 384, dimensions_source: "mock", smoke: { status: "skipped", reason: "mock" }, sql: "SELECT 1 FROM dual;",
    },
  };
}

function renderSuccess(job: Job) {
  return render(
    <RouterProvider>
      <AppCtx.Provider value={state}>
        <Success job={job} />
      </AppCtx.Provider>
    </RouterProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("Success view header (issue #10)", () => {
  it("offers Download bundle while the bundle is on disk", () => {
    renderSuccess(completedJob(false));
    expect(screen.getByRole("button", { name: "Download bundle" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Re-convert from source" })).toBeNull();
  });

  it("offers Re-convert instead once the bundle was evicted, and sends no download request", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("scrollTo", () => {}); // the router scrolls to the top on navigation; jsdom has no scrolling
    configureApi("t".repeat(40), () => {});
    renderSuccess(completedJob(true));

    expect(screen.queryByRole("button", { name: "Download bundle" })).toBeNull();
    expect(screen.getByRole("button", { name: "Download" })).toBeDisabled(); // the band further down, as before
    fireEvent.click(screen.getByRole("button", { name: "Re-convert from source" }));
    expect(window.location.pathname).toBe("/");
    expect(window.location.search).toBe("?model=sentence-transformers%2Fall-MiniLM-L12-v2");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByText("Something went wrong")).toBeNull();
  });
});
