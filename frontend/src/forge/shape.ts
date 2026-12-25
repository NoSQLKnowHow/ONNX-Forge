/**
 * The steel itself. A stadium-shaped ring is every point at radius r from a short line, so a solid bar
 * (inner radius 0) can open up into Oracle's oval O by moving four numbers.
 */
export interface Section {
  /** Half length of the centre line. */
  half: number;
  inner: number;
  outer: number;
  height: number;
  /** How lumpy the surface still is. */
  rough: number;
}

export const BILLET: Section = { half: 0.36, inner: 0, outer: 0.165, height: 0.25, rough: 1 };
/** Proportions of the Oracle O in the logo: 54 x 28 outside with a stroke of 6. */
export const OVAL: Section = { half: 0.325, inner: 0.2, outer: 0.35, height: 0.13, rough: 0.12 };

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

export function sectionAt(worked: number): Section {
  const k = Math.min(1, Math.max(0, worked));
  // The first blows flatten the bar; the hole is only opened after that, the way a smith would punch and drift it.
  const open = Math.min(1, Math.max(0, (k - 0.3) / 0.7));
  return {
    half: lerp(BILLET.half, OVAL.half, k),
    inner: lerp(BILLET.inner, OVAL.inner, open),
    outer: lerp(BILLET.outer, OVAL.outer, Math.pow(k, 0.8)),
    height: lerp(BILLET.height, OVAL.height, Math.pow(k, 0.7)),
    rough: lerp(BILLET.rough, OVAL.rough, k),
  };
}

export const AROUND = 112;
const CORNER = 5;
export const PROFILE = CORNER * 4 + 4;

/** Cheap repeatable lumps. */
const lump = (x: number, y: number, z: number) =>
  Math.sin(x * 11.3 + z * 7.1) * Math.sin(z * 13.7 + y * 9.2 + 1.3) * 0.6 + Math.sin(x * 23.1 + 2.1) * Math.sin(z * 19.4 + x * 5.3) * 0.4;

/** Writes the ring's points (AROUND x PROFILE, xyz) for a section. y runs from 0, the anvil, up. */
export function writeRing(out: Float32Array, s: Section, squash = 0): void {
  const height = s.height * (1 - 0.16 * squash);
  const outer = s.outer * (1 + 0.05 * squash);
  const bevel = Math.min(0.045, height * 0.32, (outer - s.inner) * 0.32);
  let o = 0;
  for (let i = 0; i < AROUND; i++) {
    // Half the points go round each end; the straight sides are just the gap between them.
    const side = i < AROUND / 2 ? 1 : -1;
    const a = side * (-Math.PI / 2) + side * ((i % (AROUND / 2)) / (AROUND / 2 - 1)) * Math.PI;
    const nx = side * Math.abs(Math.cos(a));
    const nz = Math.sin(a);
    const cx = side * s.half;
    for (let c = 0; c < 4; c++) {
      // Corners in order: outside bottom, outside top, inside top, inside bottom.
      const isOuter = c < 2;
      const top = c === 1 || c === 2;
      const rc = isOuter ? outer - bevel : s.inner + bevel;
      const yc = top ? height - bevel : bevel;
      const start = [-Math.PI / 2, 0, Math.PI / 2, Math.PI][c];
      for (let k = 0; k <= CORNER; k++) {
        const b = start + (k / CORNER) * (Math.PI / 2);
        const r = Math.max(0, rc + Math.cos(b) * bevel);
        const y = yc + Math.sin(b) * bevel;
        let x = cx + nx * r;
        let z = nz * r;
        const n = lump(x, y, z) * s.rough * 0.022;
        const grip = isOuter ? 1 : 0.4;
        x += nx * n * grip;
        z += nz * n * grip;
        out[o++] = x;
        out[o++] = Math.max(0, y + (top ? n * 0.8 : 0));
        out[o++] = z;
      }
    }
  }
}

export function ringIndex(): number[] {
  const idx: number[] = [];
  for (let i = 0; i < AROUND; i++) {
    const n = (i + 1) % AROUND;
    for (let j = 0; j < PROFILE; j++) {
      const m = (j + 1) % PROFILE;
      const a = i * PROFILE + j, b = n * PROFILE + j, c = n * PROFILE + m, d = i * PROFILE + m;
      idx.push(a, d, b, b, d, c);
    }
  }
  return idx;
}
