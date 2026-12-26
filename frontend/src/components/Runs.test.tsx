import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AppCtx, type AppState } from "../app-context";
import { RouterProvider } from "../lib/router";
import type { Job } from "../lib/types";
import { Runs, sameModel } from "./Runs";

const run = (id: string, day: number, req: Record<string, unknown> = {}, size = 1000, over: Record<string, unknown> = {}): Job =>
  ({
    id, status: "completed", mock: false, created_at: `2026-12-${day}T10:00:00Z`,
    request: { model_id: "a/b", quantization: "none", external_data: true, normalize: true, max_sequence_length: 512, ...req },
    result: { artifact_bytes: size, smoke: { status: "passed", latency_ms: 20, norm: 1, dimensions: 8 } }, ...over,
  }) as unknown as Job;
const show = (job: Job, jobs: Job[]) => render(<RouterProvider><AppCtx.Provider value={{ jobs } as unknown as AppState}><Runs job={job} /></AppCtx.Provider></RouterProvider>);

describe("Versions of one model", () => {
  const full = run("full", 20);
  it("keeps the newest run of each other combination, and leaves out what can't be compared", () => {
    const jobs = [
      full, run("older-full", 19), run("int8-old", 18, { quantization: "int8" }), run("int8", 21, { quantization: "int8" }),
      run("other", 21, { model_id: "a/c", quantization: "int8" }), run("mock", 21, { normalize: false }, 1, { mock: true }), run("failed", 21, { normalize: false }, 1, { status: "failed", result: null }),
    ];
    expect(sameModel(full, jobs).map((j) => j.id)).toEqual(["full", "int8"]);
  });

  it("says how much smaller the other one is, and what else differs", () => {
    show(full, [full, run("int8", 21, { quantization: "int8", max_sequence_length: 256 }, 260)]);
    const other = screen.getByRole("button", { name: /Open the Int8 version/ }).closest("tr")!;
    expect(within(other).getByText("74% smaller")).toBeInTheDocument();
    expect(within(other).getByText(/^256 tokens · /)).toBeInTheDocument();
  });

  it("does not make up figures for a run that was never tried", () => {
    show(full, [full, run("int8", 21, { quantization: "int8" }, 260, { result: { artifact_bytes: 260, smoke: { status: "skipped" } } })]);
    expect(screen.getByText("not run")).toBeInTheDocument();
  });

  it("shows nothing when there is nothing to compare", () => {
    const { container } = show(full, [full, run("same", 19)]);
    expect(container).toBeEmptyDOMElement();
  });
});
