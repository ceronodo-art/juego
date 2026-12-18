import * as THREE from "three";
import { World } from "./world";
import { Player, type Inp } from "./player";
import { Body } from "./body";
import { GameAudio } from "./audio";
import { SKY_UNIFORMS, makeConcrete, makeSkyMaterial, shared, MAP_HALF, PITCH, BLOCKS } from "./materials";
import { ATMOS, withAtmos } from "./atmosphere";
import { PostFX } from "./post";
import { PerfMonitor, type PerfStats } from "./perf";
import { TIERS, LADDER, Governor, guessTier, type QualityId, type Tier } from "./quality";
import { TRAFFIC_UNIFORMS } from "./cityfx";
import { clamp } from "./rng";

export type Quality = QualityId;

export interface HudData {
  speed: number; height: number; heading: number; found: number; total: number;
  targetDist: number; targetArrow: number; targetName: string; mode: string;
  envName: string; fps: number; fp: boolean; muted: boolean; res: number; volume: number; step: number; tier: string;
}
export interface Callbacks {
  onToast: (title: string, sub?: string) => void;
  onLock: (locked: boolean) => void;
}
export interface BenchReport {
  frames: number; seconds: number; fpsAvg: number; ft50: number; ft95: number; ft99: number;
  cpu50: number; cpu95: number; cpuMean: number; gpuMs: number; gpuSupported: boolean;
  calls: number; callsMax: number; tris: number; uploadKB: number; heapMB: number; heapGrowMB: number;
  geoms: number; textures: number; programs: number; res: number; step: number; tier: string; shadowUpdates: number;
  chunksVisible: number; chunksOccluded: number; renderer: string; route: [number, number, number];
}

interface Env {
  name: string; elev: number; az: number; sunI: number; hemiI: number; fogMul: number; night: number; sunSize: number; exposure: number; envI: number;
  wet: number; fogH: number; scat: number; bloom: number; sat: number;
  zenith: THREE.Color; horizon: THREE.Color; sunColor: THREE.Color; hemiSky: THREE.Color; hemiGround: THREE.Color; fog: THREE.Color;
}
const C = (h: string) => new THREE.Color(h);
const ENVS: Env[] = [
  { name: "Atardecer", elev: 0.13, az: 0.4, sunI: 3.4, hemiI: 0.7, fogMul: 1.0, night: 0, sunSize: 0.05, exposure: 1.0, envI: 0.9, wet: 0.3, fogH: 0.0011, scat: 0.9, bloom: 0.55, sat: 1.08,
    zenith: C("#1a2a55"), horizon: C("#ff9a60"), sunColor: C("#ffb068"), hemiSky: C("#6a82b4"), hemiGround: C("#5b3a2e"), fog: C("#d78e6e") },
  { name: "Mediodía brumoso", elev: 0.85, az: 0.4, sunI: 3.8, hemiI: 0.9, fogMul: 1.15, night: 0, sunSize: 0.035, exposure: 0.95, envI: 1.0, wet: 0.12, fogH: 0.0007, scat: 0.3, bloom: 0.32, sat: 1.0,
    zenith: C("#3d6aa6"), horizon: C("#c8d4d8"), sunColor: C("#fff0da"), hemiSky: C("#9bb8d8"), hemiGround: C("#6b6a64"), fog: C("#b7c4ca") },
  { name: "Noche", elev: 0.6, az: 2.4, sunI: 0.6, hemiI: 0.5, fogMul: 1.0, night: 1, sunSize: 0.03, exposure: 1.3, envI: 0.4, wet: 0.65, fogH: 0.0009, scat: 0.15, bloom: 0.9, sat: 1.06,
    zenith: C("#050914"), horizon: C("#1c2850"), sunColor: C("#8fb0ff"), hemiSky: C("#1d2c5a"), hemiGround: C("#0d0f18"), fog: C("#111b38") },
  { name: "Amanecer con niebla", elev: 0.09, az: 0.9, sunI: 2.6, hemiI: 0.8, fogMul: 1.7, night: 0, sunSize: 0.045, exposure: 1.0, envI: 0.9, wet: 0.75, fogH: 0.0028, scat: 1.0, bloom: 0.5, sat: 0.98,
    zenith: C("#394a74"), horizon: C("#ffc3a2"), sunColor: C("#ffd4aa"), hemiSky: C("#8e9cc0"), hemiGround: C("#5a4a48"), fog: C("#d9bab3") },
];
const NUM_KEYS = ["elev", "az", "sunI", "hemiI", "fogMul", "night", "sunSize", "exposure", "envI", "wet", "fogH", "scat", "bloom", "sat"] as const;
const COL_KEYS = ["zenith", "horizon", "sunColor", "hemiSky", "hemiGround", "fog"] as const;
function cloneEnv(e: Env): Env {
  return { ...e, zenith: e.zenith.clone(), horizon: e.horizon.clone(), sunColor: e.sunColor.clone(), hemiSky: e.hemiSky.clone(), hemiGround: e.hemiGround.clone(), fog: e.fog.clone() };
}
function lerpEnv(out: Env, a: Env, b: Env, t: number) {
  for (const k of NUM_KEYS) out[k] = a[k] + (b[k] - a[k]) * t;
  for (const k of COL_KEYS) out[k].copy(a[k]).lerp(b[k], t);
}

const wrapPi = (a: number) => (Number.isFinite(a) ? a - Math.round(a / (Math.PI * 2)) * Math.PI * 2 : 0);
const hwOf = (i: number) => (i % 4 === 0 ? 17 : 9);
const lineC = (i: number) => (i - BLOCKS / 2) * PITCH;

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

