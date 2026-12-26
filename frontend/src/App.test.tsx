import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { apiError, job, json, mockApi, session, settings, TOKEN } from "./test-utils";

const signedIn = {
  "GET /api/session": () => json(session()),
  "GET /api/settings": () => json(settings({ theme: "dark" })),
  "GET /api/conversions": () => json({ jobs: [], running_job: null }),
  "GET /api/featured": () => json({ models: [] }),
};
const stored = () => sessionStorage.getItem("onnxforge.token");

beforeEach(() => {
  vi.stubGlobal("scrollTo", () => {});
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});
afterEach(() => vi.unstubAllGlobals());

describe("Signing in (issue #26)", () => {
  it("takes a token from the link, removes it from the address bar, and signs in with it", async () => {
    const fetchMock = mockApi(signedIn);
    window.history.replaceState(null, "", `/#token=${TOKEN}`);
    render(<App />);
    expect(window.location.hash).toBe(""); // gone before anything else happens
    expect(await screen.findByRole("heading", { name: "Raw model in. Oracle-ready ONNX out." })).toBeInTheDocument();
    expect(stored()).toBe(TOKEN);
    const [, init] = fetchMock.mock.calls.find(([url]) => String(url) === "/api/session")!;
    expect((init as RequestInit).headers).toMatchObject({ Authorization: `Bearer ${TOKEN}` });
    // The theme is applied by an effect just after that render, so wait for it rather than racing it.
    await waitFor(() => expect(document.documentElement).toHaveAttribute("data-theme", "dark")); // the saved theme applies
  });

  it("opens the page the link points at, not always home", async () => {
    mockApi({ ...signedIn, "GET /api/checked": () => json({ models: [] }) });
    window.history.replaceState(null, "", `/models#token=${TOKEN}`);
    render(<App />);
    expect(await screen.findByText("Convert an embedding model for Oracle")).toBeInTheDocument();
  });

  it("asks for a token when there is none, and signs in with the one typed", async () => {
    mockApi(signedIn);
    render(<App />);
    const field = screen.getByLabelText("Access token");
    const go = screen.getByRole("button", { name: "Sign in" });
    expect(go).toBeDisabled();
    fireEvent.change(field, { target: { value: `  ${TOKEN}  ` } });
    fireEvent.click(go);
    expect(await screen.findByRole("heading", { name: "Raw model in. Oracle-ready ONNX out." })).toBeInTheDocument();
    expect(stored()).toBe(TOKEN); // trimmed
  });

  it("returns to the sign-in page, saying why, when the token is refused", async () => {
    mockApi({ ...signedIn, "GET /api/session": () => apiError(401, "unauthorized", "nope") });
    window.history.replaceState(null, "", `/#token=${TOKEN}`);
    render(<App />);
    expect(await screen.findByText("That token was not accepted")).toBeInTheDocument();
    expect(screen.getByText("Copy the whole token or link and try again. The command below prints the current one.")).toBeInTheDocument();
    expect(stored()).toBeNull();
  });

  it("says when the server can't be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    window.history.replaceState(null, "", `/#token=${TOKEN}`);
    render(<App />);
    expect(await screen.findByText("Could not reach the ONNX Forge server.")).toBeInTheDocument();
    expect(screen.getByLabelText("Access token")).toBeInTheDocument();
  });

  it("signs out when the token stops working mid-session", async () => {
    mockApi({ ...signedIn, "POST /api/eligibility": () => apiError(401, "unauthorized", "nope") });
    sessionStorage.setItem("onnxforge.token", TOKEN);
    render(<App />);
    fireEvent.change(await screen.findByLabelText("Hugging Face model id or link"), { target: { value: "BAAI/bge-base-en-v1.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Check model" }));
    expect(await screen.findByLabelText("Access token")).toBeInTheDocument();
    await waitFor(() => expect(stored()).toBeNull());
  });
});

