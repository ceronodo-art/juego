/**
 * Niveles de calidad + gobernador adaptativo.
 *
 * El gobernador recorre una ESCALERA ordenada de lo que menos se nota a lo que más:
 *   rayos de luz → aberración/motion blur → resolución interna → bloom → detalle cercano → LOD de shader
 *   → sombras reales → distancia de vista.
 * Con histéresis: baja tras 2 ventanas (~2 s) malas, sube tras 6 ventanas buenas (~6 s) y
 * "recuerda" los escalones que fallaron (los bloquea 40 s) para no oscilar.
 */
export type TierId = "low" | "medium" | "high" | "ultra";
export type QualityId = TierId | "auto";

export interface Tier {
  dpr: number;       // tope del pixel ratio del canvas de salida
  view: number;      // distancia de vista (m)
  shadow: number;    // tamaño del shadow map (0 = sin sombras reales)
  extent: number;    // semi-extensión (m) del shadow map cacheado
  samples: number;   // MSAA del render target HDR
  bloom: number;     // niveles de la cadena de bloom (0 = off)
  rays: boolean;     // haces de luz en espacio de pantalla
  fx: boolean;       // aberración cromática + desenfoque radial de velocidad
  motes: number;     // partículas de polvo flotante (GPU)
  detail: number;    // distancia (m) a la que se dibuja el detalle cercano (AC, tuberías, antenas…)
  mid: number;       // distancia (m) donde empieza el anillo de materiales simplificados
  traffic: number;   // fracción de coches lejanos
  cables: boolean;
}

export const TIERS: Record<TierId, Tier> = {
  low:    { dpr: 1,    view: 480,  shadow: 0,    extent: 0,   samples: 0, bloom: 0, rays: false, fx: false, motes: 0,   detail: 80,  mid: 130, traffic: 0.35, cables: false },
  medium: { dpr: 1.25, view: 800,  shadow: 1024, extent: 64,  samples: 2, bloom: 3, rays: false, fx: false, motes: 140, detail: 160, mid: 210, traffic: 0.6,  cables: true },
  high:   { dpr: 1.75, view: 1250, shadow: 2048, extent: 92,  samples: 4, bloom: 4, rays: true,  fx: true,  motes: 260, detail: 260, mid: 280, traffic: 1,    cables: true },
  ultra:  { dpr: 2,    view: 1500, shadow: 2048, extent: 120, samples: 4, bloom: 4, rays: true,  fx: true,  motes: 380, detail: 360, mid: 340, traffic: 1,    cables: true },
};

export interface Step {
  scale: number;   // escala de resolución interna
  rays: boolean; fx: boolean;
  bloomCut: number; // niveles de bloom que se recortan
  motes: number;   // multiplicador
  detail: number;  // multiplicador de distancia de detalle
  mid: number;     // multiplicador del anillo cercano (más bajo = shader simple antes)
  shadow: boolean;
  view: number;
}

export const LADDER: Step[] = [
  { scale: 1.0,  rays: true,  fx: true,  bloomCut: 0, motes: 1,   detail: 1,    mid: 1,   shadow: true,  view: 1 },
  { scale: 1.0,  rays: false, fx: true,  bloomCut: 0, motes: 0.6, detail: 1,    mid: 1,   shadow: true,  view: 1 },
  { scale: 0.9,  rays: false, fx: false, bloomCut: 0, motes: 0.5, detail: 1,    mid: 1,   shadow: true,  view: 1 },
  { scale: 0.8,  rays: false, fx: false, bloomCut: 1, motes: 0.4, detail: 0.85, mid: 1,   shadow: true,  view: 1 },
  { scale: 0.75, rays: false, fx: false, bloomCut: 1, motes: 0.3, detail: 0.65, mid: 0.85, shadow: true,  view: 1 },
  { scale: 0.7,  rays: false, fx: false, bloomCut: 2, motes: 0.2, detail: 0.5,  mid: 0.7, shadow: true,  view: 0.9 },
  { scale: 0.65, rays: false, fx: false, bloomCut: 2, motes: 0,   detail: 0.4,  mid: 0.6, shadow: false, view: 0.85 },
  { scale: 0.6,  rays: false, fx: false, bloomCut: 3, motes: 0,   detail: 0.3,  mid: 0.5, shadow: false, view: 0.75 },
  { scale: 0.5,  rays: false, fx: false, bloomCut: 4, motes: 0,   detail: 0.2,  mid: 0.4, shadow: false, view: 0.62 },
];

