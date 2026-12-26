import { describe, expect, it } from "vitest";
import { BLOWS, CYCLE, HOLD, LIFT, QUENCH, RED, blowsBy, hammerAngle, piecePose, temperature, worked } from "./cycle";
import { AROUND, OVAL, PROFILE, ringIndex, sectionAt, writeRing } from "./shape";

describe("the smith's routine", () => {
  it("lands the hammer exactly on every blow, and keeps it off the steel in between", () => {
    for (const b of BLOWS) expect(hammerAngle(b)).toBeCloseTo(0);
    for (let i = 1; i < BLOWS.length; i++) expect(hammerAngle((BLOWS[i - 1] + BLOWS[i]) / 2)).toBeGreaterThan(5);
    expect(hammerAngle(HOLD)).toBeGreaterThan(50); // well clear while the O is held up
  });
  it("never pushes the hammer through the anvil", () => {
    for (let t = 0; t < CYCLE; t += 0.01) expect(hammerAngle(t)).toBeGreaterThanOrEqual(-1e-9);
  });
  it("counts blows and only works the steel when struck", () => {
    expect(blowsBy(0)).toBe(0);
    expect(worked(BLOWS[0] - 0.01)).toBe(0);
    expect(blowsBy(LIFT)).toBe(BLOWS.length);
    expect(worked(LIFT)).toBeCloseTo(1);
  });
  it("holds the finished piece at Oracle red, then cools it, and restarts out of sight", () => {
    expect(temperature(QUENCH)).toBeCloseTo(RED, 1);
    expect(temperature(CYCLE)).toBeLessThan(0.25);
    expect(piecePose(CYCLE).y).toBeLessThan(-2);
    expect(piecePose(0).y).toBeLessThan(-2);
  });
});

describe("the steel", () => {
  it("starts solid and ends with the logo's opening", () => {
    expect(sectionAt(0).inner).toBe(0);
    expect(sectionAt(1).inner).toBeCloseTo(OVAL.inner);
    // The logo is 54 x 28 outside.
    expect((OVAL.half + OVAL.outer) / OVAL.outer).toBeCloseTo(54 / 28, 1);
  });
  it("writes a closed, finite mesh that rests on the anvil", () => {
    const out = new Float32Array(AROUND * PROFILE * 3);
    for (const k of [0, 0.5, 1]) {
      writeRing(out, sectionAt(k), 1);
      expect(out.every(Number.isFinite)).toBe(true);
      expect(Math.min(...out.filter((_, i) => i % 3 === 1))).toBeGreaterThanOrEqual(0);
    }
    expect(Math.max(...ringIndex())).toBe(AROUND * PROFILE - 1);
  });
});
