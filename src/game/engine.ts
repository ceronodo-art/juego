import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { World } from "./world";
import { Player, type Inp } from "./player";
import { Body } from "./body";
import { BikeRig } from "./bike";
import { GameAudio } from "./audio";
import { SKY_UNIFORMS, makeSkyMaterial, skyVoidColor, shared, MAP_HALF, PITCH, BLOCKS } from "./materials";
import { ATMOS, withAtmos } from "./atmosphere";
import { PostFX } from "./post";
import { PerfMonitor, type PerfStats } from "./perf";
import { TIERS, guessTier, type QualityId, type Tier } from "./quality";
import { InputHub, CTX_FALL, CTX_RUN, CTX_WALL } from "./input";
import { prefs } from "./prefs";
import { TRAFFIC_UNIFORMS } from "./cityfx";
import { clamp } from "./rng";
import { COLLAPSE } from "./atmosphere";
import { StoryFX } from "./storyfx";
import { IntroDirector, INTRO_DUR } from "./intro";
import { Finale, EYE, YAW_FRONT, YAW_MACHINE, YAW_WINDOW, PITCH_MACHINE, PITCH_WINDOW } from "./finale";
import { MEMORIES } from "./story";
import { curve, sm01, Spring, drift } from "./cine";

export type Quality = QualityId;

export interface HudData {
  speed: number; height: number; heading: number; found: number; total: number;
  targetDist: number; targetArrow: number; targetName: string; mode: string;
  envName: string; fps: number; fp: boolean; muted: boolean; volume: number;
  /** Aviso de la bici: 0 = ninguno · 1 = «subir» (cerca de ella, a pie) · 2 = «bajar» (pedaleando). */
  prompt: number;
}
/** Fases de la historia: cinemática inicial → juego → recuerdo de un faro → derrumbe → hospital (cinemática final) → fin. */
export type StoryMode = "intro" | "play" | "memory" | "collapse" | "finale" | "end";
export interface Callbacks {
  onToast: (title: string, sub?: string) => void;
  onLock: (locked: boolean) => void;
  onStory: (mode: StoryMode) => void;
}
const kf = curve;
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

