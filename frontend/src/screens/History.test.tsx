import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "../lib/types";
import { appState, job, renderWithApp, session } from "../test-utils";
import { History } from "./History";

const request = (model_id: string, target_name: string) => ({ ...job().request, model_id, target_name });
const JOBS: Job[] = [
  job({ id: "1".repeat(32), request: request("BAAI/bge-base-en-v1.5", "BGE_BASE") }),
  job({ id: "2".repeat(32), request: request("intfloat/e5-small", "E5_SMALL"), bundle_deleted: true }),
  job({
    id: "3".repeat(32), request: request("sentence-transformers/all-mpnet-base-v2", "MPNET"), status: "failed", result: null,
    error: { code: "conversion_failed", message: "Tokenizer not supported" },
  }),
];
const shown = () => {
  const table = screen.getByRole("table", { name: "Conversions" });
  return ["BGE_BASE", "E5_SMALL", "MPNET"].filter((t) => within(table).queryByText(t));
};
// The filter names end in how many rows they match.
const chip = (name: string) => fireEvent.click(screen.getByRole("button", { name: (n) => n.replace(/ \d+$/, "") === name }));

beforeEach(() => vi.stubGlobal("scrollTo", () => {}));
afterEach(() => { vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

describe("History list (issue #26)", () => {
  it("says so when there are no conversions yet, and refreshes on open", () => {
    const refreshJobs = vi.fn(async () => {});
    renderWithApp(<History />, appState({ jobs: [], refreshJobs }));
    expect(screen.getByText("No conversions yet")).toBeInTheDocument();
    expect(refreshJobs).toHaveBeenCalledTimes(1);
  });

  it("filters by status and by what is still on disk", () => {
    renderWithApp(<History />, appState({ jobs: JOBS }));
    expect(shown()).toEqual(["BGE_BASE", "E5_SMALL", "MPNET"]);
    chip("Completed");
    expect(shown()).toEqual(["BGE_BASE", "E5_SMALL"]);
    chip("Failed");
    expect(shown()).toEqual(["MPNET"]);
    chip("Bundle on disk");
    expect(shown()).toEqual(["BGE_BASE"]); // E5_SMALL's bundle was removed
    chip("All");
    expect(shown()).toEqual(["BGE_BASE", "E5_SMALL", "MPNET"]);
  });

  it("searches model ids and target names, ignoring case", () => {
    renderWithApp(<History />, appState({ jobs: JOBS }));
    const search = screen.getByLabelText("Search history");
    fireEvent.change(search, { target: { value: "INTFLOAT" } });
    expect(shown()).toEqual(["E5_SMALL"]);
    fireEvent.change(search, { target: { value: "mpnet" } });
    expect(shown()).toEqual(["MPNET"]);
  });

  it("is as you left it when you come back, and fresh on a new visit", () => {
    const first = renderWithApp(<History />, appState({ jobs: JOBS }));
    fireEvent.change(screen.getByLabelText("Search history"), { target: { value: "bge" } });
    chip("Completed");
    first.unmount();
    const back = renderWithApp(<History />, appState({ jobs: JOBS }));
    expect(screen.getByLabelText("Search history")).toHaveValue("bge");
    expect(shown()).toEqual(["BGE_BASE"]);
    back.unmount();
    window.history.pushState(null, "", "/history");
    renderWithApp(<History />, appState({ jobs: JOBS }));
    expect(shown()).toEqual(["BGE_BASE", "E5_SMALL", "MPNET"]);
  });

  it("offers to clear filters when nothing matches", () => {
    renderWithApp(<History />, appState({ jobs: JOBS }));
    fireEvent.change(screen.getByLabelText("Search history"), { target: { value: "bge" } });
    chip("Failed");
    expect(shown()).toEqual([]);
    expect(screen.getByText(/No conversions match/)).toBeInTheDocument();
    chip("Clear filters");
    expect(shown()).toEqual(["BGE_BASE", "E5_SMALL", "MPNET"]);
    expect(screen.getByLabelText("Search history")).toHaveValue("");
  });
});

describe("A long history", () => {
  const now = Date.now();
  const many = Array.from({ length: 40 }, (_, i) => job({
    id: i.toString(16).padStart(32, "0"), request: request("BAAI/bge-base-en-v1.5", `M_${i}`),
    created_at: new Date(now - i * 86_400_000).toISOString(), status: i % 10 === 9 ? "cancelled" : "completed",
  }));
  const rows = () => within(screen.getByRole("table")).getAllByText(/^M_\d+$/).length;

  it("shows the newest 15 under their days, and 20 older ones at a time", () => {
    renderWithApp(<History />, appState({ jobs: many }));
    expect(rows()).toBe(15);
    expect(screen.getByRole("heading", { name: "Today" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Yesterday" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show 20 older" }));
    expect(rows()).toBe(35);
    fireEvent.click(screen.getByRole("button", { name: "Show 5 older" }));
    expect(rows()).toBe(40);
    expect(screen.queryByRole("button", { name: /older$/ })).toBeNull();
  });

  it("counts what each filter would show, within the search", () => {
    renderWithApp(<History />, appState({ jobs: many }));
    expect(screen.getByRole("button", { name: "Cancelled 4" })).toBeInTheDocument();
    chip("Cancelled");
    expect(rows()).toBe(4);
    fireEvent.change(screen.getByLabelText("Search history"), { target: { value: "M_39" } });
    expect(screen.getByRole("button", { name: "Cancelled 1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Completed 0" })).toBeInTheDocument();
  });
});

describe("Bundle retention count comes from the server (issue #24)", () => {
  it("says how many bundles are kept using the session's number, not a hardcoded five", () => {
    renderWithApp(<History />, appState({ jobs: JOBS, session: session({ retention_count: 3 }) }));
    expect(screen.getByText(/The three newest bundles are kept on disk/)).toBeInTheDocument();
    expect(screen.getByText(/of 3 bundles kept/)).toBeInTheDocument();
    expect(screen.queryByText(/five newest|of 5 bundles/)).toBeNull();
  });
});

