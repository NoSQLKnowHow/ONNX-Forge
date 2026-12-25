import * as THREE from "three";
import { SPARK_FRAG, SPARK_VERT } from "./glsl";

const MAX = 2400;
const GRAVITY = 7.5;
const FLOOR = -2.2;

/** Sparks as streaks along their own velocity. They fall, bounce off the anvil and the floor, and burn out. */
export class Sparks {
  readonly mesh: THREE.Mesh;
  private pos = new Float32Array(MAX * 3);
  private vel = new Float32Array(MAX * 3);
  /** remaining life 0..1, width, streak length in seconds */
  private look = new Float32Array(MAX * 3);
  private fade = new Float32Array(MAX);
  private next = 0;
  private attrs: THREE.InstancedBufferAttribute[];
  private mat: THREE.ShaderMaterial;

  constructor() {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.attrs = [["iPos", this.pos], ["iVel", this.vel], ["iLook", this.look]].map(([name, arr]) => {
      const a = new THREE.InstancedBufferAttribute(arr as Float32Array, 3).setUsage(THREE.DynamicDrawUsage);
      g.setAttribute(name as string, a);
      return a;
    });
    g.instanceCount = MAX;
    this.mat = new THREE.ShaderMaterial({
      vertexShader: SPARK_VERT, fragmentShader: SPARK_FRAG, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { uRes: { value: new THREE.Vector2(1, 1) } },
    });
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
  }

  resize(w: number, h: number) { (this.mat.uniforms.uRes.value as THREE.Vector2).set(w, h); }

  add(x: number, y: number, z: number, vx: number, vy: number, vz: number, seconds: number, width: number, streak: number) {
    const i = this.next;
    this.next = (this.next + 1) % MAX;
    this.pos.set([x, y, z], i * 3);
    this.vel.set([vx, vy, vz], i * 3);
    this.look.set([1, width, streak], i * 3);
    this.fade[i] = 1 / seconds;
  }

  /** A blow: a flat fan of fast sparks, a few high ones, and slow glowing scale knocked off the steel. */
  burst(x: number, y: number, z: number, power: number) {
    const fan = Math.round(420 * power);
    for (let i = 0; i < fan; i++) {
      const a = Math.random() * Math.PI * 2;
      const high = Math.random() < 0.2;
      const speed = (1.6 + Math.pow(Math.random(), 1.6) * 7.4) * (0.55 + 0.45 * power) * (high ? 0.7 : 1);
      const up = high ? 0.6 + Math.random() * 0.9 : 0.04 + Math.random() * 0.42;
      const n = 1 / Math.hypot(1, up);
      this.add(x + Math.cos(a) * 0.26, y + Math.random() * 0.05, z + Math.sin(a) * 0.17,
        Math.cos(a) * speed * n, up * speed * n, Math.sin(a) * speed * n,
        0.28 + Math.pow(Math.random(), 2) * 1.35, 0.002 + Math.random() * 0.003, 0.022 + Math.random() * 0.026);
    }
    for (let i = 0; i < 34 * power; i++) {
      const a = Math.random() * Math.PI * 2, s = 0.5 + Math.random() * 1.7;
      this.add(x + Math.cos(a) * 0.4, y, z + Math.sin(a) * 0.24, Math.cos(a) * s, 0.4 + Math.random() * 1.6, Math.sin(a) * s,
        0.9 + Math.random() * 1.2, 0.006 + Math.random() * 0.006, 0.006);
    }
  }

  update(dt: number) {
    const { pos, vel, look, fade } = this;
    const drag = Math.exp(-1.1 * dt);
    for (let i = 0; i < MAX; i++) {
      if (look[i * 3] <= 0) continue;
      const o = i * 3;
      look[o] -= fade[i] * dt;
      vel[o] *= drag; vel[o + 2] *= drag;
      vel[o + 1] = vel[o + 1] * drag - GRAVITY * dt;
      pos[o] += vel[o] * dt; pos[o + 1] += vel[o + 1] * dt; pos[o + 2] += vel[o + 2] * dt;
      const onAnvil = pos[o] > -0.78 && pos[o] < 1.1 && Math.abs(pos[o + 2]) < 0.37 && pos[o + 1] > -0.2;
      const ground = onAnvil ? 0.004 : FLOOR;
      if (pos[o + 1] < ground && vel[o + 1] < 0) {
        pos[o + 1] = ground;
        vel[o + 1] *= -0.42;
        vel[o] *= 0.7 + Math.random() * 0.2; vel[o + 2] *= 0.7 + Math.random() * 0.2;
      }
    }
    for (const a of this.attrs) a.needsUpdate = true;
  }

  dispose() { this.mesh.geometry.dispose(); this.mat.dispose(); }
}
