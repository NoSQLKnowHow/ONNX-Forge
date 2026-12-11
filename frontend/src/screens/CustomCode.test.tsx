import { render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppCtx } from "../app-context";
import { configureApi } from "../lib/api";
import { RouterProvider } from "../lib/router";
import type { CodeFile, Report } from "../lib/types";
import { appState, json, mockApi, renderWithApp, report, TOKEN } from "../test-utils";
import { Configure } from "./Configure";
import { Models } from "./Models";

// nomic-embed-text-v1.5 as the server describes it: all of its code lives in a separate repository.
const OTHER: CodeFile = {
  file: "modeling_hf_nomic_bert.py",
  model: "nomic-ai/nomic-bert-2048",
  this_model: false,
  revision: "main",
  url: "https://huggingface.co/nomic-ai/nomic-bert-2048/blob/main/modeling_hf_nomic_bert.py",
  history_url: "https://huggingface.co/nomic-ai/nomic-bert-2048/commits/main/modeling_hf_nomic_bert.py",
  classes: ["NomicBertModel"],
  roles: ["the network's layers (the model class the converter loads and traces)"],
};
const OWN: CodeFile = {
  ...OTHER,
  file: "tok.py",
  model: "nomic-ai/nomic-embed-text-v1.5",
  this_model: true,
  revision: "e9b6763023c676ca8431644204f50c2b100d9aab", // pragma: allowlist secret
  url: "https://huggingface.co/nomic-ai/nomic-embed-text-v1.5/blob/e9b6763023c676ca8431644204f50c2b100d9aab/tok.py", // pragma: allowlist secret
  classes: ["T"],
};
const DETAIL = "This model needs Python code … It runs once, during conversion, inside the ONNX Forge container …";
const custom = (files: CodeFile[] | undefined) =>
  report({
    model_id: "nomic-ai/nomic-embed-text-v1.5",
    verdict: "eligible_with_warnings",
    requires_opt_in: true,
    custom_code: files,
    checks: [{ key: "custom_code", title: "Needs custom model code", status: "warn", detail: DETAIL }],
  });

beforeEach(() => {
  vi.stubGlobal("scrollTo", () => {});
  mockApi({ "GET /api/featured": () => json({ models: [] }) });
  configureApi(TOKEN, () => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("Configure: the custom-code opt-in explains itself", () => {
  it("says where it runs, what it can reach, and lists each file with a link", () => {
    renderWithApp(<Configure />, appState({ report: custom([OWN, OTHER]) }));
    expect(screen.getByText("This model runs custom Python code")).toBeInTheDocument();
    // Each appears in the callout and again in the More info bubble.
    expect(screen.getAllByText(/inside the ONNX Forge container/)).toHaveLength(2);
    expect(screen.getAllByText(/never in the Oracle database/)).toHaveLength(2);
    expect(screen.getAllByText(/saved Hugging Face token and ONNX Forge's sign-in token/)).toHaveLength(2);
    // The model itself is a "model"; only the separate place its code comes from is a repository.
    expect(screen.queryByText(/(this|its) repository/i)).toBeNull();
    const link = screen.getByRole("link", { name: "modeling_hf_nomic_bert.py" });
    expect(link).toHaveAttribute("href", OTHER.url);
    expect(screen.getByRole("link", { name: "tok.py" })).toHaveAttribute("href", OWN.url);
  });

  it("warns most strongly on files from a separate repository; every file says it's fetched at its latest version", () => {
    renderWithApp(<Configure />, appState({ report: custom([OWN, OTHER]) }));
    const [own, other] = screen.getAllByRole("listitem").filter((li) => li.closest(".code-files"));
    expect(within(other).getByText(/Comes from a separate Hugging Face repository/)).toBeInTheDocument();
    expect(within(other).getByText(/You don't convert that one/)).toBeInTheDocument();
    expect(within(other).getByText("a separate repository")).toBeInTheDocument();
    expect(within(other).getByText("nomic-ai/nomic-bert-2048")).toBeInTheDocument();
    expect(within(own).queryByText(/separate/)).toBeNull();
    expect(within(own).getByText(/downloads this model at its latest version/)).toBeInTheDocument();
    expect(within(own).getByText("e9b6763023")).toBeInTheDocument();
    expect(within(own).queryByText(/fixed/)).toBeNull();
  });

  it("has a More info bubble with Hugging Face's documentation", () => {
    renderWithApp(<Configure />, appState({ report: custom([OTHER]) }));
    const tip = screen.getAllByRole("tooltip").find((t) => t.textContent?.includes("Why it's needed"));
    if (!tip) throw new Error("no More info bubble");
    expect(within(tip).getByText(/Why it's needed/)).toBeInTheDocument();
    expect(within(tip).getByText(/subprocess/)).toBeInTheDocument();
    expect(within(tip).getByRole("link", { name: /Loading custom models/ })).toHaveAttribute(
      "href",
      "https://huggingface.co/docs/transformers/en/models#custom-models",
    );
  });

  it("still links the model's files for a report saved before the file list existed", () => {
    renderWithApp(<Configure />, appState({ report: custom(undefined) }));
    expect(screen.getByRole("link", { name: /The model's files at revision/ })).toBeInTheDocument();
  });
});

describe("Models: the pre-flight check explains custom code", () => {
  function Screen() {
    const [r, setR] = useState<Report | null>(custom([OTHER]));
    return (
      <AppCtx.Provider value={appState({ report: r, setReport: setR })}>
        <Models initialModel={null} />
      </AppCtx.Provider>
    );
  }

  it("shows More info and the file list under the check", () => {
    render(<RouterProvider><Screen /></RouterProvider>);
    expect(screen.getByText(/More info/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "modeling_hf_nomic_bert.py" })).toHaveAttribute("href", OTHER.url);
    expect(screen.getByRole("link", { name: "Change history" })).toHaveAttribute("href", OTHER.history_url);
  });
});
