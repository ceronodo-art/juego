import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { World } from "./world";
import { Player, type Inp } from "./player";
import { Body } from "./body";
import { GameAudio } from "./audio";
import { SKY_UNIFORMS, makeConcrete, makeSkyMaterial, shared } from "./materials";
import { clamp } from "./rng";

export type Quality = "low" | "medium" | "high";

export interface HudData {
  speed: number; height: number; heading: number; found: number; total: number;
  targetDist: number; targetArrow: number; targetName: string; mode: string;
  envName: string; fps: number; fp: boolean; muted: boolean; res: number;
}
export interface Callbacks {
  onToast: (title: string, sub?: string) => void;
  onLock: (locked: boolean) => void;
}

const QUALITY = {
  low: { cap: 1.0, view: 480, shadow: 0, extent: 0, bloom: false, motes: 0 },
  medium: { cap: 1.25, view: 800, shadow: 1024, extent: 64, bloom: false, motes: 140 },
  high: { cap: 1.75, view: 1250, shadow: 2048, extent: 92, bloom: true, motes: 260 },
};

interface Env {
  name: string; elev: number; az: number; sunI: number; hemiI: number; fogMul: number; night: number; sunSize: number; exposure: number; envI: number;
  zenith: THREE.Color; horizon: THREE.Color; sunColor: THREE.Color; hemiSky: THREE.Color; hemiGround: THREE.Color; fog: THREE.Color;
}
const C = (h: string) => new THREE.Color(h);
const ENVS: Env[] = [
  { name: "Atardecer", elev: 0.13, az: 0.4, sunI: 3.4, hemiI: 0.7, fogMul: 1.0, night: 0, sunSize: 0.05, exposure: 1.0, envI: 0.9,
    zenith: C("#1a2a55"), horizon: C("#ff9a60"), sunColor: C("#ffb068"), hemiSky: C("#6a82b4"), hemiGround: C("#5b3a2e"), fog: C("#d78e6e") },
  { name: "Mediodía brumoso", elev: 0.85, az: 0.4, sunI: 3.8, hemiI: 0.9, fogMul: 1.15, night: 0, sunSize: 0.035, exposure: 0.95, envI: 1.0,
    zenith: C("#3d6aa6"), horizon: C("#c8d4d8"), sunColor: C("#fff0da"), hemiSky: C("#9bb8d8"), hemiGround: C("#6b6a64"), fog: C("#b7c4ca") },
  { name: "Noche", elev: 0.6, az: 2.4, sunI: 0.6, hemiI: 0.5, fogMul: 1.0, night: 1, sunSize: 0.03, exposure: 1.3, envI: 0.4,
    zenith: C("#050914"), horizon: C("#1c2850"), sunColor: C("#8fb0ff"), hemiSky: C("#1d2c5a"), hemiGround: C("#0d0f18"), fog: C("#111b38") },
  { name: "Amanecer con niebla", elev: 0.09, az: 0.9, sunI: 2.6, hemiI: 0.8, fogMul: 1.7, night: 0, sunSize: 0.045, exposure: 1.0, envI: 0.9,
    zenith: C("#394a74"), horizon: C("#ffc3a2"), sunColor: C("#ffd4aa"), hemiSky: C("#8e9cc0"), hemiGround: C("#5a4a48"), fog: C("#d9bab3") },
];
const NUM_KEYS = ["elev", "az", "sunI", "hemiI", "fogMul", "night", "sunSize", "exposure", "envI"] as const;
const COL_KEYS = ["zenith", "horizon", "sunColor", "hemiSky", "hemiGround", "fog"] as const;
function cloneEnv(e: Env): Env {
  return { ...e, zenith: e.zenith.clone(), horizon: e.horizon.clone(), sunColor: e.sunColor.clone(), hemiSky: e.hemiSky.clone(), hemiGround: e.hemiGround.clone(), fog: e.fog.clone() };
}
function lerpEnv(out: Env, a: Env, b: Env, t: number) {
  for (const k of NUM_KEYS) out[k] = a[k] + (b[k] - a[k]) * t;
  for (const k of COL_KEYS) out[k].copy(a[k]).lerp(b[k], t);
}

const wrapPi = (a: number) => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };

// -------------------------------------------------------------------- partículas
const POINT_VS = /* glsl */ `
  attribute float aAlpha; attribute float aSize;
  uniform float uScale; varying float vA;
  void main(){
    vA = aAlpha;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = clamp(aSize * uScale / max(-mv.z, 0.1), 0.0, 120.0);
    gl_Position = projectionMatrix * mv;
  }`;
