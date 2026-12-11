import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { LoadGuide } from "./LoadGuide";
import type { LoadGuide as Guide } from "../lib/types";

const step = (title: string, code: string, who = "As <YOUR_SCHEMA>") => ({ title, who, text: `Run \`${title}\`.`, code, lang: "sql" as const, links: [{ label: "Oracle: LOAD_ONNX_MODEL", url: "https://docs.oracle.com/x" }] });
const GUIDE: Guide = {
  targets: [
    { id: "onprem", label: "Oracle AI Database", detail: "on-premises", script: "load_model_onprem.sql", tested: "Every step was tested on 26ai.", steps: [step("Grant", "GRANT READ ON DIRECTORY ONNX_MODELS TO <YOUR_SCHEMA>; -- '<SERVER_FOLDER>'", "As a DBA")] },
    { id: "adb", label: "Autonomous AI Database", detail: "Oracle Cloud", script: "load_model_adb.sql", steps: [step("Copy", "bucket := '<BUCKET_URL>'; GRANT DWROLE TO <YOUR_SCHEMA>;")] },
  ],
  fields: [
    { token: "<YOUR_SCHEMA>", label: "Schema that will own the model", targets: ["onprem", "adb"] },
    { token: "<SERVER_FOLDER>", label: "Folder on the database server", targets: ["onprem"] },
    { token: "<BUCKET_URL>", label: "Bucket URL", targets: ["adb"] },
  ],
};
const SCRIPTS = { "load_model_onprem.sql": "-- on-prem\nGRANT READ ON DIRECTORY ONNX_MODELS TO <YOUR_SCHEMA>;", "load_model_adb.sql": "-- adb\nGRANT DWROLE TO <YOUR_SCHEMA>;" };
const code = (n: number, title: string) => screen.getByLabelText(`Step ${n}, ${title}`).textContent;

describe("load guide", () => {
  it("says what was tested for the chosen database, and falls back for older conversions", () => {
    render(<LoadGuide guide={GUIDE} metric="COSINE" />);
    expect(screen.getByText(/Every step was tested on 26ai\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /Autonomous AI Database/ }));
    expect(screen.queryByText(/Every step was tested on 26ai\./)).toBeNull();
    expect(screen.getByText(/have not yet been run against a live database/)).toBeInTheDocument(); // no note recorded
  });

  it("shows the on-premises steps first, with who runs them and a doc link", () => {
    render(<LoadGuide guide={GUIDE} metric="COSINE" />);
    expect(screen.getByText("Grant", { selector: ".guide-title" })).toBeInTheDocument();
    expect(screen.getByText("As a DBA")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Oracle: LOAD_ONNX_MODEL" })).toHaveAttribute("target", "_blank");
    expect(screen.getByLabelText("Folder on the database server")).toBeInTheDocument();
    expect(screen.queryByLabelText("Bucket URL")).toBeNull();
  });

  it("fills valid values into the commands and leaves invalid ones as placeholders", () => {
    render(<LoadGuide guide={GUIDE} metric="COSINE" />);
    fireEvent.change(screen.getByLabelText("Schema that will own the model"), { target: { value: "vector_app" } });
    fireEvent.change(screen.getByLabelText("Folder on the database server"), { target: { value: "/u01/models'; DROP" } });
    expect(code(1, "Grant")).toContain("TO vector_app;");
    expect(code(1, "Grant")).toContain("'<SERVER_FOLDER>'"); // a quote would break the SQL, so it is not used
    fireEvent.change(screen.getByLabelText("Folder on the database server"), { target: { value: "/u01/models" } });
    expect(code(1, "Grant")).toContain("'/u01/models'");
  });

  it("switches to Autonomous AI Database and keeps the schema already typed", () => {
    render(<LoadGuide guide={GUIDE} metric="COSINE" />);
    fireEvent.change(screen.getByLabelText("Schema that will own the model"), { target: { value: "APP" } });
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Your database" })).getByRole("radio", { name: /Autonomous/ }));
    expect(screen.getByText("As APP")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Bucket URL"), { target: { value: "https://objectstorage.eu-frankfurt-1.oraclecloud.com/n/ns/b/models/o/" } });
    expect(code(1, "Copy")).toContain("bucket := 'https://objectstorage.eu-frankfurt-1.oraclecloud.com/n/ns/b/models/o/';");
    expect(code(1, "Copy")).toContain("GRANT DWROLE TO APP;");
  });

  it("copies a step's command as shown", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<LoadGuide guide={GUIDE} metric="COSINE" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy: Step 1, Grant" }));
    expect(writeText).toHaveBeenCalledWith("GRANT READ ON DIRECTORY ONNX_MODELS TO <YOUR_SCHEMA>; -- '<SERVER_FOLDER>'");
    expect(await screen.findByText("Copied")).toBeInTheDocument();
  });

  it("shows the full script of the chosen database, filled in like the steps", () => {
    render(<LoadGuide guide={GUIDE} metric="COSINE" scripts={SCRIPTS} />);
    expect(screen.getByText("load_model_onprem.sql")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Schema that will own the model"), { target: { value: "APP" } });
    expect(screen.getByLabelText("load_model_onprem.sql contents").textContent?.trim()).toBe("-- on-prem\nGRANT READ ON DIRECTORY ONNX_MODELS TO APP;");
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Your database" })).getByRole("radio", { name: /Autonomous/ }));
    expect(screen.queryByLabelText("load_model_onprem.sql contents")).toBeNull();
    expect(screen.getByLabelText("load_model_adb.sql contents").textContent?.trim()).toBe("-- adb\nGRANT DWROLE TO APP;");
  });

  it("shows no script toggle when the result carries no scripts", () => {
    render(<LoadGuide guide={GUIDE} metric="COSINE" />);
    expect(screen.queryByText(/Show the full script/)).toBeNull();
  });
});
