import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppCtx, type AppState } from "../app-context";
import { configureApi } from "../lib/api";
import type { Job, Session, Settings } from "../lib/types";
import { SettingsScreen } from "./Settings";

const GB = 1024 ** 3;
const session: Session = {
  ok: true, version: "0.1.0", converter: "mock", mock: true, preconfigured_known: false,
 source_url: "https://example.invalid", running_job: null, retention_count: 5,
};
const settings: Settings = {
  theme: "light", proxy_url: "", hf_token_set: false, hf_token_hint: "", cache_limit_gb: 10,
  db_import: { dsn: "", user: "", wallet_dir: "" },
};
const state: AppState = {
  session, settings, jobs: [], theme: "light", themeChoice: "system", report: null, setReport: () => {},
  refreshJobs: async () => {}, refreshSettings: async () => {}, refreshSession: async () => {}, setTheme: () => {}, logout: () => {},
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn();
type Route = (init: RequestInit) => Response;

/** Answer each request by method and URL with a fresh Response; anything unexpected fails the test. */
function serve(routes: Record<string, Route>) {
  const all: Record<string, Route> = { "GET /api/cache": () => json(200, { bytes: 3 * GB, models: 2, limit_bytes: 10 * GB }), ...routes };
  fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${url}`;
    const route = all[key];
    if (!route) throw new Error(`unexpected request: ${key}`);
    return route(init);
  });
}

function call(key: string): RequestInit | undefined {
  const hit = fetchMock.mock.calls.find(([url, init]) => `${init?.method ?? "GET"} ${url}` === key);
  return hit ? (hit[1] ?? {}) : undefined;
}

function renderSettings(over: Partial<AppState> = {}) {
  return render(
    <AppCtx.Provider value={{ ...state, ...over }}>
      <SettingsScreen />
    </AppCtx.Provider>,
  );
}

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

describe("Settings: Hugging Face token test (issue #9)", () => {
  it("sends the token the user typed and titles the result as a check, not a save", async () => {
    serve({ "POST /api/settings/test-hf": () => json(200, { ok: true, account: "alice", message: "Hugging Face accepted the token you entered." }) });
    renderSettings();
    fireEvent.change(screen.getByLabelText("Access token"), { target: { value: "hf_typed_token_value" } });
    fireEvent.click(screen.getByRole("button", { name: "Test" }));

    expect(await screen.findByText("Hugging Face check passed")).toBeInTheDocument();
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
    expect(JSON.parse(String(call("POST /api/settings/test-hf")?.body))).toEqual({ hf_token: "hf_typed_token_value" });
  });

  it("sends no body when nothing was typed, so the server checks the saved token", async () => {
    serve({ "POST /api/settings/test-hf": () => json(200, { ok: true, account: null, message: "Hugging Face is reachable." }) });
    renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    expect(await screen.findByText("Hugging Face check passed")).toBeInTheDocument();
    expect(call("POST /api/settings/test-hf")?.body).toBeUndefined();
  });

  it("reports a rejected token as a failed check, not as 'Could not save'", async () => {
    serve({ "POST /api/settings/test-hf": () => json(400, { error: { code: "hf_token_invalid", message: "Hugging Face did not accept this token.", details: {} } }) });
    renderSettings();
    fireEvent.change(screen.getByLabelText("Access token"), { target: { value: "hf_typo" } });
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    expect(await screen.findByText("Hugging Face check failed")).toBeInTheDocument();
    expect(screen.getByText("Hugging Face did not accept this token.")).toBeInTheDocument();
    expect(screen.queryByText("Could not save")).not.toBeInTheDocument();
  });
});

describe("Settings: Hugging Face access and proxy are one section", () => {
  it("puts the proxy next to the access token, with no separate Network section", async () => {
    renderSettings();
    const hf = document.getElementById("sec-huggingface") as HTMLElement;
    expect(within(hf).getByLabelText("Access token")).toBeInTheDocument();
    expect(within(hf).getByLabelText("HTTP(S) proxy")).toBeInTheDocument();
    expect(within(hf).getByText(/The token and proxy below apply to all of it/)).toBeInTheDocument();
    expect(document.getElementById("sec-network")).toBeNull();
    expect(screen.queryByRole("button", { name: "Network" })).toBeNull();
  });
});

describe("Settings: download cache (issue #33)", () => {
  it("shows how much the cache uses and its limit", async () => {
    serve({});
    renderSettings();
    expect(await screen.findByText("3.0 GB used by 2 models (limit 10.0 GB).")).toBeInTheDocument();
    expect(screen.getByLabelText("Download cache limit in GB")).toHaveValue(10);
  });

  it("asks before clearing, and Keep sends nothing", async () => {
    serve({});
    renderSettings();
    await screen.findByText(/used by 2 models/);
    fireEvent.click(screen.getByRole("button", { name: "Clear download cache" }));
    expect(screen.getByText(/Delete every downloaded model\?/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(call("DELETE /api/cache")).toBeUndefined();
    expect(screen.getByRole("button", { name: "Clear download cache" })).toBeInTheDocument();
  });

  it("clears the cache after confirmation and says how much was freed", async () => {
    serve({ "DELETE /api/cache": () => json(200, { bytes: 0, models: 0, limit_bytes: 10 * GB, freed_bytes: 3 * GB }) });
    renderSettings();
    await screen.findByText(/used by 2 models/);
    fireEvent.click(screen.getByRole("button", { name: "Clear download cache" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, clear" }));
    expect(await screen.findByText("Download cache cleared")).toBeInTheDocument();
    expect(screen.getByText(/Freed 3\.0 GB/)).toBeInTheDocument();
    expect(screen.getByText("0 B used by 0 models (limit 10.0 GB).")).toBeInTheDocument();
  });

  it("does not offer clearing while a conversion runs", async () => {
    serve({});
    const running = { id: "a".repeat(32), status: "running", created_at: "2026-12-10T10:00:00.000Z", steps: [],
      request: { model_id: "sentence-transformers/all-MiniLM-L12-v2", target_name: "ALL_MINILM_L12_V2" } } as unknown as Job;
    renderSettings({ jobs: [running] });
    await screen.findByText(/used by 2 models/);
    expect(screen.getByRole("button", { name: "Clear download cache" })).toBeDisabled();
    expect(screen.getByText("Not available while a conversion is running.")).toBeInTheDocument();
  });

  it("saves a new limit as a whole number and refuses anything else", async () => {
    serve({ "PATCH /api/settings": () => json(200, { ...settings, cache_limit_gb: 25 }) });
    renderSettings();
    const input = screen.getByLabelText("Download cache limit in GB");
    const saveLimit = () => screen.getAllByRole("button", { name: "Save" })[0]; // Storage comes before Hugging Face

    expect(saveLimit()).toBeDisabled(); // unchanged
    fireEvent.change(input, { target: { value: "1.5" } });
    expect(saveLimit()).toBeDisabled();
    expect(screen.getByText("Enter a whole number of GB from 0 to 100000.")).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "25" } });
    fireEvent.click(saveLimit());
    expect(await screen.findByText("Download cache limit set to 25 GB.")).toBeInTheDocument();
    expect(JSON.parse(String(call("PATCH /api/settings")?.body))).toEqual({ cache_limit_gb: 25 });
  });
});
