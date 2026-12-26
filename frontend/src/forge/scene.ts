import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { BLOWS, CYCLE, HOLD, LIFT, QUENCH, blowsBy, hammerAngle, mix, piecePose, smooth, temperature, worked } from "./cycle";
import { COAL_FRAG_PARS, EMBER_FRAG, EMBER_VERT, FLAME_FRAG, FLAME_VERT, GRADE_FRAG, GRADE_VERT, HEAT_RAMP, NOISE, SMOKE_FRAG, SMOKE_VERT } from "./glsl";
import { anvil, boxUv, bricks, endGrain, hammerHandle, hammerHead, makersMark, noiseField, tongHalf, toTexture } from "./models";
import { AROUND, PROFILE, ringIndex, sectionAt, writeRing } from "./shape";
import { Pace } from "./pace";
import { Sparks } from "./sparks";

export type Mood = "banked" | "lit";
export interface ForgeEvents {
  /** power 1 is a full blow, less is a tap. */
  onStrike?: (power: number) => void;
  onQuench?: () => void;
  onFirstFrame?: () => void;
  /** The machine can't draw this smoothly even at the lowest resolution. */
  onTooSlow?: () => void;
}
export interface Forge {
  setMood(m: Mood): void;
  /** Bring the hammer down now, or shake sparks off the steel if it isn't on the anvil. */
  strike(): void;
  /** A light tap: a few sparks, for typing. */
  tap(): void;
  setRunning(on: boolean): void;
  dispose(): void;
}

const HEARTH = new THREE.Vector3(0.75, -0.62, -2.75);
const SMOKES = 40;
const rad = THREE.MathUtils.degToRad;