/** Pool circular de partículas CPU (polvo/impactos). Solo simula y sube datos cuando hay partículas vivas. */
class PointPool {
  points: THREE.Points;
  pos: Float32Array; alpha: Float32Array; size: Float32Array;
  vel: Float32Array; age: Float32Array; life: Float32Array; base: Float32Array;
  n: number; head = 0; live = 0;
  mat: THREE.ShaderMaterial;
  private aPos: THREE.BufferAttribute; private aAl: THREE.BufferAttribute; private aSz: THREE.BufferAttribute;
  constructor(n: number, soft: number) {
    this.n = n;
    this.pos = new Float32Array(n * 3); this.alpha = new Float32Array(n); this.size = new Float32Array(n);
    this.vel = new Float32Array(n * 3); this.age = new Float32Array(n).fill(99); this.life = new Float32Array(n).fill(1); this.base = new Float32Array(n);
    const g = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aAl = new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage);
    this.aSz = new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("position", this.aPos); g.setAttribute("aAlpha", this.aAl); g.setAttribute("aSize", this.aSz);
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 600 }, uColor: { value: new THREE.Color(0.6, 0.55, 0.5) }, uSoft: { value: soft } },
      vertexShader: POINT_VS, fragmentShader: POINT_FS, transparent: true, depthWrite: false,
    });
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false;
    this.points.visible = false;
  }
  spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, alpha: number) {
    const i = this.head; this.head = (this.head + 1) % this.n;
    if (this.age[i] >= this.life[i]) this.live++;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    this.age[i] = 0; this.life[i] = life; this.size[i] = size; this.base[i] = alpha;
    this.points.visible = true;
  }
  /** Devuelve los bytes subidos a la GPU este frame (0 si no hay partículas vivas). */
  update(dt: number): number {
    if (this.live <= 0) { this.points.visible = false; return 0; }
    const damp = Math.exp(-2.2 * dt);
    let live = 0;
    for (let i = 0; i < this.n; i++) {
      if (this.age[i] >= this.life[i]) { this.alpha[i] = 0; continue; }
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) { this.alpha[i] = 0; continue; }
      live++;
      const t = this.age[i] / this.life[i];
      const o = i * 3;
      this.vel[o] *= damp; this.vel[o + 1] *= damp; this.vel[o + 2] *= damp;
      this.pos[o] += this.vel[o] * dt; this.pos[o + 1] += this.vel[o + 1] * dt; this.pos[o + 2] += this.vel[o + 2] * dt;
      this.alpha[i] = this.base[i] * (1 - t) * Math.min(1, t * 8);
      this.size[i] *= 1 + dt * 1.2;
    }
    this.live = live;
    this.aPos.needsUpdate = true; this.aAl.needsUpdate = true; this.aSz.needsUpdate = true;
    return this.n * 5 * 4;
  }
}

