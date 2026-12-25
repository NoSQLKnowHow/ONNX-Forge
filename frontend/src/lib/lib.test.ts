import { describe, expect, it, beforeEach } from "vitest";
import { parseSse } from "./api";
import { compactNumber, countWord, formatBytes, formatDuration, isLangCode, isModelId, longDuration, modelFileName, normNote, relativeTime, sanitizeTarget, TARGET_RE } from "./format";
import { parseRoute } from "./router";
import { highlightSql } from "./sql";
import { clearToken, loadToken, readTokenFromHash, saveToken } from "./token";

describe("model id and target validation mirror the server", () => {
  it("accepts real ids", () => {
    for (const id of ["BAAI/bge-base-en-v1.5", "bert-base-uncased", "a/b", "org/name_with.dots-and_dash"]) expect(isModelId(id)).toBe(true);
  });
  it("rejects hostile ids", () => {
    for (const id of ["", "../etc/passwd", "a/../b", "a//b", "a/b/c", "a b/c", "-bad/x", ".hidden/x", "x/y?z=1", "x/y#f", "a\\b", "x".repeat(200)]) expect(isModelId(id)).toBe(false);
  });
  it("matches the Oracle identifier rule", () => {
    expect(TARGET_RE.test("BGE_BASE")).toBe(true);
    for (const bad of ["", "bge", "1ABC", "A B", "A;DROP", "A-B", "A".repeat(129)]) expect(TARGET_RE.test(bad)).toBe(false);
  });
  it("sanitizes like the server", () => {
    expect(sanitizeTarget("BAAI/bge-base-en-v1.5", false)).toBe("BGE_BASE_EN_V1_5");
    expect(sanitizeTarget("sentence-transformers/all-MiniLM-L12-v2", false)).toBe("ALL_MINILM_L12_V2");
    expect(sanitizeTarget("BAAI/bge-base-en-v1.5", true)).toBe("BGE_BASE_EN_V1_5_INT8");
    expect(sanitizeTarget("no-org-model", false)).toBe("NO_ORG_MODEL");
    expect(sanitizeTarget("org/9lives", false).startsWith("M_")).toBe(true);
    expect(TARGET_RE.test(sanitizeTarget("a".repeat(300) + "/" + "b".repeat(300), true))).toBe(true);
  });
  it("checks language codes", () => {
    for (const ok of ["en", "fra", "pt-BR"]) expect(isLangCode(ok)).toBe(true);
    for (const bad of ["e", "english", "en;rm", "en-", "a-b-c"]) expect(isLangCode(bad)).toBe(false);
  });
});

describe("formatting", () => {
  it("writes small counts as words and larger ones as digits", () => {
    expect([countWord(1), countWord(5), countWord(10), countWord(11), countWord(25)]).toEqual(["one", "five", "ten", "11", "25"]);
  });
  it("formats bytes, numbers and durations", () => {
    expect(formatBytes(null)).toBe("unknown");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(208 * 1024 * 1024)).toBe("208 MB");
    expect(formatBytes(1.5 * 1024 ** 3)).toBe("1.5 GB");
    expect(compactNumber(3_100_000)).toBe("3.1M");
    expect(compactNumber(980)).toBe("980");
    expect(formatDuration(118)).toBe("1:58");
    expect(formatDuration(null)).toBe("-");
    expect(longDuration(118)).toBe("1 minute 58 seconds");
    expect(longDuration(1)).toBe("1 second");
  });
  it("describes relative time", () => {
    const now = Date.parse("2026-01-10T12:00:00Z");
    expect(relativeTime("2026-01-10T11:59:50Z", now)).toBe("just now");
    expect(relativeTime("2026-01-10T11:48:00Z", now)).toBe("12 min ago");
    expect(relativeTime("2026-01-09T11:00:00Z", now)).toBe("Yesterday");
  });
});

describe("access token handling", () => {
  beforeEach(() => {
    sessionStorage.clear();
    window.history.replaceState(null, "", "/");
  });
  it("reads a token only from a well-formed fragment", () => {
    expect(readTokenFromHash("#token=" + "a".repeat(30))).toBe("a".repeat(30));
    expect(readTokenFromHash("#token=short")).toBeNull();
    expect(readTokenFromHash("#token=" + "a".repeat(30) + "<script>")).toBeNull();
    expect(readTokenFromHash("")).toBeNull();
  });
  it("stores the token and strips it from the address bar", () => {
    const t = "Zz9_-".repeat(8);
    window.history.replaceState(null, "", `/history#token=${t}`);
    expect(loadToken()).toBe(t);
    expect(window.location.hash).toBe("");
    expect(window.location.pathname).toBe("/history");
    expect(loadToken()).toBe(t); // now from sessionStorage
  });
  it("forgets the token", () => {
    saveToken("x".repeat(30));
    clearToken();
    expect(loadToken()).toBeNull();
  });
});