export interface GovEvent { dir: number; step: number; reason: string }

export class Governor {
  step = 0;
  maxStep: number;
  enabled = true;
  budget = 1000 / 60;
  private win = new Float32Array(60);
  private wk = new Float32Array(60);
  private tmp = new Float32Array(60);
  private n = 0;
  private bad = 0;
  private good = 0;
  private lastUp = -99;
  private lastChange = -99;
  private lock = new Float64Array(LADDER.length);
  readonly ev: GovEvent = { dir: 0, step: 0, reason: "" };
  log: string[] = [];

  constructor(maxStep: number, startStep = 0) {
    this.maxStep = Math.min(maxStep, LADDER.length - 1);
    this.step = Math.min(startStep, this.maxStep);
  }

  private p90(a: Float32Array, n: number) {
    for (let i = 0; i < n; i++) this.tmp[i] = a[i];
    const s = this.tmp.subarray(0, n).sort();
    return s[Math.min(n - 1, Math.floor(0.9 * n))];
  }

  /** frameMs = delta de rAF; workMs = max(CPU hilo principal, GPU) del propio frame. Devuelve 0 / +1 / -1 (calidad sube / baja). */
  push(frameMs: number, workMs: number, now: number): number {
    if (!this.enabled) return 0;
    // se ignoran frames anómalos (cambio de pestaña, pausa)
    if (frameMs > 250) { this.n = 0; return 0; }
    this.win[this.n] = frameMs; this.wk[this.n] = workMs; this.n++;
    if (this.n < this.win.length) return 0;
    this.n = 0;
    const f90 = this.p90(this.win, this.win.length);
    const w90 = this.p90(this.wk, this.wk.length);
    const B = this.budget;
    if (now - this.lastChange < 2.5) { this.bad = this.good = 0; return 0; }
    if (f90 > B * 1.22) {
      this.bad++; this.good = 0;
      if (this.bad >= 2 || f90 > B * 2.2) {
        this.bad = 0;
        if (this.step < this.maxStep) {
          // si justo subimos y falló: bloquear ese escalón
          if (now - this.lastUp < 10) this.lock[this.step] = now + 40;
          this.step += f90 > B * 2.6 && this.step + 1 < this.maxStep ? 2 : 1;
          this.step = Math.min(this.step, this.maxStep);
          this.lastChange = now;
          this.ev.dir = -1; this.ev.step = this.step; this.ev.reason = `p90 ${f90.toFixed(1)}ms > ${(B * 1.22).toFixed(1)}`;
          this.log.push(`t=${now.toFixed(1)} ↓ step ${this.step} (${this.ev.reason})`);
          return -1;
        }
      }
    } else if (f90 < B * 1.12 && w90 < B * 0.72) {
      this.good++; this.bad = 0;
      if (this.good >= 6 && this.step > 0 && this.lock[this.step - 1] < now) {
        this.good = 0;
        this.step--; this.lastChange = now; this.lastUp = now;
        this.ev.dir = 1; this.ev.step = this.step; this.ev.reason = `p90 ${f90.toFixed(1)}ms, trabajo ${w90.toFixed(1)}ms`;
        this.log.push(`t=${now.toFixed(1)} ↑ step ${this.step} (${this.ev.reason})`);
        return 1;
      }
    } else { this.bad = 0; this.good = Math.max(0, this.good - 1); }
    return 0;
  }
}

/** Heurística inicial para el modo automático (sin medir aún): arranca alto y el gobernador ajusta. */
export function guessTier(): TierId {
  const c = navigator.hardwareConcurrency || 4;
  const dpr = window.devicePixelRatio || 1;
  const mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  if (mobile || c <= 4) return "medium";
  if (c >= 12 && dpr <= 2) return "ultra";
  return "high";
}
