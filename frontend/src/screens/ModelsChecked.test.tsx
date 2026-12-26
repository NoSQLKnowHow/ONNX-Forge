import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppCtx } from "../app-context";
import { configureApi } from "../lib/api";
import { RouterProvider } from "../lib/router";
import type { Report } from "../lib/types";
import { apiError, appState, json, mockApi, report, TOKEN } from "../test-utils";
import { Models } from "./Models";

const MISTRAL = "mistralai/Mistral-Multimodal-Embed-1B";
const NOMIC = "nomic-ai/nomic-embed-text-v1.5";
const hourAgo = new Date(Date.now() - 3600_000).toISOString();
const stored = [
  report({ model_id: MISTRAL, verdict: "not_eligible", checked_at: hourAgo }),
  report({ model_id: NOMIC, verdict: "eligible_with_warnings", checked_at: hourAgo }),
];

function Screen() {
  const [r, setR] = useState<Report | null>(null);
  return (
    <AppCtx.Provider value={appState({ report: r, setReport: setR })}>
      <Models initialModel={null} />
    </AppCtx.Provider>
  );
}
const show = () => render(<RouterProvider><Screen /></RouterProvider>);
const rowNames = () => screen.queryAllByRole("button", { name: /Remove .* from the list/ }).map((b) => b.getAttribute("aria-label"));
const calls = (m: ReturnType<typeof mockApi>, method: string) =>
  m.mock.calls.filter(([, init]) => ((init as RequestInit | undefined)?.method ?? "GET") === method).map(([url]) => String(url));

let fetchMock: ReturnType<typeof mockApi>;
let deleteAnswer: () => Response;
beforeEach(() => {
  vi.stubGlobal("scrollTo", () => {});
  deleteAnswer = () => new Response(null, { status: 204 });
  fetchMock = mockApi({
    "GET /api/featured": () => json({ models: [{ id: "BAAI/bge-base-en-v1.5", summary: "English" }] }),
    "GET /api/checked": () => json({ models: stored }),
    "DELETE /api/checked": () => deleteAnswer(),
    "POST /api/eligibility": () => json(report({ model_id: "new/model" })),
  });
  configureApi(TOKEN, () => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("Models: the checked list is remembered and can be tidied", () => {
  it("shows models checked before, with when they were checked", async () => {
    show();
    await screen.findByText(MISTRAL);
    expect(screen.getByText("Checked models")).toBeInTheDocument();
    expect(screen.getAllByText(/checked 1 h ago/)).toHaveLength(2);
  });

  it("removes one model with its × button", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: `Remove ${MISTRAL} from the list` }));
    await waitFor(() => expect(screen.queryByText(MISTRAL)).toBeNull());
    expect(calls(fetchMock, "DELETE")).toEqual([`/api/checked/mistralai/Mistral-Multimodal-Embed-1B`]);
    expect(rowNames()).toEqual([`Remove ${NOMIC} from the list`]);
  });

  it("removes every Not eligible model at once and keeps the rest", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Remove not eligible (1)" }));
    await waitFor(() => expect(screen.queryByText(MISTRAL)).toBeNull());
    expect(calls(fetchMock, "DELETE")).toEqual(["/api/checked?verdict=not_eligible"]);
    expect(screen.getByText(NOMIC)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Remove not eligible/ })).toBeNull();
  });

  it("clears the detail pane when the model shown there is removed", async () => {
    show();
    fireEvent.click(await screen.findByText(MISTRAL));
    expect(await screen.findByText("Not eligible", { selector: ".verdict-band *" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: `Remove ${MISTRAL} from the list` }));
    await screen.findByText(/From a model.s name to vectors/);
  });

  it("puts the model back and says so if the server refuses", async () => {
    deleteAnswer = () => apiError(500, "internal", "Something broke.");
    show();
    fireEvent.click(await screen.findByRole("button", { name: `Remove ${MISTRAL} from the list` }));
    await screen.findByText("Could not remove it from the list");
    expect(screen.getByText("Something broke.")).toBeInTheDocument();
    expect(screen.queryByText("Could not check this model")).toBeNull();
    expect(screen.getByText(MISTRAL)).toBeInTheDocument();
  });

  it("lists a new check first, checked just now", async () => {
    show();
    await screen.findByText(MISTRAL);
    fireEvent.change(screen.getByLabelText("Hugging Face model id"), { target: { value: "new/model" } });
    fireEvent.click(screen.getByRole("button", { name: "Check model" }));
    await waitFor(() => expect(rowNames()[0]).toBe("Remove new/model from the list"));
    expect(screen.getByText(/checked just now/)).toBeInTheDocument();
  });

  it("keeps the stored time for the model the app was already showing", async () => {
    const shown = report({ model_id: NOMIC, verdict: "eligible_with_warnings" }); // as kept by the browser: no time
    function Showing() {
      const [r, setR] = useState<Report | null>(shown);
      return (
        <AppCtx.Provider value={appState({ report: r, setReport: setR })}>
          <Models initialModel={null} />
        </AppCtx.Provider>
      );
    }
    render(<RouterProvider><Showing /></RouterProvider>);
    await screen.findByText(MISTRAL);
    expect(screen.getAllByText(/checked 1 h ago/)).toHaveLength(2);
  });
});
