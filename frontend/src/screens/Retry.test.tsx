import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppCtx } from "../app-context";
import { configureApi } from "../lib/api";
import { clearRetry } from "../lib/retry";
import { RouterProvider, useRouter } from "../lib/router";
import type { Job, Report } from "../lib/types";
import { appState, job, json, mockApi, report, TOKEN } from "../test-utils";
import { Configure } from "./Configure";
import { JobScreen } from "./Job";

const ID = "a".repeat(32);
const failed: Job = job({
  status: "failed", result: null, error: { code: "timeout", message: "The conversion ran longer than 30 minutes and was stopped." },
  steps: [
    { key: "eligibility", label: "Eligibility check", status: "done", started_at: "2026-12-10T10:00:00.000Z", ended_at: "2026-12-10T10:00:00.000Z" },
    { key: "convert", label: "Convert", status: "error", started_at: "2026-12-10T10:00:00.000Z", ended_at: "2026-12-10T10:01:00.000Z" },
  ],
  request: { ...job().request, target_name: "DOCS_SEARCH", quantization: "int8", max_sequence_length: 300, languages: ["en", "fr"], trust_remote_code: true },
});

/** The failed run and Configure, joined by the real router, with the report held as the app holds it. */
function Screens() {
  const [r, setR] = useState<Report | null>(null);
  return <AppCtx.Provider value={appState({ report: r, setReport: setR, jobs: [failed] })}><Where /></AppCtx.Provider>;
}
function Where() {
  const { route, navigate } = useRouter();
  if (route.name === "job") return <JobScreen id={route.id} />;
  if (route.name === "configure") return <Configure />;
  return <button type="button" onClick={() => navigate("/configure")}>elsewhere: {route.name}</button>;
}
const show = () => render(<RouterProvider><Screens /></RouterProvider>);

let answer: () => Response | Promise<Response>;
beforeEach(() => {
  vi.stubGlobal("scrollTo", () => {});
  window.history.replaceState(null, "", `/jobs/${ID}`);
  answer = () => json(report({ requires_opt_in: true, verdict: "eligible_with_warnings" }));
  mockApi({
    [`GET /api/conversions/${ID}/events`]: () => new Response("", { status: 200, headers: { "Content-Type": "text/event-stream" } }),
    [`GET /api/conversions/${ID}`]: () => json(failed),
    "POST /api/eligibility": () => answer(),
  });
  configureApi(TOKEN, () => {});
});
afterEach(() => {
  clearRetry();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("Trying a failed conversion again", () => {
  it("says what happened in plain words, keeps the code, and lists the settings that were used", async () => {
    show();
    expect(await screen.findByText("It ran out of time")).toBeInTheDocument();
    expect(screen.getByText("timeout")).toBeInTheDocument();
    expect(screen.getByText(/stopped at step 2 of 2 after 1:00/)).toBeInTheDocument();
    expect(screen.getByText("Settings used").parentElement).toHaveTextContent(/DOCS_SEARCH.*Int8.*300 tokens/);
  });

  it("opens Configure with the same settings, but asks again before running custom code", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: /Try again/ }));
    expect(await screen.findByLabelText("Target model name")).toHaveValue("DOCS_SEARCH");
    expect(screen.getByLabelText("Max sequence length")).toHaveValue("300");
    expect(screen.getByLabelText("Languages")).toHaveValue("en, fr");
    expect(screen.getByRole("checkbox", { name: /allow it to run/ })).not.toBeChecked();
    for (const b of screen.getAllByRole("button", { name: /Start conversion/ })) expect(b).toBeDisabled();
    expect(screen.getByText("Before you can start")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /tick the box to allow it/ }));
    expect(screen.getByRole("checkbox", { name: /allow it to run/ })).toHaveFocus();
  });

  it("goes to the report instead when the model is no longer eligible", async () => {
    answer = () => json(report({ verdict: "not_eligible" }));
    show();
    fireEvent.click(await screen.findByRole("button", { name: /Try again/ }));
    expect(await screen.findByText("elsewhere: models")).toBeInTheDocument();
  });

  it("does not use one model's settings for another", async () => {
    answer = () => json(report({ model_id: "another/model" }));
    show();
    fireEvent.click(await screen.findByRole("button", { name: /Try again/ }));
    expect(await screen.findByLabelText("Target model name")).toHaveValue("MODEL");
    expect(screen.queryByText(/Settings copied from the run/)).toBeNull();
  });

  it("leaves you where you are if you moved on while the model was being checked", async () => {
    let reply!: (r: Response) => void;
    answer = () => new Promise<Response>((done) => { reply = done; });
    show();
    fireEvent.click(await screen.findByRole("button", { name: /Try again/ }));
    fireEvent.click(screen.getByRole("button", { name: "Back to models" }));
    await screen.findByText("elsewhere: models");
    reply(json(report()));
    await new Promise((r) => setTimeout(r, 30));
    await waitFor(() => expect(window.location.pathname).toBe("/models"));
  });
});
