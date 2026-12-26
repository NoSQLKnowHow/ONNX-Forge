import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppCtx } from "../app-context";
import { ForgeStage } from "../forge/ForgeStage";
import { configureApi } from "../lib/api";
import { RouterProvider } from "../lib/router";
import type { Job } from "../lib/types";
import { appState, job, json, mockApi, TOKEN } from "../test-utils";
import { Home } from "./Home";

// jsdom has no WebGL, so these run against the still picture: everything must work without the 3D scene.
function show(jobs: Job[] = []) {
  return render(
    <RouterProvider>
      <ForgeStage mood="lit">
        <AppCtx.Provider value={appState({ jobs })}><Home /></AppCtx.Provider>
      </ForgeStage>
    </RouterProvider>,
  );
}
const field = () => screen.getByLabelText("Hugging Face model id or link");
const here = () => window.location.pathname + window.location.search;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("scrollTo", () => {});
  window.history.replaceState(null, "", "/");
  configureApi(TOKEN, () => {});
  mockApi({ "GET /api/featured": () => json({ models: [{ id: "BAAI/bge-base-en-v1.5", summary: "English" }] }) });
});
afterEach(() => vi.unstubAllGlobals());

describe("Home", () => {
  it("sends the typed model to the Models screen to be checked", () => {
    show();
    expect(screen.getByRole("button", { name: "Check model" })).toBeDisabled();
    fireEvent.change(field(), { target: { value: " intfloat/multilingual-e5-base " } });
    fireEvent.click(screen.getByRole("button", { name: "Check model" }));
    expect(here()).toBe("/models?model=intfloat%2Fmultilingual-e5-base");
  });

  it("stays put and says what's wrong when the id can't be one", () => {
    show();
    fireEvent.change(field(), { target: { value: "not a model" } });
    fireEvent.click(screen.getByRole("button", { name: "Check model" }));
    expect(screen.getByRole("alert")).toHaveTextContent("organisation/model-name");
    expect(field()).toHaveAttribute("aria-invalid", "true");
    expect(here()).toBe("/");
    fireEvent.change(field(), { target: { value: "a/b" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offers the featured models", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "bge-base-en-v1.5" }));
    expect(here()).toBe("/models?model=BAAI%2Fbge-base-en-v1.5");
  });

  it("lays out the newest four real jobs, naming the step of a running one", () => {
    const step = { key: "export", label: "Export to ONNX", status: "running" as const, started_at: null, ended_at: null };
    const jobs = [
      job({ id: "1".repeat(32), status: "running", steps: [step] }),
      job({ id: "2".repeat(32), status: "failed" }),
      ...["3", "4", "5"].map((n) => job({ id: n.repeat(32) })),
    ];
    show(jobs);
    const bench = screen.getByRole("region", { name: "Recent conversions" });
    expect(bench.querySelectorAll("button")).toHaveLength(4);
    expect(screen.getByText("Export to ONNX")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Failed"));
    expect(here()).toBe(`/jobs/${"2".repeat(32)}`);
  });

  it("claims nothing when there are no jobs", () => {
    show();
    expect(screen.getByText("The bench is empty.")).toBeInTheDocument();
  });

  it("remembers that the forge was paused", async () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Pause the forge" }));
    expect(screen.getByRole("button", { name: "Light the forge" })).toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem("onnxforge.forge")).toBe("off"));
  });

  it("starts paused for people who ask their system for less motion", () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduced-motion"), addEventListener() {}, removeEventListener() {} }));
    show();
    expect(screen.getByRole("button", { name: "Light the forge" })).toBeInTheDocument();
  });
});
