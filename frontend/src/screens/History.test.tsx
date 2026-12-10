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
const chip = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => vi.stubGlobal("scrollTo", () => {}));
afterEach(() => vi.unstubAllGlobals());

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
    chip("On disk");
    expect(shown()).toEqual(["BGE_BASE"]); // E5_SMALL's bundle was evicted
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

describe("Bundle retention count comes from the server (issue #24)", () => {
  it("says how many bundles are kept using the session's number, not a hardcoded five", () => {
    renderWithApp(<History />, appState({ jobs: JOBS, session: session({ retention_count: 3 }) }));
    expect(screen.getByText(/The three newest bundles are kept on disk/)).toBeInTheDocument();
    expect(screen.getByText(/of 3 bundles kept/)).toBeInTheDocument();
    expect(screen.queryByText(/five newest|of 5 bundles/)).toBeNull();
  });
});

