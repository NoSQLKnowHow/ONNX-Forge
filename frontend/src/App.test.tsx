import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { apiError, json, mockApi, session, settings, TOKEN } from "./test-utils";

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
    expect(await screen.findByText("Convert an embedding model for Oracle")).toBeInTheDocument();
    expect(stored()).toBe(TOKEN);
    const [, init] = fetchMock.mock.calls.find(([url]) => String(url) === "/api/session")!;
    expect((init as RequestInit).headers).toMatchObject({ Authorization: `Bearer ${TOKEN}` });
    expect(document.documentElement).toHaveAttribute("data-theme", "dark"); // the saved theme applies
  });

  it("asks for a token when there is none, and signs in with the one typed", async () => {
    mockApi(signedIn);
    render(<App />);
    const field = screen.getByLabelText("Access token");
    const go = screen.getByRole("button", { name: "Continue" });
    expect(go).toBeDisabled();
    fireEvent.change(field, { target: { value: `  ${TOKEN}  ` } });
    fireEvent.click(go);
    expect(await screen.findByText("Convert an embedding model for Oracle")).toBeInTheDocument();
    expect(stored()).toBe(TOKEN); // trimmed
  });

  it("returns to the sign-in page, saying why, when the token is refused", async () => {
    mockApi({ ...signedIn, "GET /api/session": () => apiError(401, "unauthorized", "nope") });
    window.history.replaceState(null, "", `/#token=${TOKEN}`);
    render(<App />);
    expect(await screen.findByText("That token was not accepted")).toBeInTheDocument();
    expect(screen.getByText("The access token was not accepted.")).toBeInTheDocument();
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
    fireEvent.change(await screen.findByLabelText("Hugging Face model id"), { target: { value: "BAAI/bge-base-en-v1.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Check model" }));
    expect(await screen.findByLabelText("Access token")).toBeInTheDocument();
    await waitFor(() => expect(stored()).toBeNull());
  });
});
