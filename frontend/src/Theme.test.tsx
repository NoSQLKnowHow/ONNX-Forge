import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import type { ThemeChoice } from "./lib/types";
import { json, mockApi, session, settings, TOKEN } from "./test-utils";

/** A fake operating-system preference the test can flip, as a browser's matchMedia would report it. */
function fakeSystem(dark: boolean) {
  const listeners = new Set<() => void>();
  const mq = {
    get matches() {
      return dark;
    },
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  };
  vi.stubGlobal("matchMedia", (q: string) => {
    if (q === "(prefers-reduced-motion: reduce)") return { matches: false }; // asked by the forge
    expect(q).toBe("(prefers-color-scheme: dark)");
    return mq;
  });
  return {
    set(next: boolean) {
      dark = next;
      act(() => listeners.forEach((fn) => fn()));
    },
  };
}

const signIn = (theme: ThemeChoice) => {
  const fetchMock = mockApi({
    "GET /api/session": () => json(session()),
    "GET /api/settings": () => json(settings({ theme })),
    "GET /api/conversions": () => json({ jobs: [], running_job: null }),
    "GET /api/featured": () => json({ models: [] }),
    "GET /api/checked": () => json({ models: [] }),
    "PATCH /api/settings": () => json(settings({ theme })),
  });
  window.history.replaceState(null, "", `/models#token=${TOKEN}`);
  render(<App />);
  return fetchMock;
};
const shown = () => document.documentElement.getAttribute("data-theme");

beforeEach(() => {
  vi.stubGlobal("scrollTo", () => {});
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("Theme: System follows the operating system", () => {
  it("is dark on a dark system and switches when the system does", async () => {
    const system = fakeSystem(true);
    signIn("system");
    await screen.findByText("Convert an embedding model for Oracle");
    await waitFor(() => expect(shown()).toBe("dark"));
    system.set(false);
    expect(shown()).toBe("light");
    system.set(true);
    expect(shown()).toBe("dark");
  });

  it("is light on a light system", async () => {
    fakeSystem(false);
    signIn("system");
    await screen.findByText("Convert an embedding model for Oracle");
    await waitFor(() => expect(shown()).toBe("light"));
  });

  it("keeps an explicit Light or Dark whatever the system says", async () => {
    const system = fakeSystem(true);
    signIn("light");
    await screen.findByText("Convert an embedding model for Oracle");
    await waitFor(() => expect(shown()).toBe("light"));
    system.set(false);
    system.set(true);
    expect(shown()).toBe("light");
  });

  it("the sidebar button flips what's on screen and saves it as an explicit choice", async () => {
    fakeSystem(true);
    const fetchMock = signIn("system");
    await screen.findByText("Convert an embedding model for Oracle");
    await waitFor(() => expect(shown()).toBe("dark"));
    act(() => screen.getByRole("button", { name: /Light/ }).click());
    expect(shown()).toBe("light");
    const patch = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === "PATCH");
    expect(JSON.parse(String((patch![1] as RequestInit).body))).toEqual({ theme: "light" });
  });

  it("starts on System for a new browser, before the server answers", () => {
    fakeSystem(true);
    render(<App />); // no token: the sign-in screen
    expect(shown()).toBe("dark");
  });
});
