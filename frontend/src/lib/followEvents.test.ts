import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureApi, followEvents } from "./api";
import type { JobEvent } from "./types";

const ID = "a".repeat(32);
const EVENTS = `/api/conversions/${ID}/events`;
const JOB = `/api/conversions/${ID}`;

const frame = (seq: number, type: JobEvent["type"] = "log") =>
  `id: ${seq}\ndata: ${JSON.stringify({ seq, ts: "2026-12-10T10:00:00Z", type, msg: `line ${seq}` })}\n\n`;

/** An event stream that sends the frames, then either ends cleanly or drops like a lost connection. */
function stream(frames: string[], drop = false): Response {
  const enc = new TextEncoder();
  let sent = false;
  const body = new ReadableStream<Uint8Array>({
    // Deliver the frames on the first read, then end or drop on the next one:
    // erroring straight away would discard the frames still queued.
    pull(c) {
      if (!sent) {
        sent = true;
        frames.forEach((f) => c.enqueue(enc.encode(f)));
      } else if (drop) c.error(new TypeError("network error"));
      else c.close();
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}
const job = (status: string) => new Response(JSON.stringify({ id: ID, status }), { status: 200, headers: { "Content-Type": "application/json" } });

const fetchMock = vi.fn();
/** Answer requests in order per URL: each entry is used once, the last one repeats. */
function serve(routes: Record<string, Array<() => Response | Promise<never>>>) {
  const used: Record<string, number> = {};
  fetchMock.mockImplementation(async (url: string) => {
    const list = routes[url];
    if (!list) throw new Error(`unexpected request: ${url}`);
    const i = used[url] ?? 0;
    used[url] = i + 1;
    return list[Math.min(i, list.length - 1)]();
  });
}
const urls = () => fetchMock.mock.calls.map(([u]) => u as string);

let ctl = new AbortController();
async function follow(delays = [0]) {
  const seen: number[] = [];
  await followEvents(ID, (e) => seen.push(e.seq), ctl.signal, delays);
  return seen;
}

beforeEach(() => {
  ctl = new AbortController();
  vi.stubGlobal("fetch", fetchMock);
  configureApi("t".repeat(40), () => {});
});
afterEach(() => {
  ctl.abort(); // never leave a loop running into the next test
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetchMock.mockReset();
});

describe("followEvents (issue #12)", () => {
  it("reconnects after a dropped stream and resumes after the last event seen", async () => {
    serve({
      [`${EVENTS}?after=0`]: [() => stream([frame(1), frame(2)], true)],
      [JOB]: [() => job("running")],
      [`${EVENTS}?after=2`]: [() => stream([frame(2), frame(3), frame(4, "done")])],
    });
    expect(await follow()).toEqual([1, 2, 3, 4]); // each line once, none lost
    expect(urls()).toEqual([`${EVENTS}?after=0`, JOB, `${EVENTS}?after=2`]);
  });

  it("makes one last pass when the stream drops just as the job ends", async () => {
    serve({
      [`${EVENTS}?after=0`]: [() => stream([frame(1)])], // ended without a done event
      [JOB]: [() => job("completed")],
      [`${EVENTS}?after=1`]: [() => stream([frame(2), frame(3, "done")])],
    });
    expect(await follow()).toEqual([1, 2, 3]);
  });

  it("stops after the last pass if the log of a finished job has no done event", async () => {
    serve({
      [`${EVENTS}?after=0`]: [() => stream([frame(1)])],
      [JOB]: [() => job("failed")],
      [`${EVENTS}?after=1`]: [() => stream([])],
    });
    expect(await follow()).toEqual([1]);
    expect(urls()).toEqual([`${EVENTS}?after=0`, JOB, `${EVENTS}?after=1`, JOB]);
  });

  it("keeps trying while the server is unreachable, backing off, then picks up where it left off", async () => {
    const offline = () => Promise.reject(new TypeError("Failed to fetch"));
    serve({
      [`${EVENTS}?after=0`]: [() => stream([frame(1)], true)],
      [JOB]: [offline, offline, () => job("running")],
      [`${EVENTS}?after=1`]: [offline, offline, () => stream([frame(2, "done")])],
    });
    const waits: number[] = [];
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      waits.push(ms ?? 0);
      return real(fn, 0);
    }) as typeof setTimeout);
    expect(await follow([1000, 2000, 5000])).toEqual([1, 2]);
    expect(waits).toEqual([1000, 2000, 5000]);
  });

  it("gives up on a 4xx such as a deleted job instead of retrying forever", async () => {
    serve({
      [`${EVENTS}?after=0`]: [() => stream([frame(1)], true)],
      [JOB]: [() => new Response(JSON.stringify({ error: { code: "not_found", message: "gone" } }), { status: 404 })],
      [`${EVENTS}?after=1`]: [() => new Response(JSON.stringify({ error: { code: "not_found", message: "gone" } }), { status: 404 })],
    });
    expect(await follow()).toEqual([1]);
    expect(urls().filter((u) => u.startsWith(EVENTS))).toHaveLength(2);
  });

  it("stops waiting as soon as the screen is closed", async () => {
    serve({ [`${EVENTS}?after=0`]: [() => stream([], true)], [JOB]: [() => job("running")] });
    const done = followEvents(ID, () => {}, ctl.signal, [60_000]);
    await vi.waitFor(() => expect(urls()).toContain(JOB));
    ctl.abort();
    await done; // resolves promptly instead of after 60 s
    expect(urls()).toEqual([`${EVENTS}?after=0`, JOB]);
  });
});