const PROBE_D = [4, 9, 16, 26];
const PROBE_DIRS: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
export interface TouchUI { setContext(bits: number): void; setMuted(m: boolean): void; setPrompt(kind: number): void }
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
  update(dt: number) {
    if (this.live <= 0) { this.points.visible = false; return; }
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
  hud: HudData = { speed: 0, height: 0, heading: 0, found: 0, total: 0, targetDist: 0, targetArrow: 0, targetName: "", mode: "", envName: "", fps: 60, fp: false, muted: false, volume: 0.9, prompt: 0 };
  locked = false;
  readonly perf = new PerfMonitor();
  /** Entrada táctil + mando (el teclado/ratón siguen entrando por los manejadores de abajo, sin cambios). */
  readonly input = new InputHub();

  private container: HTMLElement;
  private quality: QualityId;
  private tier!: Tier;
  private cur = { rays: true, fx: true, bloom: 4, motes: 0, detail: 260, mid: 280, view: 1250 };
  private cb: Callbacks;
  private renderer!: THREE.WebGLRenderer;
  private post!: PostFX;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(60, 1, 0.15, 6000);
  private sky!: THREE.Mesh;
  private voidColor = new THREE.Color(0, 0, 0);
  private skyScene = new THREE.Scene();
  private skyProbe!: THREE.Mesh;
  private pmrem!: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private sun = new THREE.DirectionalLight(0xffffff, 3);
  private sun2 = new THREE.DirectionalLight(0x000000, 0); // cascada de sombra lejana (sin aporte de luz)
  private hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 0.7);
  private fog = new THREE.FogExp2(0xaaaaaa, 0.001);
  private world!: World;
  private player!: Player;
  private body!: Body;
  private bike!: BikeRig;
  /** Dónde está aparcada la bici (centro entre las ruedas, en el suelo), su rumbo y su inclinación sobre el pie de apoyo. */
  private pk = { x: 17.8, y: 0, z: 25.66, yaw: 0, lean: -0.2 };
  private bikeCd = -1;
  private lookT = -9;
  private audio: GameAudio | null = null;
  private puffs = new PointPool(110, 0.05);
  private motes!: MoteField;
  private blimps: { g: THREE.Group; r: number; a: number; s: number; y: number; cx: number; cz: number }[] = [];
  private raf = 0;
  private redraw = true;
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
  private dip = 0;
  private fovKick = 0; // pulso de FOV en deslizamiento / salto de pared / trepa (decae solo)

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
  private shCN = new THREE.Vector3(); private shCF = new THREE.Vector3();
  private shSunN = new THREE.Vector3(0, -1, 0); private shSunF = new THREE.Vector3(0, -1, 0);
  private shValidN = false; private shValidF = false;
  private shDirtyN = false; private shDirtyF = false;
  private tmpR = new THREE.Vector3();
  private tmpU = new THREE.Vector3();

  private lastDelta = 16.7;
  attract = true;

  // historia
  story: StoryMode = "intro";
  private storyStarted = false;
  private storyT = 0;
  private fx!: StoryFX;
  private finale: Finale | null = null;
  private memFinal = false;
  private memName = "";
  private memN = 0;
  private beatT = 0;
  private rumble = 0;
  private hush = 0;
  private baseYaw = 0;
  private introRise = 0;
  private handoff = 0;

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

  constructor(container: HTMLElement, quality: QualityId, cb: Callbacks) {
    this.container = container;
    this.quality = quality;
    this.cb = cb;
  }

  async init(report?: (f: number, label: string) => void) {
    const tierId = this.quality === "auto" ? guessTier() : this.quality;
    this.tier = TIERS[tierId];
    const q = this.tier;
    report?.(0.01, "Iniciando WebGL2");
    const renderer = (this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance", stencil: false, depth: false }));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.shadowMap.enabled = q.shadow > 0;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.shadowMap.autoUpdate = false; // sombras de la ciudad CACHEADAS: solo se redibujan cuando cambia el sol o el jugador sale del área
    renderer.info.autoReset = false;
    // el framebuffer del canvas solo recibe el composite final (quad a pantalla completa, sin test de profundidad): no necesita depth
    // (menos memoria y ancho de banda, sobre todo en GPUs tile-based). Toda la escena se dibuja en el RT HDR, que sí lo tiene.
    renderer.domElement.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block";
    this.container.prepend(renderer.domElement);
    this.post = new PostFX(renderer);
    this.shadowsOn = q.shadow > 0;
    this.hookShadowPass();

    this.scene.add(this.camera);
    this.scene.fog = this.fog;
    this.scene.add(this.hemi);
    // Sombras en dos cascadas cacheadas (cercana nítida + lejana ancha), ambas con el mismo sol; se redibujan solo cuando hace falta.
    for (const [light, ex] of [[this.sun, q.extent], [this.sun2, q.extent * 5]] as [THREE.DirectionalLight, number][]) {
      light.castShadow = q.shadow > 0;
      if (q.shadow > 0) {
        light.shadow.mapSize.set(q.shadow, q.shadow);
        const c = light.shadow.camera;
        c.left = -ex; c.right = ex; c.top = ex; c.bottom = -ex; c.near = 1; c.far = 4000;
        light.shadow.autoUpdate = false;
        light.shadow.bias = -0.0001; light.shadow.normalBias = light === this.sun ? 0.06 : 0.3;
      }
    }
    this.scene.add(this.sun, this.sun.target, this.sun2, this.sun2.target);

    // cielo
    // Solo el hemisferio superior + una falda de ~8° bajo el horizonte (visible desde torres por encima del muro). La mitad inferior de la esfera
    // ya no existe: el vacío bajo el horizonte es el color de fondo del clear (scene.background), que coincide con el borde de la falda.
    const skyMat = makeSkyMaterial(true);
    this.scene.background = this.voidColor;
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 9, 0, Math.PI * 2, 0, Math.PI / 2 + 0.1405), skyMat);
    // Orden de dibujo (opacos): ciudad por anillos cerca→lejos (0–6) → suelo (10) → cielo (20): early-Z real, el cielo solo pinta lo que queda libre.
    // El cielo ya fuerza z = w (profundidad 1.0) y no escribe depth, así que al final solo pinta los píxeles que quedan libres.
    this.sky.renderOrder = 20; this.sky.frustumCulled = false;
    this.scene.add(this.sky);
    this.skyProbe = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), makeSkyMaterial(false)); // mapa de entorno (IBL): esfera completa, nunca se dibuja en pantalla
    this.skyScene.add(this.skyProbe);
    this.pmrem = new THREE.PMREMGenerator(renderer);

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
    // la bici espera apoyada en la farola de la acera junto al inicio (a la vista desde la salida); si por algún motivo ese hueco no estuviera libre, el punto libre más cercano
    this.bike = new BikeRig();
    this.scene.add(this.bike.root);
    if (this.world.overlaps(this.pk.x - 0.4, 0.05, this.pk.z - 0.4, this.pk.x + 0.4, 1.8, this.pk.z + 0.4)) {
      this.world.safeSpot(this.tmpV.set(this.pk.x, 0, this.pk.z), this.tmpV2); this.pk.x = this.tmpV2.x; this.pk.z = this.tmpV2.z; this.pk.lean = -0.17;
    }
    this.poseParkedBike();
    this.hud.total = this.world.beacons.length;
    this.player.onEvent = (e, v) => this.onPlayerEvent(e, v ?? 0);

    // partículas
    this.scene.add(this.puffs.points);
    this.motes = new MoteField(TIERS.ultra.motes);
    this.scene.add(this.motes.points);
    this.makeBlimps();
    this.fx = new StoryFX(this.container);

    this.applyStep();
    this.applyEnv(true);
    this.regenEnvMap();
    this.resize();
    window.addEventListener("resize", this.onResize);
    window.visualViewport?.addEventListener("resize", this.onResize);
    window.addEventListener("orientationchange", this.onOrient);
    document.addEventListener("visibilitychange", this.onVisibility);
    renderer.domElement.addEventListener("webglcontextlost", this.onCtxLost);
    renderer.domElement.addEventListener("webglcontextrestored", this.onCtxRestored);
    this.input.actions = {
      camera: () => { if (this.story === "play") this.toggleCamera(); }, env: () => { if (this.story === "play") this.cycleEnv(); }, mute: () => this.toggleMute(), respawn: () => { if (this.story === "play") this.doRespawn(); },
      pause: () => this.pause(), resume: () => this.play(),
      jump: () => { this.jumpPressed = true; }, slide: () => { this.crouchPressed = true; }, interact: () => this.interact(),
    };
    this.input.attachPad();
    document.addEventListener("pointerlockchange", this.onLockChange);
    document.addEventListener("mousemove", this.onMouse);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("wheel", this.onWheel, { passive: true });
    window.addEventListener("blur", this.onBlur);

    // compilación de shaders asíncrona (KHR_parallel_shader_compile) ANTES del primer frame jugable
    // Se compila EXACTAMENTE lo que se dibujará: con el render target HDR activo (three genera variantes distintas para pantalla y para RT; compilar
    // sin él duplicaba ~15 shaders que nunca se usan) y con TODO lo condicional visible (polvo, brillo de farolas de noche, caras superiores del muro…),
    // para que ningún shader se compile a mitad de partida (tirón al primer salto, al primer aterrizaje o al pasar a la noche).
    report?.(0.86, "Compilando shaders");
    this.updateCamera(0.016, { f: 0, r: 0, sprint: false, jump: false, jumpPressed: false, crouch: false, crouchPressed: false, yaw: this.yaw, pitch: this.pitch } as Inp);
    this.camera.updateMatrixWorld();
    const hidden: THREE.Object3D[] = [];
    this.scene.traverse((o) => { if (!o.visible) { hidden.push(o); o.visible = true; } });
    this.renderer.setRenderTarget(this.post.sceneRT);
    try { await this.renderer.compileAsync(this.scene, this.camera); } catch { /* fallback síncrono en el primer frame */ }
    this.renderer.setRenderTarget(null);
    for (const o of hidden) o.visible = false;
    this.world.finishWarm();
    report?.(0.95, "Primer frame");
    this.frameWarm();
    // la ciudad (~1 900 nodos) es estática: se congela el grafo y solo se actualizan las matrices de lo que se mueve
    // (el recorrido de updateMatrixWorld costaba ~0,5 ms/frame de hilo principal, ~20 %)
    this.scene.updateMatrixWorld(true);
    this.scene.matrixWorldAutoUpdate = false;
    report?.(1, "Listo");
  }

  /** Dos frames de calentamiento (sombras, exposición automática, post) para que el primer frame visible sea el definitivo. */
  private frameWarm() {
    this.frame(0.016);
    this.frame(0.016);
  }

  /** Dirigibles: las 12 piezas de cada uno se funden por material (casco+góndola+aletas / luces / ventanas): 3 llamadas de dibujo en vez de 12, geometría compartida. */
  private makeBlimps() {
    const body = withAtmos(new THREE.MeshStandardMaterial({ color: 0x2b2e35, roughness: 0.6, metalness: 0.2 }));
    const light = new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 0.3, 0.15) });
    const win = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 1.5, 0.6) });
    const q = new THREE.Quaternion(), m = new THREE.Matrix4(), v = new THREE.Vector3(), sc = new THREE.Vector3();
    const part = (g: THREE.BufferGeometry, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1) =>
      g.clone().applyMatrix4(m.compose(v.set(x, y, z), q, sc.set(sx, sy, sz)));
    const hull = new THREE.SphereGeometry(1, 24, 16), gond = new THREE.BoxGeometry(16, 4, 5), finA = new THREE.BoxGeometry(10, 16, 0.8), finB = new THREE.BoxGeometry(10, 0.8, 16);
    const lamp1 = new THREE.SphereGeometry(1.4, 8, 6), lamp2 = new THREE.SphereGeometry(1.2, 8, 6), pane = new THREE.BoxGeometry(1.6, 1.2, 0.2);
    const bodyG = mergeGeometries([part(hull, 0, 0, 0, 46, 13, 13), part(gond, 0, -14, 0), part(finA, -40, 0, 0), part(finB, -40, 0, 0)])!;
    const lightG = mergeGeometries([part(lamp1, 46, 0, 0), part(lamp2, -46, 0, 0)])!;
    const winG = mergeGeometries(Array.from({ length: 6 }, (_, k) => part(pane, -6 + k * 2.2, -14, 2.55)))!;
    for (const t of [hull, gond, finA, finB, lamp1, lamp2, pane]) t.dispose();
    for (let i = 0; i < 4; i++) {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(bodyG, body), new THREE.Mesh(lightG, light), new THREE.Mesh(winG, win));
      g.traverse((o) => { o.matrixAutoUpdate = o === g; });
      this.scene.add(g);
      this.blimps.push({ g, r: 300 + i * 170, a: Math.random() * 6.28, s: (0.012 + i * 0.002) * (i % 2 ? -1 : 1), y: 190 + i * 45, cx: (Math.random() - 0.5) * 200, cz: (Math.random() - 0.5) * 200 });
    }
  }

  // ------------------------------------------------------------------ entrada
  private plocked = false;
  private ensureAudio() {
    if (!this.audio) {
      try { this.audio = new GameAudio(); this.audio.setVolume(this.volume); } catch { this.audio = null; }
    } else this.audio.ctx.resume().catch(() => {});
  }
  /** Entrar en juego con ratón (pointer lock, exactamente como antes). */
  lock() {
    this.beginStory();
    this.container.requestPointerLock?.();
    this.ensureAudio();
    this.audio?.setPaused(false);
  }
  /** Entrar en juego SIN pointer lock (táctil / mando). Debe llamarse desde un gesto del usuario para desbloquear el audio. */
  play() {
    this.beginStory();
    this.ensureAudio();
    this.audio?.setPaused(false);
    this.setLocked(true);
  }
  /** Botón de entrada de la UI: táctil → play(); PC → pointer lock. */
  enter(touch: boolean) {
    if (performance.now() - this.pauseT < 450) return; // el «clic» sintético del toque que acaba de pausar no debe reanudar al instante
    if (touch) this.play(); else this.lock();
  }
  private pauseT = -1e9;
  /** Primera entrada: empieza la cinemática inicial con los ojos cerrados (el pitido suena antes de abrirlos). */
  private beginStory() {
    if (this.storyStarted) return;
    this.storyStarted = true;
    this.attract = false;
    this.fx.setLids(0);
    this.setStory("intro");
  }
  private setStory(m: StoryMode) { this.story = m; this.storyT = 0; this.cb.onStory(m); }
  pause() {
    this.pauseT = performance.now();
    if (document.pointerLockElement === this.container) document.exitPointerLock?.();
    this.setLocked(false);
  }
  private setLocked(v: boolean) {
    if (v === this.locked) return;
    this.locked = v;
    if (v) this.attract = false;
    else { this.keys.clear(); this.input.clearTransient(); this.audio?.setPaused(true); }
    if (v) this.audio?.setPaused(false);
    this.cb.onLock(v);
  }
  private onLockChange = () => {
    this.plocked = document.pointerLockElement === this.container;
    if (this.story === "end") return; // fin del juego: el cursor vuelve para el botón de reinicio, sin menú de pausa
    if (this.plocked) this.setLocked(true);
    else if (this.locked) this.setLocked(false);
  };
  private onMouse = (e: MouseEvent) => {
    if (!this.plocked || this.story === "intro") return;
    this.lookT = this.time;
    this.yaw -= e.movementX * 0.0022;
    this.pitch = clamp(this.pitch - e.movementY * 0.0022, -1.45, 1.45);
  };
  private onKeyDown = (e: KeyboardEvent) => {
    if (!this.locked) return;
    if (e.code === "Escape" && !this.plocked) { this.pause(); return; }
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab"].includes(e.code)) e.preventDefault();
    if (e.repeat) return;
    this.keys.add(e.code);
    if (e.code === "Space") this.jumpPressed = true;
    if (e.code === "KeyC" || e.code === "ControlLeft") this.crouchPressed = true;
    if (e.code === "KeyV" && this.story === "play") this.toggleCamera();
    if (e.code === "KeyT" && this.story === "play") this.cycleEnv();
    if (e.code === "KeyM") this.toggleMute();
    if (e.code === "KeyR" && this.story === "play") this.doRespawn();
    if (e.code === "KeyE") this.interact();
    if (e.code === "Minus" || e.code === "NumpadSubtract") this.setVolume(this.volume - 0.1);
    if (e.code === "Equal" || e.code === "NumpadAdd") this.setVolume(this.volume + 0.1);
  };
  private onKeyUp = (e: KeyboardEvent) => { this.keys.delete(e.code); };
  private onWheel = (e: WheelEvent) => { if (this.locked) this.zoom = clamp(this.zoom + e.deltaY * 0.001, 0.5, 1.8); };
  private onBlur = () => { this.keys.clear(); };
  private onResize = () => {
    if (this.rsRaf) return; // se agrupan los eventos de resize/rotación/barra del navegador en uno por frame
    this.rsRaf = requestAnimationFrame(() => { this.rsRaf = 0; this.resize(); });
  };
  private onOrient = () => { this.rsT.push(window.setTimeout(this.onResize, 150), window.setTimeout(this.onResize, 500)); };
  private rsRaf = 0;
  private rsT: number[] = [];
  private lastW = 0; private lastH = 0; private lastDpr = 0;

  // acciones públicas (teclado, botones táctiles y mando comparten exactamente la misma implementación)
  toggleCamera() { this.fp = !this.fp; this.audio?.click(); }
  cycleEnv() { this.nextEnv(); this.audio?.click(); }
  toggleMute() { this.audio?.setMuted(!this.audio.muted); this.hud.muted = !!this.audio?.muted; this.ui?.setMuted(this.hud.muted); }
  /** Capa táctil (opcional): recibe el contexto de parkour para RESALTAR (nunca ejecutar) la acción disponible. */
  attachTouchUI(ui: TouchUI | null) { this.ui = ui; ui?.setPrompt(this.hud.prompt); }
  private ui: TouchUI | null = null;
  private prevMode = "move";
  private tgtArr: [number, number, number] = [0, 0, 0];

  // contexto WebGL perdido / restaurado: la partida (estado JS) no se pierde; los recursos GPU se recrean
  private ctxLost = false;
  private onCtxLost = (e: Event) => {
    e.preventDefault();
    this.ctxLost = true;
    this.pause();
    this.cb.onToast("Gráficos en pausa", "El navegador reclamó la GPU · restaurando…");
  };
  private onCtxRestored = () => {
    this.ctxLost = false;
    this.post.resetExposure();
    this.shValidN = this.shValidF = false; this.envDirty = true; this.regenEnvMap(); this.redraw = true; // el PMREM y el shadow map eran contenido de GPU
    this.cb.onToast("Gráficos restaurados", "Tu partida sigue donde estaba");
  };
  private onVisibility = () => {
    if (document.hidden) { if (this.locked) this.pause(); this.audio?.setPaused(true); }
    else if (this.audio && this.locked) this.audio.ctx.resume().catch(() => {});
  };

  setVolume(v: number) {
    this.volume = clamp(v, 0, 1);
    this.hud.volume = this.volume;
    this.audio?.setVolume(this.volume);
  }
  get stats(): PerfStats { return this.perf.stats; }

  doRespawn() {
    this.parkBike();
    const now = this.time;
    if (now - this.lastR < 1.2) this.player.respawn(this.world.spawn, this.world.spawnYaw);
    else this.player.respawn(this.lastSafe, this.yaw);
    this.lastR = now;
    this.cb.onToast("Regresaste a un punto seguro", "Pulsa R dos veces para volver al inicio");
  }

  // ------------------------------------------------------------------ bicicleta
  /** Una sola acción para subir y bajar (tecla E, botón del aviso en táctil, RT en mando): solo hace algo si el aviso está a la vista. */
  interact() {
    if (!this.locked || this.story !== "play" || this.flying || this.time - this.bikeCd < 0.45) return;
    const p = this.player;
    if (this.hud.prompt === 2 && p.riding && p.rideT >= 1) {
      this.parkBike(); p.dismount(); this.lastSafe.copy(p.pos); this.safeT = 0;
      this.bikeCd = this.time; this.audio?.bikeLatch(false); this.input.haptic("tap");
    } else if (this.hud.prompt === 1 && p.canRide) {
      p.mount(this.pk.x, this.pk.z, this.pk.yaw, this.pk.lean);
      this.bikeCd = this.time; this.audio?.bikeLatch(true); this.input.haptic("tap");
    }
  }
  /** Si va en bici, la deja aparcada justo donde está (la bici se queda donde la dejes). Si aún está subiendo, sigue en su sitio. */
  private parkBike() {
    const p = this.player;
    if (!p.riding || p.rideT < 1) return;
    this.pk.x = p.pos.x; this.pk.y = p.pos.y; this.pk.z = p.pos.z; this.pk.yaw = p.heading; this.pk.lean = -0.17;
    this.poseParkedBike();
  }
  private poseParkedBike() {
    const p = this.player, k = this.pk;
    this.bike.pose(k.x, k.y, k.z, k.yaw, k.lean, 0, p.wheel, p.crank);
  }
  /** Coloca la bici cada frame: sigue al jugador al ir montado; mientras sube, espera quieta mientras el cuerpo llega al sillín. */
  private syncBike() {
    const p = this.player, k = this.pk;
    if (p.riding) {
      if (p.rideT >= 1) this.bike.pose(p.pos.x, p.pos.y, p.pos.z, p.heading, p.lean, p.steer, p.wheel, p.crank);
      else this.bike.pose(k.x, k.y, k.z, k.yaw, p.lean, 0, p.wheel, p.crank);
    }
    // aviso: «subir» cerca de la bici (con holgura al alejarse para que no parpadee) y «bajar» al ir montado
    let prompt = 0;
    if (this.story === "play" && this.locked && !this.flying) {
      if (p.riding) prompt = p.rideT >= 1 ? 2 : 0;
      else if (p.canRide && Math.abs(p.pos.y - k.y) < 1.2 && Math.hypot(p.pos.x - k.x, p.pos.z - k.z) < (this.hud.prompt === 1 ? 3.4 : 2.6)) prompt = 1;
    }
    if (prompt !== this.hud.prompt) { this.hud.prompt = prompt; this.ui?.setPrompt(prompt); }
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
    skyVoidColor(e.horizon, e.night, this.voidColor);
    shared.uNight.value = e.night;
    shared.uWet.value = e.wet;
    shared.uSunW.value.copy(this.sunDir);
    shared.uSkyTint.value.copy(e.horizon).lerp(e.zenith, 0.65);
    this.sun.color.copy(e.sunColor);
    this.sun2.color.setRGB(0, 0, 0); this.sun2.intensity = 0;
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
  /** Fija los parámetros del nivel elegido (siempre la definición completa del nivel: no hay degradación automática). */
  private applyStep() {
    const t = this.tier, c = this.cur;
    c.rays = t.rays; c.fx = t.fx; c.bloom = t.bloom >= 2 ? t.bloom : 0;
    c.motes = t.motes; c.detail = t.detail; c.mid = t.mid; c.view = t.view;
    this.motes?.setCount(c.motes);
  }

  private resize() {
    const w = this.container.clientWidth || window.innerWidth, h = this.container.clientHeight || window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, this.tier.dpr);
    if (w === this.lastW && h === this.lastH && dpr === this.lastDpr) return; // nada cambió: no se reasigna ningún buffer
    this.redraw = true; // el canvas se vacía al cambiar de tamaño: hay que repintar aunque estemos en pausa
    this.lastW = w; this.lastH = h; this.lastDpr = dpr;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.post.configure(Math.round(w * dpr), Math.round(h * dpr), this.tier.samples, this.cur.bloom);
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
      case "jump": a?.jump(this.surface()); this.dust(0.5, 3); this.dip = -0.05; this.input.haptic("jump"); break;
      case "land": a?.land(v, this.surface()); this.dust(clamp(v / 12, 0.3, 1.6), Math.min(14, 3 + Math.floor(v / 2))); this.shake = Math.max(this.shake, clamp(v / 40, 0, 0.5)); this.dip = Math.max(this.dip, clamp(v / 34, 0.03, 0.34)); this.input.haptic("land", v); break;
      case "stagger": a?.land(v, this.surface()); this.shake = Math.max(this.shake, 0.6); this.dip = 0.4; break;
      case "step":
        a?.footstep(v, this.surface(), p.sprinting);
        if (p.sprinting) { this.sprintT += 1; if (this.sprintT % 6 === 0) a?.breath(clamp(this.sprintT / 40, 0.4, 1.2)); } else this.sprintT = Math.max(0, this.sprintT - 0.5);
        break;
      case "mantle": a?.mantle(); this.dust(0.6, 6); this.dip = Math.max(this.dip, 0.08); break;
      case "roll": a?.roll(); this.dust(1, 10); this.dip = 0.12; break;
      case "walljump": a?.wallJump(); this.dust(0.6, 4); this.fovKick = Math.max(this.fovKick, 5); this.input.haptic("jump"); break;
      case "slide": a?.slideStart(this.surface()); this.fovKick = Math.max(this.fovKick, 3); break;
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
      if (this.ctxLost) return;
      // en pausa la imagen está congelada bajo el menú: no se simula ni se dibuja nada (batería/temperatura) salvo que haga falta repintar
      if (!this.locked && !this.attract && !this.redraw) { last = now; return; }
      this.redraw = false;
      const cap = prefs.touch.fpsCap;
      if (cap > 0 && now - last < 1000 / cap - 1.5) return; // límite opcional (batería en pantallas 90/120 Hz); 0 = sin límite
      const delta = Math.max(0.01, now - last); // el timestamp de rAF puede ser anterior a performance.now(): nunca dt ≤ 0
      last = now;
      this.lastDelta = delta;
      const dt = Math.min(0.05, delta / 1000);
      this.frame(dt);
    };
    this.raf = requestAnimationFrame(loop);
  }

  private frame(dt: number) {
    if (!(dt > 0)) dt = 1 / 240;
    const t0 = performance.now();
    this.renderer.info.reset();
    this.time += dt;
    shared.uTime.value = this.time;
    if (this.story === "finale" || this.story === "end") { this.frameFinale(dt, t0); return; }
    const p = this.player;
    const sp = this.story, cine = sp === "intro" && this.storyStarted;
    if (this.storyStarted) this.storyT += dt;

    // entrada
    const k = this.keys;
    const hub = this.input;
    hub.pollPad(dt, this.locked); // mando (solo cuesta algo si hay uno conectado)
    if (this.locked) { // cámara táctil/mando: se consume UNA vez por frame (aceleración + suavizado mínimo)
      hub.consumeLook(dt);
      if (!cine && (hub.dYaw !== 0 || hub.dPitch !== 0)) { this.yaw += hub.dYaw; this.pitch = clamp(this.pitch + hub.dPitch, -1.45, 1.45); this.lookT = this.time; }
    }
    // en bici la cámara va detrás: sigue poco a poco el rumbo mientras no la muevas tú (y con la bici parada no se mueve)
    if (p.riding && p.rideT >= 1 && this.locked && !cine && p.bv > 1 && this.time - this.lookT > 1.2) this.yaw += wrapPi(p.heading + Math.PI - this.yaw) * (1 - Math.exp(-2.2 * Math.min(1, p.bv / 4) * dt));
    // teclado + analógico (táctil/mando): con solo teclado, hub.* vale 0 y el resultado es idéntico al de siempre
    const kf = (k.has("KeyW") || k.has("ArrowUp") ? 1 : 0) - (k.has("KeyS") || k.has("ArrowDown") ? 1 : 0);
    const kr = (k.has("KeyD") || k.has("ArrowRight") ? 1 : 0) - (k.has("KeyA") || k.has("ArrowLeft") ? 1 : 0);
    const f = hub.touchF === 0 && hub.padF === 0 ? kf : clamp(kf + hub.touchF + hub.padF, -1, 1);
    const r = hub.touchR === 0 && hub.padR === 0 ? kr : clamp(kr + hub.touchR + hub.padR, -1, 1);
    const inp = this.inp;
    const still = this.storyStarted && sp !== "play"; // cinemáticas, recuerdos y derrumbe: sin entrada de movimiento (solo se puede mirar)
    inp.f = still ? 0 : f; inp.r = still ? 0 : r; inp.sprint = !still && (k.has("ShiftLeft") || k.has("ShiftRight") || hub.touchSprint || hub.padSprint);
    inp.jump = !still && (k.has("Space") || hub.jumpHeld); inp.jumpPressed = !still && this.jumpPressed;
    inp.crouch = !still && (k.has("KeyC") || k.has("ControlLeft") || hub.crouchHeld); inp.crouchPressed = !still && this.crouchPressed;
    inp.yaw = this.yaw; inp.pitch = this.pitch;
    this.jumpPressed = false; this.crouchPressed = false; hub.jumpLatch = false; hub.crouchLatch = false;

    if (this.attract) this.yaw += dt * 0.06;
    if (this.locked && !cine) {
      if (this.flying && sp === "play") this.flyStep(dt, inp);
      else {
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
        if (this.world.outside(p.pos)) { this.parkBike(); p.respawn(this.lastSafe, this.yaw); } // último recurso: físicamente no se puede salir del recinto
      }
      if (sp === "play") this.checkBeacons();
      // contexto para la UI táctil (solo resalta) + háptica de wallrun
      let bits = 0;
      if (p.mode === "wallrun") bits = CTX_WALL;
      else if (p.mode === "move" && !p.onGround && p.vel.y < -7) bits = CTX_FALL;
      else if (p.mode === "move" && p.onGround && p.sprinting && p.speed > 6.8) bits = CTX_RUN;
      hub.ctx = bits; this.ui?.setContext(bits);
      if (p.mode === "wallrun" && this.prevMode !== "wallrun") hub.haptic("wall");
      this.prevMode = p.mode;
    }

    if (!cine) this.syncBike();
    if (cine) this.stepIntro(dt);
    else {
      if (sp === "memory") this.stepMemory(dt);
      else if (sp === "collapse") this.stepCollapse(dt);
      this.body.update(dt, p, this.yaw, this.pitch, this.fp || this.handoff > 0.33, this.time);
      this.updateCamera(dt, inp);
    }
    this.camera.updateMatrixWorld();
    this.puffs.update(dt);
    this.emitMovementDust(dt);
    for (const b of this.blimps) {
      b.a += b.s * dt;
      b.g.position.set(b.cx + Math.cos(b.a) * b.r, b.y + Math.sin(this.time * 0.2 + b.r) * 3, b.cz + Math.sin(b.a) * b.r);
      b.g.rotation.y = -b.a + (b.s > 0 ? 0 : Math.PI);
      b.g.updateMatrix(); b.g.updateMatrixWorld(true);
    }

    this.applyEnv();
    this.updateLights();
    this.sky.position.copy(this.camera.position);
    if (!this.scene.matrixWorldAutoUpdate) { // solo lo dinámico: cielo, jugador, bufanda, sol, hemisferio y partículas
      this.sky.updateMatrixWorld(); this.body.root.updateMatrixWorld(); this.body.scarf.updateMatrixWorld();
      this.sun.updateMatrixWorld(); this.sun.target.updateMatrixWorld(); this.sun2.updateMatrixWorld(); this.sun2.target.updateMatrixWorld(); this.hemi.updateMatrixWorld();
      this.puffs.points.updateMatrixWorld(); this.motes.points.updateMatrixWorld();
    }
    this.motes.mat.uniforms.uCam.value.copy(this.camera.position);

    const wc = this.wcfg;
    wc.view = this.cur.view; wc.mid = this.cur.mid; wc.detail = this.cur.detail; wc.cables = this.tier.cables; wc.night = this.envCur.night; wc.fogDen = this.fog.density;
    this.world.update(this.camera.position, wc);
    this.renderShadows();
    if (this.world.fx && !this.world.hideFx) this.world.fx.traffic.geometry.setDrawRange(0, Math.floor(this.tier.traffic * 2800) & ~1);

    this.updatePost(dt);
    this.updateAudio(dt);
    this.updateHud(dt);

    this.post.render(this.scene, this.camera, dt, 1.2);

    const info = this.renderer.info.render;
    this.perf.frame(this.lastDelta, performance.now() - t0, info.calls, info.triangles, dt);
    const st = this.perf.stats;
    st.chunksVisible = this.world.stats.visible; st.chunksTotal = this.world.stats.chunks;
  }
  private inp: Inp = { f: 0, r: 0, sprint: false, jump: false, jumpPressed: false, crouch: false, crouchPressed: false, yaw: 0, pitch: 0 } as Inp;
  private wcfg = { view: 1250, mid: 280, detail: 260, cables: true, night: 0, fogDen: 0 };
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
    p.sharp = 0.45;
    p.rays = c.rays ? 0.55 * e.scat * (0.6 + 0.4 * (1 - e.night)) * (e.night > 0.5 ? 0.2 : 1) : 0;
    // posición del sol en pantalla (para los haces de luz)
    const v = this.tmpV.copy(this.sunDir).multiplyScalar(800).add(this.camera.position).project(this.camera);
    this.camera.getWorldDirection(this.tmpV2);
    const front = clamp(this.tmpV2.dot(this.sunDir) * 3.0 - 0.2, 0, 1);
    p.sun.set(v.x * 0.5 + 0.5, v.y * 0.5 + 0.5, front * clamp(e.elev * 12 + 0.3, 0, 1));
    void dt;
  }

  /**
   * Coloca una cascada de sombra: centro ajustado a la rejilla de texels (sin parpadeo) y profundidad que abarca TODO el volumen del mapa
   * a lo largo del rayo del sol. Con el sol bajo, una torre de 100 m proyecta >700 m de sombra y el emisor puede estar a >1 km:
   * el near/far fijo anterior (luz a 320 m) recortaba esas torres y sus sombras salían cortadas.
   */
  private fitShadow(light: THREE.DirectionalLight, ex: number, tgt: THREE.Vector3, L: THREE.Vector3, biasWorld: number) {
    const texel = (2 * ex) / this.tier.shadow;
    const right = this.tmpR.set(0, 1, 0).cross(L).normalize();
    const up2 = this.tmpU.crossVectors(L, right).normalize();
    const tx = Math.round(tgt.dot(right) / texel) * texel;
    const ty = Math.round(tgt.dot(up2) / texel) * texel;
    const tz = tgt.dot(L);
    const t = right.multiplyScalar(tx).add(up2.multiplyScalar(ty)).add(this.tmpV.copy(L).multiplyScalar(tz));
    const B = MAP_HALF + 40, YM = 330;
    const ax = (p: number, d: number, lo: number, hi: number) => (d > 1e-6 ? (hi - p) / d : d < -1e-6 ? (lo - p) / d : Infinity);
    const exit = (dx: number, dy: number, dz: number) => Math.min(ax(t.x, dx, -B, B), ax(t.y, dy, 0, YM), ax(t.z, dz, -B, B));
    const toSun = clamp(exit(L.x, L.y, L.z), 80, 4500), toBack = clamp(exit(-L.x, -L.y, -L.z), 80, 4500);
    const dl = toSun + 30, far = dl + toBack + 30;
    light.target.position.copy(t);
    light.position.copy(t).addScaledVector(L, dl);
    const c = light.shadow.camera;
    c.near = 1; c.far = far; c.updateProjectionMatrix();
    light.shadow.bias = -biasWorld / (far - 1); // sesgo constante en METROS aunque cambie el rango de profundidad
    light.target.updateMatrixWorld(); light.updateMatrixWorld();
  }

  private updateLights() {
    const tgt = this.player.pos, L = this.sunDir;
    if (!this.shadowsOn) {
      this.sun.target.position.copy(tgt);
      this.sun.position.copy(tgt).addScaledVector(L, 320);
      this.sun.target.updateMatrixWorld();
    } else {
      const ex = this.tier.extent, fx = ex * 5;
      this.shDirtyN = !this.shValidN || this.shSunN.distanceToSquared(L) > 2e-7 || Math.hypot(tgt.x - this.shCN.x, tgt.z - this.shCN.z) > ex * 0.3;
      if (this.shDirtyN) {
        this.fitShadow(this.sun, ex, tgt, L, 0.28);
        this.shCN.copy(tgt); this.shSunN.copy(L); this.shValidN = true;
        this.perf.stats.shadowUpdates++;
      }
      this.shDirtyF = !this.shValidF || this.shSunF.distanceToSquared(L) > 2e-5 || Math.hypot(tgt.x - this.shCF.x, tgt.z - this.shCF.z) > fx * 0.2;
      if (this.shDirtyF) {
        this.fitShadow(this.sun2, fx, tgt, L, 0.9);
        this.shCF.copy(tgt); this.shSunF.copy(L); this.shValidF = true;
      }
    }
    // sombra analítica del jugador (cápsula contra el sol): barata, siempre dinámica, independiente del shadow map cacheado
    const p = this.player, low = p.mode === "slide" || p.mode === "roll" || p.crouching;
    shared.uCapA.value.set(p.pos.x, p.pos.y + 0.32, p.pos.z);
    shared.uCapB.value.set(p.pos.x, p.pos.y + (low ? 0.75 : 1.5), p.pos.z);
    if (this.story === "intro" && this.storyStarted) { // tumbado: cápsula horizontal; sentado/en cuclillas: baja
      const r = this.introRise, fx = -Math.sin(this.baseYaw), fz = -Math.cos(this.baseYaw);
      if (r < 0.7) { shared.uCapA.value.set(p.pos.x + fx * 0.9, 0.28, p.pos.z + fz * 0.9); shared.uCapB.value.set(p.pos.x - fx * 0.55, 0.28, p.pos.z - fz * 0.55); }
      else shared.uCapB.value.set(p.pos.x, p.pos.y + (r < 1.5 ? 0.6 : r < 2.5 ? 0.85 : 1.5), p.pos.z);
    }
    shared.uCapR.value = this.envCur.sunI * (this.envCur.elev > -0.02 ? 1 : 0) > 0.05 ? 0.3 : 0;
  }

  /**
   * Pase de sombras cacheado con emisores propios: three lo ejecuta dentro de renderer.render (ahí existe el estado de render); lo envolvemos
   * para que, SOLO cuando toca redibujar, entren todos los chunks que proyectan sombra, vea o no la cámara, y luego se restauren sus flags.
   */
  private hookShadowPass() {
    const sm = this.renderer.shadowMap;
    const orig = sm.render.bind(sm);
    sm.render = (lights, scene, camera) => {
      if (!sm.needsUpdate) { orig(lights, scene, camera); return; }
      this.world.beginShadowPass();
      orig(lights, scene, camera);
      this.world.endShadowPass();
    };
  }
  private renderShadows() {
    if (!this.shadowsOn || (!this.shDirtyN && !this.shDirtyF)) return;
    this.sun.shadow.needsUpdate = this.shDirtyN; this.sun2.shadow.needsUpdate = this.shDirtyF;
    this.renderer.shadowMap.needsUpdate = true;
    this.shDirtyN = this.shDirtyF = false;
  }

  // ------------------------------------------------------------------ vuelo (SOLO PARA PRUEBAS; temporal: se quitará)
  private flying = false;
  /** Opción del menú: volar sin colisión con los controles de siempre (mirar = rumbo, saltar = subir, agacharse = bajar, sprint = más rápido). */
  setFly(on: boolean) {
    if (on === this.flying) return;
    if (on && this.player.riding) { this.parkBike(); this.player.dismount(); } // volar a pie: la bici se queda donde está
    this.flying = on;
    if (!on && this.storyStarted && (this.story === "play" || this.story === "memory")) this.landFromFly();
    this.redraw = true;
  }
  private flyStep(dt: number, inp: Inp) {
    const p = this.player, cp = Math.cos(this.pitch);
    const fx = -Math.sin(this.yaw) * cp, fy = Math.sin(this.pitch), fz = -Math.cos(this.yaw) * cp;
    const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    let dx = fx * inp.f + rx * inp.r, dy = fy * inp.f + ((inp.jump ? 1 : 0) - (inp.crouch ? 1 : 0)), dz = fz * inp.f + rz * inp.r;
    const l = Math.hypot(dx, dy, dz);
    if (l > 1) { dx /= l; dy /= l; dz /= l; }
    const sp = inp.sprint ? 70 : 20, k = 1 - Math.exp(-7 * dt);
    p.vel.x += (dx * sp - p.vel.x) * k; p.vel.y += (dy * sp - p.vel.y) * k; p.vel.z += (dz * sp - p.vel.z) * k;
    p.pos.addScaledVector(p.vel, dt);
    this.world.contain(p.pos, p.vel, 0.32); // el muro del mapa sigue siendo el límite
    if (p.pos.y < 0.02) { p.pos.y = 0.02; if (p.vel.y < 0) p.vel.y = 0; }
    if (p.pos.y > 420) { p.pos.y = 420; if (p.vel.y > 0) p.vel.y = 0; }
    p.mode = "move"; p.onGround = false; p.crouching = false; p.sprinting = false; p.h = 1.8;
    p.speed = Math.hypot(p.vel.x, p.vel.z);
    inp.jumpPressed = false; inp.crouchPressed = false;
  }
  /** Al apagar el vuelo: el jugador queda de pie en el punto libre más cercano (suelo o azotea justo debajo), sin caer ni dentro de un edificio. */
  private landFromFly() {
    const p = this.player;
    this.world.safeSpot(p.pos, this.tmpV);
    p.respawn(this.tmpV, this.yaw);
    p.pos.copy(this.tmpV);
    this.lastSafe.copy(this.tmpV);
    this.pivotY = 0; this.camDist = Math.min(this.camDist, 3);
    p.onGround = true; // aterrizaje directo: sin impacto ni «voltereta»
  }

  // ------------------------------------------------------------------ cámara
  private updateCamera(dt: number, inp: Inp) {
    const p = this.player, cam = this.camera;
    const low = p.mode === "slide" || p.mode === "roll" || p.crouching;
    const eye = low ? 0.95 : 1.58;
    const target = p.pos.y + eye;
    if (this.pivotY === 0) this.pivotY = target;
    const ky = 1 - Math.exp(-(p.mode === "mantle" ? 11 : p.onGround ? 16 : 30) * dt);
    this.pivotY += (target - this.pivotY) * ky;

    // sacudida e impulso de aterrizaje (muelle amortiguado)
    this.shake = Math.max(0, this.shake - dt * 1.8);
    const sh = this.shake * this.shake;
    const sx = (Math.random() - 0.5) * sh * 0.1, sy = (Math.random() - 0.5) * sh * 0.1;
    this.dip += (0 - this.dip) * (1 - Math.exp(-9 * dt));

    // inclinación lateral
    const rollT = p.riding ? -p.lean * 0.25 : p.mode === "wallrun" && !p.wallClimb ? -p.wallSide * 0.16 : -inp.r * clamp(p.speed / 9, 0, 1) * 0.03;
    this.roll += (rollT - this.roll) * (1 - Math.exp(-8 * dt));

    // FOV por velocidad
    this.fovKick *= Math.exp(-5 * dt);
    const fovT = (this.fp ? 68 : 58) + 14 * clamp((p.speed - 5.5) / 5, 0, 1) + (p.vel.y < -14 ? 6 : 0) + this.fovKick;
    this.fov += (fovT - this.fov) * (1 - Math.exp(-4 * dt));
    if (Math.abs(cam.fov - this.fov) > 0.05) { cam.fov = this.fov; cam.updateProjectionMatrix(); if (this.post) this.updatePtScale(); }

    this.extraPitch = p.mode === "roll" ? -1.1 * Math.sin(p.rollP * Math.PI) : p.mode === "mantle" ? -(p.vault ? 0.05 : 0.1) * Math.sin(p.mantleP * Math.PI) : 0;
    const cp = clamp(this.pitch + this.extraPitch, -1.5, 1.5);
    cam.rotation.set(cp + sy - this.dip * 0.05, this.yaw + sx, this.roll, "YXZ");
    const cosP = Math.cos(this.pitch);
    const fx = -Math.sin(this.yaw) * cosP, fy = Math.sin(this.pitch), fz = -Math.cos(this.yaw) * cosP;

    if (this.fp) {
      this.body.headWorld(this.tmpV);
      this.bob += dt * p.speed * 1.25;
      const bobY = p.onGround && p.mode === "move" && !p.riding ? Math.sin(this.bob * 2) * 0.012 * clamp(p.speed / 6, 0, 1.4) : 0;
      cam.position.set(this.tmpV.x, this.tmpV.y + bobY - this.dip * 0.25, this.tmpV.z);
    } else {
      const px = p.pos.x, pz = p.pos.z, py = this.pivotY;
      const desired = (3.9 + clamp(p.speed, 0, 10) * 0.1) * this.zoom;
      // evitar atravesar muros
      let dist = desired;
      const w = this.world;
      for (let t = 0.5; t <= desired && !this.flying; t += 0.3) {
        const cx = px - fx * t, cy = py - fy * t, cz = pz - fz * t;
        if (cy < 0.25 || w.query(cx - 0.18, cy - 0.18, cz - 0.18, cx + 0.18, cy + 0.18, cz + 0.18, this.qbuf) > 0) { dist = Math.max(0.6, t - 0.35); break; }
      }
      this.camDist += (dist - this.camDist) * (dist < this.camDist ? 1 : 1 - Math.exp(-3 * dt));
      const rx = Math.cos(this.yaw) * 0.5 * Math.min(1, this.camDist / 2), rz = -Math.sin(this.yaw) * 0.5 * Math.min(1, this.camDist / 2);
      cam.position.set(px - fx * this.camDist + rx, Math.max(0.3, py - fy * this.camDist + 0.18 - this.dip * 0.35), pz - fz * this.camDist + rz);
    }
    if (this.handoff > 0) { // transición de la cinemática al juego: mezcla del ojo (1ª persona) a la cámara de siempre
      this.handoff = Math.max(0, this.handoff - dt / 1.6);
      const w = sm01(this.handoff);
      this.body.headWorld(this.tmpV);
      cam.position.lerp(this.tmpV2.copy(this.tmpV), w);
    }
    // el near plane nunca puede cortar un muro (se vería el interior hueco): esfera de seguridad = esquina del near plane + margen
    const th = Math.tan((cam.fov * Math.PI) / 360);
    if (!this.flying) this.world.clearCamera(cam.position, cam.near * Math.sqrt(1 + th * th * (1 + cam.aspect * cam.aspect)) + 0.04);
    this.world.contain(cam.position, null, 0.5); // la cámara tampoco puede salir del muro (ni asomarse a lo que hay detrás)
    this.body.fpClear(cam.position, this.fpHide(cam)); // 1ª persona: lo que quede pegado al ojo no se dibuja (ni enorme ni cortado por el plano cercano)
  }

  // ------------------------------------------------------------------ miradores
  /** Faros descubiertos (única fuente de verdad: marcador, letrero grande, número de recuerdo y audio salen de aquí). */
  private foundCount = 0;
  private checkBeacons() {
    const p = this.player.pos;
    for (const b of this.world.beacons) {
      if (b.found) continue;
      if (Math.hypot(b.pos.x - p.x, b.pos.z - p.z) < 7 && p.y > b.pos.y - 3 && p.y < b.pos.y + 8) {
        b.found = true;
        this.foundCount++; // el faro n-ésimo que se descubre (sea cual sea) da el recuerdo n
        this.hud.found = this.foundCount;
        (b.mat.uniforms.uColor.value as THREE.Color).set(0.25, 0.9, 1.0);
        this.audio?.discover(); this.input.haptic("discover");
        this.beginMemory(this.foundCount, b.name);
        return; // un recuerdo cada vez: el modo cambia a «memory» y esta función no vuelve a correr hasta que termine
      }
    }
  }

  // ------------------------------------------------------------------ historia: introducción, recuerdos, derrumbe y final
  /** Cinemática inicial: se tumba en mitad de la calle, abre los ojos, mira a su alrededor, se incorpora y queda de pie. Todo es la misma malla del jugador en 1ª persona. */
  private introDir = new IntroDirector();
  private stepIntro(dt: number) {
    const t = this.storyT, p = this.player;
    if (this.baseYaw === 0) this.baseYaw = this.world.spawnYaw;
    const f = this.introDir.frame(t, dt);
    this.introRise = f.rise;
    p.pos.copy(this.world.spawn); p.vel.set(0, 0, 0);
    this.body.cine(p.pos, this.baseYaw, f.pose);
    this.fp = true;
    this.yaw = this.baseYaw + f.yaw; this.pitch = f.pitch;
    const cam = this.camera;
    this.body.headWorld(this.tmpV);
    cam.position.copy(this.tmpV);
    cam.rotation.set(f.pitch, this.yaw, f.roll, "YXZ");
    if (Math.abs(cam.fov - f.fov) > 0.0005) { cam.fov = f.fov; this.fov = f.fov; cam.updateProjectionMatrix(); this.updatePtScale(); }
    this.body.fpClear(cam.position, this.fpHide(cam));
    this.fx.setLids(f.eyes);
    this.post.p.defocus = f.defocus;
    this.post.p.vig = f.vig; // visión de túnel al despertar: se abre sola
    this.hush = f.hush;      // el sonido de la calle llega amortiguado y se despeja
    if (t >= INTRO_DUR) this.endIntro();
  }
  /** Distancia (m) bajo la cual una pieza del cuerpo tocaría el plano cercano en las esquinas de la pantalla: más cerca que esto no se dibuja. */
  private fpHide(cam: THREE.PerspectiveCamera) {
    const th = Math.tan((cam.fov * Math.PI) / 360);
    return cam.near * Math.sqrt(1 + th * th * (1 + cam.aspect * cam.aspect)) + 0.015;
  }
  private endIntro() {
    this.fx.setLids(null);
    this.post.p.defocus = 0; this.post.p.vig = 0.32; this.hush = 0;
    this.player.respawn(this.world.spawn, this.yaw);
    this.pitch = clamp(this.pitch, -0.3, 0.5);
    // el juego se libera sin ningún corte: la cámara parte exactamente del ojo y se aleja con una curva suave hasta su sitio de siempre
    this.fp = false; this.camDist = 3.9; this.handoff = 0.55; this.body.reveal(); // la cámara ya nace alejándose: cabeza y bufanda se ven desde el primer frame
    this.pivotY = 0;
    this.lastSafe.copy(this.world.spawn);
    this.setStory("play");
  }

  /** Un recuerdo corto por faro (el último, el faro del recuerdo, desencadena el derrumbe). */
  private beginMemory(n: number, name: string) {
    this.memN = n; this.memName = name;
    this.memFinal = n >= this.world.beacons.length;
    if (this.memFinal) setTimeout(() => void this.prepFinale(), 2600); // con el recuerdo ya casi opaco
    this.fx.loadMemory(Math.min(n, MEMORIES.length) - 1, this.world.beacons.length);
    this.audio?.memory();
    this.setStory("memory");
  }
  private stepMemory(dt: number) {
    const t = this.storyT, dur = this.memFinal ? 10.5 : 9;
    const a = kf(t, [[0.5, 0], [2.2, 0.96], [dur - 2.6, 0.96], [dur, 0]]);
    this.fx.setMemory(a, t / dur);
    if (this.memFinal) { // el mundo empieza a ceder detrás del recuerdo
      const u = clamp((t - 3.5) / (dur - 3.5), 0, 1);
      this.rumble = u * 0.5; this.shake = Math.max(this.shake, u * 0.35);
    }
    void dt;
    if (t >= dur) {
      this.fx.setMemory(0, 0);
      if (this.memFinal) this.beginCollapse();
      else {
        this.setStory("play");
        this.cb.onToast(`FARO ${this.memN}/${this.world.beacons.length}`, this.memName);
      }
    }
  }

  private beginCollapse() {
    this.world.setHideFx(true);
    for (const b of this.blimps) b.g.visible = false;
    COLLAPSE.uCollO.value.copy(this.player.pos);
    COLLAPSE.uColl.value.set(1, 900, 110, 30);
    this.beatT = 2.5;
    this.setStory("collapse");
  }
  private stepCollapse(dt: number) {
    const t = this.storyT, DUR = 17.5;
    const u = clamp(t / 15, 0, 1);
    COLLAPSE.uColl.value.y = 900 * Math.pow(1 - u, 1.25) - 140 * u;
    this.rumble = 0.5 + 0.5 * u;
    this.shake = Math.max(this.shake, 0.25 + 0.6 * u);
    this.fx.setWhite(sm01((t - 11.5) / 5.2));
    // polvo que sube alrededor
    if (Math.random() < 0.5) {
      const c = this.camera.position, a = Math.random() * 6.283, r = 3 + Math.random() * 14;
      this.puffs.spawn(c.x + Math.cos(a) * r, c.y - 2 + Math.random() * 6, c.z + Math.sin(a) * r, (Math.random() - 0.5) * 2, 1 + Math.random() * 3, (Math.random() - 0.5) * 2, 1.6 + Math.random(), 0.7 + Math.random() * 1.2, 0.3);
    }
    // el pitido se vuelve regular: el mismo compás que tendrá la máquina
    this.beatT -= dt;
    if (this.beatT <= 0) { this.beatT += 1.05; this.audio?.beep(0.1 + 0.12 * u, 0.3); }
    if (t >= DUR && !this.enteringFinale) { this.enteringFinale = true; void this.enterFinale(); }
  }

  /**
   * La habitación del hospital (escena aparte, ~10 shaders, textura de cielo y mapa de sombras) NO existe durante la partida: se crea y se
   * precompila cuando empieza el 12.º recuerdo (la pantalla ya está casi opaca y quedan ~25 s hasta el final), así no pesa en la carga
   * ni en la memoria de quien nunca llega al final.
   */
  private prepFinale(): Promise<void> {
    return (this.finalePrep ??= (async () => {
      const fin = this.finale = new Finale(this.shadowsOn);
      try { await this.renderer.compileAsync(fin.scene, this.camera); } catch { /* se compila en el primer frame */ }
      if (this.disposed) return;
      const cam = this.camera, pos = cam.position.clone(), rot = cam.rotation.clone(), fov = cam.fov;
      this.renderer.setRenderTarget(this.post.sceneRT);
      cam.position.copy(EYE); cam.rotation.set(0.1, YAW_FRONT, 0, "YXZ"); cam.updateMatrixWorld();
      if (this.shadowsOn) { fin.sun.shadow.needsUpdate = true; this.renderer.shadowMap.needsUpdate = true; }
      this.renderer.render(fin.scene, cam);
      this.renderer.setRenderTarget(null);
      cam.position.copy(pos); cam.rotation.copy(rot); cam.fov = fov; cam.updateMatrixWorld();
    })());
  }
  private finalePrep: Promise<void> | null = null;
  private enteringFinale = false;

  private async enterFinale() {
    await this.prepFinale(); // ya está lista (se preparó durante el recuerdo); si no, se prepara ahora
    if (this.disposed) return;
    COLLAPSE.uColl.value.x = 0;
    this.rumble = 0;
    const cam = this.camera;
    cam.fov = 62; cam.updateProjectionMatrix(); this.updatePtScale();
    const p = this.post.p;
    p.bloomI = 0.7; p.sat = 1.04; p.rays = 0; p.ca = 0; p.blur = 0; p.sharp = 0.3; p.vig = 0.4; p.defocus = 1; p.bias = 1.0; p.auto = 1;
    p.shadowTint.setRGB(0, 0.012, 0.03); p.highTint.setRGB(0.03, 0.012, -0.015);
    this.post.resetExposure();
    this.renderer.toneMappingExposure = 1.0;
    this.fx.setLids(0);
    this.beatT = 1.2;
    this.setStory("finale");
  }

  /** Cinemática final: abre los ojos en el hospital. Techo → máquina (izquierda) → atardecer en la ventana (derecha). Sin una sola frase. */
  private frameFinale(dt: number, t0: number) {
    const t = this.storyT += dt, fin = this.finale!;
    if (this.story === "end") {
      this.updateAudio(dt);
      if (t > 3 && !this.endShown) { this.endShown = true; this.fx.showEnd(); }
      return;
    }
    // un latido cada 1,05 s: el pitido y el pico en el monitor, a la vez
    this.beatT -= dt;
    if (this.beatT <= 0) { this.beatT += 1.05; this.audio?.beep(0.22, 0.12); fin.beat(); }
    this.hush = sm01(t / 2.5);
    this.fx.setWhite(1 - sm01(t / 1.8));
    const eyes = kf(t, [[5, 0], [6.8, 0.45], [7.5, 0.45], [7.9, 0.1], [8.4, 0.1], [11, 1]]);
    this.fx.setLids(eyes);
    this.post.p.defocus = kf(t, [[5, 1], [8, 0.9], [11, 0.5], [15, 0]]);
    // Mirada de persona: el guion (curvas con pausas largas) pasa por muelles con inercia —la cabeza arranca y llega sin tirones— y sobre
    // ella hay deriva orgánica lenta y respiración. Giro a la máquina (izquierda) y luego, pasando por el frente, a la ventana (derecha).
    const YM = (YAW_MACHINE + YAW_WINDOW) / 2;
    const gy = kf(t, [[0, YAW_FRONT], [14.5, YAW_FRONT], [20, YAW_MACHINE], [27, YAW_MACHINE], [31.5, YM], [36, YAW_WINDOW], [60, YAW_WINDOW]]);
    const gp = kf(t, [[0, 0.8], [8, 0.8], [13.8, 0.06], [14.5, 0.06], [20, PITCH_MACHINE], [27, PITCH_MACHINE], [36, PITCH_WINDOW], [60, PITCH_WINDOW]]);
    const gr = kf(t, [[14.5, 0], [20, -0.05], [27, -0.04], [36, 0], [60, 0]]);
    const S = this.finS;
    if (!S.init) { S.init = true; S.yaw.reset(gy); S.pitch.reset(gp); S.roll.reset(0); }
    const calm = 1 - Math.min(1, Math.abs(S.yaw.v) * 2.5 + Math.abs(S.pitch.v) * 2.5), dr = 0.006 + 0.01 * calm;
    const yaw = S.yaw.step(gy, dt) + drift(t, 2.1) * dr * 1.5;
    const pitch = S.pitch.step(gp, dt) + drift(t, 5.3) * dr + Math.sin(t * 1.5) * 0.0035; // respira: el cabeceo sube y baja apenas
    const roll = S.roll.step(gr, dt) + drift(t, 8.2) * 0.006;
    this.yaw = yaw; this.pitch = pitch;
    const cam = this.camera;
    // la cabeza gira alrededor del cuello, no del ojo: el ojo describe un arco corto (paralaje natural al mirar a un lado y a otro) y respira
    cam.rotation.set(pitch, yaw, roll, "YXZ");
    if (!this.finPivot) {
      const q0 = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.8, YAW_FRONT, 0, "YXZ"));
      this.finPivot = EYE.clone().sub(new THREE.Vector3(0, 0.07, -0.11).applyQuaternion(q0));
    }
    cam.position.copy(this.finPivot).add(this.tmpV.set(0, 0.07, -0.11).applyQuaternion(cam.quaternion));
    cam.position.y += Math.sin(t * 1.5) * 0.003;
    const fov = kf(t, [[0, 62], [33, 62], [52, 57]]);
    if (Math.abs(cam.fov - fov) > 0.0005) { cam.fov = fov; cam.updateProjectionMatrix(); this.updatePtScale(); }
    cam.updateMatrixWorld();
    // final: se funde a negro mientras la música sigue
    this.fx.setBlack(sm01((t - 50) / 6));
    this.post.p.time = this.time;
    fin.update(t, dt);
    this.updateAudio(dt);
    this.post.render(fin.scene, cam, dt, 1.2);
    const info = this.renderer.info.render;
    this.perf.frame(this.lastDelta, performance.now() - t0, info.calls, info.triangles, dt);
    if (t >= 57) { this.audio?.fadeOut(9); this.setStory("end"); this.endShown = false; }
  }
  private endShown = false;
  private finPivot: THREE.Vector3 | null = null;
  private finS = { init: false, yaw: new Spring(4.4, 0.9), pitch: new Spring(4.4, 0.9), roll: new Spring(3.5, 1) };

  /** Mide la apertura del espacio (calle ancha vs cañón de torres) con 8 consultas AABB baratas a ~6 Hz. */
  private probeSpace() {
    const p = this.player.pos, w = this.world, y0 = p.y + 1.0, y1 = p.y + 2.2;
    let sum = 0, minL = 30, minR = 30;
    const D = PROBE_D, dirs = PROBE_DIRS;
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
    if (this.probeAcc > 0.16) { this.probeAcc = 0; if (this.story !== "finale" && this.story !== "end") this.probeSpace(); }
    const p = this.player;
    let target: [number, number, number] | null = null;
    let best = 1e9;
    for (const b of this.world.beacons) {
      if (b.found) continue;
      const d = b.pos.distanceTo(p.pos);
      if (d < best) { best = d; const t = this.tgtArr; t[0] = b.pos.x; t[1] = b.pos.y + 4; t[2] = b.pos.z; target = t; }
    }
    const cosP = Math.cos(this.pitch);
    const s = this.audioState;
    s.speed = p.riding ? Math.min(p.speed, 6.4) : p.speed; s.height = p.pos.y; // en bici la música reacciona como al caminar rápido: la bici no la acelera
    s.bikeOn = p.riding && p.rideT >= 1; s.bikeV = p.speed; s.bikePedal = p.pedalling; s.bikeBrake = p.braking; s.pitch = this.pitch; s.onGround = p.onGround; s.sliding = p.mode === "slide"; s.wall = p.mode === "wallrun"; s.sprint = p.sprinting;
    s.pos[0] = this.camera.position.x; s.pos[1] = this.camera.position.y; s.pos[2] = this.camera.position.z;
    s.fwd[0] = -Math.sin(this.yaw) * cosP; s.fwd[1] = Math.sin(this.pitch); s.fwd[2] = -Math.cos(this.yaw) * cosP;
    s.target = target; s.vy = p.vel.y; s.open = this.openness; s.canyon = this.canyon; s.surface = this.surface(); s.night = this.envCur.night;
    s.env = this.envIdx; s.found = this.hud.total ? this.hud.found / this.hud.total : 0; s.near = target ? clamp(1 - (best - 40) / 260, 0, 1) : 0;
    s.vel[0] = p.vel.x; s.vel[1] = p.vel.y; s.vel[2] = p.vel.z; s.yaw = this.yaw;
    s.beepAuto = this.story === "play" || this.story === "memory" || this.story === "intro"; s.rumble = this.rumble; s.hush = this.hush;
    if (this.story === "finale" || this.story === "end") { // hospital: nada se mueve; solo la máquina y la música
      s.speed = 0; s.height = 0; s.onGround = true; s.sliding = s.wall = s.sprint = false; s.vy = 0; s.vel[0] = s.vel[1] = s.vel[2] = 0;
      s.target = null; s.near = 0; s.open = 0.35; s.canyon = 0; s.surface = 1; s.night = 0; s.env = 0; s.found = 1;
      s.pos[0] = EYE.x; s.pos[1] = EYE.y; s.pos[2] = EYE.z;
    }
    this.audio.update(adt, s);
  }
  private probeAcc = 0;
  private audioState = {
    speed: 0, height: 0, pitch: 0, onGround: true, sliding: false, wall: false, sprint: false,
    pos: [0, 0, 0] as [number, number, number], fwd: [0, 0, -1] as [number, number, number], target: null as [number, number, number] | null,
    vy: 0, open: 0.6, canyon: 0.2, surface: 0, night: 0, vel: [0, 0, 0] as [number, number, number], yaw: 0, env: 0, found: 0, near: 0,
    beepAuto: true, rumble: 0, hush: 0, bikeOn: false, bikeV: 0, bikePedal: false, bikeBrake: false,
  };

  private updateHud(dt: number) {
    const h = this.hud, p = this.player;
    h.speed = p.speed; h.height = p.pos.y;
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    h.heading = ((Math.atan2(fx, -fz) * 180) / Math.PI + 360) % 360;
    h.mode = this.flying ? "vuelo · pruebas" : p.riding ? (p.braking ? "bicicleta · frenando" : "bicicleta") : p.mode === "move" ? (p.onGround ? (p.crouching ? "agachado" : p.sprinting ? "sprint" : p.speed > 0.5 ? "carrera" : "quieto") : "aire") : p.mode === "wallrun" ? (p.wallClimb ? "trepa de pared" : "carrera en pared") : p.mode === "slide" ? "deslizamiento" : p.mode === "roll" ? "voltereta" : "trepa";
    h.envName = ENVS[this.envIdx].name;
    h.fp = this.fp;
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
      h.targetDist = bd; h.targetName = h.found >= h.total - 1 ? "Faro del recuerdo" : best.name;
    } else { h.targetDist = -1; h.targetName = ""; }
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    window.removeEventListener("resize", this.onResize);
    window.visualViewport?.removeEventListener("resize", this.onResize);
    window.removeEventListener("orientationchange", this.onOrient);
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.renderer?.domElement.removeEventListener("webglcontextlost", this.onCtxLost);
    this.renderer?.domElement.removeEventListener("webglcontextrestored", this.onCtxRestored);
    cancelAnimationFrame(this.rsRaf); for (const t of this.rsT) clearTimeout(t);
    this.input.detachPad(); this.input.actions = null; this.ui = null;
    document.removeEventListener("pointerlockchange", this.onLockChange);
    document.removeEventListener("mousemove", this.onMouse);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("wheel", this.onWheel);
    window.removeEventListener("blur", this.onBlur);
    if (document.pointerLockElement === this.container) document.exitPointerLock();
    this.fx?.dispose(); this.finale?.dispose();
    this.audio?.ctx.close().catch(() => {});
    this.post?.dispose();
    this.envRT?.dispose(); this.pmrem?.dispose();
    this.renderer?.dispose();
    this.renderer?.forceContextLoss(); // libera la memoria de GPU al instante (reinicios / cambio de calidad sin fugas de contextos)
    this.renderer?.domElement.remove();
  }
}