export function createForge(canvas: HTMLCanvasElement, events: ForgeEvents = {}, initial: Mood = "lit", patient = false): Forge {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance", alpha: false });
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.debug.checkShaderErrors = import.meta.env.DEV; // the check makes the browser wait for every shader
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0a0706);
  scene.fog = new THREE.FogExp2(0x0d0806, 0.055);
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 40);
  const time = { value: 0 };
  const fire = { value: 0.3 };
  const junk: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(x: T): T => { junk.push(x); return x; };

  /* ---------- reflections: a dark shop with a fire on one side and moonlight on the other ---------- */
  const shop = new THREE.Scene();
  const panel = (color: number, power: number, w: number, h: number, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(keep(new THREE.PlaneGeometry(w, h)), keep(new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power), side: THREE.DoubleSide })));
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    shop.add(m);
  };
  shop.background = new THREE.Color(0x070504);
  panel(0xe0661c, 9, 5, 2.6, 2, 0.4, -6);
  panel(0x4f9aa6, 3.2, 1.6, 4, -6, 3, 0.5);
  panel(0xc7a88a, 0.9, 4, 1.2, 1, 6, 2.5);
  panel(0xc74634, 1.2, 2, 3, 6, 0, 2);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = keep(pmrem.fromScene(shop, 0.03));
  pmrem.dispose();
  scene.environment = env.texture;
  scene.environmentIntensity = 0.55;

  /* ---------- materials ---------- */
  const grit = noiseField(256, 3, 6, 4);
  const wear = noiseField(256, 41, 4, 3);
  const steelBump = keep(toTexture(256, (i) => [grit[i], grit[i], grit[i]]));
  const steelRough = keep(toTexture(256, (i) => { const v = 0.35 + wear[i] * 0.5 + grit[i] * 0.2; return [v, v, v]; }));
  const iron = keep(new THREE.MeshStandardMaterial({ color: 0x5a5350, metalness: 0.92, roughness: 0.72, roughnessMap: steelRough, bumpMap: steelBump, bumpScale: 1.6 }));
  const bright = keep(new THREE.MeshStandardMaterial({ color: 0xa79c94, metalness: 1, roughness: 0.5, roughnessMap: steelRough, bumpMap: steelBump, bumpScale: 0.7 }));
  const black = keep(new THREE.MeshStandardMaterial({ color: 0x2b2725, metalness: 0.85, roughness: 0.62, roughnessMap: steelRough, bumpMap: steelBump, bumpScale: 1.2 }));
  const drawn = keep(new THREE.MeshStandardMaterial({ color: 0x322c29, metalness: 0.9, roughness: 0.46 }));
  const mesh = (g: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D = scene, shadow = true) => {
    const o = new THREE.Mesh(keep(g), m);
    o.castShadow = o.receiveShadow = shadow;
    parent.add(o);
    return o;
  };

  /* ---------- anvil on a redwood stump ---------- */
  const [body, horn] = anvil();
  mesh(body, iron);
  mesh(horn, iron);
  const face = mesh(new THREE.BoxGeometry(1.8, 0.012, 0.7), bright); // the polished face
  boxUv(face.geometry);
  face.position.set(0.16, -0.0035, 0);
  const hardy = mesh(new THREE.BoxGeometry(0.1, 0.004, 0.1), keep(new THREE.MeshBasicMaterial({ color: 0x020101 })), scene, false);
  hardy.position.set(0.93, 0.003, -0.08);
  const mark2d = makersMark();
  const markMat = keep(new THREE.MeshStandardMaterial({ color: 0x5a5350, metalness: 0.92, roughness: 0.72, roughnessMap: steelRough, bumpMap: keep(mark2d.height), alphaMap: keep(mark2d.mask), transparent: true, polygonOffset: true, polygonOffsetFactor: -1, bumpScale: 9 }));
  const mark = mesh(new THREE.PlaneGeometry(1.0, 0.25), markMat, scene, false);
  mark.position.set(0.2, -0.17, 0.3765);
  const bark = keep(new THREE.MeshStandardMaterial({ color: 0x4a2a1c, roughness: 0.95, bumpMap: steelBump, bumpScale: 9 }));
  const stump = mesh(new THREE.CylinderGeometry(1.02, 1.12, 1.15, 72, 1, true), bark);
  stump.position.set(0.05, -1.7, 0);
  const top = mesh(new THREE.CircleGeometry(1.02, 72), keep(new THREE.MeshStandardMaterial({ map: keep(endGrain()), roughness: 0.85, bumpMap: steelBump, bumpScale: 1.5 })));
  top.rotation.x = -Math.PI / 2;
  top.position.set(0.05, -1.125, 0);
  const band = mesh(new THREE.CylinderGeometry(1.05, 1.06, 0.13, 72, 1, true), black);
  band.position.set(0.05, -1.3, 0);
  for (let i = 0; i < 4; i++) {
    const dog = mesh(new THREE.BoxGeometry(0.17, 0.05, 0.07), black); // spikes holding the anvil down
    dog.position.set(0.05 + (i % 2 ? 0.78 : -0.7), -1.0, i < 2 ? 0.46 : -0.46);
    dog.rotation.y = 0.5 * (i % 2 ? 1 : -1);
  }

  /* ---------- the steel and the tongs ---------- */
  const piece = new THREE.Group();
  scene.add(piece);
  const ring = new Float32Array(AROUND * PROFILE * 3);
  const ringGeo = keep(new THREE.BufferGeometry());
  const ringPos = new THREE.BufferAttribute(ring, 3).setUsage(THREE.DynamicDrawUsage);
  ringGeo.setAttribute("position", ringPos);
  ringGeo.setIndex(ringIndex());
  const hot = { uT: { value: 1 }, uFlash: { value: 0 }, uScale: { value: 1 }, uHalf: { value: 0.3 }, uMid: { value: 0.2 }, uTime: time };
  const steel = keep(new THREE.MeshStandardMaterial({ color: 0x3a302c, metalness: 0.55, roughness: 0.55 }));
  steel.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, hot);
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vP;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvP = position;");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vP; uniform float uT, uFlash, uScale, uHalf, uMid, uTime; ${NOISE} ${HEAT_RAMP}`)
      .replace("#include <emissivemap_fragment>", /* glsl */ `
        float grain = fbm(vP*9. + 3.);
        float crust = smoothstep(.42, .74, fbm(vP*vec3(34.,46.,34.) + uScale*4.)) * uScale;
        vec2 seg = vec2(max(abs(vP.x)-uHalf, 0.), vP.z);
        float rim = abs(length(seg)-uMid);
        float shimmer = vnoise(vP*6. + vec3(0., -uTime*.9, uTime*.3)) - .5;
        float facing = saturate(dot(normal, normalize(vViewPosition)));
        float t = uT + uFlash*.32*exp(-dot(vP.xz,vP.xz)*5.) + (grain-.5)*.2 + shimmer*.05 - rim*.4*uT - crust*.15 - (1.-facing)*.1 - .16*uT*smoothstep(.15, 0., vP.y);
        float body = pow(facing, 1.4);
        totalEmissiveRadiance += heatRamp(t) * mix(1., .38 + .62*body, smoothstep(.75,.5,uT));`)
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = mix(.42, .8, fbm(vP*24.));");
  };
  const ringMesh = new THREE.Mesh(ringGeo, steel);
  ringMesh.castShadow = true;
  ringMesh.frustumCulled = false;
  piece.add(ringMesh);
  const tongs = new THREE.Group();
  [1, -1].forEach((side) => tongHalf(side as 1 | -1).forEach((g) => mesh(g, drawn, tongs)));
  const rivet = mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.13, 20), bright, tongs);
  rivet.position.set(0, 0, 0.37);
  tongs.rotation.set(0.03, -0.2, 0);
  piece.add(tongs);

  /* ---------- hammer, swung about a point by the viewer's right hand ---------- */
  const REACH = 3.3;
  const dir = new THREE.Vector3(0.5, 0.2, 0.84).normalize();
  const hammer = new THREE.Group();
  const swing = new THREE.Group();
  const axis = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir).normalize();
  hammer.position.copy(dir).multiplyScalar(REACH).add(new THREE.Vector3(0, 0.36, 0));
  hammer.add(swing);
  const head = new THREE.Group();
  head.position.copy(dir).multiplyScalar(-REACH).add(new THREE.Vector3(0, -0.36, 0));
  head.rotation.y = Math.atan2(dir.x, dir.z);
  const ash = keep(new THREE.MeshStandardMaterial({ color: 0x8a5a34, roughness: 0.6, bumpMap: steelBump, bumpScale: 0.5 }));
  mesh(hammerHead(), bright, head);
  const handle = mesh(hammerHandle(REACH + 0.6), ash, head);
  handle.position.y = 0.36;
  handle.rotation.x = -Math.asin(dir.y);
  swing.add(head);
  scene.add(hammer);

  /* ---------- hearth: brick wall, arch, coals, flames ---------- */
  const tex = bricks();
  keep(tex.map); keep(tex.bump);
  const wallMat = keep(new THREE.MeshStandardMaterial({ color: 0x8c8078, map: tex.map, bumpMap: tex.bump, bumpScale: 7, roughness: 0.95 }));
  const wall = new THREE.Shape([new THREE.Vector2(-8, -3), new THREE.Vector2(8, -3), new THREE.Vector2(8, 5), new THREE.Vector2(-8, 5)]);
  const hole = new THREE.Path();
  const HW = 1.12, SPRING = 0.52;
  hole.moveTo(-HW, 0); hole.lineTo(HW, 0); hole.lineTo(HW, SPRING); hole.absellipse(0, SPRING, HW, 0.72, 0, Math.PI, false, 0); hole.lineTo(-HW, 0);
  wall.holes.push(hole);
  const wallGeo = new THREE.ExtrudeGeometry(wall, { depth: 0.5, bevelEnabled: false, curveSegments: 28 });
  boxUv(wallGeo, 0.62);
  const wallMesh = mesh(wallGeo, wallMat);
  wallMesh.position.copy(HEARTH).add(new THREE.Vector3(0, 0, -0.5));
  // Ring of cut stones around the arch.
  const stones = 17;
  const stoneMesh = new THREE.InstancedMesh(keep(new THREE.BoxGeometry(0.25, 0.32, 0.62)), keep(new THREE.MeshStandardMaterial({ color: 0x6b4a3a, roughness: 0.92, bumpMap: steelBump, bumpScale: 5 })), stones);
  const m4 = new THREE.Matrix4(), q4 = new THREE.Quaternion(), e4 = new THREE.Euler();
  for (let i = 0; i < stones; i++) {
    const a = (i / (stones - 1)) * Math.PI;
    const wob = Math.sin(i * 12.9) * 0.025;
    q4.setFromEuler(e4.set(0, wob, a - Math.PI / 2 + wob));
    m4.compose(new THREE.Vector3(Math.cos(a) * (HW + 0.15), SPRING + Math.sin(a) * (0.72 + 0.15), 0.02 + wob), q4, new THREE.Vector3(1, 1 + wob * 2, 1));
    stoneMesh.setMatrixAt(i, m4);
    stoneMesh.setColorAt(i, new THREE.Color().setScalar(0.72 + Math.abs(Math.sin(i * 7.7)) * 0.5));
  }
  stoneMesh.position.copy(HEARTH);
  scene.add(stoneMesh);
  const ledge = mesh(new THREE.BoxGeometry(2.9, 0.2, 0.85), wallMat);
  boxUv(ledge.geometry, 0.62);
  ledge.position.copy(HEARTH).add(new THREE.Vector3(0, -0.1, 0.12));
  const back = mesh(new THREE.PlaneGeometry(2.6, 1.6), keep(new THREE.MeshStandardMaterial({ color: 0x1a0f0a, roughness: 1 })), scene, false);
  back.position.copy(HEARTH).add(new THREE.Vector3(0, 0.6, -0.95));
  const coalMat = keep(new THREE.MeshStandardMaterial({ color: 0x120c0a, roughness: 0.95 }));
  coalMat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { uTime: time, uFire: fire });
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vW;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvW = (modelMatrix*instanceMatrix*vec4(position,1.)).xyz;");
    s.fragmentShader = s.fragmentShader.replace("#include <common>", `#include <common>\n${COAL_FRAG_PARS}\n${HEAT_RAMP}`)
      .replace("#include <emissivemap_fragment>", "float cg = fbm(vW*5.5 + vec3(0.,-uTime*.22,uTime*.16)); totalEmissiveRadiance += heatRamp(smoothstep(.3,.72,cg)*(.3+.62*uFire))*1.1;");
  };
  const coals = new THREE.InstancedMesh(keep(new THREE.IcosahedronGeometry(0.1, 0)), coalMat, 150);
  for (let i = 0; i < 150; i++) {
    const x = (Math.random() * 2 - 1) * HW * 0.96;
    const z = -0.75 + Math.random() * 0.9;
    q4.setFromEuler(e4.set(Math.random() * 6, Math.random() * 6, Math.random() * 6));
    m4.compose(new THREE.Vector3(x, 0.03 + (1 - Math.pow(Math.abs(x) / HW, 2)) * 0.16 * Math.random(), z), q4, new THREE.Vector3().setScalar(0.6 + Math.random() * 0.8));
    coals.setMatrixAt(i, m4);
  }
  coals.position.copy(HEARTH);
  scene.add(coals);
  [[-0.5, 1.35, 1.25, 0.1], [0.42, 1.5, 1.4, 0.45], [-0.05, 1.9, 1.55, 0.75]].forEach(([x, w, h, seed], i) => {
    const f = new THREE.Mesh(keep(new THREE.PlaneGeometry(w, h)), keep(new THREE.ShaderMaterial({
      vertexShader: FLAME_VERT, fragmentShader: FLAME_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uTime: time, uFire: fire, uSeed: { value: seed } },
    })));
    f.position.copy(HEARTH).add(new THREE.Vector3(x, h / 2 + 0.05, -0.62 + i * 0.22));
    scene.add(f);
  });

  /* ---------- the shop around it: tools on a rail, a chain, the floor ---------- */
  const rail = mesh(new THREE.CylinderGeometry(0.03, 0.03, 4.4, 12), black);
  rail.rotation.z = Math.PI / 2;
  rail.position.set(-2.9, 0.78, HEARTH.z + 0.2);
  for (let i = 0; i < 6; i++) {
    const tool = new THREE.Group();
    tool.position.set(-4.7 + i * 0.68, 0.76, HEARTH.z + 0.26);
    tool.rotation.z = Math.sin(i * 5.1) * 0.05;
    if (i % 3 === 1) {
      const h = mesh(hammerHead(), iron, tool); h.scale.setScalar(0.8); h.rotation.z = Math.PI / 2; h.position.set(0.28, -0.12, 0);
      const g = mesh(new THREE.CylinderGeometry(0.035, 0.045, 1.15, 12), ash, tool); g.position.y = -0.62;
    } else {
      [1, -1].forEach((s) => { const g = mesh(tongHalf(s as 1 | -1)[0], black, tool); g.scale.setScalar(0.42 + (i % 2) * 0.07); g.rotation.x = Math.PI / 2; });
    }
    scene.add(tool);
  }
  for (let i = 0; i < 16; i++) {
    const link = mesh(new THREE.TorusGeometry(0.062, 0.017, 8, 18), black);
    link.scale.y = 1.5;
    link.position.set(2.62, 1.75 - i * 0.135, -1.7);
    link.rotation.y = (i % 2) * (Math.PI / 2) + 0.4;
  }
  const floor = mesh(new THREE.PlaneGeometry(18, 12), keep(new THREE.MeshStandardMaterial({ color: 0x2a201b, roughness: 0.8, bumpMap: steelBump, bumpScale: 6 })));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -2.25;
  // Moonlight through a high window, far left.
  const shaftMat = keep(new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { uTime: time }, vertexShader: FLAME_VERT,
    fragmentShader: `varying vec2 vUv; uniform float uTime; ${NOISE} void main(){ float e=smoothstep(0.,.3,vUv.x)*smoothstep(1.,.7,vUv.x)*smoothstep(0.,.7,vUv.y); float d=.55+.6*fbm(vec3(vUv*vec2(3.,2.)+vec2(uTime*.03,0.),uTime*.06)); gl_FragColor=vec4(vec3(.012,.036,.042)*e*d,1.); }`,
  }));
  [[-3.5, -1.9, 0], [-2.75, -2.1, 0.12]].forEach(([x, z, r]) => {
    const s = new THREE.Mesh(keep(new THREE.PlaneGeometry(1.5, 7)), shaftMat);
    s.position.set(x, 0.3, z); s.rotation.set(0, 0.35, 0.52 + r);
    scene.add(s);
  });

  /* ---------- light ---------- */
  const hearthLight = new THREE.PointLight(0xff7a2a, 0, 14, 2);
  hearthLight.position.copy(HEARTH).add(new THREE.Vector3(0, 0.75, 0.75));
  const steelLight = new THREE.PointLight(0xff8a3c, 0, 9, 1.8);
  const moon = new THREE.DirectionalLight(0x6fb6c0, 1.5);
  moon.position.set(-5, 3.6, 1.6);
  const key = new THREE.SpotLight(0xffd2a8, 26, 14, 0.42, 0.9, 1.6);
  key.position.set(-1.7, 4.6, 2.3);
  key.target.position.set(0.1, -0.2, 0);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.radius = 5;
  key.shadow.bias = -0.0006;
  key.shadow.normalBias = 0.02;
  key.shadow.camera.near = 2;
  key.shadow.camera.far = 9;
  scene.add(hearthLight, steelLight, moon, key, key.target);

  /* ---------- sparks, embers, smoke ---------- */
  const sparks = keep(new Sparks());
  scene.add(sparks.mesh);
  const emberCount = 170;
  const eg = keep(new THREE.BufferGeometry());
  eg.setAttribute("position", new THREE.Float32BufferAttribute(Array.from({ length: emberCount }, () => [HEARTH.x + (Math.random() * 2 - 1) * HW, HEARTH.y + 0.15, HEARTH.z + 0.1 + Math.random() * 0.3]).flat(), 3));
  eg.setAttribute("aSeed", new THREE.Float32BufferAttribute(Array.from({ length: emberCount * 4 }, () => Math.random()), 4));
  const emberSize = { value: 30 };
  const embers = new THREE.Points(eg, keep(new THREE.ShaderMaterial({ vertexShader: EMBER_VERT, fragmentShader: EMBER_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uTime: time, uSize: emberSize, uFire: fire } })));
  embers.frustumCulled = false;
  scene.add(embers);

  const smokePos = new THREE.InstancedBufferAttribute(new Float32Array(SMOKES * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const smokeLook = new THREE.InstancedBufferAttribute(new Float32Array(SMOKES * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const smokeGeo = keep(new THREE.InstancedBufferGeometry());
  const quad = keep(new THREE.PlaneGeometry(1, 1));
  smokeGeo.index = quad.index;
  smokeGeo.setAttribute("position", quad.attributes.position);
  smokeGeo.setAttribute("uv", quad.attributes.uv);
  smokeGeo.setAttribute("iPos", smokePos);
  smokeGeo.setAttribute("iLook", smokeLook);
  smokeGeo.instanceCount = SMOKES;
  const smokeMat = keep(new THREE.ShaderMaterial({
    vertexShader: SMOKE_VERT, fragmentShader: SMOKE_FRAG, transparent: true, depthWrite: false,
    uniforms: { uTime: time, uCool: { value: new THREE.Color(0.2, 0.29, 0.31) }, uWarm: { value: new THREE.Color(0.62, 0.3, 0.17) } },
  }));
  const smoke = new THREE.Mesh(smokeGeo, smokeMat);
  smoke.frustumCulled = false;
  smoke.renderOrder = 5;
  scene.add(smoke);
  const puffs = Array.from({ length: SMOKES }, () => ({ age: 9, life: 1, p: new THREE.Vector3(), v: new THREE.Vector3(), size: 1, dense: 0, spin: 0, seed: Math.random() }));
  let nextPuff = 0;
  const puff = (x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, dense: number) => {
    const s = puffs[nextPuff];
    nextPuff = (nextPuff + 1) % SMOKES;
    s.age = 0; s.life = life; s.p.set(x, y, z); s.v.set(vx, vy, vz); s.size = size; s.dense = dense; s.spin = Math.random() * 6; s.seed = Math.random();
  };

  /* ---------- post ---------- */
  const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(4, 4), 0.26, 0.62, 1.0);
  composer.addPass(bloom);
  const grade = new ShaderPass(new THREE.ShaderMaterial({
    vertexShader: GRADE_VERT, fragmentShader: GRADE_FRAG,
    uniforms: { tDiffuse: { value: null }, uTime: time, uPunch: { value: 0 }, uAspect: { value: 1 }, uFade: { value: 0 }, uHazeA: { value: new THREE.Vector4() }, uHazeB: { value: new THREE.Vector4() } },
  }));
  composer.addPass(grade);
  const gu = grade.uniforms;

  /* ---------- framing ---------- */
  let ratio = Math.min(window.devicePixelRatio || 1, 1.6);
  const eye = new THREE.Vector3();
  const look = new THREE.Vector3();
  const resize = () => {
    const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
    const wide = w / h;
    renderer.setPixelRatio(ratio);
    renderer.setSize(w, h, false);
    composer.setPixelRatio(ratio);
    composer.setSize(w, h);
    camera.aspect = wide;
    camera.fov = 30;
    // Leave room for the words: to the left on a wide window, above on a tall one.
    const portrait = wide < 1;
    if (portrait) { eye.set(0, 2.5, 8.6); look.set(0.02, 0.05, 0); } else { eye.set(-0.15, 2.0, 5.7); look.set(0.08, 0.12, 0); }
    camera.setViewOffset(w, h, portrait ? 0 : -w * Math.min(0.225, 0.1 + (wide - 1) * 0.2), portrait ? -h * 0.27 : 0, w, h);
    camera.updateProjectionMatrix();
    sparks.resize(w * ratio, h * ratio);
    emberSize.value = 17 * h * ratio / 900;
    gu.uAspect.value = wide;
  };
  const watcher = new ResizeObserver(resize);
  watcher.observe(canvas);
  resize();

  /* ---------- the loop ---------- */
  let mood: Mood = initial;
  let awake = initial === "lit" ? 1 : 0; // 0 banked, 1 working
  let t = initial === "lit" ? 0.35 : 0.9;
  let rush = false;
  let flash = 0, shake = 0, punch = 0, squash = 0, flare = 0, tapGlow = 0;
  let shapeKey = -1;
  let lastBlow = -9;
  let running = true;
  let raf = 0, last = 0, frames = 0, tick = 0;
  const pace = new Pace(ratio);
  const v3 = new THREE.Vector3();
  const quietQ = new THREE.Quaternion();

  const land = (power: number) => {
    const s = sectionAt(worked(t));
    sparks.burst(0, s.height + 0.01, 0, power);
    // Fast clicking must not strobe: blows closer together than a third of a second flash much less.
    flash = Math.max(flash, time.value - lastBlow < 0.34 ? power * 0.35 : power);
    lastBlow = time.value;
    shake = Math.max(shake, power);
    punch = Math.max(punch, power);
    squash = power;
    for (let i = 0; i < 2; i++) puff((Math.random() - 0.5) * 0.5, s.height, 0, (Math.random() - 0.5) * 0.4, 0.5, 0.1, 1.6, 0.35, 0.1);
    events.onStrike?.(power);
  };

  const step = (dt: number) => {
    time.value += dt;
    tick += dt;
    awake += ((mood === "lit" ? 1 : 0) - awake) * (1 - Math.exp(-dt * 2.6));
    if (mood === "lit") {
      const before = t;
      t += dt * (rush ? 3.6 : 1);
      if (blowsBy(t) > blowsBy(before)) { rush = false; land(blowsBy(t) > 4 ? 0.78 : 1); }
      if (t >= LIFT) rush = false;
      if (before < QUENCH + 0.42 && t >= QUENCH + 0.42) {
        for (let i = 0; i < 24; i++) puff((Math.random() - 0.5) * 1.5, -1.5 - Math.random() * 0.3, 1.5 + Math.random() * 0.5, (Math.random() - 0.5) * 0.9, 1.1 + Math.random() * 1.5, 0, 2.2 + Math.random() * 1.6, 0.6 + Math.random() * 0.5, 0.3);
        events.onQuench?.();
      }
      if (t >= CYCLE) { t -= CYCLE; shapeKey = -1; flare = 1; }
    }
    if (tick > 0.5) { tick = 0; puff(HEARTH.x + (Math.random() - 0.5) * 1.6, HEARTH.y + 1.15, HEARTH.z + 0.35, (Math.random() - 0.5) * 0.12, 0.34, 0.12, 5, 0.9, 0.09 * awake); }

    // Hammer
    const s = sectionAt(worked(t));
    const angle = mix(1.2, hammerAngle(t), smooth(awake));
    swing.quaternion.setFromAxisAngle(axis, rad(angle));
    hammer.position.y = dir.y * REACH + 0.36 + s.height * (mood === "lit" || awake > 0.02 ? 1 : 1);

    // Steel
    const key2 = worked(t) + squash * 7;
    if (Math.abs(key2 - shapeKey) > 0.0005) {
      shapeKey = key2;
      writeRing(ring, s, squash);
      ringPos.needsUpdate = true;
      ringGeo.computeVertexNormals();
    }
    const pose = piecePose(t);
    piece.position.set(pose.x, pose.y, pose.z);
    piece.rotation.set(rad(pose.tilt), rad(pose.turn), 0, "YXZ");
    tongs.position.set(-0.04, s.height / 2, s.outer - 0.02);
    const heat = mix(0.27, temperature(t), smooth(awake)) + tapGlow * 0.08;
    hot.uT.value = heat;
    hot.uFlash.value = flash;
    hot.uScale.value = Math.max(0, 1 - worked(t) * 0.85);
    hot.uHalf.value = s.half;
    hot.uMid.value = (s.inner + s.outer) / 2;
    piece.updateMatrixWorld();
    v3.set(0, s.height + 0.22, 0).applyMatrix4(piece.matrixWorld);
    steelLight.position.copy(v3);
    steelLight.intensity = Math.pow(Math.max(0, heat), 3) * 4.2 + flash * 13;
    steelLight.color.setRGB(1, mix(0.16, 0.5, smooth((heat - 0.35) / 0.6)) + flash * 0.2, mix(0.07, 0.18, heat) + flash * 0.16);

    // Fire breathes; the bellows push it up when a new billet goes in.
    const breath = 0.5 + 0.5 * Math.sin(time.value * 0.9);
    const flick = Math.sin(time.value * 11.3) * Math.sin(time.value * 7.1 + 1) * 0.5 + Math.sin(time.value * 23.7) * 0.25;
    fire.value = mix(0.16, 0.74 + breath * 0.12 + flare * 0.35, smooth(awake));
    hearthLight.intensity = fire.value * fire.value * 21 * (1 + flick * 0.13);
    hearthLight.position.x = HEARTH.x + flick * 0.06;

    // Sparks and smoke
    if (t > LIFT && t < HOLD + 2.2 && mood === "lit" && Math.random() < dt * 22) sparks.add(v3.x + (Math.random() - 0.5) * 0.9, v3.y - 0.1, v3.z, (Math.random() - 0.5) * 0.5, 0.2, 0.2, 0.9, 0.004, 0.008);
    sparks.update(dt);
    puffs.forEach((p, i) => {
      p.age += dt;
      const k = p.age / p.life;
      p.p.addScaledVector(p.v, dt);
      p.v.multiplyScalar(Math.exp(-dt * 0.7));
      smokePos.setXYZ(i, p.p.x, p.p.y, p.p.z);
      smokeLook.setXYZW(i, p.size * (1 + k * 1.9), k >= 1 ? 0 : p.dense * smooth(k / 0.16) * Math.pow(1 - k, 1.3), p.spin + k * 0.7, p.seed);
    });
    smokePos.needsUpdate = smokeLook.needsUpdate = true;

    flash *= Math.exp(-dt * 7.5);
    shake *= Math.exp(-dt * 8.5);
    punch *= Math.exp(-dt * 9);
    squash = Math.max(0, squash - dt * 7);
    flare *= Math.exp(-dt * 0.9);
    tapGlow *= Math.exp(-dt * 5);

    // Camera: a slow drift, and a jolt when the hammer lands.
    const drift = time.value * 0.16;
    camera.position.set(eye.x + Math.sin(drift) * 0.13, eye.y + Math.cos(drift * 1.3) * 0.05 - (1 - awake) * 0.1, eye.z + Math.sin(drift * 0.7) * 0.1 + (1 - awake) * 0.5);
    camera.position.y += Math.sin(time.value * 71) * shake * 0.02;
    camera.lookAt(look);
    quietQ.setFromEuler(e4.set(Math.sin(time.value * 83) * shake * 0.0045, 0, Math.sin(time.value * 67) * shake * 0.004));
    camera.quaternion.multiply(quietQ);
    camera.updateMatrixWorld();

    gu.uPunch.value = punch;
    gu.uFade.value = Math.min(1, gu.uFade.value + dt / 0.9);
    v3.y += 0.02;
    v3.project(camera);
    gu.uHazeA.value.set(v3.x * 0.5 + 0.5, v3.y * 0.5 + 0.5, 0.3, smooth((heat - 0.3) / 0.5) * 0.8);
    v3.copy(HEARTH).add(new THREE.Vector3(0, 0.6, 0)).project(camera);
    gu.uHazeB.value.set(v3.x * 0.5 + 0.5, v3.y * 0.5 + 0.5, 0.42, fire.value);
  };

  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    const real = last ? (now - last) / 1000 : 0;
    last = now;
    step(Math.min(real || 1 / 60, 0.05));
    composer.render();
    if (++frames === 2) events.onFirstFrame?.();
    if (!real) return;
    const verdict = pace.frame(real);
    if (verdict === "stop") {
      if (!patient) { stop(); events.onTooSlow?.(); }
    } else if (verdict) {
      ratio = verdict.ratio;
      resize();
    }
  };
  let warm = false; // the shaders are ready
  const start = () => { if (!raf && warm && running && !document.hidden) { last = 0; pace.rest(); raf = requestAnimationFrame(frame); } };
  const stop = () => { cancelAnimationFrame(raf); raf = 0; };
  const onVisible = () => (document.hidden ? stop() : start());
  document.addEventListener("visibilitychange", onVisible);
  // Let the graphics driver prepare the shaders in the background, where it can, so the page stays responsive meanwhile.
  renderer.setRenderTarget(target); // they are made for where they will draw
  const compiled = renderer.compileAsync(scene, camera);
  renderer.setRenderTarget(null);
  void compiled.then(() => { warm = true; start(); });

  return {
    setMood(m) {
      if (m === mood) return;
      mood = m;
      if (m === "lit") { flare = 1; t = 0.86; }
    },
    strike() {
      if (!running || mood !== "lit") return;
      const next = BLOWS.find((b) => b > t);
      if (next !== undefined && t > 0.8) rush = true;
      else {
        v3.setFromMatrixPosition(piece.matrixWorld);
        sparks.burst(v3.x, v3.y + 0.1, v3.z, 0.3);
        flash = 0.5; flare = 1;
        events.onStrike?.(0.35);
      }
    },
    tap() {
      if (!running) return;
      tapGlow = 1;
      v3.setFromMatrixPosition(piece.matrixWorld);
      sparks.burst(v3.x, v3.y + 0.12, v3.z, 0.05);
      flare = Math.max(flare, 0.35);
    },
    setRunning(on) { running = on; if (on) start(); else stop(); },
    dispose() {
      stop();
      running = false;
      document.removeEventListener("visibilitychange", onVisible);
      watcher.disconnect();
      junk.forEach((j) => j.dispose());
      stoneMesh.dispose(); coals.dispose();
      bloom.dispose(); grade.dispose(); composer.dispose(); target.dispose();
      renderer.dispose();
      renderer.forceContextLoss(); // browsers allow only a few live WebGL contexts
    },
  };
}
