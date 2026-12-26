import { describe, expect, it } from "vitest";
import { LOWEST, Pace } from "./pace";

/** Runs a machine whose frame time depends on the resolution; returns what the scene ended up doing. */
function run(frameTime: (ratio: number) => number, seconds: number) {
  let ratio = 1.6;
  const pace = new Pace(ratio);
  for (let t = 0; t < seconds; ) {
    const dt = frameTime(ratio);
    t += dt;
    const v = pace.frame(dt);
    if (v === "stop") return { stopped: t, ratio };
    if (v) ratio = v.ratio;
  }
  return { stopped: null, ratio };
}

describe("keeping the forge smooth", () => {
  it("leaves a fast machine at full sharpness", () => {
    expect(run(() => 1 / 60, 20)).toEqual({ stopped: null, ratio: 1.6 });
  });
  it("lowers the resolution until a modest machine is smooth", () => {
    const { ratio, stopped } = run((r) => 0.016 + 0.012 * r * r, 20);
    expect(stopped).toBeNull();
    expect(ratio).toBeLessThan(1.6);
    expect(0.016 + 0.012 * ratio * ratio).toBeLessThan(0.027);
  });
  it("keeps the sharp picture when a lower resolution doesn't help, as with a 30 fps cap", () => {
    expect(run(() => 1 / 30, 20)).toEqual({ stopped: null, ratio: 1.6 });
  });
  it("gives up within seconds on a machine that can't draw it", () => {
    const { stopped, ratio } = run(() => 0.8, 60);
    expect(ratio).toBe(LOWEST);
    expect(stopped).toBeLessThan(10);
  });
});
