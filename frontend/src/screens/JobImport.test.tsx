import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppCtx, type AppState } from "../app-context";
import { configureApi } from "../lib/api";
import { RouterProvider } from "../lib/router";
import type { Job } from "../lib/types";
import { holdWallet } from "../lib/wallet";
import { Success } from "./Job";
import { apiError, job as makeJob, json, mockApi, session, settings, TOKEN } from "../test-utils";

const SAVED = { dsn: "mydb_low", user: "VECTOR_APP" };

function realJob(over: Partial<Job> = {}): Job {
  const base = makeJob({ status: "completed", mock: false });
  return {
    ...base,
    result: {
      bundle_name: "M_1.zip", bundle_bytes: 10, bundle_sha256: "b".repeat(64), artifact_name: "M.onnx", artifact_bytes: 9,
      artifact_sha256: "c".repeat(64), dimensions: 768, dimensions_source: "smoke_test", smoke: { status: "passed", dimensions: 768, norm: 1, latency_ms: 5 },
      sql: "SELECT 1 FROM dual;",
    },
    ...over,
  };
}

function renderSuccess(j: Job, refreshSettings = vi.fn(async () => {})) {
  const state: AppState = {
    session: session({ mock: false }), settings: settings({ db_import: SAVED }), jobs: [], theme: "light", themeChoice: "system", report: null, setReport: () => {},
    refreshJobs: async () => {}, refreshSettings, refreshSession: async () => {}, setTheme: () => {}, logout: () => {},
  };
  render(
    <RouterProvider>
      <AppCtx.Provider value={state}>
        <Success job={j} />
      </AppCtx.Provider>
    </RouterProvider>,
  );
  return refreshSettings;
}

const importButton = () => screen.getByRole("button", { name: "Import into database" });

beforeEach(() => configureApi(TOKEN, () => {}));
afterEach(() => {
  vi.unstubAllGlobals();
  holdWallet(null);
});

const walletFile = (name = "Wallet_mydb.zip", bytes = new Uint8Array([80, 75, 3, 4, 255, 0])) => new File([bytes], name, { type: "application/zip" });

