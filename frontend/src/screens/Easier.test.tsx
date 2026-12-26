import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppCtx, type AppState } from "../app-context";
import { ConnectionNotice, ScreenGuard } from "../components/Safety";
import { api, ApiError } from "../lib/api";
import { defaults, dropDraft, fromRun, loadDraft, saveDraft, toRequest } from "../lib/draft";
import { whatNext } from "../lib/format";
import { announce, setNotify } from "../lib/notify";
import { isHfLink, notAModel, toModelId, toToken } from "../lib/paste";
import { RouterProvider } from "../lib/router";
import type { Job, Report, Session, Settings } from "../lib/types";
import { Configure } from "./Configure";
import { JobScreen, lastTime } from "./Job";
import { Models } from "./Models";

const session = { ok: true, version: "0.1.0", converter: "oml4py", mock: false, preconfigured_known: false, source_url: "https://example.invalid", running_job: null, retention_count: 5 } as unknown as Session;
const report = (over: Partial<Report> = {}): Report =>
  ({
    model_id: "BAAI/bge-small-en-v1.5", revision: "r".repeat(40), author: "BAAI", license: "mit", downloads: 1, likes: 1, last_modified: null,
    hf_url: "https://huggingface.co/BAAI/bge-small-en-v1.5", verdict: "eligible", requires_opt_in: false, preconfigured: null,
    tokenizer: { class: "BertTokenizer", family: "bert", inferred: false, supported_families: ["bert"], docs_url: "https://docs.invalid", docs_last_verified: "" },
    estimates: { dimensions: 384, max_tokens: 512, size_bytes: 133_000_000, do_lower_case: true }, recommended_quantization: "none",
    checks: [{ key: "tokenizer", status: "pass", title: "Tokenizer supported", detail: "" }], ...over,
  }) as unknown as Report;
const job = (over: Record<string, unknown> = {}, req: Record<string, unknown> = {}): Job =>
  ({
    id: "a".repeat(32), status: "completed", mock: false, created_at: "2026-12-20T10:00:00Z", started_at: "2026-12-20T10:00:00Z", finished_at: "2026-12-20T10:04:12Z",
    steps: [], result: null, ...over, request: { ...toRequest(report(), defaults(report())), ...req },
  }) as unknown as Job;

function show(ui: React.ReactNode, over: Partial<AppState> = {}) {
  const state: AppState = {
    session, settings: {} as Settings, jobs: [], theme: "light", themeChoice: "system", report: report(), setReport: vi.fn(),
    refreshJobs: async () => {}, refreshSettings: async () => {}, refreshSession: async () => {}, setTheme: () => {}, logout: () => {}, ...over,
  };
  return render(<RouterProvider><AppCtx.Provider value={state}>{ui}</AppCtx.Provider></RouterProvider>);
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal("scrollTo", () => {});
  window.history.replaceState(null, "", "/models");
  vi.spyOn(api, "featured").mockResolvedValue({ models: [] });
  vi.spyOn(api, "checked").mockResolvedValue({ models: [] });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Pasting", () => {
  it.each([
    ["BAAI/bge-small-en-v1.5", "BAAI/bge-small-en-v1.5"],
    ["  https://huggingface.co/BAAI/bge-small-en-v1.5  ", "BAAI/bge-small-en-v1.5"],
    ["huggingface.co/BAAI/bge-small-en-v1.5/", "BAAI/bge-small-en-v1.5"],
    ["https://hf.co/BAAI/bge-small-en-v1.5/blob/main/config.json?download=true#L3", "BAAI/bge-small-en-v1.5"],
    ["https://huggingface.co/bert-base-uncased/tree/main", "bert-base-uncased"],
    ["https://huggingface.co/datasets/squad", null],
    ["https://huggingface.co/", null],
    ["https://huggingface.co.evil.example/BAAI/bge", null],
    ["https://example.com/BAAI/bge", null],
    ["../etc/passwd", null],
    ["", null],
  ])("reads %j as %j", (text, id) => expect(toModelId(text)).toBe(id));

  it("explains a link that isn't a model differently from a bad id", () => {
    expect(isHfLink("https://huggingface.co/datasets/squad")).toBe(true);
    expect(notAModel("https://huggingface.co/datasets/squad")).toMatch(/doesn't lead to a model/);
    expect(notAModel("what is this")).toMatch(/does not look like/);
  });

  it("finds the token in a whole sign-in link", () => {
    const t = "Ab_-".repeat(8);
    expect(toToken(`http://127.0.0.1:7860/#token=${t}`)).toBe(t);
    expect(toToken(`  ${t} `)).toBe(t);
  });

  it("turns a link into its id as it is pasted", async () => {
    show(<Models initialModel={null} />, { report: null });
    const field = screen.getByLabelText<HTMLInputElement>("Hugging Face model id");
    fireEvent.paste(field, { clipboardData: { getData: () => "https://huggingface.co/BAAI/bge-small-en-v1.5" } });
    expect(field.value).toBe("BAAI/bge-small-en-v1.5");
  });
});

