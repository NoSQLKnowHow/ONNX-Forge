import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppCtx, type AppState } from "../app-context";
import { configureApi } from "../lib/api";
import { retrySource } from "../lib/retry";
import { RouterProvider } from "../lib/router";
import type { Job, Session, Settings } from "../lib/types";
import { json, mockApi, report } from "../test-utils";
import { Success } from "./Job";

const session: Session = {
  ok: true, version: "0.1.0", converter: "mock", mock: true, preconfigured_known: false,
 source_url: "https://example.invalid", running_job: null, retention_count: 5,
};
const settings = { theme: "light", proxy_url: "", hf_token_set: false, hf_token_hint: "", db_import: { dsn: "", user: "" } } as unknown as Settings;
const state: AppState = {
  session, settings, jobs: [], theme: "light", themeChoice: "system", report: null, setReport: () => {},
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
    expect(screen.getByRole("button", { name: /^Download bundle/ })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Convert again" })).toBeNull();
  });

  it("offers Convert again instead once the bundle was removed, and keeps the settings that were used", async () => {
    const fetchMock = mockApi({ "POST /api/eligibility": () => json(report()) });
    vi.stubGlobal("scrollTo", () => {}); // the router scrolls to the top on navigation; jsdom has no scrolling
    configureApi("t".repeat(40), () => {});
    const done = completedJob(true);
    renderSuccess(done);

    expect(screen.queryByRole("button", { name: /^Download/ })).toBeNull();
    expect(screen.getByText("The bundle is no longer on disk")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Convert again" }));
    await waitFor(() => expect(window.location.pathname).toBe("/configure"));
    expect(fetchMock.mock.calls.map(([u]) => String(u))).toEqual(["/api/eligibility"]); // the model is checked again; nothing is downloaded
    expect(retrySource(done.request.model_id)).toBe(done);
  });
});

describe("Dropping a wallet beside its box", () => {
  it("does not let the browser open the file in place of the page, and lets go afterwards", () => {
    renderSuccess(completedJob(false));
    expect(fireEvent.drop(document.body)).toBe(false); // false: the browser's own answer was stopped
    cleanup();
    expect(fireEvent.drop(document.body)).toBe(true);
  });
});

describe("On a phone", () => {
  it("puts the download before the ways to convert again", () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("max-width: 720px"), addEventListener() {}, removeEventListener() {} }));
    renderSuccess(completedJob(false));
    const names = screen.getAllByRole("button").map((b) => b.textContent ?? "");
    expect(names.findIndex((n) => n.startsWith("Download bundle"))).toBeLessThan(names.indexOf("Convert another"));
    expect(names.filter((n) => n === "Convert another")).toHaveLength(1);
  });
});

it("does not call a bundle ready once it has been removed", () => {
  renderSuccess(completedJob(true)); // a placeholder one, too
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Converted, but the bundle is no longer on disk");
});
