import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureApi } from "../lib/api";
import type { Job, JobEvent } from "../lib/types";
import { job, json, mockApi, renderWithApp, TOKEN } from "../test-utils";
import { JobScreen } from "./Job";

const ID = "a".repeat(32);
const T = "2026-12-10T10:00:00.000Z";
const running: Job = job({
  status: "running", finished_at: null, result: null,
  steps: [
    { key: "download", label: "Download model", status: "done", started_at: T, ended_at: T },
    { key: "export", label: "Export to ONNX", status: "running", started_at: T, ended_at: null },
    { key: "validate", label: "Validate", status: "pending", started_at: null, ended_at: null },
    { key: "package", label: "Package bundle", status: "pending", started_at: null, ended_at: null },
  ],
});

/** An event stream the test feeds and closes by hand, the way the server's SSE response arrives. */
function liveStream() {
  let ctl!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctl = c) });
  const enc = new TextEncoder();
  return {
    response: () => new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
    send: (e: JobEvent) => act(async () => ctl.enqueue(enc.encode(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`))),
    end: () => act(async () => ctl.close()),
  };
}

let record: Job;
let stream: ReturnType<typeof liveStream>;
beforeEach(() => {
  vi.stubGlobal("scrollTo", () => {});
  record = running;
  stream = liveStream();
  mockApi({
    [`GET /api/conversions/${ID}/events`]: () => stream.response(),
    [`GET /api/conversions/${ID}`]: () => json(record),
  });
  configureApi(TOKEN, () => {});
});
afterEach(() => vi.unstubAllGlobals());

describe("Job screen while a conversion runs (issue #26)", () => {
  it("shows the steps, streams the log in order, and switches to the result when the job ends", async () => {
    renderWithApp(<JobScreen id={ID} />);
    expect(await screen.findByText("Converting ALL_MINILM_L12_V2")).toBeInTheDocument();
    expect(screen.getByText(/Step 2 of 4 · Export to ONNX/)).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Conversion progress" })).toHaveAttribute("aria-valuetext", "Step 2 of 4 · Export to ONNX");

    // One part per real step, and no percentage: the converter doesn't report progress within a step.
    const parts = [...screen.getByRole("progressbar").children].map((c) => c.className.replace("tr-seg", "").trim());
    expect(parts).toEqual(["done", "active", "", ""]);
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");

    const log = screen.getByRole("log", { name: "Conversion log" });
    expect(within(log).getByText("Waiting for output…")).toBeInTheDocument();
    await stream.send({ seq: 1, ts: T, type: "log", level: "INFO", msg: "Downloading weights" });
    await stream.send({ seq: 2, ts: T, type: "log", level: "OK", msg: "Exported model.onnx" });
    await stream.send({ seq: 3, ts: T, type: "step", key: "export", status: "done" }); // steps come from the record, not the log
    await waitFor(() => expect(within(log).queryByText("Waiting for output…")).toBeNull());
    expect(log.textContent).toMatch(/INFO\s*Downloading weights.*OK\s*Exported model\.onnx/); // in order, with levels
    expect(log.children).toHaveLength(2); // the step event updates the stepper, not the log

    record = job(); // the server finished it
    await stream.send({ seq: 4, ts: T, type: "done" });
    await stream.end();
    expect(await screen.findByRole("button", { name: /Download bundle/ })).toBeInTheDocument();
  });

  it("shows an error line as an error", async () => {
    renderWithApp(<JobScreen id={ID} />);
    const log = await screen.findByRole("log", { name: "Conversion log" });
    await stream.send({ seq: 1, ts: T, type: "log", level: "ERROR", msg: "Tokenizer not supported" });
    const row = await within(log).findByText("Tokenizer not supported");
    expect(row.closest("div")).toHaveClass("row-error");
  });

  it("says so when the conversion does not exist", async () => {
    mockApi({
      [`GET /api/conversions/${ID}/events`]: () => json({ error: { code: "job_not_found", message: "No such conversion." } }, 404),
      [`GET /api/conversions/${ID}`]: () => json({ error: { code: "job_not_found", message: "No such conversion." } }, 404),
    });
    renderWithApp(<JobScreen id={ID} />);
    expect(await screen.findByText("Conversion not found")).toBeInTheDocument();
    expect(screen.getByText("No such conversion.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open History" })).toBeInTheDocument(); // a way on
  });

});

describe("Job screen follows the stream instead of polling (issue #19)", () => {
  const T2 = "2026-12-10T10:01:00.000Z";
  const recordReads = (f: ReturnType<typeof mockApi>) => f.mock.calls.filter(([u]) => String(u) === `/api/conversions/${ID}`).length;

  it("moves the stepper on step events and reads the record only at the start and the end", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fetchMock = mockApi({
        [`GET /api/conversions/${ID}/events`]: () => stream.response(),
        [`GET /api/conversions/${ID}`]: () => json(record),
      });
      renderWithApp(<JobScreen id={ID} />);
      expect(await screen.findByText(/Step 2 of 4 · Export to ONNX/)).toBeInTheDocument();
      await stream.send({ seq: 1, ts: T2, type: "step", key: "export", status: "done" });
      await stream.send({ seq: 2, ts: T2, type: "step", key: "validate", status: "running" });
      expect(await screen.findByText(/Step 3 of 4 · Validate/)).toBeInTheDocument();
      expect(screen.getByRole("progressbar", { name: "Conversion progress" })).toHaveAttribute("aria-valuetext", "Step 3 of 4 · Validate");
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(recordReads(fetchMock)).toBe(1); // no polling while it runs

      record = job();
      await stream.send({ seq: 3, ts: T2, type: "done" });
      await stream.end();
      expect(await screen.findByRole("button", { name: /Download bundle/ })).toBeInTheDocument();
      expect(recordReads(fetchMock)).toBe(2); // once more when it ended
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a queued job as started when its first step begins", async () => {
    record = job({
      status: "queued", started_at: null, finished_at: null, result: null,
      steps: running.steps.map((s) => ({ ...s, status: "pending" as const, started_at: null, ended_at: null })),
    });
    renderWithApp(<JobScreen id={ID} />);
    expect(await screen.findByText(/Step 1 of 4 · Starting/)).toBeInTheDocument();
    await stream.send({ seq: 1, ts: T2, type: "step", key: "download", status: "running" });
    expect(await screen.findByText(/Step 1 of 4 · Download model/)).toBeInTheDocument();
  });

  it("keeps step changes that arrive before the record does", async () => {
    let answer!: (r: Response) => void;
    mockApi({
      [`GET /api/conversions/${ID}/events`]: () => stream.response(),
      [`GET /api/conversions/${ID}`]: () => new Promise<Response>((r) => void (answer = r)),
    });
    renderWithApp(<JobScreen id={ID} />);
    await stream.send({ seq: 1, ts: T2, type: "step", key: "export", status: "done" });
    await stream.send({ seq: 2, ts: T2, type: "step", key: "validate", status: "running" });
    await act(async () => answer(json(running))); // a record read before those two changes
    expect(await screen.findByText(/Step 3 of 4 · Validate/)).toBeInTheDocument();
  });

  it("treats a finished job's record as final while the stream replays its history", async () => {
    record = job({
      status: "cancelled", result: null,
      steps: running.steps.map((s) => (s.key === "export" ? { ...s, status: "cancelled" as const, ended_at: T2 } : s)),
    });
    renderWithApp(<JobScreen id={ID} />);
    expect(await screen.findByText("The conversion was cancelled")).toBeInTheDocument();
    await stream.send({ seq: 1, ts: T, type: "step", key: "export", status: "running" }); // replayed from the log
    expect(screen.getByText("The conversion was cancelled")).toBeInTheDocument();
    expect(screen.getByText(/· cancelled/)).toBeInTheDocument();
  });
});

