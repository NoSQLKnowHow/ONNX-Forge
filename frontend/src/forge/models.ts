import * as THREE from "three";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";

/** Geometry and procedural textures. Nothing is downloaded: every surface is made here. */

type Ring = THREE.Vector3[];

/** Skins a surface over a list of cross-sections that all have the same number of points. */
export function loft(rings: Ring[], caps = true): THREE.BufferGeometry {
  const n = rings[0].length;
  const pos: number[] = [];
  const idx: number[] = [];
  rings.forEach((r) => r.forEach((p) => pos.push(p.x, p.y, p.z)));
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < n; j++) {
      const k = (j + 1) % n;
      const a = i * n + j, b = i * n + k, c = (i + 1) * n + k, d = (i + 1) * n + j;
      idx.push(a, b, d, b, c, d);
    }
  }
  if (caps) {
    [0, rings.length - 1].forEach((ri, side) => {
      const base = pos.length / 3;
      const mid = new THREE.Vector3();
      rings[ri].forEach((p) => { mid.add(p); pos.push(p.x, p.y, p.z); });
      mid.multiplyScalar(1 / n);
      pos.push(mid.x, mid.y, mid.z);
      for (let j = 0; j < n; j++) {
        const k = (j + 1) % n;
        if (side === 0) idx.push(base + n, base + k, base + j);
        else idx.push(base + n, base + j, base + k);
      }
    });
  }
  const raw = new THREE.BufferGeometry();
  raw.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  raw.setIndex(idx);
  const g = toCreasedNormals(raw, 0.75); // keeps forged edges crisp and curves smooth
  raw.dispose();
  boxUv(g);
  return g;
}

/** Box-projected UVs, good enough for noise. */
export function boxUv(g: THREE.BufferGeometry, scale = 1): void {
  const p = g.attributes.position, n = g.attributes.normal;
  const uv = new Float32Array(p.count * 2);
  // Loose triangles pick one side for all three corners, or the texture would smear where the sides meet.
  const loose = !g.index;
  const sum = (get: (i: number) => number, i: number) => {
    const f = i - (i % 3);
    return Math.abs(loose ? get(f) + get(f + 1) + get(f + 2) : get(i));
  };
  for (let i = 0; i < p.count; i++) {
    const ax = sum((j) => n.getX(j), i), ay = sum((j) => n.getY(j), i), az = sum((j) => n.getZ(j), i);
    const [u, v] = ay > ax && ay > az ? [p.getX(i), p.getZ(i)] : ax > az ? [p.getZ(i), p.getY(i)] : [p.getX(i), p.getY(i)];
    uv[i * 2] = u * scale;
    uv[i * 2 + 1] = v * scale;
  }
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}

/** A superellipse outline: power 2 is an ellipse, higher is a rounder and rounder rectangle. */
function outline(hx: number, hz: number, power: number, n = 56): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const c = Math.cos(a), s = Math.sin(a);
    pts.push([Math.sign(c) * Math.pow(Math.abs(c), 2 / power) * hx, Math.sign(s) * Math.pow(Math.abs(s), 2 / power) * hz]);
  }
  return pts;
}

/** London-pattern anvil. The face is at y = 0, the horn points to -x. */
export function anvil(): THREE.BufferGeometry[] {
  const layers: [y: number, hx: number, hz: number, cx: number, power: number][] = [
    [-1.12, 0.84, 0.47, 0.02, 9], [-1.0, 0.84, 0.47, 0.02, 9], [-0.95, 0.8, 0.45, 0.02, 8], [-0.88, 0.64, 0.38, 0.02, 6],
    [-0.8, 0.5, 0.31, 0.03, 5], [-0.7, 0.42, 0.265, 0.04, 5], [-0.6, 0.4, 0.25, 0.05, 5], [-0.52, 0.45, 0.265, 0.07, 6],
    [-0.44, 0.6, 0.3, 0.1, 7], [-0.38, 0.8, 0.345, 0.14, 9], [-0.345, 0.92, 0.37, 0.16, 12], [-0.325, 0.94, 0.375, 0.16, 14],
    [-0.02, 0.94, 0.375, 0.16, 14], [-0.006, 0.934, 0.369, 0.16, 14], [0, 0.922, 0.357, 0.16, 14],
  ];
  const body = loft(layers.map(([y, hx, hz, cx, pw]) => outline(hx, hz, pw).map(([x, z]) => new THREE.Vector3(x + cx, y, -z))));
  const horn: Ring[] = [];
  const steps = 26;
  for (let i = 0; i <= steps; i++) {
    const k = i / steps;
    const table = k < 0.16;
    const q = table ? 0 : (k - 0.16) / 0.84;
    const taper = Math.sqrt(Math.max(0, 1 - Math.pow(q, 1.75)));
    const hz = table ? 0.3 : 0.285 * taper + 0.004;
    const hy = table ? 0.15 : 0.15 * Math.pow(taper, 0.9) + 0.003;
    const x = -0.72 - k * 1.1;
    const cy = -0.065 - hy + q * q * 0.05;
    horn.push(outline(hz, hy, table ? 10 : 2.3).map(([z, y]) => new THREE.Vector3(x, cy + y, z)));
  }
  return [body, loft(horn)];
}

