import type * as THREE from "three";

/**
 * Monitor de rendimiento sin asignaciones por frame.
 *  - anillos Float32Array para frame-time (rAF) y CPU del hilo principal (tiempo dentro de frame()).
 *  - percentiles p50/p95/p99 recalculados a 2 Hz (una sola copia+sort sobre un buffer preasignado).
 *  - tiempo GPU REAL con EXT_disjoint_timer_query_webgl2 cuando el navegador lo expone (consulta asíncrona:
 *    nunca se espera el resultado; se recoge uno o dos frames después => sin sincronización GPU→CPU bloqueante).
 *  - contadores de draw calls / triángulos / bytes subidos a la GPU por frame.
 */
export interface PerfStats {
  fps: number; ft50: number; ft95: number; ft99: number;
  cpu50: number; cpu95: number; cpuMean: number;
  gpuMs: number; gpuSupported: boolean;
  calls: number; tris: number; geoms: number; textures: number; programs: number;
  uploadKB: number; heapMB: number;
  res: number; step: number; tier: string; chunksVisible: number; chunksOccluded: number; chunksTotal: number;
  shadowUpdates: number; renderer: string; webgpu: boolean; frames: number;
}

const N = 512;

export class PerfMonitor {
  readonly stats: PerfStats = {
    fps: 0, ft50: 0, ft95: 0, ft99: 0, cpu50: 0, cpu95: 0, cpuMean: 0, gpuMs: 0, gpuSupported: false,
    calls: 0, tris: 0, geoms: 0, textures: 0, programs: 0, uploadKB: 0, heapMB: 0,
    res: 1, step: 0, tier: "", chunksVisible: 0, chunksOccluded: 0, chunksTotal: 0, shadowUpdates: 0, renderer: "", webgpu: false, frames: 0,
  };
  private ft = new Float32Array(N);
  private cpu = new Float32Array(N);
  private gpu = new Float32Array(64);
  private tmp = new Float32Array(N);
  private i = 0;
  private n = 0;
  private gi = 0;
  private gn = 0;
  private acc = 0;
  private callsAcc = 0;
  private trisAcc = 0;
  private upAcc = 0;
  private frameCnt = 0;
  uploadBytes = 0; // el motor lo incrementa en cada subida parcial
  shadowUpdates = 0;

  // GPU timer
  private gl: WebGL2RenderingContext | null = null;
  private ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null = null;
  private pool: (WebGLQuery | null)[] = [null, null, null, null];
  private inflight: boolean[] = [false, false, false, false];
  private qi = 0;
  private active = false;

  attach(renderer: THREE.WebGLRenderer) {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    this.gl = gl;
    try {
      const e = gl.getExtension("EXT_disjoint_timer_query_webgl2");
      if (e) { this.ext = e; this.stats.gpuSupported = true; }
    } catch { /* sin timer */ }
    try {
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      this.stats.renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : "WebGL2";
    } catch { this.stats.renderer = "WebGL2"; }
    this.stats.webgpu = typeof navigator !== "undefined" && "gpu" in navigator;
  }

  /** Contexto perdido/restaurado: las queries antiguas ya no existen. */
  resetGpu() { this.pool = [null, null, null, null]; this.inflight = [false, false, false, false]; this.active = false; this.gn = 0; this.gi = 0;
    if (this.gl) { try { this.ext = (this.gl.getExtension("EXT_disjoint_timer_query_webgl2") as typeof this.ext) ?? null; } catch { this.ext = null; } } // las extensiones hay que pedirlas de nuevo en el contexto restaurado
  }

  gpuBegin() {
    const gl = this.gl, e = this.ext;
    if (!gl || !e || this.active) return;
    const k = this.qi;
    if (this.inflight[k]) return; // pool agotado: se salta la medición de este frame
    let q = this.pool[k];
    if (!q) { q = gl.createQuery(); this.pool[k] = q; }
    if (!q) return;
    gl.beginQuery(e.TIME_ELAPSED_EXT, q);
    this.active = true;
  }
  gpuEnd() {
    const gl = this.gl, e = this.ext;
    if (!gl || !e || !this.active) return;
    gl.endQuery(e.TIME_ELAPSED_EXT);
    this.inflight[this.qi] = true;
    this.qi = (this.qi + 1) % this.pool.length;
    this.active = false;
  }
  private gpuPoll() {
    const gl = this.gl, e = this.ext;
    if (!gl || !e) return;
    const disjoint = gl.getParameter(e.GPU_DISJOINT_EXT);
    for (let k = 0; k < this.pool.length; k++) {
      const q = this.pool[k];
      if (!q || !this.inflight[k]) continue;
      if (gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) {
        if (!disjoint) {
          const ns = gl.getQueryParameter(q, gl.QUERY_RESULT) as number;
          this.gpu[this.gi] = ns / 1e6; this.gi = (this.gi + 1) & 63; if (this.gn < 64) this.gn++;
        }
        this.inflight[k] = false;
      }
    }
  }

  /** Llamar una vez por frame (después de renderizar). */
  frame(frameMs: number, cpuMs: number, calls: number, tris: number, dt: number) {
    this.ft[this.i] = frameMs; this.cpu[this.i] = cpuMs;
    this.i = (this.i + 1) % N; if (this.n < N) this.n++;
    this.callsAcc += calls; this.trisAcc += tris; this.upAcc += this.uploadBytes; this.uploadBytes = 0;
    this.frameCnt++;
    this.stats.frames++;
    if (this.ext) this.gpuPoll();
    this.acc += dt;
    if (this.acc >= 0.5) { this.acc = 0; this.compute(); }
  }

  private pct(src: Float32Array, n: number, p: number) {
    const t = this.tmp;
    for (let k = 0; k < n; k++) t[k] = src[k];
    // se ordena una vez por llamada; n ≤ 512 y solo a 2 Hz
    const s = t.subarray(0, n).sort();
    return s[Math.min(n - 1, Math.floor(p * n))];
  }
  private compute() {
    const s = this.stats, n = this.n;
    if (n < 4) return;
    const w = Math.min(n, 300);
    // las últimas `w` muestras en orden temporal no importan para percentiles
    const ftw = this.copyWin(this.ft, this.winF, w), cpw = this.copyWin(this.cpu, this.winC, w);
    s.ft50 = this.pct(ftw, w, 0.5); s.ft95 = this.pct(ftw, w, 0.95); s.ft99 = this.pct(ftw, w, 0.99);
    s.cpu50 = this.pct(cpw, w, 0.5); s.cpu95 = this.pct(cpw, w, 0.95);
    let m = 0, f = 0;
    for (let k = 0; k < w; k++) { m += cpw[k]; f += ftw[k]; }
    s.cpuMean = m / w; s.fps = 1000 / (f / w);
    if (this.gn > 0) { let g = 0; for (let k = 0; k < this.gn; k++) g += this.gpu[k]; s.gpuMs = g / this.gn; }
    const fc = Math.max(1, this.frameCnt);
    s.calls = this.callsAcc / fc; s.tris = this.trisAcc / fc; s.uploadKB = this.upAcc / fc / 1024;
    this.callsAcc = this.trisAcc = this.upAcc = 0; this.frameCnt = 0;
    const pm = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    s.heapMB = pm ? pm.usedJSHeapSize / 1048576 : 0;
    s.shadowUpdates = this.shadowUpdates;
  }
  private winF = new Float32Array(N);
  private winC = new Float32Array(N);
  private copyWin(src: Float32Array, dst: Float32Array, w: number) {
    for (let k = 0; k < w; k++) dst[k] = src[(this.i - 1 - k + N * 2) % N];
    return dst;
  }
}
