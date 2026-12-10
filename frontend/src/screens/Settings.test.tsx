import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppCtx, type AppState } from "../app-context";
import { configureApi } from "../lib/api";
import type { Session, Settings } from "../lib/types";
import { SettingsScreen } from "./Settings";

const session: Session = {
  ok: true, version: "0.1.0", converter: "mock", mock: true, preconfigured_known: false,
  db_import_enabled: false, source_url: "https://example.invalid", running_job: null,
};
const settings: Settings = {
  theme: "light", proxy_url: "", hf_token_set: false, hf_token_hint: "",
  db_import: { enabled: false, dsn: "", user: "", wallet_dir: "" },
};
const state: AppState = {
  session, settings, jobs: [], theme: "light", report: null, setReport: () => {},
  refreshJobs: async () => {}, refreshSettings: async () => {}, refreshSession: async () => {}, setTheme: () => {}, logout: () => {},
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function renderSettings() {
  return render(
    <AppCtx.Provider value={state}>
      <SettingsScreen />
    </AppCtx.Provider>,
  );
}

describe("Settings: Hugging Face token test (issue #9)", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    // jsdom has no IntersectionObserver; the section nav only needs a stub.
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
    configureApi("t".repeat(40), () => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it("sends the token the user typed and titles the result as a check, not a save", async () => {
    fetchMock.mockResolvedValue(json(200, { ok: true, account: "alice", message: "Hugging Face accepted the token you entered." }));
    renderSettings();
    fireEvent.change(screen.getByLabelText("Access token"), { target: { value: "hf_typed_token_value" } });
    fireEvent.click(screen.getByRole("button", { name: "Test" }));

    expect(await screen.findByText("Hugging Face check passed")).toBeInTheDocument();
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/settings/test-hf");
    expect(JSON.parse(init.body)).toEqual({ hf_token: "hf_typed_token_value" });
  });

  it("sends no body when nothing was typed, so the server checks the saved token", async () => {
    fetchMock.mockResolvedValue(json(200, { ok: true, account: null, message: "Hugging Face is reachable." }));
    renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    expect(await screen.findByText("Hugging Face check passed")).toBeInTheDocument();
    expect(fetchMock.mock.calls[0][1].body).toBeUndefined();
  });

  it("reports a rejected token as a failed check, not as 'Could not save'", async () => {
    fetchMock.mockResolvedValue(json(400, { error: { code: "hf_token_invalid", message: "Hugging Face did not accept this token.", details: {} } }));
    renderSettings();
    fireEvent.change(screen.getByLabelText("Access token"), { target: { value: "hf_typo" } });
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    expect(await screen.findByText("Hugging Face check failed")).toBeInTheDocument();
    expect(screen.getByText("Hugging Face did not accept this token.")).toBeInTheDocument();
    expect(screen.queryByText("Could not save")).not.toBeInTheDocument();
  });
});