/** Polvo flotante 100 % en GPU: posiciones base estáticas, movimiento y envoltura alrededor de la cámara en el vertex shader. */
class MoteField {
  points: THREE.Points;
  mat: THREE.ShaderMaterial;
  constructor(max: number) {
    const base = new Float32Array(max * 3), s = new Float32Array(max * 3);
    for (let i = 0; i < max; i++) {
      base[i * 3] = Math.random(); base[i * 3 + 1] = Math.random(); base[i * 3 + 2] = Math.random();
      s[i * 3] = 0.07 + Math.random() * 0.08; s[i * 3 + 1] = Math.random() * 100; s[i * 3 + 2] = 0;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(base, 3));
    g.setAttribute("aS", new THREE.BufferAttribute(s, 3));
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 600 }, uColor: { value: new THREE.Color(1, 0.9, 0.7) }, uTime: shared.uTime, uCam: { value: new THREE.Vector3() }, uBox: { value: new THREE.Vector3(45, 20, 45) } },
      vertexShader: /* glsl */ `
        attribute vec3 aS; uniform float uScale, uTime; uniform vec3 uCam, uBox; varying float vA;
        void main(){
          vec3 q = position * uBox * 2.0 + vec3(sin(uTime*0.3 + aS.y)*0.8, sin(uTime*0.2 + aS.y*1.7)*0.4, cos(uTime*0.27 + aS.y*0.6)*0.8);
          vec3 w = uCam + mod(q - uCam + uBox, uBox*2.0) - uBox;
          vA = 0.32 * (0.6 + 0.4*sin(uTime*1.3 + aS.y*10.0));
          vec4 mv = viewMatrix * vec4(w, 1.0);
          gl_PointSize = clamp(aS.x * uScale / max(-mv.z, 0.1), 0.0, 60.0);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: POINT_FS.replace("uniform float uSoft;", "const float uSoft = 0.0;"),
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false;
    this.max = max;
  }
  max: number;
  setCount(n: number) { this.points.geometry.setDrawRange(0, n); this.points.visible = n > 0; }
}

export class Engine {
  hud: HudData = { speed: 0, height: 0, heading: 0, found: 0, total: 0, targetDist: 0, targetArrow: 0, targetName: "", mode: "", envName: "", fps: 60, fp: false, muted: false, res: 1, volume: 0.9, step: 0, tier: "" };
  locked = false;
  readonly perf = new PerfMonitor();
  gov!: Governor;
  ttpMs = 0; // tiempo hasta el primer frame jugable (desde el inicio de la navegación)

  private container: HTMLElement;
  private quality: QualityId;
  private tier!: Tier;
  private cur = { scale: 1, rays: true, fx: true, bloom: 4, motes: 0, detail: 260, mid: 280, shadowLive: true, view: 1250 };
  private cb: Callbacks;
  private renderer!: THREE.WebGLRenderer;
  private post!: PostFX;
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
  private puffs = new PointPool(110, 0.05);
  private motes!: MoteField;
  private blimps: { g: THREE.Group; r: number; a: number; s: number; y: number; cx: number; cz: number }[] = [];
  private raf = 0;
  private running = false;
  private disposed = false;
  private frustum = new THREE.Frustum();
  private pvm = new THREE.Matrix4();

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
  private dip = 0;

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
  private dustTint = new THREE.Color();
  private tmpC = new THREE.Color(0.25, 0.22, 0.2);

  // sombras cacheadas
  private shadowsOn = false;
  private shC = new THREE.Vector3();
  private shSun = new THREE.Vector3(0, -1, 0);
  private shValid = false;
  private shadowFrame = false;
  private tmpR = new THREE.Vector3();
  private tmpU = new THREE.Vector3();

  // calidad dinámica
  resScale = 1;
  private lastDelta = 16.7;
  private lastCpu = 0;
  attract = true;

  private time = 0;
  private lastSafe = new THREE.Vector3();
  private safeT = 0;
  private lastR = -10;
  private tmpV = new THREE.Vector3();
  private tmpV2 = new THREE.Vector3();
  private qbuf: number[] = [];
  private sprintT = 0;
  private hudFpsAcc = 0;
  private hudFrames = 0;
  private dustAcc = 0;
  private audioAcc = 0;
  private openness = 0.6;
  private canyon = 0.2;
  private volume = 0.9;
  private ptScale = 600;
  private bench: null | { t: number; dur: number; n: number; ft: Float32Array; cpu: Float32Array; calls: Float32Array; tris: Float32Array; up: number; gpu: number; gpuN: number; heap0: number; resolve: (r: BenchReport) => void; cycleEnv: boolean; envDone: number; fdt: number } = null;

  constructor(container: HTMLElement, quality: QualityId, cb: Callbacks) {
    this.container = container;
    this.quality = quality;
    this.cb = cb;
  }

  async init(report?: (f: number, label: string) => void) {
    const tierId = this.quality === "auto" ? guessTier() : this.quality;
    this.tier = TIERS[tierId];
    this.gov = new Governor(this.quality === "auto" ? LADDER.length - 1 : 3, 0);
    const q = this.tier;
    report?.(0.01, "Iniciando WebGL2");
    const renderer = (this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance", stencil: false }));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.shadowMap.enabled = q.shadow > 0;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.shadowMap.autoUpdate = false; // sombras de la ciudad CACHEADAS: solo se redibujan cuando cambia el sol o el jugador sale del área
    renderer.info.autoReset = false;
    renderer.domElement.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block";
    this.container.prepend(renderer.domElement);
    this.perf.attach(renderer);
    this.post = new PostFX(renderer);
    this.shadowsOn = q.shadow > 0;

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
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000), makeConcrete(tierId === "low", true));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);

    // mundo (generación progresiva: cede el hilo cada ~9 ms y reporta progreso real)
    this.world = new World(tierId === "low", q.shadow > 0);
    await this.world.build((f, l) => report?.(0.04 + f * 0.8, l));
    this.scene.add(this.world.group);

    this.player = new Player(this.world);
    this.player.respawn(this.world.spawn, this.world.spawnYaw);
    this.yaw = this.world.spawnYaw;
    this.lastSafe.copy(this.world.spawn);
    this.body = new Body();
    this.body.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.castShadow = false; withAtmos(m.material as THREE.Material); } // el jugador usa sombra analítica (cápsula), no el shadow map cacheado
    });
    this.body.scarf.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.castShadow = false; withAtmos(m.material as THREE.Material); } });
    this.scene.add(this.body.root, this.body.scarf);
    this.hud.total = this.world.beacons.length;
    this.player.onEvent = (e, v) => this.onPlayerEvent(e, v ?? 0);

    // partículas
    this.scene.add(this.puffs.points);
    this.motes = new MoteField(TIERS.ultra.motes);
    this.scene.add(this.motes.points);
    this.makeBlimps();

    this.applyStep(true);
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

    // compilación de shaders asíncrona (KHR_parallel_shader_compile) ANTES del primer frame jugable
    report?.(0.86, "Compilando shaders");
    this.updateCamera(0.016, { f: 0, r: 0, sprint: false, jump: false, jumpPressed: false, crouch: false, crouchPressed: false, yaw: this.yaw, pitch: this.pitch } as Inp);
    this.camera.updateMatrixWorld();
    try { await this.renderer.compileAsync(this.scene, this.camera); } catch { /* fallback síncrono en el primer frame */ }
    this.world.finishWarm();
    report?.(0.95, "Primer frame");
    this.frameWarm();
    report?.(1, "Listo");
    this.ttpMs = performance.now();
  }

  /** Dos frames de calentamiento (sombras, exposición automática, post) para que el primer frame visible sea el definitivo. */
  private frameWarm() {
    this.frame(0.016);
    this.frame(0.016);
    this.perf.stats.frames = 0;
  }

  private makeBlimps() {
    const body = withAtmos(new THREE.MeshStandardMaterial({ color: 0x2b2e35, roughness: 0.6, metalness: 0.2 }));
    const light = new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 0.3, 0.15) });
    const win = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 1.5, 0.6) });
    const geo = new THREE.SphereGeometry(1, 24, 16);
    const gondG = new THREE.BoxGeometry(16, 4, 5), finA = new THREE.BoxGeometry(10, 16, 0.8), finB = new THREE.BoxGeometry(10, 0.8, 16);
    const l1G = new THREE.SphereGeometry(1.4, 8, 6), l2G = new THREE.SphereGeometry(1.2, 8, 6), winG = new THREE.BoxGeometry(1.6, 1.2, 0.2);
    for (let i = 0; i < 4; i++) {
      const g = new THREE.Group();
      const hull = new THREE.Mesh(geo, body); hull.scale.set(46, 13, 13); g.add(hull);
      const gond = new THREE.Mesh(gondG, body); gond.position.y = -14; g.add(gond);
      const fin = new THREE.Mesh(finA, body); fin.position.set(-40, 0, 0); g.add(fin);
      const fin2 = new THREE.Mesh(finB, body); fin2.position.set(-40, 0, 0); g.add(fin2);
      const l1 = new THREE.Mesh(l1G, light); l1.position.set(46, 0, 0); g.add(l1);
      const l2 = new THREE.Mesh(l2G, light); l2.position.set(-46, 0, 0); g.add(l2);
      for (let k = 0; k < 6; k++) { const w = new THREE.Mesh(winG, win); w.position.set(-6 + k * 2.2, -14, 2.55); g.add(w); }
      g.traverse((o) => { o.matrixAutoUpdate = o === g; });
      g.frustumCulled = true;
      this.scene.add(g);
      this.blimps.push({ g, r: 380 + i * 230, a: Math.random() * 6.28, s: (0.012 + i * 0.002) * (i % 2 ? -1 : 1), y: 190 + i * 45, cx: (Math.random() - 0.5) * 300, cz: (Math.random() - 0.5) * 300 });
    }
  }

  // ------------------------------------------------------------------ entrada
  lock() {
    this.container.requestPointerLock?.();
    if (!this.audio) {
      try { this.audio = new GameAudio(); this.audio.setVolume(this.volume); } catch { this.audio = null; }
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
    if (e.code === "Minus" || e.code === "NumpadSubtract") this.setVolume(this.volume - 0.1);
    if (e.code === "Equal" || e.code === "NumpadAdd") this.setVolume(this.volume + 0.1);
  };
  private onKeyUp = (e: KeyboardEvent) => { this.keys.delete(e.code); };
  private onWheel = (e: WheelEvent) => { if (this.locked) this.zoom = clamp(this.zoom + e.deltaY * 0.001, 0.5, 1.8); };
  private onBlur = () => { this.keys.clear(); };
  private onResize = () => this.resize();

  setVolume(v: number) {
    this.volume = clamp(v, 0, 1);
    this.hud.volume = this.volume;
    this.audio?.setVolume(this.volume);
  }
  get stats(): PerfStats { return this.perf.stats; }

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
  /** Fuerza un ambiente concreto sin transición (capturas/benchmarks deterministas). */
  setEnv(i: number) {
    this.envIdx = ((i % ENVS.length) + ENVS.length) % ENVS.length;
    this.envT = 1; this.envCur = cloneEnv(ENVS[this.envIdx]); this.envFrom = cloneEnv(this.envCur);
    this.envDirty = true; this.lastEnvGen = -9;
    this.applyEnv(true); this.shValid = false;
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
    } else if (!this.envDirty) {
      // ambiente estable: nada que recalcular (ni uniformes ni colores) — se ahorra todo el trabajo por frame
      return;
    }
    const ce = Math.cos(e.elev);
    this.sunDir.set(ce * Math.sin(e.az), Math.sin(e.elev), ce * Math.cos(e.az)).normalize();
    SKY_UNIFORMS.uSunDir.value.copy(this.sunDir);
    SKY_UNIFORMS.uZenith.value.copy(e.zenith);
    SKY_UNIFORMS.uHorizon.value.copy(e.horizon);
    SKY_UNIFORMS.uSunColor.value.copy(e.sunColor);
    SKY_UNIFORMS.uSunSize.value = e.sunSize;
    shared.uNight.value = e.night;
    shared.uWet.value = e.wet;
    shared.uSunW.value.copy(this.sunDir);
    shared.uSkyTint.value.copy(e.horizon).lerp(e.zenith, 0.65);
    this.sun.color.copy(e.sunColor);
    this.sun.intensity = e.sunI * (e.elev < 0.02 ? Math.max(0, (e.elev + 0.05) / 0.07) : 1);
    this.hemi.color.copy(e.hemiSky); this.hemi.groundColor.copy(e.hemiGround); this.hemi.intensity = e.hemiI * 0.95;
    this.fog.color.copy(e.fog).lerp(e.horizon, 0.25);
    this.fog.density = (1.35 / this.cur.view) * e.fogMul * 0.82;
    ATMOS.uFogDen.value = this.fog.density;
    ATMOS.uFogH.value.set(0.022, e.fogH, e.scat, 0);
    ATMOS.uFogSunDir.value.copy(this.sunDir);
    ATMOS.uFogSunCol.value.copy(e.sunColor).multiplyScalar(0.22);
    ATMOS.uFogCol.value.copy(this.fog.color);
    this.renderer.toneMappingExposure = e.exposure;
    this.scene.environmentIntensity = e.envI;
    this.dustTint.copy(e.horizon).multiplyScalar(0.55).lerp(this.tmpC, 0.4);
    (this.puffs.mat.uniforms.uColor.value as THREE.Color).copy(this.dustTint);
    (this.motes.mat.uniforms.uColor.value as THREE.Color).copy(e.sunColor).multiplyScalar(0.9);
    const p = this.post.p;
    p.bloomI = e.bloom; p.sat = e.sat;
    p.shadowTint.setRGB(0, 0.012 + 0.012 * e.night, 0.03 + 0.02 * e.night);
    p.highTint.setRGB(0.03 * (1 - e.night), 0.012, -0.015 * (1 - e.night));
    p.bias = 1 + 0.1 * e.night;
    if (this.envDirty && this.time - this.lastEnvGen > 0.4) this.regenEnvMap();
  }
  private envStage = 0;

  private regenEnvMap() {
    this.envDirty = false;
    this.lastEnvGen = this.time;
    // PMREM solo al llegar a mitad y al final de una transición de ambiente (nunca en reposo)
    const rt = this.pmrem.fromScene(this.skyScene, 0, 1, 400);
    this.envRT?.dispose();
    this.envRT = rt;
    this.scene.environment = rt.texture;
  }

  // ------------------------------------------------------------------ tamaño / calidad
  /** Aplica el escalón actual de la escalera de calidad (solo toca lo que cambió). */
  private applyStep(init = false) {
    const t = this.tier, s = LADDER[this.gov.step];
    const bloom = Math.max(0, t.bloom - s.bloomCut);
    const c = this.cur;
    const prevView = c.view, prevScale = c.scale, prevBloom = c.bloom;
    c.scale = s.scale; c.rays = t.rays && s.rays; c.fx = t.fx && s.fx; c.bloom = bloom >= 2 ? bloom : 0;
    c.motes = Math.floor(t.motes * s.motes); c.detail = t.detail * s.detail; c.mid = t.mid * s.mid; c.shadowLive = s.shadow; c.view = t.view * s.view;
    this.resScale = c.scale;
    this.motes?.setCount(c.motes);
    if (!init) {
      if (c.view !== prevView) this.forceEnvApply = true;
      if (c.scale !== prevScale || c.bloom !== prevBloom) this.resize();
    }
  }
  private forceEnvApply = false;

  private resize() {
    const w = this.container.clientWidth || window.innerWidth, h = this.container.clientHeight || window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, this.tier.dpr);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.post.configure(Math.round(w * dpr), Math.round(h * dpr), this.cur.scale, this.tier.samples, this.cur.bloom);
    this.updatePtScale();
  }
  private updatePtScale() {
    this.ptScale = (this.post.ih * 0.5) / Math.tan((this.camera.fov * Math.PI) / 360);
    this.puffs.mat.uniforms.uScale.value = this.ptScale;
    this.motes.mat.uniforms.uScale.value = this.ptScale;
    TRAFFIC_UNIFORMS.uScale.value = this.ptScale;
  }

  // ------------------------------------------------------------------ eventos del jugador
  private surface(): number {
    const p = this.player.pos;
    if (p.y > 1.4) return 2; // azotea / grava
    const i = Math.round((p.x + MAP_HALF) / PITCH), j = Math.round((p.z + MAP_HALF) / PITCH);
    const dx = Math.abs(p.x - lineC(i)), dz = Math.abs(p.z - lineC(j));
    if (dx < hwOf(i) || dz < hwOf(j)) return 0; // asfalto
    if (dx < hwOf(i) + 3 || dz < hwOf(j) + 3) return 1; // acera
    return 3; // suelo de manzana (tierra/musgo)
  }
  private onPlayerEvent(e: string, v: number) {
    const a = this.audio;
    const p = this.player;
    switch (e) {
      case "jump": a?.jump(this.surface()); this.dust(0.5, 3); this.dip = -0.05; break;
      case "land": a?.land(v, this.surface()); this.dust(clamp(v / 12, 0.3, 1.6), Math.min(14, 3 + Math.floor(v / 2))); this.shake = Math.max(this.shake, clamp(v / 40, 0, 0.5)); this.dip = Math.max(this.dip, clamp(v / 34, 0.03, 0.34)); break;
      case "stagger": a?.land(v, this.surface()); this.shake = Math.max(this.shake, 0.6); this.dip = 0.4; break;
      case "step":
        a?.footstep(v, this.surface(), p.sprinting);
        if (p.sprinting) { this.sprintT += 1; if (this.sprintT % 6 === 0) a?.breath(clamp(this.sprintT / 40, 0.4, 1.2)); } else this.sprintT = Math.max(0, this.sprintT - 0.5);
        break;
      case "mantle": a?.mantle(); this.dust(0.6, 6); break;
      case "roll": a?.roll(); this.dust(1, 10); this.dip = 0.12; break;
      case "walljump": a?.wallJump(); this.dust(0.6, 4); break;
      case "slide": a?.slideStart(this.surface()); break;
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
      const delta = Math.max(0.01, now - last); // el timestamp de rAF puede ser anterior a performance.now(): nunca dt ≤ 0
      last = now;
      this.lastDelta = delta;
      const dt = this.bench ? this.bench.fdt : Math.min(0.05, delta / 1000); // el benchmark usa paso fijo → ruta idéntica a cualquier fps
      this.frame(dt);
    };
    this.raf = requestAnimationFrame(loop);
  }

  /**
   * Benchmark determinista: ruta fija (carrera + saltos + giro de cámara) con paso de simulación fijo de 1/60 s.
   * Mide frame-time real (rAF), CPU del hilo principal, draw calls, triángulos, subidas CPU→GPU y tiempo GPU si hay timer query.
   */
  benchmark(seconds = 20, cycleEnv = false, fixedDt = 1 / 60): Promise<BenchReport> {
    return new Promise((resolve) => {
      const cap = Math.ceil(seconds * 300);
      this.player.respawn(this.world.spawn, this.world.spawnYaw);
      this.yaw = this.world.spawnYaw; this.pitch = 0.12;
      this.locked = true; this.attract = false; this.keys.clear();
      const pm = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
      this.bench = { t: 0, dur: seconds, n: 0, ft: new Float32Array(cap), cpu: new Float32Array(cap), calls: new Float32Array(cap), tris: new Float32Array(cap), up: 0, gpu: 0, gpuN: 0, heap0: pm ? pm.usedJSHeapSize : 0, resolve, cycleEnv, envDone: 0, fdt: fixedDt };
      this.perf.shadowUpdates = 0;
    });
  }
  private benchTick(dt: number, calls: number, tris: number) {
    const b = this.bench!;
    if (b.n < b.ft.length && b.t > 0.3) { // se descartan los primeros 0.3 s de simulación (calentamiento)
      b.ft[b.n] = this.lastDelta; b.cpu[b.n] = this.lastCpu; b.calls[b.n] = calls; b.tris[b.n] = tris; b.n++;
    }
    b.t += dt;
    if (b.t < b.dur) return;
    const pct = (a: Float32Array, n: number, q: number) => { const s = a.slice(0, n).sort(); return s[Math.min(n - 1, Math.floor(q * n))]; };
    const mean = (a: Float32Array, n: number) => { let s = 0; for (let i = 0; i < n; i++) s += a[i]; return s / n; };
    const n = Math.max(1, b.n), st = this.perf.stats, pm = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    let callsMax = 0; for (let i = 0; i < n; i++) callsMax = Math.max(callsMax, b.calls[i]);
    const p = this.player.pos;
    const rep: BenchReport = {
      frames: n, seconds: b.dur, fpsAvg: 1000 / mean(b.ft, n), ft50: pct(b.ft, n, 0.5), ft95: pct(b.ft, n, 0.95), ft99: pct(b.ft, n, 0.99),
      cpu50: pct(b.cpu, n, 0.5), cpu95: pct(b.cpu, n, 0.95), cpuMean: mean(b.cpu, n), gpuMs: st.gpuMs, gpuSupported: st.gpuSupported,
      calls: mean(b.calls, n), callsMax, tris: mean(b.tris, n), uploadKB: st.uploadKB, heapMB: pm ? pm.usedJSHeapSize / 1048576 : 0, heapGrowMB: pm ? (pm.usedJSHeapSize - b.heap0) / 1048576 : 0,
      geoms: this.renderer.info.memory.geometries, textures: this.renderer.info.memory.textures, programs: this.renderer.info.programs?.length ?? 0,
      res: this.resScale, step: this.gov.step, tier: this.quality, shadowUpdates: this.perf.shadowUpdates,
      chunksVisible: this.world.stats.visible, chunksOccluded: this.world.stats.occluded, renderer: st.renderer, route: [+p.x.toFixed(1), +p.y.toFixed(1), +p.z.toFixed(1)],
    };
    this.bench = null; this.locked = false; this.attract = true; this.keys.clear();
    b.resolve(rep);
  }

  private frame(dt: number) {
    if (!(dt > 0)) dt = 1 / 240;
    const t0 = performance.now();
    this.renderer.info.reset();
    this.time += dt;
    shared.uTime.value = this.time;
    const p = this.player;

    // entrada (o ruta determinista del benchmark)
    const k = this.keys;
    const bn = this.bench;
    if (bn) {
      const t = bn.t;
      this.yaw = this.world.spawnYaw + Math.sin(t * 0.35) * 1.1 + t * 0.12;
      this.pitch = 0.12 + 0.08 * Math.sin(t * 0.5);
      k.add("KeyW"); k.add("ShiftLeft");
      if (t > 1.5 + bn.envDone * 2.2 && bn.envDone < 400) { this.jumpPressed = true; bn.envDone++; }
      if (bn.cycleEnv && ((t > bn.dur * 0.35 && this.envIdx === 0) || (t > bn.dur * 0.7 && this.envIdx === 1))) this.nextEnv();
    }
    const f = (k.has("KeyW") || k.has("ArrowUp") ? 1 : 0) - (k.has("KeyS") || k.has("ArrowDown") ? 1 : 0);
    const r = (k.has("KeyD") || k.has("ArrowRight") ? 1 : 0) - (k.has("KeyA") || k.has("ArrowLeft") ? 1 : 0);
    const inp = this.inp;
    inp.f = f; inp.r = r; inp.sprint = k.has("ShiftLeft") || k.has("ShiftRight");
    inp.jump = k.has("Space") || (!!bn && this.jumpPressed); inp.jumpPressed = this.jumpPressed;
    inp.crouch = k.has("KeyC") || k.has("ControlLeft"); inp.crouchPressed = this.crouchPressed;
    inp.yaw = this.yaw; inp.pitch = this.pitch;
    this.jumpPressed = false; this.crouchPressed = false;

    if (this.attract) this.yaw += dt * 0.06;
    if (this.locked) {
      // subpasos de física solo cuando el frame es largo (<54 fps): estabilidad sin cambiar la sensación a 60 fps
      const sub = dt > 0.0185 ? Math.ceil(dt / 0.0185) : 1;
      const h = dt / sub;
      for (let s = 0; s < sub; s++) {
        p.update(h, inp);
        if (s === 0) { inp.jumpPressed = false; inp.crouchPressed = false; }
      }
      if (p.onGround && p.mode === "move" && p.speed < 7) {
        this.safeT += dt;
        if (this.safeT > 1.0) { this.safeT = 0; this.lastSafe.copy(p.pos); }
      } else this.safeT = 0;
      this.checkBeacons();
    }

    this.body.update(dt, p, this.yaw, this.pitch, this.fp, this.time);
    this.updateCamera(dt, inp);
    this.camera.updateMatrixWorld();
    this.perf.uploadBytes += this.puffs.update(dt);
    this.emitMovementDust(dt);
    for (const b of this.blimps) {
      b.a += b.s * dt;
      b.g.position.set(b.cx + Math.cos(b.a) * b.r, b.y + Math.sin(this.time * 0.2 + b.r) * 3, b.cz + Math.sin(b.a) * b.r);
      b.g.rotation.y = -b.a + (b.s > 0 ? 0 : Math.PI);
      b.g.updateMatrix(); b.g.updateMatrixWorld(true);
    }

    this.applyEnv(this.forceEnvApply);
    this.forceEnvApply = false;
    this.updateLights();
    this.sky.position.copy(this.camera.position);
    this.motes.mat.uniforms.uCam.value.copy(this.camera.position);

    this.pvm.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pvm);
    const wc = this.wcfg;
    wc.view = this.cur.view; wc.mid = this.cur.mid; wc.detail = this.cur.detail; wc.cables = this.tier.cables; wc.night = this.envCur.night;
    this.world.update(this.camera.position, this.frustum, wc, this.shadowFrame);
    if (this.world.fx) this.world.fx.traffic.geometry.setDrawRange(0, Math.floor(this.tier.traffic * 2800) & ~1);

    this.updatePost(dt);
    this.updateAudio(dt);
    this.updateHud(dt);

    this.perf.gpuBegin();
    this.post.render(this.scene, this.camera, dt, 1.2);
    this.perf.gpuEnd();

    const info = this.renderer.info.render;
    this.lastCpu = performance.now() - t0;
    this.perf.frame(this.lastDelta, this.lastCpu, info.calls, info.triangles, dt);
    const s = this.perf.stats;
    s.res = this.resScale; s.step = this.gov.step; s.tier = this.quality;
    s.chunksVisible = this.world.stats.visible; s.chunksOccluded = this.world.stats.occluded; s.chunksTotal = this.world.stats.chunks;
    s.geoms = this.renderer.info.memory.geometries; s.textures = this.renderer.info.memory.textures; s.programs = this.renderer.info.programs?.length ?? 0;
    if (this.bench) this.benchTick(dt, info.calls, info.triangles);
    else this.adapt();
  }
  private inp: Inp = { f: 0, r: 0, sprint: false, jump: false, jumpPressed: false, crouch: false, crouchPressed: false, yaw: 0, pitch: 0 } as Inp;
  private wcfg = { view: 1250, mid: 280, detail: 260, cables: true, night: 0 };

  /** Gobernador: mide frame-time real + trabajo CPU/GPU y desciende/asciende la escalera de calidad con histéresis. */
  private adapt() {
    if (this.lastDelta <= 0 || !this.running) return;
    const st = this.perf.stats;
    const work = Math.max(this.lastCpu, st.gpuMs);
    const ch = this.gov.push(this.lastDelta, work, this.time);
    if (ch !== 0) this.applyStep();
  }

  private emitMovementDust(dt: number) {
    const p = this.player;
    this.dustAcc += dt;
    if (this.dustAcc < 0.045) return;
    this.dustAcc = 0;
    if (p.mode === "slide" && p.onGround && p.speed > 3) {
      const a = Math.random() * 6.28;
      this.puffs.spawn(p.pos.x, p.pos.y + 0.08, p.pos.z, -Math.sin(this.yaw) * -1 * 0.3 + Math.cos(a) * 0.5, 0.3 + Math.random() * 0.6, Math.sin(a) * 0.5, 0.6 + Math.random() * 0.5, 0.18 + Math.random() * 0.2, 0.3);
    } else if (p.mode === "wallrun" && p.speed > 3) {
      this.puffs.spawn(p.pos.x + (Math.random() - 0.5) * 0.3, p.pos.y + 0.9 + Math.random() * 0.4, p.pos.z + (Math.random() - 0.5) * 0.3, (Math.random() - 0.5) * 0.6, Math.random() * 0.4, (Math.random() - 0.5) * 0.6, 0.5 + Math.random() * 0.4, 0.12 + Math.random() * 0.14, 0.26);
    } else if (p.onGround && p.sprinting && p.speed > 8.5 && Math.random() < 0.35) {
      this.puffs.spawn(p.pos.x, p.pos.y + 0.05, p.pos.z, (Math.random() - 0.5) * 0.4, 0.2 + Math.random() * 0.3, (Math.random() - 0.5) * 0.4, 0.5 + Math.random() * 0.4, 0.1 + Math.random() * 0.12, 0.18);
    }
  }

  private updatePost(dt: number) {
    const p = this.post.p, c = this.cur, e = this.envCur, pl = this.player;
    const sp = clamp((pl.speed - 7.5) / 6, 0, 1);
    p.time = this.time;
    p.ca = c.fx ? 0.0012 + sp * 0.0035 : 0;
    p.blur = c.fx ? sp * sp * 0.09 : 0;
    p.sharp = c.scale < 0.99 ? 0.75 : 0.45;
    p.rays = c.rays ? 0.55 * e.scat * (0.6 + 0.4 * (1 - e.night)) * (e.night > 0.5 ? 0.2 : 1) : 0;
    // posición del sol en pantalla (para los haces de luz)
    const v = this.tmpV.copy(this.sunDir).multiplyScalar(800).add(this.camera.position).project(this.camera);
    this.camera.getWorldDirection(this.tmpV2);
    const front = clamp(this.tmpV2.dot(this.sunDir) * 3.0 - 0.2, 0, 1);
    p.sun.set(v.x * 0.5 + 0.5, v.y * 0.5 + 0.5, front * clamp(e.elev * 12 + 0.3, 0, 1));
    void dt;
  }

  private updateLights() {
    const tgt = this.player.pos, L = this.sunDir;
    this.shadowFrame = false;
    if (!this.shadowsOn) {
      this.sun.target.position.copy(tgt);
      this.sun.position.copy(tgt).addScaledVector(L, 320);
      this.sun.target.updateMatrixWorld();
    } else {
      const ex = this.tier.extent;
      const texel = (2 * ex) / this.tier.shadow;
      const dirChanged = this.shSun.distanceToSquared(L) > 2e-7;
      const moved = Math.hypot(tgt.x - this.shC.x, tgt.z - this.shC.z) > ex * (this.cur.shadowLive ? 0.3 : 0.6);
      if (!this.shValid || dirChanged || moved) {
        // el centro se ajusta a la rejilla de texels (sin parpadeo) y la sombra queda CACHEADA hasta el próximo cambio
        const right = this.tmpR.set(0, 1, 0).cross(L).normalize();
        const up2 = this.tmpU.crossVectors(L, right).normalize();
        const tx = Math.round(tgt.dot(right) / texel) * texel;
        const ty = Math.round(tgt.dot(up2) / texel) * texel;
        const tz = tgt.dot(L);
        const t = right.multiplyScalar(tx).add(up2.multiplyScalar(ty)).add(this.tmpV.copy(L).multiplyScalar(tz));
        this.sun.target.position.copy(t);
        this.sun.position.copy(t).addScaledVector(L, 320);
        this.sun.target.updateMatrixWorld();
        this.shC.copy(tgt); this.shSun.copy(L); this.shValid = true;
        this.renderer.shadowMap.needsUpdate = true;
        this.shadowFrame = true;
        this.perf.shadowUpdates++;
      }
    }
    // sombra analítica del jugador (cápsula contra el sol): barata, siempre dinámica, independiente del shadow map cacheado
    const p = this.player, low = p.mode === "slide" || p.mode === "roll" || p.crouching;
    shared.uCapA.value.set(p.pos.x, p.pos.y + 0.32, p.pos.z);
    shared.uCapB.value.set(p.pos.x, p.pos.y + (low ? 0.75 : 1.5), p.pos.z);
    shared.uCapR.value = this.envCur.sunI * (this.envCur.elev > -0.02 ? 1 : 0) > 0.05 ? 0.3 : 0;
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

    // sacudida e impulso de aterrizaje (muelle amortiguado)
    this.shake = Math.max(0, this.shake - dt * 1.8);
    const sh = this.shake * this.shake;
    const sx = (Math.random() - 0.5) * sh * 0.1, sy = (Math.random() - 0.5) * sh * 0.1;
    this.dip += (0 - this.dip) * (1 - Math.exp(-9 * dt));

    // inclinación lateral
    const rollT = p.mode === "wallrun" && !p.wallClimb ? -p.wallSide * 0.16 : -inp.r * clamp(p.speed / 9, 0, 1) * 0.03;
    this.roll += (rollT - this.roll) * (1 - Math.exp(-8 * dt));

    // FOV por velocidad
    const fovT = (this.fp ? 68 : 58) + 14 * clamp((p.speed - 5.5) / 5, 0, 1) + (p.vel.y < -14 ? 6 : 0);
    this.fov += (fovT - this.fov) * (1 - Math.exp(-4 * dt));
    if (Math.abs(cam.fov - this.fov) > 0.05) { cam.fov = this.fov; cam.updateProjectionMatrix(); if (this.post) this.updatePtScale(); }

    this.extraPitch = p.mode === "roll" ? -1.1 * Math.sin(p.rollP * Math.PI) : 0;
    const cp = clamp(this.pitch + this.extraPitch, -1.5, 1.5);
    cam.rotation.set(cp + sy - this.dip * 0.05, this.yaw + sx, this.roll, "YXZ");
    const cosP = Math.cos(this.pitch);
    const fx = -Math.sin(this.yaw) * cosP, fy = Math.sin(this.pitch), fz = -Math.cos(this.yaw) * cosP;

    if (this.fp) {
      this.body.headWorld(this.tmpV);
      this.bob += dt * p.speed * 1.25;
      const bobY = p.onGround && p.mode === "move" ? Math.sin(this.bob * 2) * 0.012 * clamp(p.speed / 6, 0, 1.4) : 0;
      cam.position.set(this.tmpV.x - Math.sin(this.yaw) * 0.09, this.tmpV.y + 0.03 + bobY - this.dip * 0.25, this.tmpV.z - Math.cos(this.yaw) * 0.09);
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
      cam.position.set(px - fx * this.camDist + rx, Math.max(0.3, py - fy * this.camDist + 0.18 - this.dip * 0.35), pz - fz * this.camDist + rz);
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

  /** Mide la apertura del espacio (calle ancha vs cañón de torres) con 8 consultas AABB baratas a ~6 Hz. */
  private probeSpace() {
    const p = this.player.pos, w = this.world, y0 = p.y + 1.0, y1 = p.y + 2.2;
    let sum = 0, minL = 30, minR = 30;
    const D = [4, 9, 16, 26];
    const dirs: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (let d = 0; d < 4; d++) {
      let dist = 30;
      for (let k = 0; k < D.length; k++) {
        const x = p.x + dirs[d][0] * D[k], z = p.z + dirs[d][1] * D[k];
        if (w.query(x - 1.5, y0, z - 1.5, x + 1.5, y1, z + 1.5, this.qbuf) > 0) { dist = D[k]; break; }
      }
      sum += dist;
      if (d < 2) minL = Math.min(minL, dist); else minR = Math.min(minR, dist);
    }
    const aboveRoof = clamp((p.y - 12) / 30, 0, 1);
    this.openness = clamp(sum / (4 * 30) * 1.15 + aboveRoof * 0.6, 0, 1);
    this.canyon = clamp(1 - (Math.min(minL, minR) + Math.max(minL, minR) * 0.5) / 30, 0, 1) * (1 - aboveRoof);
  }

  private updateAudio(dt: number) {
    if (!this.audio) return;
    this.audioAcc += dt;
    if (this.audioAcc < 0.05) return; // parámetros de audio a 20 Hz (no se crean eventos de automatización cada frame)
    const adt = this.audioAcc; this.audioAcc = 0;
    this.probeAcc += adt;
    if (this.probeAcc > 0.16) { this.probeAcc = 0; this.probeSpace(); }
    const p = this.player;
    let target: [number, number, number] | null = null;
    let best = 1e9;
    for (const b of this.world.beacons) {
      if (b.found) continue;
      const d = b.pos.distanceTo(p.pos);
      if (d < best) { best = d; target = [b.pos.x, b.pos.y + 4, b.pos.z]; }
    }
    const cosP = Math.cos(this.pitch);
    const s = this.audioState;
    s.speed = p.speed; s.height = p.pos.y; s.pitch = this.pitch; s.onGround = p.onGround; s.sliding = p.mode === "slide"; s.wall = p.mode === "wallrun"; s.sprint = p.sprinting;
    s.pos[0] = this.camera.position.x; s.pos[1] = this.camera.position.y; s.pos[2] = this.camera.position.z;
    s.fwd[0] = -Math.sin(this.yaw) * cosP; s.fwd[1] = Math.sin(this.pitch); s.fwd[2] = -Math.cos(this.yaw) * cosP;
    s.target = target; s.vy = p.vel.y; s.open = this.openness; s.canyon = this.canyon; s.surface = this.surface(); s.night = this.envCur.night;
    s.danger = clamp((-p.vel.y - 8) / 16, 0, 1);
    s.vel[0] = p.vel.x; s.vel[1] = p.vel.y; s.vel[2] = p.vel.z; s.yaw = this.yaw;
    this.audio.update(adt, s);
  }
  private probeAcc = 0;
  private audioState = {
    speed: 0, height: 0, pitch: 0, onGround: true, sliding: false, wall: false, sprint: false,
    pos: [0, 0, 0] as [number, number, number], fwd: [0, 0, -1] as [number, number, number], target: null as [number, number, number] | null,
    vy: 0, open: 0.6, canyon: 0.2, surface: 0, night: 0, danger: 0, vel: [0, 0, 0] as [number, number, number], yaw: 0,
  };

  private updateHud(dt: number) {
    const h = this.hud, p = this.player;
    h.speed = p.speed; h.height = p.pos.y;
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    h.heading = ((Math.atan2(fx, -fz) * 180) / Math.PI + 360) % 360;
    h.mode = p.mode === "move" ? (p.onGround ? (p.crouching ? "agachado" : p.sprinting ? "sprint" : p.speed > 0.5 ? "carrera" : "quieto") : "aire") : p.mode === "wallrun" ? (p.wallClimb ? "trepa de pared" : "carrera en pared") : p.mode === "slide" ? "deslizamiento" : p.mode === "roll" ? "voltereta" : "trepa";
    h.envName = ENVS[this.envIdx].name;
    h.fp = this.fp; h.res = this.resScale; h.step = this.gov.step; h.tier = this.quality;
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
    this.post?.dispose();
    this.renderer?.dispose();
    this.renderer?.domElement.remove();
  }
}