describe("The job list while a conversion runs (issue #19)", () => {
  const ID = "a".repeat(32);
  const active = job({ status: "running", finished_at: null, result: null, steps: [] });
  const reads = (f: ReturnType<typeof mockApi>, path: string) => f.mock.calls.filter(([u]) => String(u) === path).length;
  const LIST = "/api/conversions", JOB = `/api/conversions/${ID}`;

  it("asks about nothing on that job's own screen, and only about that job once you leave it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fetchMock = mockApi({
        ...signedIn,
        "GET /api/conversions": () => json({ jobs: [active], running_job: ID }),
        [`GET /api/conversions/${ID}/events`]: () => new Response(new ReadableStream(), { headers: { "Content-Type": "text/event-stream" } }),
        [`GET /api/conversions/${ID}`]: () => json(active),
      });
      sessionStorage.setItem("onnxforge.token", TOKEN);
      window.history.replaceState(null, "", `/jobs/${ID}`);
      render(<App />);
      expect(await screen.findByText("Converting ALL_MINILM_L12_V2")).toBeInTheDocument();
      await waitFor(() => expect(reads(fetchMock, JOB)).toBe(1)); // the screen's own read
      const lists = reads(fetchMock, LIST), jobs = reads(fetchMock, JOB);
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect([reads(fetchMock, LIST), reads(fetchMock, JOB)]).toEqual([lists, jobs]); // the screen follows the stream instead

      fireEvent.click(screen.getByRole("button", { name: "History" }));
      await act(() => vi.advanceTimersByTimeAsync(7_000));
      expect(reads(fetchMock, JOB)).toBeGreaterThanOrEqual(jobs + 2); // every 3 s
      expect(reads(fetchMock, LIST)).toBe(lists + 1); // History's own read: the whole list may be long
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("A conversion that runs while you are on another screen", () => {
  const step = (key: string, status: "done" | "running" | "pending") => ({ key, label: key, status, started_at: null, ended_at: null });
  const active = job({ status: "running", finished_at: null, result: null, steps: [step("check", "done"), step("convert", "running"), step("package", "pending")] });
  const finished = { status: "completed", finished_at: "2026-12-10T10:01:00.000Z" } as const;
  let list: ReturnType<typeof job>[];
  const open = async () => {
    list = [active];
    mockApi({
      ...signedIn,
      "GET /api/conversions": () => json({ jobs: list, running_job: null }),
      [`GET /api/conversions/${active.id}`]: () => json(list[0]),
    });
    sessionStorage.setItem("onnxforge.token", TOKEN);
    window.history.replaceState(null, "", "/history");
    render(<App />);
    await screen.findByText("Converting now");
  };
  const finish = async (over: Partial<ReturnType<typeof job>>) => {
    list = [{ ...active, ...over }];
    await act(() => vi.advanceTimersByTimeAsync(3_100));
  };
  beforeEach(() => { cleanup(); vi.useFakeTimers({ shouldAdvanceTime: true }); });
  afterEach(() => { vi.useRealTimers(); });

  it("shows its step in the sidebar and the tab, then says when it is ready until dismissed", async () => {
    await open();
    expect(screen.getByText("Step 2 of 3")).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe("2/3 ALL_MINILM_L12_V2 · ONNX Forge"));
    await finish({ ...finished, mock: false, result: { ...job().result!, smoke: { status: "passed", dimensions: 384, norm: 1, latency_ms: 5 } } });
    expect(screen.getByText(/is ready\. Converted in/)).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe("Ready: ALL_MINILM_L12_V2 · ONNX Forge"));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/is ready\. Converted in/)).toBeNull();
    await waitFor(() => expect(document.title).toBe("History · ONNX Forge"));
  });

  it("does not call a model ready when its test did not run", async () => {
    await open();
    await finish({ ...finished, mock: false, result: job().result }); // the smoke test was skipped
    expect(screen.getByText(/was converted in/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "See the result" })).toBeInTheDocument();
    expect(screen.queryByText(/is ready/)).toBeNull();
  });

  it("says when it failed, and stays quiet about one you cancelled", async () => {
    await open();
    await finish({ status: "failed", error: { code: "timeout", message: "" } });
    expect(screen.getByText(/could not be converted/)).toBeInTheDocument();
    cleanup();
    await open();
    await finish({ status: "cancelled" });
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });
});

describe("Reloading a working screen", () => {
  it("waits in the app's own theme, without the forge", async () => {
    let go!: () => void;
    const gate = new Promise<void>((r) => { go = r; });
    mockApi({ ...signedIn, "GET /api/settings": async () => { await gate; return json(settings()); } });
    sessionStorage.setItem("onnxforge.token", TOKEN);
    window.history.replaceState(null, "", "/history");
    const { container } = render(<App />);
    expect(screen.getByText("Connecting…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "History" })).toHaveAttribute("aria-current", "page"); // the frame is up already
    expect(container.querySelector(".forge")).toBeNull();
    go();
    expect(await screen.findByRole("heading", { name: "History" })).toBeInTheDocument();
  });
});