describe("Load it into Oracle: tabs", () => {
  it("opens on Database import and switches to the manual steps, also with the arrow keys", () => {
    mockApi({});
    renderSuccess(realJob());
    const tabs = screen.getByRole("tablist", { name: "How to load it" });
    expect(within(tabs).getByRole("tab", { name: "Database import" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText("Database")).toHaveValue("mydb_low"); // the saved connection is filled in
    fireEvent.click(within(tabs).getByRole("tab", { name: "Manual steps" }));
    expect(screen.queryByLabelText("Database")).toBeNull();
    expect(screen.getByLabelText("load_model.sql contents")).toBeInTheDocument(); // an older result: its single script
    fireEvent.keyDown(within(tabs).getByRole("tab", { name: "Manual steps" }), { key: "ArrowLeft" });
    expect(within(tabs).getByRole("tab", { name: "Database import" })).toHaveAttribute("aria-selected", "true");
    expect(within(tabs).getByRole("tab", { name: "Database import" })).toHaveFocus();
  });
});

describe("Database import tab", () => {
  it("imports with the saved connection without saving it again", async () => {
    const fetchMock = mockApi({
      "POST /api/conversions/": json({ ok: true, model_name: "M", backup_name: null, dimensions: 768, steps: ["Connected to the database."] }),
    });
    renderSuccess(realJob());
    expect(importButton()).toBeDisabled(); // no password yet
    fireEvent.change(screen.getByLabelText("Database password"), { target: { value: "pw" } });
    fireEvent.click(importButton());
    expect(await screen.findByText("Imported as M")).toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([, init]) => (init as RequestInit).method)).toEqual(["POST"]);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Your model is in Oracle");
    expect(screen.queryByLabelText("Database password")).toBeNull(); // the form is put away
    expect(screen.getByText("Imported as M")).toHaveFocus(); // the button that had it is gone
    fireEvent.click(screen.getByRole("button", { name: "Import again" }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Your model is in Oracle"); // it still is
    expect(screen.getByLabelText("Database password")).toHaveValue(""); // never kept
    expect(screen.getByLabelText("Database password")).toHaveFocus(); // the form may have opened off screen
  });

  it("remembers a changed connection before importing, but never the passwords", async () => {
    const fetchMock = mockApi({
      "PATCH /api/settings": json(settings({ db_import: { ...SAVED, dsn: "db2:1521/FREEPDB1" } })),
      "POST /api/conversions/": json({ ok: true, model_name: "M", backup_name: "OLD", dimensions: 768, steps: [] }),
    });
    const refresh = renderSuccess(realJob());
    fireEvent.change(screen.getByLabelText("Database"), { target: { value: " db2:1521/FREEPDB1 " } });
    fireEvent.change(screen.getByLabelText("Database password"), { target: { value: "pw" } });
    fireEvent.click(importButton());
    expect(await screen.findByText("Imported as M")).toBeInTheDocument();
    const [patch, post] = fetchMock.mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)));
    expect(patch).toEqual({ db_import: { dsn: "db2:1521/FREEPDB1", user: "VECTOR_APP" } });
    expect(post).toEqual({ password: "pw" }); // pragma: allowlist secret
    expect(refresh).toHaveBeenCalled();
  });

  it("shows the plain-English reason, with Oracle's own message folded under Details", async () => {
    mockApi({
      "POST /api/conversions/": json({
        error: { code: "database_error", message: "The database did not accept the user name or password for VECTOR_APP.", details: { technical: "DatabaseError: ORA-01017: invalid credential" } },
      }, 502),
    });
    renderSuccess(realJob());
    fireEvent.change(screen.getByLabelText("Database password"), { target: { value: "wrong" } });
    fireEvent.click(importButton());
    expect(await screen.findByText("The import didn't work")).toBeInTheDocument();
    expect(screen.getByText(/did not accept the user name or password/)).toBeInTheDocument();
    const details = screen.getByText("Details").closest("details")!;
    expect(details).not.toHaveAttribute("open");
    expect(within(details).getByText("DatabaseError: ORA-01017: invalid credential")).toBeInTheDocument();
    await waitFor(() => expect(importButton()).toBeEnabled()); // try again straight away
  });

  it("goes to the field the database had trouble with, and clears the mark once it is changed", async () => {
    mockApi({ "POST /api/conversions/": json({ error: { code: "database_error", message: "Not accepted.", details: { technical: "x", field: "password" } } }, 502) });
    renderSuccess(realJob());
    const password = screen.getByLabelText("Database password");
    fireEvent.change(password, { target: { value: "wrong" } });
    fireEvent.click(importButton());
    await waitFor(() => expect(password).toHaveFocus());
    expect(password).toBeInvalid();
    expect(password).toHaveAccessibleDescription(/Not accepted/);
    fireEvent.change(password, { target: { value: "right" } });
    expect(password).toBeValid();
    expect(screen.getByText("Not accepted.")).toBeInTheDocument();
  });

  it("shows an error without Details when there is no database message", async () => {
    mockApi({ "POST /api/conversions/": apiError(400, "db_import_failed", "The wallet .zip has no ewallet.pem file.") });
    renderSuccess(realJob());
    fireEvent.change(screen.getByLabelText("Database password"), { target: { value: "pw" } });
    fireEvent.click(importButton());
    expect(await screen.findByText(/has no ewallet.pem/)).toBeInTheDocument();
    expect(screen.queryByText("Details")).toBeNull();
  });

  it("explains why a placeholder bundle cannot be imported", () => {
    mockApi({});
    renderSuccess(realJob({ mock: true }));
    expect(screen.getByText("This bundle can't be imported")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Database password"), { target: { value: "pw" } });
    expect(importButton()).toBeDisabled();
  });

  it("sends a chosen wallet with the import, base64, with its password", async () => {
    const fetchMock = mockApi({
      "POST /api/conversions/": json({ ok: true, model_name: "M", backup_name: null, dimensions: 768, steps: [] }),
    });
    renderSuccess(realJob());
    expect(screen.queryByLabelText("Wallet password")).toBeNull(); // only once a wallet is chosen
    fireEvent.change(screen.getByLabelText("Wallet"), { target: { files: [walletFile()] } });
    expect(screen.getByText("Wallet_mydb.zip")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Database password"), { target: { value: "pw" } });
    fireEvent.change(screen.getByLabelText("Wallet password"), { target: { value: "wpw" } });
    fireEvent.click(importButton());
    expect(await screen.findByText("Imported as M")).toBeInTheDocument();
    const post = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
    expect(post).toEqual({ password: "pw", wallet_zip: btoa(String.fromCharCode(80, 75, 3, 4, 255, 0)), wallet_password: "wpw" }); // pragma: allowlist secret
    fireEvent.click(screen.getByRole("button", { name: "Import again" }));
    expect(screen.getByText("Wallet_mydb.zip")).toBeInTheDocument(); // kept for the next import in this tab
  });

  it("keeps the wallet in this tab only: never in browser storage, and gone after Remove", () => {
    mockApi({});
    renderSuccess(realJob());
    fireEvent.change(screen.getByLabelText("Wallet"), { target: { files: [walletFile()] } });
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain("Wallet_mydb");
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.queryByText("Wallet_mydb.zip")).toBeNull();
    expect(screen.getByLabelText("Wallet")).toBeInTheDocument();
  });

  it("refuses a file that can't be a wallet, in plain English", () => {
    mockApi({});
    renderSuccess(realJob());
    fireEvent.change(screen.getByLabelText("Wallet"), { target: { files: [walletFile("tnsnames.ora")] } });
    expect(screen.getByRole("alert")).toHaveTextContent("without unzipping it");
    fireEvent.change(screen.getByLabelText("Wallet"), { target: { files: [walletFile("big.zip", new Uint8Array(600 * 1024))] } });
    expect(screen.getByRole("alert")).toHaveTextContent("larger than 512 KB");
    expect(screen.queryByText("big.zip")).toBeNull();
  });

  it("says plainly where the wallet goes and that it is never saved", () => {
    mockApi({});
    renderSuccess(realJob());
    expect(document.body.textContent).not.toContain("$Import"); // a stray template-literal dollar once crept into the subtitle
    expect(screen.getByText(/It stays in this browser tab:/)).toBeInTheDocument();
    expect(screen.getByText(/deleted as soon as the import finishes/)).toBeInTheDocument();
    expect(screen.getByText(/never saved on the server/)).toBeInTheDocument();
  });
});

