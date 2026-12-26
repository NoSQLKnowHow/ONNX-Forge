import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppCtx, type AppState } from "../app-context";
import { configureApi } from "../lib/api";
import { RouterProvider } from "../lib/router";
import type { Job, Session, Settings } from "../lib/types";
import { History } from "./History";

const ID = "b".repeat(32);
const job = {
  id: ID, created_at: "2026-12-10T10:00:00Z", started_at: "2026-12-10T10:00:01Z", finished_at: "2026-12-10T10:00:09Z",
  status: "completed", mock: true, bundle_deleted: false, error: null, db_import: null, steps: [],
  request: { model_id: "BAAI/bge-base-en-v1.5", target_name: "BGE_BASE", max_sequence_length: 512, normalize: true, quantization: "none", external_data: true },
  eligibility: { revision: "r".repeat(40), estimates: { dimensions: 768 } },
  result: {
    bundle_name: "BGE_BASE_20261210-100009.zip", bundle_bytes: 1000, bundle_sha256: "c".repeat(64), artifact_name: "BGE_BASE.onnx",
    artifact_bytes: 900, artifact_sha256: "d".repeat(64), dimensions: 768, dimensions_source: "smoke_test", smoke: { status: "passed", norm: 1 }, sql: "",
  },
} as unknown as Job;

const refreshJobs = vi.fn(async () => {});
const state: AppState = {
  session: {} as Session, settings: {} as Settings, jobs: [job], theme: "light", themeChoice: "system", report: null, setReport: () => {},
  refreshJobs, refreshSettings: async () => {}, refreshSession: async () => {}, setTheme: () => {}, logout: () => {},
};

const err = (status: number, code: string, message: string) =>
  new Response(JSON.stringify({ error: { code, message } }), { status, headers: { "Content-Type": "application/json" } });

const fetchMock = vi.fn();
function serve(routes: Record<string, () => Response>) {
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${url}`;
    if (key === `GET /api/conversions/${ID}/events?after=0`) return new Response("", { status: 200 }); // the expanded row's log
    const route = routes[key];
    if (!route) throw new Error(`unexpected request: ${key}`);
    return route();
  });
}

function renderHistory() {
  return render(
    <RouterProvider>
      <AppCtx.Provider value={state}>
        <History />
      </AppCtx.Provider>
    </RouterProvider>,
  );
}
const expandRow = () => fireEvent.click(screen.getByRole("button", { name: /^Details of BGE_BASE/, expanded: false }));

beforeEach(() => {
  window.history.replaceState(null, "", "/"); // History keeps its view there
  vi.stubGlobal("fetch", fetchMock);
  configureApi("t".repeat(40), () => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  refreshJobs.mockClear();
});

describe("History row actions report failures (issue #13)", () => {
  it("shows why a download from the row could not start, and refreshes when the bundle is gone", async () => {
    serve({ [`POST /api/conversions/${ID}/download-ticket`]: () => err(404, "no_bundle", "This conversion has no bundle on disk.") });
    renderHistory();
    const before = refreshJobs.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: /^Download$/ }));
    expect((await screen.findByRole("alert")).textContent).toBe("This conversion has no bundle on disk.");
    expect(refreshJobs.mock.calls.length).toBeGreaterThan(before); // the row can switch to "Bundle removed"
  });

  it("shows why a delete failed instead of leaving the confirmation hanging", async () => {
    serve({ [`DELETE /api/conversions/${ID}`]: () => err(409, "conversion_running", "Cancel the running conversion first.") });
    renderHistory();
    expandRow();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Cancel the running conversion first.");
    expect(screen.queryByRole("button", { name: "Yes, delete" })).toBeNull(); // the confirmation closed
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy(); // and can be tried again
  });

  it("a delete that works refreshes the list and shows no error", async () => {
    serve({ [`DELETE /api/conversions/${ID}`]: () => new Response(null, { status: 204 }) });
    renderHistory();
    expandRow();
    const before = refreshJobs.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete" }));
    await waitFor(() => expect(refreshJobs.mock.calls.length).toBeGreaterThan(before));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a failed download from the expanded row shows the message there", async () => {
    serve({ [`POST /api/conversions/${ID}/download-ticket`]: () => err(503, "error", "Service Unavailable") });
    renderHistory();
    expandRow();
    fireEvent.click(screen.getByRole("button", { name: /Download bundle/ }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Service Unavailable");
    expect(alert.closest(".tr-detail")).not.toBeNull();
    expect(screen.getAllByRole("alert")).toHaveLength(1); // not repeated in the row's action cell
  });
});
