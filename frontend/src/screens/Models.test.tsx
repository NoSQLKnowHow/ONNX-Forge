import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppCtx } from "../app-context";
import { configureApi } from "../lib/api";
import { RouterProvider } from "../lib/router";
import type { Report } from "../lib/types";
import { apiError, appState, json, mockApi, report, TOKEN } from "../test-utils";
import { Models } from "./Models";

/** Models keeps the checked report in app state, so hold it for real here. */
function Screen({ initialModel }: { initialModel: string | null }) {
  const [r, setR] = useState<Report | null>(null);
  return (
    <AppCtx.Provider value={appState({ report: r, setReport: setR })}>
      <Models initialModel={initialModel} />
    </AppCtx.Provider>
  );
}
const show = (initialModel: string | null = null) => render(<RouterProvider><Screen initialModel={initialModel} /></RouterProvider>);
const checkModel = (id: string) => {
  fireEvent.change(screen.getByLabelText("Hugging Face model id"), { target: { value: id } });
  fireEvent.click(screen.getByRole("button", { name: "Check model" }));
};
const eligibilityCalls = (m: ReturnType<typeof mockApi>) => m.mock.calls.filter(([url]) => String(url) === "/api/eligibility");

let answer: () => Response;
let fetchMock: ReturnType<typeof mockApi>;
beforeEach(() => {
  vi.stubGlobal("scrollTo", () => {});
  answer = () => json(report());
  fetchMock = mockApi({
    "GET /api/featured": () => json({ models: [{ id: "BAAI/bge-base-en-v1.5", summary: "English, 768 dimensions" }] }),
    "POST /api/eligibility": () => answer(),
  });
  configureApi(TOKEN, () => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("Models screen (issue #26)", () => {
  it("lists the featured models", async () => {
    show();
    expect(await screen.findByText("BAAI/bge-base-en-v1.5")).toBeInTheDocument();
  });

  it("refuses a malformed id without asking the server", async () => {
    show();
    checkModel("not a model id");
    expect(await screen.findByText(/does not look like a Hugging Face model id/)).toBeInTheDocument();
    expect(eligibilityCalls(fetchMock)).toHaveLength(0);
  });

  it("checks a model, shows the verdict and goes on to Configure", async () => {
    show();
    checkModel("  sentence-transformers/all-MiniLM-L12-v2  ");
    expect((await screen.findAllByText("Eligible")).length).toBeGreaterThan(0);
    expect(JSON.parse(String((eligibilityCalls(fetchMock)[0][1] as RequestInit).body))).toEqual({
      model_id: "sentence-transformers/all-MiniLM-L12-v2", // trimmed
    });
    fireEvent.click(screen.getByRole("button", { name: "Configure" }));
    await waitFor(() => expect(window.location.pathname).toBe("/configure"));
  });

  it("does not let an ineligible model go on to Configure", async () => {
    answer = () => json(report({ verdict: "not_eligible" }));
    show();
    checkModel("someone/not-an-embedding-model");
    expect((await screen.findAllByText("Not eligible")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Configure" })).toBeNull();
  });

  it("puts the answer in a band: what stands out, and the tokenizer rule only when the tokenizer is the problem", async () => {
    const check = (key: string, title: string, status: "warn" | "block") => ({ key, title, status, detail: "" });
    answer = () => json(report({ verdict: "eligible_with_warnings", checks: [check("size", "Large model", "warn"), check("license", "Unusual license", "warn")] }));
    show();
    checkModel("someone/big");
    const band = () => document.querySelector(".verdict-band") as HTMLElement;
    await waitFor(() => expect(band()).toHaveTextContent("Eligible, 2 to review"));
    expect(band()).toHaveTextContent("Large model · Unusual license");

    answer = () => json(report({ verdict: "not_eligible", checks: [check("architecture", "Architecture not supported", "block")] }));
    checkModel("someone/other");
    await waitFor(() => expect(band()).toHaveTextContent("Architecture not supported"));
    expect(band()).not.toHaveTextContent(/tokenizer rule/);

    answer = () => json(report({ verdict: "not_eligible", checks: [check("tokenizer", "Tokenizer is not supported", "block")] }));
    checkModel("someone/third");
    await waitFor(() => expect(band()).toHaveTextContent(/no override for the tokenizer rule/));
  });

  it("never shows one model's answer while another is being checked, whichever reply comes first", async () => {
    const replies: Record<string, (r: Response) => void> = {};
    mockApi({
      "GET /api/featured": () => json({ models: [{ id: "slow/one", summary: "" }, { id: "quick/two", summary: "" }] }),
      "GET /api/checked": () => json({ models: [] }),
      "POST /api/eligibility": (init) => new Promise<Response>((done) => { replies[JSON.parse(String(init.body)).model_id] = done; }),
    });
    show();
    const shown = () => document.querySelector(".detail-pane .dh-name")?.textContent;
    fireEvent.click(await screen.findByText("slow/one"));
    expect(shown()).toBe("slow/one");
    fireEvent.click(screen.getByText("quick/two"));
    expect(shown()).toBe("quick/two");
    await act(async () => replies["slow/one"](json(report({ model_id: "slow/one" })))); // late answer for the model left behind
    expect(shown()).toBe("quick/two");
    expect(document.querySelector(".checking")).not.toBeNull();
    expect(document.querySelector(".verdict-band")).toBeNull();
    await act(async () => replies["quick/two"](json(report({ model_id: "quick/two" }))));
    expect(shown()).toBe("quick/two");
    expect(document.querySelector(".verdict-band")).not.toBeNull();
  });

  it("does not run a link's check again when you come back with the browser's Back button", async () => {
    window.history.replaceState(null, "", "/models?model=sentence-transformers%2Fall-MiniLM-L12-v2");
    show("sentence-transformers/all-MiniLM-L12-v2");
    expect((await screen.findAllByText("Eligible")).length).toBeGreaterThan(0);
    expect(window.location.pathname + window.location.search).toBe("/models"); // so the page left behind names no model
  });

  it("offers another go when the shortcuts can't be loaded", async () => {
    let up = false;
    mockApi({
      "GET /api/featured": () => (up ? json({ models: [{ id: "quick/two", summary: "" }] }) : apiError(500, "internal", "no")),
      "GET /api/checked": () => json({ models: [] }),
    });
    show();
    expect(await screen.findByText(/shortcuts could not be loaded/)).toBeInTheDocument();
    up = true;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("quick/two")).toBeInTheDocument();
    expect(screen.queryByText(/shortcuts could not be loaded/)).toBeNull();
  });

  it("shows why a check failed", async () => {
    answer = () => apiError(404, "hf_not_found", "Model not found on Hugging Face.");
    show();
    checkModel("someone/missing");
    expect(await screen.findByText("Could not check this model")).toBeInTheDocument();
    expect(screen.getByText("Model not found on Hugging Face.")).toBeInTheDocument();
  });

  it("checks the model named in the link straight away", async () => {
    show("sentence-transformers/all-MiniLM-L12-v2");
    expect((await screen.findAllByText("Eligible")).length).toBeGreaterThan(0);
    expect(eligibilityCalls(fetchMock)).toHaveLength(1);
  });
});