describe("What the finished page claims", () => {
  const title = () => screen.getByRole("heading", { level: 1 }).textContent;
  const withSmoke = (smoke: NonNullable<Job["result"]>["smoke"], over: Partial<Job> = {}) => {
    const base = realJob(over);
    return { ...base, result: { ...base.result!, smoke, ...(smoke.status === "passed" ? {} : { dimensions_source: "config" as const }) } };
  };
  const landed: Job["db_import"] = { status: "completed", at: "2026-12-10T11:00:00Z", model_name: "M", backup_name: null, dimensions: 768, steps: ["Connected to the database."] } as Job["db_import"];

  it("says ready only when the test sentence ran and the length is right", () => {
    renderSuccess(realJob());
    expect(title()).toBe("Your model is ready for Oracle");
    expect(screen.getByText("PASS")).toBeInTheDocument();
  });

  it("says the test did not run, instead of ready", () => {
    renderSuccess(withSmoke({ status: "skipped", reason: "RuntimeException" }));
    expect(title()).toBe("Converted, but not test-run");
    expect(screen.getByText("NOT RUN")).toBeInTheDocument();
    expect(screen.getByText("The test sentence could not be run on this model here")).toBeInTheDocument();
  });

  it("says when the vectors are not unit length although that was asked for", () => {
    renderSuccess(withSmoke({ status: "passed", dimensions: 768, norm: 7.31, latency_ms: 5 }));
    expect(title()).toBe("Converted, with one thing to check");
    expect(screen.getByText(/test vector's length is 7.31, not 1/)).toBeInTheDocument();
  });

  it("does not ask for unit length when normalization is off", () => {
    renderSuccess(withSmoke({ status: "passed", dimensions: 768, norm: 7.31, latency_ms: 5 }, { request: { ...makeJob().request, normalize: false } }));
    expect(title()).toBe("Your model is ready for Oracle");
  });

  it("still says the model is in Oracle when the job is opened again", () => {
    renderSuccess(realJob({ db_import: landed }));
    expect(title()).toBe("Your model is in Oracle");
    expect(screen.getByText("Imported as M")).toBeInTheDocument();
    expect(screen.queryByLabelText("Database password")).toBeNull();
  });

  it("no longer says the model never ran once the database has run it, but keeps the open question about length", () => {
    renderSuccess(withSmoke({ status: "skipped", reason: "RuntimeException" }, { db_import: landed }));
    expect(screen.queryByText("The test sentence could not be run on this model here")).toBeNull();
    expect(screen.getByText("The vector's length has not been checked")).toBeInTheDocument();
  });
});
