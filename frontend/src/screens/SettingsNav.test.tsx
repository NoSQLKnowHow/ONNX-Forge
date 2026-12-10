import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppCtx, type AppState } from "../app-context";
import { configureApi } from "../lib/api";
import type { Session, Settings } from "../lib/types";
import { SettingsScreen } from "./Settings";

const session = {
  ok: true, version: "0.1.0", converter: "mock", mock: true, preconfigured_known: false,
  db_import_enabled: false, source_url: "https://example.invalid", running_job: null,
} as Session;
const settings: Settings = {
  theme: "light", proxy_url: "", hf_token_set: false, hf_token_hint: "", cache_limit_gb: 10,
  db_import: { enabled: false, dsn: "", user: "", wallet_dir: "" },
};
const state: AppState = {
  session, settings, jobs: [], theme: "light", report: null, setReport: () => {},
  refreshJobs: async () => {}, refreshSettings: async () => {}, refreshSession: async () => {}, setTheme: () => {}, logout: () => {},
};

/** A stand-in IntersectionObserver whose callback the test drives, one batch of changes at a time. */
let report: (changes: Record<string, boolean>) => void = () => {};
class FakeObserver {
  constructor(private cb: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void) {
    report = (changes) =>
      act(() => this.cb(Object.entries(changes).map(([id, isIntersecting]) => ({ target: document.getElementById(`sec-${id}`)!, isIntersecting }))));
  }
  observe() {}
  disconnect() {}
}

const crumb = () => document.querySelector(".crumbs .here")?.textContent;
const current = () => screen.getByRole("navigation", { name: "Settings sections" }).querySelector("[aria-current]")?.textContent;

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ bytes: 0, models: 0, limit_bytes: 10 * 1024 ** 3 }), { status: 200 }));
  configureApi("t".repeat(40), () => {});
  render(
    <AppCtx.Provider value={state}>
      <SettingsScreen />
    </AppCtx.Provider>,
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("Settings breadcrumb and section nav (issue #45)", () => {
  it("starts on General", () => {
    expect(crumb()).toBe("General");
    expect(current()).toBe("General");
  });

  it("follows the section in view as you scroll", () => {
    report({ general: false, storage: true });
    expect(crumb()).toBe("Storage");
    expect(current()).toBe("Storage");
    report({ storage: false, database: true });
    expect(crumb()).toBe("Database import");
    expect(current()).toBe("Database import");
  });

  it("keeps the topmost section when a later batch reports only one further down", () => {
    // The bug: General and Storage are both in view; a later callback mentions only Storage
    // (it moved a little when the cache size loaded) and the nav jumped to Storage.
    report({ general: true, storage: true });
    report({ storage: true });
    expect(crumb()).toBe("General");
    expect(current()).toBe("General");
  });

  it("follows a click in the nav", () => {
    fireEvent.click(screen.getByRole("button", { name: "Network" }));
    expect(crumb()).toBe("Network");
    expect(current()).toBe("Network");
  });
});
