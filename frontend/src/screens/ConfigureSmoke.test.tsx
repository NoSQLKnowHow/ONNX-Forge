import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppCtx, type AppState } from "../app-context";
import { configureApi } from "../lib/api";
import { RouterProvider } from "../lib/router";
import type { Report, Session, Settings } from "../lib/types";
import { Configure } from "./Configure";

const report = {
  model_id: "sentence-transformers/all-MiniLM-L12-v2", revision: "r".repeat(40), author: "sentence-transformers", license: "apache-2.0",
  downloads: 1, likes: 1, last_modified: null, hf_url: "https://huggingface.co/sentence-transformers/all-MiniLM-L12-v2",
  verdict: "eligible", requires_opt_in: false, preconfigured: null,
  tokenizer: { class: "BertTokenizer", family: "bert", inferred: false, supported_families: ["bert"], docs_url: "", docs_last_verified: "" },
  estimates: { dimensions: 384, max_tokens: 512, size_bytes: 133_000_000, do_lower_case: true },
  recommended_quantization: "none", checks: [],
} as unknown as Report;
const state: AppState = {
  session: { mock: true } as Session, settings: {} as Settings, jobs: [], theme: "light", themeChoice: "system", report, setReport: () => {},
  refreshJobs: async () => {}, refreshSettings: async () => {}, refreshSession: async () => {}, setTheme: () => {}, logout: () => {},
};

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("scrollTo", () => {}); // jsdom has no scrolling; the router scrolls after navigating
  vi.stubGlobal("fetch", fetchMock);
  configureApi("t".repeat(40), () => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

function renderConfigure() {
  render(
    <RouterProvider>
      <AppCtx.Provider value={state}>
        <Configure />
      </AppCtx.Provider>
    </RouterProvider>,
  );
  return {
    smoke: screen.getByLabelText("Smoke-test text") as HTMLInputElement,
    start: () => screen.getAllByRole("button", { name: /Start conversion/ }),
  };
}

describe("Configure: smoke-test text (issue #14)", () => {
  it("refuses text made only of spaces, and says why, instead of letting the server answer 422", () => {
    const { smoke, start } = renderConfigure();
    fireEvent.change(smoke, { target: { value: "    " } });
    start().forEach((b) => expect((b as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByText(/spaces alone don't count/)).toBeTruthy();
    expect(screen.getByText("Check the highlighted field")).toBeTruthy(); // visible even with Advanced collapsed
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts text with surrounding spaces and sends it trimmed", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: "a".repeat(32) }), { status: 201, headers: { "Content-Type": "application/json" } }));
    const { smoke, start } = renderConfigure();
    fireEvent.change(smoke, { target: { value: "  Hello there  " } });
    expect(screen.queryByText("Check the highlighted field")).toBeNull();
    fireEvent.click(start()[0]);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/conversions");
    expect(JSON.parse(init.body).smoke_text).toBe("Hello there");
  });
});
