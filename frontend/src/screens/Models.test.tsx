import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
    fireEvent.click(screen.getByRole("button", { name: /Configure conversion/ }));
    await waitFor(() => expect(window.location.pathname).toBe("/configure"));
  });

  it("does not let an ineligible model go on to Configure", async () => {
    answer = () => json(report({ verdict: "not_eligible" }));
    show();
    checkModel("someone/not-an-embedding-model");
    expect((await screen.findAllByText("Not eligible")).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /Configure conversion/ })).toBeDisabled();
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