const POINT_FS = /* glsl */ `
  uniform vec3 uColor; uniform float uSoft; varying float vA;
  void main(){
    float d = length(gl_PointCoord - 0.5);
    float a = smoothstep(0.5, uSoft, d) * vA;
    if (a < 0.003) discard;
    gl_FragColor = vec4(uColor, a);
  }`;

class PointPool {
  points: THREE.Points;
  pos: Float32Array; alpha: Float32Array; size: Float32Array;
  vel: Float32Array; age: Float32Array; life: Float32Array; base: Float32Array;
  n: number; head = 0;
  mat: THREE.ShaderMaterial;
  constructor(n: number, additive: boolean, soft: number) {
    this.n = n;
    this.pos = new Float32Array(n * 3); this.alpha = new Float32Array(n); this.size = new Float32Array(n);
    this.vel = new Float32Array(n * 3); this.age = new Float32Array(n).fill(99); this.life = new Float32Array(n).fill(1); this.base = new Float32Array(n);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute("aAlpha", new THREE.BufferAttribute(this.alpha, 1));
    g.setAttribute("aSize", new THREE.BufferAttribute(this.size, 1));
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 600 }, uColor: { value: new THREE.Color(0.6, 0.55, 0.5) }, uSoft: { value: soft } },
      vertexShader: POINT_VS, fragmentShader: POINT_FS, transparent: true, depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false;
  }
  spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, alpha: number) {
    const i = this.head; this.head = (this.head + 1) % this.n;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    this.age[i] = 0; this.life[i] = life; this.size[i] = size; this.base[i] = alpha;
  }
  update(dt: number) {
    for (let i = 0; i < this.n; i++) {
      if (this.age[i] >= this.life[i]) { this.alpha[i] = 0; continue; }
      this.age[i] += dt;
      const t = this.age[i] / this.life[i];
      const damp = Math.exp(-2.2 * dt);
      this.vel[i * 3] *= damp; this.vel[i * 3 + 1] *= damp; this.vel[i * 3 + 2] *= damp;
      this.pos[i * 3] += this.vel[i * 3] * dt; this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt; this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      this.alpha[i] = this.base[i] * (1 - t) * Math.min(1, t * 8);
      this.size[i] *= 1 + dt * 1.2;
    }
    (this.points.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    (this.points.geometry.getAttribute("aAlpha") as THREE.BufferAttribute).needsUpdate = true;
    (this.points.geometry.getAttribute("aSize") as THREE.BufferAttribute).needsUpdate = true;
  }
}

export class Engine {
  hud: HudData = { speed: 0, height: 0, heading: 0, found: 0, total: 0, targetDist: 0, targetArrow: 0, targetName: "", mode: "", envName: "", fps: 60, fp: false, muted: false, res: 1 };
  locked = false;