/** Height of the eye, the hole the handle goes through, above the hammer's striking face. */
export const EYE = 0.36;

/** Smith's cross-peen hammer: striking face down at y = 0, the peen's edge on top running across the handle, which goes through the eye along z. */
export function hammerHead(): THREE.BufferGeometry {
  const s: [y: number, hx: number, hz: number, power: number][] = [
    [0, 0.118, 0.118, 5], [0.014, 0.138, 0.138, 5], [0.035, 0.145, 0.145, 5], [0.12, 0.145, 0.145, 5], [0.16, 0.136, 0.139, 5], [0.2, 0.131, 0.136, 5],
    [0.25, 0.133, 0.138, 6], [0.3, 0.139, 0.142, 7], [EYE, 0.142, 0.144, 7], [0.42, 0.14, 0.14, 7], [0.48, 0.136, 0.124, 6], [0.56, 0.133, 0.094, 6],
    [0.64, 0.131, 0.062, 5], [0.7, 0.128, 0.038, 5], [0.725, 0.122, 0.024, 4], [0.735, 0.112, 0.012, 4],
  ];
  return loft(s.map(([y, hx, hz, pw]) => outline(hx, hz, pw, 40).map(([x, z]) => new THREE.Vector3(x, y, -z))));
}

/** Ash handle running along +z, square to the head: just showing on the far side, a shoulder against the head, a slimmer neck, then the grip. */
export function hammerHandle(length: number): THREE.BufferGeometry {
  const r: [z: number, r: number][] = [
    [-0.168, 0.05], [-0.16, 0.055], [0.13, 0.057], [0.155, 0.066], [0.2, 0.068], [0.32, 0.061], [0.6, 0.055], [1.0, 0.057], [1.6, 0.066], [2.4, 0.074], [length, 0.076],
  ];
  return loft(r.map(([z, w]) => outline(w * 0.74, w * 1.15, 2.4, 24).map(([x, y]) => new THREE.Vector3(x, y, z))));
}

/** One half of the tongs, gripping at the origin and running to +z. */
export function tongHalf(side: 1 | -1): THREE.BufferGeometry[] {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.015 * side, 0.05 * side, -0.12), new THREE.Vector3(0.02 * side, 0.066 * side, 0.02), new THREE.Vector3(0.045 * side, 0.06 * side, 0.16),
    new THREE.Vector3(0.03 * side, 0.02 * side, 0.3), new THREE.Vector3(-0.045 * side, -0.012 * side, 0.46), new THREE.Vector3(-0.1 * side, -0.02 * side, 0.9),
    new THREE.Vector3(-0.15 * side, -0.02 * side, 1.8), new THREE.Vector3(-0.17 * side, -0.02 * side, 3.4),
  ]);
  const g = new THREE.TubeGeometry(curve, 70, 0.034, 10);
  boxUv(g);
  const jaw = new THREE.BoxGeometry(0.1, 0.03, 0.17, 1, 1, 1);
  jaw.translate(0.012 * side, 0.052 * side, -0.07);
  return [g, jaw];
}

/* ---------- textures ---------- */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

/** Tileable fractal noise, 0 to 1. */
export function noiseField(size: number, seed: number, octaves = 5, base = 4): Float32Array {
  const out = new Float32Array(size * size);
  const r = rng(seed);
  let amp = 0.5;
  for (let o = 0, cells = base; o < octaves; o++, cells *= 2, amp *= 0.55) {
    const grid = Float32Array.from({ length: cells * cells }, r);
    for (let y = 0; y < size; y++) {
      const fy = (y / size) * cells, y0 = Math.floor(fy), ty = fy - y0, sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < size; x++) {
        const fx = (x / size) * cells, x0 = Math.floor(fx), tx = fx - x0, sx = tx * tx * (3 - 2 * tx);
        const g = (i: number, j: number) => grid[(j % cells) * cells + (i % cells)];
        const a = g(x0, y0) + (g(x0 + 1, y0) - g(x0, y0)) * sx, b = g(x0, y0 + 1) + (g(x0 + 1, y0 + 1) - g(x0, y0 + 1)) * sx;
        out[y * size + x] += (a + (b - a) * sy) * amp;
      }
    }
  }
  let lo = Infinity, hi = -Infinity;
  for (const v of out) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  return out.map((v) => (v - lo) / (hi - lo));
}