describe("Convert now", () => {
  it("starts with exactly the standard settings", async () => {
    const start = vi.spyOn(api, "start").mockResolvedValue(job());
    show(<Models initialModel={null} />);
    expect(screen.getByText("BGE_SMALL_EN_V1_5")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Convert now/ }));
    await waitFor(() => expect(window.location.pathname).toBe(`/jobs/${"a".repeat(32)}`));
    expect(start).toHaveBeenCalledWith({
      model_id: "BAAI/bge-small-en-v1.5", target_name: "BGE_SMALL_EN_V1_5", max_sequence_length: 512, normalize: true, quantization: "none", external_data: true,
      distance_metric: "COSINE", do_lower_case: true, languages: [], smoke_text: "Hello, Oracle AI Database", trust_remote_code: false,
    });
  });

  it.each([
    ["has a warning", report({ verdict: "eligible_with_warnings", checks: [{ key: "size", status: "warn", title: "Large model", detail: "" }] as Report["checks"] })],
    ["needs custom code", report({ requires_opt_in: true })],
    ["is not eligible", report({ verdict: "not_eligible" })],
  ])("is not offered when the model %s", (_, r) => {
    show(<Models initialModel={null} />, { report: r });
    expect(screen.queryByRole("button", { name: /Convert now/ })).toBeNull();
  });

  it("waits while another conversion runs, and says which", () => {
    show(<Models initialModel={null} />, { jobs: [job({ status: "running" }, { target_name: "OTHER" })] });
    expect(screen.getByRole("button", { name: /Convert now/ })).toBeDisabled();
    expect(document.getElementById("quick-note")).toHaveTextContent("available once OTHER has finished");
  });

  it("steps aside when settings of the user's own are waiting", () => {
    saveDraft(report(), { ...defaults(report()), quant: "int8" });
    show(<Models initialModel={null} />);
    expect(screen.queryByRole("button", { name: /Convert now/ })).toBeNull();
    expect(screen.getByText(/Configure picks up where you left off/)).toBeInTheDocument();
  });

  it("shows a refusal and can be tried again", async () => {
    vi.spyOn(api, "start").mockRejectedValue(new ApiError(409, "conversion_running", "A conversion is already running."));
    show(<Models initialModel={null} />);
    fireEvent.click(screen.getByRole("button", { name: /Convert now/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("A conversion is already running.");
    expect(screen.getByRole("button", { name: /Convert now/ })).toBeEnabled();
  });
});

describe("A failed check offers the way out", () => {
  const failWith = async (e: ApiError) => {
    vi.spyOn(api, "eligibility").mockRejectedValue(e);
    show(<Models initialModel={null} />, { report: null });
    fireEvent.change(screen.getByLabelText("Hugging Face model id"), { target: { value: "org/private" } });
    fireEvent.click(screen.getByRole("button", { name: "Check model" }));
    return within(await screen.findByRole("alert"));
  };
  it("leads to the token in Settings, and Back checks the model again", async () => {
    const alert = await failWith(new ApiError(404, "hf_no_access", "No access."));
    const replaced = vi.spyOn(window.history, "replaceState");
    fireEvent.click(alert.getByRole("button", { name: "Add a token in Settings" }));
    expect(replaced).toHaveBeenCalledWith(null, "", "/models?model=org%2Fprivate");
    expect(window.location.pathname + window.location.hash).toBe("/settings#huggingface");
  });
  it("offers only another try when Hugging Face is down", async () => {
    const alert = await failWith(new ApiError(502, "hf_unreachable", "Could not reach Hugging Face."));
    expect(alert.queryByRole("button", { name: /token/ })).toBeNull();
    fireEvent.click(alert.getByRole("button", { name: "Try again" }));
    expect(api.eligibility).toHaveBeenLastCalledWith("org/private");
  });
});

describe("Configure remembers", () => {
  it("keeps what was changed when you come back, marks it, and can reset it", () => {
    const first = show(<Configure />);
    fireEvent.change(screen.getByLabelText("Target model name"), { target: { value: "mine" } });
    first.unmount();
    show(<Configure />);
    expect(screen.getByLabelText("Target model name")).toHaveValue("MINE");
    expect(screen.getByText("Target").closest(".kvr")).toHaveClass("changed");
    expect(screen.getByText("Quantization", { selector: ".k" }).closest(".kvr")).not.toHaveClass("changed");
    fireEvent.click(screen.getByRole("button", { name: "Reset to standard" }));
    expect(screen.getByLabelText("Target model name")).toHaveValue("BGE_SMALL_EN_V1_5");
    expect(screen.queryByRole("button", { name: "Reset to standard" })).toBeNull();
  });

  it("never remembers the permission to run custom code", () => {
    const custom = report({ requires_opt_in: true, custom_code: [] });
    const first = show(<Configure />, { report: custom });
    fireEvent.click(screen.getByRole("checkbox"));
    first.unmount();
    show(<Configure />, { report: custom });
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    expect(JSON.stringify({ ...sessionStorage })).not.toMatch(/trust|optIn/i);
  });

  it("keeps each model's settings apart and ignores a damaged record", () => {
    const d = { ...defaults(report()), maxLen: "128" };
    saveDraft(report(), d);
    expect(loadDraft(report())).toEqual(d);
    expect(loadDraft(report({ model_id: "a/b" }))).toBeNull();
    dropDraft("BAAI/bge-small-en-v1.5");
    expect(loadDraft(report())).toBeNull();
    sessionStorage.setItem("onnxforge.drafts", '{"BAAI/bge-small-en-v1.5":{"maxLen":5}}');
    expect(loadDraft(report())).toBeNull();
    sessionStorage.setItem("onnxforge.drafts", "not json");
    expect(loadDraft(report())).toBeNull();
  });

  it("doesn't count an untouched form, or an earlier run's own suggested name, as changed", () => {
    show(<Configure />).unmount();
    expect(loadDraft(report())).toBeNull();
    expect(fromRun(job()).name).toBeNull();
    expect(fromRun(job({}, { target_name: "BGE_SMALL_EN_V1_5_INT8", quantization: "int8" })).name).toBeNull();
    expect(fromRun(job({}, { target_name: "MINE" })).name).toBe("MINE");
  });

  it("says up front that another conversion is running", () => {
    show(<Configure />, { jobs: [job({ status: "running" }, { target_name: "OTHER" })] });
    for (const b of screen.getAllByRole("button", { name: /Start conversion/ })) expect(b).toBeDisabled();
    expect(screen.getByText("One conversion runs at a time").parentElement).toHaveTextContent("OTHER is still converting");
  });

  it("points out a name already used for another model, but not for the same one", () => {
    const other = show(<Configure />, { jobs: [job({}, { model_id: "someone/bge-small-en-v1.5" })] });
    expect(screen.getByText("someone/bge-small-en-v1.5")).toBeInTheDocument();
    other.unmount();
    show(<Configure />, { jobs: [job()] });
    expect(screen.queryByText(/already used this name/)).toBeNull();
  });
});

describe("No dead ends", () => {
  it("offers another model when this one is blocked, ready to be typed over", () => {
    show(<Models initialModel={null} />, { report: report({ verdict: "not_eligible", checks: [{ key: "tokenizer", status: "block", title: "Tokenizer is not supported", detail: "" }] as Report["checks"] }) });
    fireEvent.click(screen.getByRole("button", { name: "Check another model" }));
    expect(screen.getByLabelText("Hugging Face model id")).toHaveFocus();
  });

  it("knows which failures can't go better a second time, and what an out-of-memory kill looks like", () => {
    expect(whatNext({ code: "missing_package", message: "" }).again).toBe(false);
    expect(whatNext({ code: "interrupted", message: "" }).again).toBe(true);
    expect(whatNext({ code: "worker_failed", message: "The converter stopped unexpectedly (exit code -9)." }).text).toMatch(/out of memory/);
    expect(whatNext({ code: "worker_failed", message: "The converter stopped unexpectedly (exit code 1)." }).text).toBeUndefined();
    expect(whatNext(null)).toEqual({ again: true });
  });
});

describe("How long it took last time", () => {
  const now = job({ id: "b".repeat(32), status: "running" });
  it("uses the newest finished run of the same model and precision", () => {
    const older = job({ id: "c".repeat(32), created_at: "2026-12-01T10:00:00Z", finished_at: "2026-12-20T11:00:00Z" });
    expect(lastTime(now, [now, older, job()])).toBe(252);
  });
  it("says nothing from runs that don't compare", () => {
    expect(lastTime(now, [now, job({ status: "failed" }), job({ mock: true }), job({}, { quantization: "int8" }), job({}, { model_id: "a/b" })])).toBeNull();
  });
});

describe("Desktop notice", () => {
  const made: { title: string; onclick?: () => void }[] = [];
  const stub = (permission: string, answer = "granted") => {
    made.length = 0;
    class N {
      static permission = permission;
      static requestPermission = vi.fn(async () => (N.permission = answer));
      onclick?: () => void;
      close = () => {};
      constructor(public title: string) { made.push(this); }
    }
    vi.stubGlobal("Notification", N);
    vi.stubGlobal("isSecureContext", true);
    return N;
  };
  it("asks permission only when turned on, and appears only while the tab is hidden", async () => {
    const N = stub("default");
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    announce(job(), () => {});
    expect(made).toHaveLength(0);
    expect(N.requestPermission).not.toHaveBeenCalled();
    expect(await setNotify(true)).toBe(true);
    const open = vi.fn();
    announce(job({ status: "failed" }), open);
    expect(made[0].title).toBe("BGE_SMALL_EN_V1_5: The conversion failed");
    made[0].onclick?.();
    expect(open).toHaveBeenCalled();
    hidden.mockReturnValue(false);
    announce(job({ status: "failed" }), open);
    expect(made).toHaveLength(1);
  });
  it("stays off when the browser is told no", async () => {
    stub("default", "denied");
    expect(await setNotify(true)).toBe(false);
  });
});

describe("When something breaks", () => {
  it("says the server isn't answering, keeps trying, and says when it is back", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("down"));
    vi.stubGlobal("fetch", fetchMock);
    const back = vi.fn();
    render(<ConnectionNotice onBack={back} />);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    await act(async () => { await api.jobs().catch(() => {}); });
    expect(screen.getByRole("status")).toHaveTextContent("ONNX Forge isn't answering.");
    fetchMock.mockImplementation(async () => new Response("{}", { status: 200 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(screen.getByRole("status")).toHaveTextContent("Connected again.");
    expect(back).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(4100); });
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("keeps a conversion on screen while the server is away, and brings it up to date when it is back", async () => {
    const running = { ...job({ status: "running", finished_at: null }), steps: [{ key: "a", label: "Convert it", status: "running", started_at: null, ended_at: null }] } as unknown as Job;
    const failed = { ...running, status: "failed", error: { code: "interrupted", message: "ONNX Forge restarted while this job was running." } } as unknown as Job;
    let up = true;
    let restarted = false;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (!up) throw new TypeError("down");
      if (url.includes("/events")) { up = false; restarted = true; return new Response('id: 1\ndata: {"seq":1,"ts":"2026-12-20T10:00:01Z","type":"done","status":"failed"}\n\n'); }
      return new Response(JSON.stringify(restarted ? failed : running));
    }));
    show(<JobScreen id={running.id} />, { jobs: [running] });
    await waitFor(() => expect(up).toBe(false));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByText(/not found/)).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Converting");
    up = true;
    await act(async () => { await api.job(running.id); });
    expect(await screen.findByText("The conversion failed")).toBeInTheDocument();
    expect(screen.getByText(/Nothing was wrong with the model/)).toBeInTheDocument();
  });

  it("shows a way on instead of a blank page when a screen faults", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const Broken = () => { throw new Error("boom"); };
    render(<ScreenGuard><Broken /></ScreenGuard>);
    expect(screen.getByRole("alert")).toHaveTextContent("This screen ran into a problem");
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
    expect(screen.getByText(/boom/)).toBeInTheDocument();
  });
});
