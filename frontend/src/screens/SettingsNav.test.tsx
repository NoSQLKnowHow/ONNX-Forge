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

/** Puts the window at `y` on a page `height` px tall in an 800 px window, then fires a scroll event. */
const scrollTo = (y: number, height = 2000) =>
  act(() => {
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
    Object.defineProperty(window, "scrollY", { value: y, configurable: true });
    Object.defineProperty(document.documentElement, "scrollHeight", { value: height, configurable: true });
    window.dispatchEvent(new Event("scroll"));
  });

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
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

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

  it("highlights the last section at the bottom of the page", () => {
    // The last sections can't scroll up into the band, so without this the nav stopped at Hugging Face.
    report({ general: false, huggingface: true });
    scrollTo(1200);
    expect(crumb()).toBe("About");
    expect(current()).toBe("About");
    scrollTo(900);
    expect(current()).toBe("Hugging Face");
  });

  it("does not count a page that fits the window as scrolled to the bottom", () => {
    scrollTo(0, 800);
    expect(current()).toBe("General");
  });

  it("keeps a clicked section while the scroll it started settles", () => {
    // The bug: clicking Database import from the top scrolled to the bottom of the page, and the
    // observer then highlighted whichever section sat in the band (Network) instead.
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "Database import" }));
    report({ general: false, network: true });
    scrollTo(1200);
    vi.advanceTimersByTime(100);
    scrollTo(1200);
    vi.advanceTimersByTime(100);
    expect(crumb()).toBe("Database import");
    expect(current()).toBe("Database import");
    act(() => vi.advanceTimersByTime(100)); // settled: no scroll for 150 ms
    expect(current()).toBe("Database import");
    scrollTo(900); // the user scrolls again
    expect(current()).toBe("Network");
  });
});