export function toTexture(size: number, shade: (i: number, x: number, y: number) => [number, number, number], srgb = false): THREE.DataTexture {
  const d = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const [r, g, b] = shade(i, i % size, Math.floor(i / size));
    d[i * 4] = Math.max(0, Math.min(255, r * 255));
    d[i * 4 + 1] = Math.max(0, Math.min(255, g * 255));
    d[i * 4 + 2] = Math.max(0, Math.min(255, b * 255));
    d[i * 4 + 3] = 255;
  }
  const t = new THREE.DataTexture(d, size, size);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

/** Brick wall: colour and height maps. */
export function bricks(size = 512): { map: THREE.DataTexture; bump: THREE.DataTexture } {
  const n = noiseField(size, 11, 6, 8);
  const rows = 8, cols = 4;
  const r = rng(5);
  const tint = Array.from({ length: rows * cols }, r);
  const cell = (x: number, y: number) => {
    const v = (y / size) * rows, row = Math.floor(v);
    const u = (x / size) * cols + (row % 2 ? 0.5 : 0), col = Math.floor(u) % cols;
    const wob = (n[((y * 3) % size) * size + ((x * 3) % size)] - 0.5) * 0.05;
    const du = Math.min(u % 1, 1 - (u % 1)) * 2 + wob, dv = Math.min(v % 1, 1 - (v % 1)) + wob;
    return { face: Math.min(1, Math.max(0, Math.min(du / 0.09, dv / 0.1) - 0.25)), tint: tint[row * cols + col] };
  };
  return {
    map: toTexture(size, (i, x, y) => {
      const { face, tint: t } = cell(x, y);
      const k = 0.55 + n[i] * 0.6;
      const b = [0.4 + t * 0.12, 0.25 + t * 0.06, 0.19 + t * 0.05];
      return [(0.15 + (b[0] - 0.15) * face) * k, (0.125 + (b[1] - 0.125) * face) * k, (0.11 + (b[2] - 0.11) * face) * k];
    }, true),
    bump: toTexture(size, (i, x, y) => { const h = cell(x, y).face * 0.75 + n[i] * 0.3; return [h, h, h]; }),
  };
}

/** End grain of the redwood stump under the anvil: growth rings and drying cracks. */
export function endGrain(size = 512): THREE.DataTexture {
  const n = noiseField(size, 23, 5, 4);
  return toTexture(size, (i, x, y) => {
    const dx = x / size - 0.5, dy = y / size - 0.5;
    const d = Math.hypot(dx, dy) + (n[i] - 0.5) * 0.035, a = Math.atan2(dy, dx);
    const ring = 0.5 + 0.5 * Math.sin(d * 210 + Math.sin(d * 37) * 3);
    const crack = Math.pow(Math.abs(Math.sin(a * 5.5 + Math.sin(d * 22) * 0.25)), 90) * Math.min(1, d * 3);
    const k = (0.55 + ring * 0.35 + n[i] * 0.25) * (1 - crack * 0.85) * (d > 0.47 ? 0.5 : 1);
    return [0.46 * k, 0.23 * k, 0.14 * k];
  }, true);
}

/** The maker's mark on the anvil's side: a height map, and a mask that hides the plate it sits on. */
export function makersMark(): { height: THREE.CanvasTexture; mask: THREE.CanvasTexture } {
  const draw = (paper: string, ink: string, blur: number, extra: number) => {
    const c = document.createElement("canvas");
    c.width = 1024; c.height = 256;
    const g = c.getContext("2d");
    if (g) {
      g.fillStyle = paper; g.fillRect(0, 0, 1024, 256);
      g.filter = `blur(${blur}px)`;
      g.strokeStyle = g.fillStyle = ink;
      g.lineWidth = 20 + extra;
      g.beginPath(); g.roundRect(62, 76, 188, 104, 52); g.stroke();
      g.font = "800 118px 'Oracle Sans', 'Helvetica Neue', Arial, sans-serif";
      g.textBaseline = "middle";
      g.fillText("ONNX FORGE", 296, 134, 690);
      g.lineWidth = extra;
      if (extra) g.strokeText("ONNX FORGE", 296, 134, 690);
    }
    const t = new THREE.CanvasTexture(c);
    t.anisotropy = 8;
    return t;
  };
  return { height: draw("#777", "#fff", 2, 0), mask: draw("#000", "#fff", 6, 26) };
}
