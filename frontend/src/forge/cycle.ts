/**
 * The smith's routine as pure functions of time: one loop turns a hot billet into the finished O.
 * No rendering in here, so the timing can be tested without a GPU.
 */
export const BLOWS = [1.35, 2.3, 3.25, 4.2, 5.0, 5.75] as const;
export const LIFT = 6.35;
export const HOLD = 7.45;
export const QUENCH = 11.2;
export const CYCLE = 13.2;
/** The hammer starts coming down this long before it lands. */
export const DROP = 0.17;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const mix = (a: number, b: number, k: number) => a + (b - a) * k;
export const smooth = (x: number) => {
  const k = clamp01(x);
  return k * k * (3 - 2 * k);
};
const EASE = {
  inOut: smooth,
  in: (k: number) => Math.pow(clamp01(k), 2.4),
  out: (k: number) => 1 - Math.pow(1 - clamp01(k), 2.4),
} as const;

export type Key = readonly [time: number, value: number, ease: keyof typeof EASE];

/** Value of a keyframe track at time t. Each key's easing applies on the way into it. */
export function track(keys: readonly Key[], t: number): number {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [t1, v1, ease] = keys[i];
    if (t < t1) {
      const [t0, v0] = keys[i - 1];
      return mix(v0, v1, EASE[ease]((t - t0) / (t1 - t0)));
    }
  }
  return keys[keys.length - 1][1];
}

const AWAY = 66;
/** Hammer angle in degrees: 0 is on the steel, bigger is further up. */
const HAMMER: Key[] = [[0, AWAY, "inOut"], [BLOWS[0] - 0.62, AWAY - 8, "inOut"]];
BLOWS.forEach((b, i) => {
  const heavy = i < 4 ? 31 : 24; // as high as it goes without leaving the frame
  HAMMER.push([b - DROP, heavy, "inOut"], [b, 0, "in"], [b + 0.07, 8, "out"], [b + 0.15, 4.5, "inOut"]);
});
HAMMER.push([LIFT + 0.35, AWAY, "inOut"], [CYCLE, AWAY, "inOut"]);
export const hammerAngle = (t: number) => track(HAMMER, t);

/** How far the steel has been worked, 0 (raw billet) to 1 (finished O). Each blow moves it on in a few hundredths of a second. */
export function worked(t: number): number {
  let done = 0;
  for (const b of BLOWS) done += EASE.out((t - b) / 0.09);
  return done / BLOWS.length;
}

/** Number of blows struck by time t. */
export const blowsBy = (t: number) => BLOWS.filter((b) => t >= b).length;

/** Steel temperature, 0 (cold) to 1 (white hot). It settles on the glow that reads as Oracle red. */
export const RED = 0.46;
const HEAT: Key[] = [[0, 1, "inOut"], [BLOWS[0], 0.96, "inOut"], [LIFT, 0.8, "inOut"], [HOLD + 1.9, RED, "inOut"], [QUENCH, RED - 0.01, "inOut"], [QUENCH + 0.6, 0.2, "out"]];
export const temperature = (t: number) => track(HEAT, t);

export interface Pose {
  x: number;
  y: number;
  z: number;
  /** Degrees. tilt 0 lies flat on the anvil; about 70 faces the viewer. */
  tilt: number;
  turn: number;
}
/** Where the tongs hold the steel. */
export function piecePose(t: number): Pose {
  const up = smooth((t - LIFT) / (HOLD - LIFT));
  const enter = smooth(t / 0.85);
  const dunk = EASE.in((t - QUENCH) / 0.55);
  const sway = up * Math.sin((t - LIFT) * 1.5);
  return {
    x: up * 0.02 + (1 - enter) * 0.5,
    y: mix(-2.3, 0, enter) + up * 0.62 - dunk * 3.2,
    z: (1 - enter) * 1.9 + up * 0.75 + dunk * 0.9,
    tilt: (1 - enter) * 34 + up * 68 - dunk * 12,
    turn: sway * 7,
  };
}