  private container: HTMLElement;
  private q: (typeof QUALITY)["low"];
  private quality: Quality;
  private cb: Callbacks;
  private renderer!: THREE.WebGLRenderer;
  private composer: EffectComposer | null = null;
  private bloom: UnrealBloomPass | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(60, 1, 0.15, 6000);
  private sky!: THREE.Mesh;
  private skyScene = new THREE.Scene();
  private skyProbe!: THREE.Mesh;
  private pmrem!: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private sun = new THREE.DirectionalLight(0xffffff, 3);
  private hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 0.7);
  private fog = new THREE.FogExp2(0xaaaaaa, 0.001);
  private world!: World;
  private player!: Player;
  private body!: Body;
  private audio: GameAudio | null = null;
  private puffs = new PointPool(110, false, 0.05);
  private motes!: PointPool;
  private blimps: { g: THREE.Group; r: number; a: number; s: number; y: number; cx: number; cz: number }[] = [];
  private raf = 0;
  private running = false;
  private disposed = false;

  // cámara
  private yaw = 0;
  private pitch = 0.1;
  private fp = false;
  private camDist = 4.2;
  private zoom = 1;
  private pivotY = 0;
  private roll = 0;
  private fov = 60;
  private shake = 0;
  private bob = 0;
  private extraPitch = 0;

  // entrada
  private keys = new Set<string>();
  private jumpPressed = false;
  private crouchPressed = false;

  // entorno
  private envCur = cloneEnv(ENVS[0]);
  private envFrom = cloneEnv(ENVS[0]);
  private envIdx = 0;
  private envT = 1;
  private envDirty = true;
  private lastEnvGen = 0;
  private sunDir = new THREE.Vector3(0, 1, 0);

  // calidad dinámica
  private resScale = 1;
  private frameTimes: number[] = [];
  private lastResChange = 0;
  private envStage = 0;
  attract = true;

  private time = 0;
  private lastSafe = new THREE.Vector3();
  private safeT = 0;
  private lastR = -10;
  private tmpV = new THREE.Vector3();
  private qbuf: number[] = [];
  private sprintT = 0;
  private hudFpsAcc = 0;
  private hudFrames = 0;

  constructor(container: HTMLElement, quality: Quality, cb: Callbacks) {
    this.container = container;
    this.quality = quality;
    this.q = QUALITY[quality];
    this.cb = cb;
  }

  async init() {
    const q = this.q;
    const renderer = (this.renderer = new THREE.WebGLRenderer({ antialias: this.quality !== "low", powerPreference: "high-performance" }));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.shadowMap.enabled = q.shadow > 0;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block";
    this.container.prepend(renderer.domElement);

    this.scene.add(this.camera);
    this.scene.fog = this.fog;
    this.scene.add(this.hemi);
    this.sun.castShadow = q.shadow > 0;
    if (q.shadow > 0) {
      this.sun.shadow.mapSize.set(q.shadow, q.shadow);
      const c = this.sun.shadow.camera;
      c.left = -q.extent; c.right = q.extent; c.top = q.extent; c.bottom = -q.extent; c.near = 1; c.far = 700;
      this.sun.shadow.bias = -0.0004; this.sun.shadow.normalBias = 0.06;
    }
    this.scene.add(this.sun, this.sun.target);

    // cielo
    const skyMat = makeSkyMaterial();
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), skyMat);
    this.sky.renderOrder = -1000; this.sky.frustumCulled = false;
    this.scene.add(this.sky);
    this.skyProbe = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), skyMat);
    this.skyScene.add(this.skyProbe);
    this.pmrem = new THREE.PMREMGenerator(renderer);

    // suelo
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000), makeConcrete(this.quality === "low", true));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);

    // mundo
    await new Promise((r) => setTimeout(r, 40));
    this.world = new World(this.quality === "low", q.shadow > 0);
    this.world.build();
    this.scene.add(this.world.group);

    this.player = new Player(this.world);
    this.player.respawn(this.world.spawn, this.world.spawnYaw);
    this.yaw = this.world.spawnYaw;
    this.lastSafe.copy(this.world.spawn);
    this.body = new Body();
    this.scene.add(this.body.root, this.body.scarf);
    this.hud.total = this.world.beacons.length;

    this.player.onEvent = (e, v) => this.onPlayerEvent(e, v ?? 0);

    // partículas
    this.scene.add(this.puffs.points);
    this.motes = new PointPool(Math.max(1, q.motes), true, 0.0);
    if (q.motes > 0) {
      this.scene.add(this.motes.points);
      for (let i = 0; i < q.motes; i++) {
        this.motes.spawn((Math.random() - 0.5) * 80, Math.random() * 30, (Math.random() - 0.5) * 80, 0, 0, 0, 1e9, 0.07 + Math.random() * 0.08, 0.5);
        this.motes.age[i] = 0;
      }
    }
    this.makeBlimps();

    this.applyEnv(true);
    this.regenEnvMap();
    this.resize();
    window.addEventListener("resize", this.onResize);
    document.addEventListener("pointerlockchange", this.onLockChange);
    document.addEventListener("mousemove", this.onMouse);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("wheel", this.onWheel, { passive: true });
    window.addEventListener("blur", this.onBlur);
  }

  private makeBlimps() {
    const body = new THREE.MeshStandardMaterial({ color: 0x2b2e35, roughness: 0.6, metalness: 0.2 });
    const light = new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 0.3, 0.15) });
    const win = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 1.5, 0.6) });
    const geo = new THREE.SphereGeometry(1, 24, 16);
    for (let i = 0; i < 4; i++) {
      const g = new THREE.Group();
      const hull = new THREE.Mesh(geo, body); hull.scale.set(46, 13, 13); g.add(hull);
      const gond = new THREE.Mesh(new THREE.BoxGeometry(16, 4, 5), body); gond.position.y = -14; g.add(gond);
      const fin = new THREE.Mesh(new THREE.BoxGeometry(10, 16, 0.8), body); fin.position.set(-40, 0, 0); g.add(fin);
      const fin2 = new THREE.Mesh(new THREE.BoxGeometry(10, 0.8, 16), body); fin2.position.set(-40, 0, 0); g.add(fin2);
      const l1 = new THREE.Mesh(new THREE.SphereGeometry(1.4, 8, 6), light); l1.position.set(46, 0, 0); g.add(l1);
      const l2 = new THREE.Mesh(new THREE.SphereGeometry(1.2, 8, 6), light); l2.position.set(-46, 0, 0); g.add(l2);
      for (let k = 0; k < 6; k++) { const w = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.2, 0.2), win); w.position.set(-6 + k * 2.2, -14, 2.55); g.add(w); }
      g.frustumCulled = true;
      this.scene.add(g);
      this.blimps.push({ g, r: 380 + i * 230, a: Math.random() * 6.28, s: (0.012 + i * 0.002) * (i % 2 ? -1 : 1), y: 190 + i * 45, cx: (Math.random() - 0.5) * 300, cz: (Math.random() - 0.5) * 300 });
    }
  }

  // ------------------------------------------------------------------ entrada
  lock() {
    this.container.requestPointerLock?.();
    if (!this.audio) {
      try { this.audio = new GameAudio(); } catch { this.audio = null; }
    } else this.audio.ctx.resume();
    this.audio?.setPaused(false);
  }
  private onLockChange = () => {
    this.locked = document.pointerLockElement === this.container;
    if (this.locked) this.attract = false;
    if (!this.locked) { this.keys.clear(); this.audio?.setPaused(true); }
    else this.audio?.setPaused(false);
    this.cb.onLock(this.locked);
  };
  private onMouse = (e: MouseEvent) => {
    if (!this.locked) return;
    this.yaw -= e.movementX * 0.0022;
    this.pitch = clamp(this.pitch - e.movementY * 0.0022, -1.45, 1.45);
  };
  private onKeyDown = (e: KeyboardEvent) => {
    if (!this.locked) return;
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab"].includes(e.code)) e.preventDefault();
    if (e.repeat) return;
    this.keys.add(e.code);
    if (e.code === "Space") this.jumpPressed = true;
    if (e.code === "KeyC" || e.code === "ControlLeft") this.crouchPressed = true;
    if (e.code === "KeyV") { this.fp = !this.fp; this.audio?.click(); }
    if (e.code === "KeyT") { this.nextEnv(); this.audio?.click(); }
    if (e.code === "KeyM") { this.audio?.setMuted(!this.audio.muted); this.hud.muted = !!this.audio?.muted; }
    if (e.code === "KeyR") this.doRespawn();
  };
  private onKeyUp = (e: KeyboardEvent) => { this.keys.delete(e.code); };
  private onWheel = (e: WheelEvent) => { if (this.locked) this.zoom = clamp(this.zoom + e.deltaY * 0.001, 0.5, 1.8); };
  private onBlur = () => { this.keys.clear(); };
  private onResize = () => this.resize();

  private doRespawn() {
    const now = this.time;
    if (now - this.lastR < 1.2) this.player.respawn(this.world.spawn, this.world.spawnYaw);
    else this.player.respawn(this.lastSafe, this.yaw);
    this.lastR = now;
    this.cb.onToast("Regresaste a un punto seguro", "Pulsa R dos veces para volver al inicio");
  }

  // ------------------------------------------------------------------ entorno
  private nextEnv() {
    this.envFrom = cloneEnv(this.envCur);
    this.envIdx = (this.envIdx + 1) % ENVS.length;
    this.envT = 0;
    this.cb.onToast(ENVS[this.envIdx].name, "Cambia la luz de la ciudad");
  }

  private applyEnv(force = false) {
    const e = this.envCur;
    if (this.envT < 1 || force) {
      if (this.envT < 1) {
        this.envT = Math.min(1, this.envT + 1 / 240);
        const t = this.envT * this.envT * (3 - 2 * this.envT);
        lerpEnv(this.envCur, this.envFrom, ENVS[this.envIdx], t);
        if (this.envT >= 0.5 && this.envStage === 0) { this.envStage = 1; this.envDirty = true; }
        if (this.envT >= 1) { this.envStage = 0; this.envDirty = true; }
      } else lerpEnv(this.envCur, ENVS[this.envIdx], ENVS[this.envIdx], 1);
    }
    const ce = Math.cos(e.elev);
    this.sunDir.set(ce * Math.sin(e.az), Math.sin(e.elev), ce * Math.cos(e.az)).normalize();
    SKY_UNIFORMS.uSunDir.value.copy(this.sunDir);
    SKY_UNIFORMS.uZenith.value.copy(e.zenith);
    SKY_UNIFORMS.uHorizon.value.copy(e.horizon);
    SKY_UNIFORMS.uSunColor.value.copy(e.sunColor);
    SKY_UNIFORMS.uSunSize.value = e.sunSize;
    shared.uNight.value = e.night;
    shared.uSkyTint.value.copy(e.horizon).lerp(e.zenith, 0.65);
    this.sun.color.copy(e.sunColor);
    this.sun.intensity = e.sunI * (e.elev < 0.02 ? Math.max(0, (e.elev + 0.05) / 0.07) : 1);
    this.hemi.color.copy(e.hemiSky); this.hemi.groundColor.copy(e.hemiGround); this.hemi.intensity = e.hemiI * 0.95;
    this.fog.color.copy(e.fog).lerp(e.horizon, 0.25);
    this.fog.density = (1.35 / this.q.view) * e.fogMul;
    this.renderer.toneMappingExposure = e.exposure;
    this.scene.environmentIntensity = e.envI;
    const pc = this.puffs.mat.uniforms.uColor.value as THREE.Color;
    pc.copy(e.horizon).multiplyScalar(0.55).lerp(new THREE.Color(0.25, 0.22, 0.2), 0.4);
    if (this.q.motes > 0) (this.motes.mat.uniforms.uColor.value as THREE.Color).copy(e.sunColor).multiplyScalar(0.9);
    if (this.envDirty && this.time - this.lastEnvGen > 0.4) this.regenEnvMap();
  }

  private regenEnvMap() {
    this.envDirty = false;
    this.lastEnvGen = this.time;
    const rt = this.pmrem.fromScene(this.skyScene, 0, 1, 400);
    this.envRT?.dispose();
    this.envRT = rt;
    this.scene.environment = rt.texture;
  }

  // ------------------------------------------------------------------ tamaño / calidad
  private pixelRatio() {
    return Math.min(window.devicePixelRatio || 1, this.q.cap) * this.resScale;
  }
  private resize() {
    const w = this.container.clientWidth || window.innerWidth, h = this.container.clientHeight || window.innerHeight;
    const pr = this.pixelRatio();
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.q.bloom) {
      if (!this.composer) {
        const rt = new THREE.WebGLRenderTarget(w * pr, h * pr, { type: THREE.HalfFloatType, samples: 4 });
        this.composer = new EffectComposer(this.renderer, rt);
        this.composer.addPass(new RenderPass(this.scene, this.camera));
        this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.5, 0.75, 1.5);
        this.composer.addPass(this.bloom);
        this.composer.addPass(new OutputPass());
      }
      this.composer.setPixelRatio(pr);
      this.composer.setSize(w, h);
    }
    const scale = (h * pr) * 0.5 / Math.tan((this.camera.fov * Math.PI) / 360);
    this.puffs.mat.uniforms.uScale.value = scale;
    this.motes.mat.uniforms.uScale.value = scale;
  }

  private adaptRes(dt: number) {
    this.frameTimes.push(dt);
    if (this.frameTimes.length < 50) return;
    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
    this.frameTimes.length = 0;
    const fps = 1 / avg;
    if (this.time - this.lastResChange < 2.5) return;
    if (fps < 42 && this.resScale > 0.5) { this.resScale = Math.max(0.5, this.resScale - 0.1); this.lastResChange = this.time; this.resize(); }
    else if (fps > 58 && this.resScale < 1) { this.resScale = Math.min(1, this.resScale + 0.05); this.lastResChange = this.time; this.resize(); }
  }

  // ------------------------------------------------------------------ eventos del jugador
  private onPlayerEvent(e: string, v: number) {
    const a = this.audio;
    const p = this.player;
    switch (e) {
      case "jump": a?.jump(); this.dust(0.5, 3); break;
      case "land": a?.land(v); this.dust(clamp(v / 12, 0.3, 1.6), Math.min(14, 3 + Math.floor(v / 2))); this.shake = Math.max(this.shake, clamp(v / 40, 0, 0.5)); break;
      case "stagger": a?.land(v); this.shake = Math.max(this.shake, 0.6); break;
      case "step":
        a?.footstep(v);
        if (p.sprinting) { this.sprintT += 1; if (this.sprintT % 6 === 0) a?.breath(clamp(this.sprintT / 40, 0.4, 1.2)); } else this.sprintT = Math.max(0, this.sprintT - 0.5);
        break;
      case "mantle": a?.mantle(); this.dust(0.6, 6); break;
      case "roll": a?.roll(); this.dust(1, 10); break;
      case "walljump": a?.wallJump(); this.dust(0.6, 4); break;
      case "slide": a?.slideStart(); break;
    }
  }
  private dust(s: number, n: number) {
    const p = this.player.pos;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, sp = (0.5 + Math.random() * 1.8) * s;
      this.puffs.spawn(p.x + Math.cos(a) * 0.3, p.y + 0.1, p.z + Math.sin(a) * 0.3, Math.cos(a) * sp, 0.4 + Math.random() * 1.0 * s, Math.sin(a) * sp, 0.8 + Math.random() * 0.9, 0.25 + Math.random() * 0.35, 0.28);
    }
  }

  // ------------------------------------------------------------------ bucle
  start() {
    if (this.running) return;
    this.running = true;
    let last = performance.now();
    const loop = (now: number) => {
      if (this.disposed) return;
      this.raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      this.frame(dt);
    };
    this.raf = requestAnimationFrame(loop);
  }

  private frame(dt: number) {
    this.time += dt;
    shared.uTime.value = this.time;
    const p = this.player;

    // entrada
    const k = this.keys;
    const f = (k.has("KeyW") || k.has("ArrowUp") ? 1 : 0) - (k.has("KeyS") || k.has("ArrowDown") ? 1 : 0);
    const r = (k.has("KeyD") || k.has("ArrowRight") ? 1 : 0) - (k.has("KeyA") || k.has("ArrowLeft") ? 1 : 0);
    const inp: Inp = {
      f, r,
      sprint: k.has("ShiftLeft") || k.has("ShiftRight"),
      jump: k.has("Space"), jumpPressed: this.jumpPressed,
      crouch: k.has("KeyC") || k.has("ControlLeft"), crouchPressed: this.crouchPressed,
      yaw: this.yaw, pitch: this.pitch,
    };
    this.jumpPressed = false; this.crouchPressed = false;

    if (this.attract) this.yaw += dt * 0.06;
    if (this.locked) {
      p.update(dt, inp);
      // punto seguro
      if (p.onGround && p.mode === "move" && p.speed < 7) {
        this.safeT += dt;
        if (this.safeT > 1.0) { this.safeT = 0; this.lastSafe.copy(p.pos); }
      } else this.safeT = 0;
      this.checkBeacons();
    }

    this.body.update(dt, p, this.yaw, this.pitch, this.fp, this.time);
    this.updateCamera(dt, inp);
    this.puffs.update(dt);
    this.updateMotes(dt);
    for (const b of this.blimps) {
      b.a += b.s * dt;
      b.g.position.set(b.cx + Math.cos(b.a) * b.r, b.y + Math.sin(this.time * 0.2 + b.r) * 3, b.cz + Math.sin(b.a) * b.r);
      b.g.rotation.y = -b.a + (b.s > 0 ? 0 : Math.PI);
    }

    this.applyEnv();
    this.updateLights();
    this.sky.position.copy(this.camera.position);
    this.world.update(this.camera.position, this.q.view);

    this.updateAudio(dt);
    this.updateHud(dt);
    this.adaptRes(dt);

    if (this.composer) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  private updateMotes(dt: number) {
    if (this.q.motes <= 0) return;
    const m = this.motes, c = this.camera.position;
    for (let i = 0; i < this.q.motes; i++) {
      const o = i * 3;
      m.pos[o] += Math.sin(this.time * 0.3 + i) * 0.25 * dt;
      m.pos[o + 1] += Math.sin(this.time * 0.2 + i * 1.7) * 0.12 * dt;
      m.pos[o + 2] += Math.cos(this.time * 0.27 + i * 0.6) * 0.25 * dt;
      for (const a of [0, 1, 2]) {
        const lim = a === 1 ? 20 : 45;
        const cc = a === 0 ? c.x : a === 1 ? c.y : c.z;
        const d = m.pos[o + a] - cc;
        if (d > lim) m.pos[o + a] -= lim * 2; else if (d < -lim) m.pos[o + a] += lim * 2;
      }
      m.alpha[i] = 0.32 * (0.6 + 0.4 * Math.sin(this.time * 1.3 + i));
      m.size[i] = m.base[i] > 0 ? m.size[i] : 0.08;
    }
    (m.points.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    (m.points.geometry.getAttribute("aAlpha") as THREE.BufferAttribute).needsUpdate = true;
    (m.points.geometry.getAttribute("aSize") as THREE.BufferAttribute).needsUpdate = true;
  }

  private updateLights() {
    const tgt = this.player.pos;
    if (this.q.shadow > 0) {
      const texel = (2 * this.q.extent) / this.q.shadow;
      const L = this.sunDir;
      const right = new THREE.Vector3(0, 1, 0).cross(L).normalize();
      const up2 = new THREE.Vector3().crossVectors(L, right).normalize();
      const tx = Math.round(tgt.dot(right) / texel) * texel;
      const ty = Math.round(tgt.dot(up2) / texel) * texel;
      const tz = tgt.dot(L);
      const t = right.multiplyScalar(tx).add(up2.multiplyScalar(ty)).add(this.tmpV.copy(L).multiplyScalar(tz));
      this.sun.target.position.copy(t);
      this.sun.position.copy(t).addScaledVector(L, 320);
    } else {
      this.sun.target.position.copy(tgt);
      this.sun.position.copy(tgt).addScaledVector(this.sunDir, 320);
    }
    this.sun.target.updateMatrixWorld();
  }

  // ------------------------------------------------------------------ cámara
  private updateCamera(dt: number, inp: Inp) {
    const p = this.player, cam = this.camera;
    const low = p.mode === "slide" || p.mode === "roll" || p.crouching;
    const eye = low ? 0.95 : 1.58;
    const target = p.pos.y + eye;
    if (this.pivotY === 0) this.pivotY = target;
    const ky = 1 - Math.exp(-(p.onGround ? 16 : 30) * dt);
    this.pivotY += (target - this.pivotY) * ky;

    // sacudida
    this.shake = Math.max(0, this.shake - dt * 1.8);
    const sh = this.shake * this.shake;
    const sx = (Math.random() - 0.5) * sh * 0.1, sy = (Math.random() - 0.5) * sh * 0.1;

    // inclinación lateral
    const rollT = p.mode === "wallrun" && !p.wallClimb ? -p.wallSide * 0.16 : -inp.r * clamp(p.speed / 9, 0, 1) * 0.03;
    this.roll += (rollT - this.roll) * (1 - Math.exp(-8 * dt));

    // FOV por velocidad
    const fovT = (this.fp ? 68 : 58) + 14 * clamp((p.speed - 5.5) / 5, 0, 1) + (p.vel.y < -14 ? 6 : 0);
    this.fov += (fovT - this.fov) * (1 - Math.exp(-4 * dt));
    if (Math.abs(cam.fov - this.fov) > 0.05) { cam.fov = this.fov; cam.updateProjectionMatrix(); }

    this.extraPitch = p.mode === "roll" ? -1.1 * Math.sin(p.rollP * Math.PI) : 0;
    const cp = clamp(this.pitch + this.extraPitch, -1.5, 1.5);
    cam.rotation.set(cp + sy, this.yaw + sx, this.roll, "YXZ");
    const cosP = Math.cos(this.pitch);
    const fx = -Math.sin(this.yaw) * cosP, fy = Math.sin(this.pitch), fz = -Math.cos(this.yaw) * cosP;

    if (this.fp) {
      this.body.headWorld(this.tmpV);
      this.bob += dt * p.speed * 1.25;
      const bobY = p.onGround && p.mode === "move" ? Math.sin(this.bob * 2) * 0.012 * clamp(p.speed / 6, 0, 1.4) : 0;
      cam.position.set(this.tmpV.x - Math.sin(this.yaw) * 0.09, this.tmpV.y + 0.03 + bobY, this.tmpV.z - Math.cos(this.yaw) * 0.09);
    } else {
      const px = p.pos.x, pz = p.pos.z, py = this.pivotY;
      const desired = (3.9 + clamp(p.speed, 0, 10) * 0.1) * this.zoom;
      // evitar atravesar muros
      let dist = desired;
      const w = this.world;
      for (let t = 0.5; t <= desired; t += 0.3) {
        const cx = px - fx * t, cy = py - fy * t, cz = pz - fz * t;
        if (cy < 0.25 || w.query(cx - 0.18, cy - 0.18, cz - 0.18, cx + 0.18, cy + 0.18, cz + 0.18, this.qbuf) > 0) { dist = Math.max(0.6, t - 0.35); break; }
      }
      this.camDist += (dist - this.camDist) * (dist < this.camDist ? 1 : 1 - Math.exp(-3 * dt));
      const rx = Math.cos(this.yaw) * 0.5 * Math.min(1, this.camDist / 2), rz = -Math.sin(this.yaw) * 0.5 * Math.min(1, this.camDist / 2);
      cam.position.set(px - fx * this.camDist + rx, Math.max(0.3, py - fy * this.camDist + 0.18), pz - fz * this.camDist + rz);
    }
  }

  // ------------------------------------------------------------------ miradores
  private checkBeacons() {
    const p = this.player.pos;
    let found = 0;
    for (const b of this.world.beacons) {
      if (b.found) { found++; continue; }
      if (Math.hypot(b.pos.x - p.x, b.pos.z - p.z) < 7 && p.y > b.pos.y - 3 && p.y < b.pos.y + 8) {
        b.found = true; found++;
        (b.mat.uniforms.uColor.value as THREE.Color).set(0.25, 0.9, 1.0);
        this.audio?.discover();
        const total = this.world.beacons.length;
        this.cb.onToast(`MIRADOR ${found}/${total}`, found === total ? "Has visto la ciudad entera. Ahora solo disfruta." : b.name);
      }
    }
    this.hud.found = found;
  }

  private updateAudio(dt: number) {
    if (!this.audio) return;
    const p = this.player;
    let target: [number, number, number] | null = null;
    let best = 1e9;
    for (const b of this.world.beacons) {
      if (b.found) continue;
      const d = b.pos.distanceTo(p.pos);
      if (d < best) { best = d; target = [b.pos.x, b.pos.y + 4, b.pos.z]; }
    }
    const cosP = Math.cos(this.pitch);
    this.audio.update(dt, {
      speed: p.speed, height: p.pos.y, pitch: this.pitch, onGround: p.onGround,
      sliding: p.mode === "slide", wall: p.mode === "wallrun", sprint: p.sprinting,
      pos: [this.camera.position.x, this.camera.position.y, this.camera.position.z],
      fwd: [-Math.sin(this.yaw) * cosP, Math.sin(this.pitch), -Math.cos(this.yaw) * cosP],
      target,
    });
  }

  private updateHud(dt: number) {
    const h = this.hud, p = this.player;
    h.speed = p.speed; h.height = p.pos.y;
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    h.heading = ((Math.atan2(fx, -fz) * 180) / Math.PI + 360) % 360;
    h.mode = p.mode === "move" ? (p.onGround ? (p.crouching ? "agachado" : p.sprinting ? "sprint" : p.speed > 0.5 ? "carrera" : "quieto") : "aire") : p.mode === "wallrun" ? (p.wallClimb ? "trepa de pared" : "carrera en pared") : p.mode === "slide" ? "deslizamiento" : p.mode === "roll" ? "voltereta" : "trepa";
    h.envName = ENVS[this.envIdx].name;
    h.fp = this.fp; h.res = this.resScale;
    this.hudFpsAcc += dt; this.hudFrames++;
    if (this.hudFpsAcc > 0.5) { h.fps = this.hudFrames / this.hudFpsAcc; this.hudFpsAcc = 0; this.hudFrames = 0; }
    let best: (typeof this.world.beacons)[number] | null = null, bd = 1e9;
    for (const b of this.world.beacons) {
      if (b.found) continue;
      const d = Math.hypot(b.pos.x - p.pos.x, b.pos.z - p.pos.z);
      if (d < bd) { bd = d; best = b; }
    }
    if (best) {
      const ta = Math.atan2(best.pos.x - p.pos.x, best.pos.z - p.pos.z);
      const fa = Math.atan2(fx, fz);
      h.targetArrow = -wrapPi(ta - fa);
      h.targetDist = bd; h.targetName = best.name;
    } else { h.targetDist = -1; h.targetName = ""; }
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    window.removeEventListener("resize", this.onResize);
    document.removeEventListener("pointerlockchange", this.onLockChange);
    document.removeEventListener("mousemove", this.onMouse);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("wheel", this.onWheel);
    window.removeEventListener("blur", this.onBlur);
    if (document.pointerLockElement === this.container) document.exitPointerLock();
    this.audio?.ctx.close().catch(() => {});
    this.renderer?.dispose();
    this.renderer?.domElement.remove();
  }
}