describe("server-sent events", () => {
  it("parses complete frames and keeps the partial remainder", () => {
    const a = `id: 1\ndata: ${JSON.stringify({ seq: 1, type: "log", msg: "a" })}\n\n`;
    const b = `id: 2\ndata: ${JSON.stringify({ seq: 2, type: "done" })}\n\n`;
    const out = parseSse(a + b + "id: 3\ndata: {\"seq\":3");
    expect(out.events.map((e) => e.seq)).toEqual([1, 2]);
    expect(out.rest).toBe('id: 3\ndata: {"seq":3');
  });
  it("ignores keep-alive comments and malformed frames", () => {
    const out = parseSse(": keep-alive\n\ndata: not json\n\ndata: {\"seq\":9,\"type\":\"log\"}\n\n");
    expect(out.events.map((e) => e.seq)).toEqual([9]);
  });
});

describe("routing", () => {
  it("maps paths to routes", () => {
    expect(parseRoute("/").name).toBe("home");
    expect(parseRoute("/models").name).toBe("models");
    expect(parseRoute("/models", "?model=BAAI%2Fbge-small-en-v1.5")).toEqual({ name: "models", model: "BAAI/bge-small-en-v1.5" });
    expect(parseRoute("/configure").name).toBe("configure");
    expect(parseRoute("/history/").name).toBe("history");
    expect(parseRoute("/settings").name).toBe("settings");
    expect(parseRoute("/jobs/" + "a".repeat(32))).toEqual({ name: "job", id: "a".repeat(32) });
  });
  it("does not treat a malformed job id as a job", () => {
    expect(parseRoute("/jobs/../etc").name).toBe("models");
    expect(parseRoute("/jobs/" + "z".repeat(32)).name).toBe("models");
  });
  it("reads a bounded ?model= value", () => {
    expect(parseRoute("/", "?model=BAAI%2Fbge-small-en-v1.5")).toEqual({ name: "models", model: "BAAI/bge-small-en-v1.5" });
    expect(parseRoute("/", "?model=" + "x".repeat(300))).toEqual({ name: "models", model: null });
  });
});

describe("SQL highlighting returns text, never HTML", () => {
  it("classifies comments, strings, keywords and functions", () => {
    const segs = highlightSql("-- note\nSELECT VECTOR_EMBEDDING(M USING 'hi' AS DATA) FROM dual;");
    const by = (cls: string) => segs.filter((s) => s.cls === cls).map((s) => s.text.trim());
    expect(by("c-cmt")).toContain("-- note");
    expect(by("c-str")).toContain("'hi'");
    expect(by("c-kw")).toEqual(expect.arrayContaining(["SELECT", "USING", "AS", "FROM"]));
    expect(by("c-fn")).toContain("VECTOR_EMBEDDING");
  });
  it("round-trips the original text exactly, including angle brackets", () => {
    const sql = "-- <script>alert(1)</script>\nSELECT '<img src=x onerror=1>' FROM dual;";
    expect(highlightSql(sql).map((s) => s.text).join("")).toBe(sql + "\n");
  });
});

describe("the output-norm note is honest about what was measured", () => {
  it("says L2 verified only when the length is 1.0 and normalization was requested", () => {
    expect(normNote(1.0, true)).toEqual({ text: "L2 verified", ok: true });
    expect(normNote(0.9996, true).ok).toBe(true);
  });
  it("does not claim verification when the length is wrong", () => {
    const n = normNote(5.3, true);
    expect(n.ok).toBe(false);
    expect(n.text).not.toContain("verified");
  });
  it("handles normalization being off and an unmeasured output", () => {
    expect(normNote(7.2, false)).toEqual({ text: "L2 off", ok: false });
    expect(normNote(1.0, false).text).toBe("L2 off, unit length");
    expect(normNote(undefined, true)).toEqual({ text: "not measured", ok: false });
  });
});

describe("the output model file follows the external-data choice", () => {
  it("is a .zip with external data and a .onnx as a single file", () => {
    expect(modelFileName("minilm", true)).toBe("minilm.zip");
    expect(modelFileName("minilm", false)).toBe("minilm.onnx");
  });
});
