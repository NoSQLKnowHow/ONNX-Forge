import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Job, StepStatus } from "../lib/types";
import { Stepper } from "./Job";

function jobWith(statuses: StepStatus[]): Job {
  const steps = statuses.map((status, i) => ({
    key: `s${i}`, label: `Step ${i + 1}`, status,
    started_at: status === "pending" ? null : "2026-12-10T10:00:00.000Z",
    ended_at: status === "pending" || status === "running" ? null : "2026-12-10T10:00:05.000Z",
  }));
  return { id: "a".repeat(32), status: "cancelled", steps } as unknown as Job;
}

describe("Stepper (issue #8)", () => {
  it("shows the step a cancel stopped as cancelled, not as running or failed", () => {
    const { container } = render(<Stepper job={jobWith(["done", "cancelled", "pending"])} />);
    expect(container.querySelector(".step.active")).toBeNull();
    expect(container.querySelector(".step.error")).toBeNull();
    const stopped = container.querySelector(".step.cancelled");
    expect(stopped).not.toBeNull();
    expect(stopped?.textContent).toContain("Step 2 · cancelled");
    expect(stopped?.querySelector(".s-mark")?.textContent).toBe("–");
  });

  it("still shows a failed step as an error", () => {
    const { container } = render(<Stepper job={jobWith(["done", "error", "pending"])} />);
    expect(container.querySelectorAll(".step.error")).toHaveLength(1);
    expect(container.querySelector(".step.cancelled")).toBeNull();
  });
});
