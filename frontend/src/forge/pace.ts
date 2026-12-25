/** What to do about the frame rate, decided about once a second. */
export type Verdict = { ratio: number } | "stop" | null;

const SMOOTH = 0.026; // seconds a frame; just under 40 frames a second
const HOPELESS = 0.075;
export const LOWEST = 0.6;

/**
 * Trades resolution for smoothness. If a lower resolution doesn't make it faster (a laptop saving battery caps
 * the frame rate, for example) the sharp picture comes back. If even the lowest is hopeless, it says stop.
 */
export class Pace {
  private seconds = 0;
  private frames = 0;
  private warmup = 4; // the first frames include compiling the shaders
  private before: { ratio: number; average: number } | null = null;
  private settled = false;

  constructor(private ratio: number) {}

  /** Call after a pause, so the time away isn't counted as a slow frame. */
  rest() { this.seconds = 0; this.frames = 0; }

  frame(seconds: number): Verdict {
    if (this.warmup > 0) { this.warmup--; return null; }
    this.seconds += seconds;
    this.frames++;
    if (this.seconds < 0.9 || this.frames < 3) return null;
    const average = this.seconds / this.frames;
    this.rest();
    if (average > HOPELESS) {
      if (this.ratio <= LOWEST) return "stop";
      this.before = null;
      return this.use(LOWEST);
    }
    if (this.settled) return null;
    if (this.before && average > this.before.average * 0.93) {
      this.settled = true;
      return this.use(this.before.ratio);
    }
    if (average <= SMOOTH || this.ratio <= LOWEST) return null;
    this.before = { ratio: this.ratio, average };
    return this.use(Math.max(LOWEST, this.ratio * 0.8));
  }

  private use(ratio: number): Verdict {
    this.ratio = ratio;
    return { ratio };
  }
}
