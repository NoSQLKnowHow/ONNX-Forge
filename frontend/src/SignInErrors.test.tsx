import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";

const TOKEN = "t".repeat(40);
const errorResponse = (status: number, message: string) =>
  new Response(JSON.stringify({ error: { code: "x", message } }), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  vi.stubGlobal("scrollTo", () => {});
  sessionStorage.clear();
  window.history.replaceState(null, "", `/#token=${TOKEN}`);
});
afterEach(() => vi.unstubAllGlobals());

async function signInWith(fetchImpl: () => Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn(fetchImpl));
  render(<App />);
  return screen.findByRole("alert");
}

describe("Sign-in error headings say whose problem it is (issue #51)", () => {
  it("blames the token only when the server refused it", async () => {
    const alert = await signInWith(async () => errorResponse(401, "Unauthorized"));
    expect(alert).toHaveTextContent("That token was not accepted");
  });

  it("says it could not connect when the server can't be reached", async () => {
    const alert = await signInWith(async () => { throw new TypeError("Failed to fetch"); });
    expect(alert).toHaveTextContent("Could not connect");
    expect(alert).toHaveTextContent("Could not reach the ONNX Forge server.");
    expect(alert).not.toHaveTextContent("not accepted");
  });

  it("passes on the server's message when it answers with an error", async () => {
    const alert = await signInWith(async () => errorResponse(500, "Internal error while reading settings."));
    expect(alert).toHaveTextContent("Could not sign in");
    expect(alert).toHaveTextContent("Internal error while reading settings.");
    expect(alert).not.toHaveTextContent("not accepted");
  });
});
