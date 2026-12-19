/**
 * Monitor de rendimiento mínimo para el panel F3: sin asignaciones por frame (anillos Float32Array) y con la media/percentil 95
 * recalculados solo a 2 Hz. No usa consultas de GPU ni nada que pueda sincronizar el pipeline.
 */
export interface PerfStats {
  fps: number; ft95: number; cpuMean: number; cpu95: number;
  calls: number; tris: number; heapMB: number; chunksVisible: number; chunksTotal: number; shadowUpdates: number;
}

const N = 256;

export class PerfMonitor {
  readonly stats: PerfStats = { fps: 0, ft95: 0, cpuMean: 0, cpu95: 0, calls: 0, tris: 0, heapMB: 0, chunksVisible: 0, chunksTotal: 0, shadowUpdates: 0 };
  private ft = new Float32Array(N);
  private cpu = new Float32Array(N);
  private tmp = new Float32Array(N);
  private i = 0;
  private n = 0;
  private acc = 0;

  /** Llamar una vez por frame, después de renderizar. */
  frame(frameMs: number, cpuMs: number, calls: number, tris: number, dt: number) {
    this.ft[this.i] = frameMs; this.cpu[this.i] = cpuMs;
    this.i = (this.i + 1) % N; if (this.n < N) this.n++;
    this.stats.calls = calls; this.stats.tris = tris;
    this.acc += dt;
    if (this.acc < 0.5 || this.n < 4) return;
    this.acc = 0;
    const s = this.stats, n = this.n;
    let f = 0, c = 0;
    for (let k = 0; k < n; k++) { f += this.ft[k]; c += this.cpu[k]; }
    s.fps = 1000 / (f / n); s.cpuMean = c / n;
    s.ft95 = this.p95(this.ft, n); s.cpu95 = this.p95(this.cpu, n);
    const pm = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    s.heapMB = pm ? pm.usedJSHeapSize / 1048576 : 0;
  }

  private p95(src: Float32Array, n: number) {
    const t = this.tmp.subarray(0, n);
    for (let k = 0; k < n; k++) t[k] = src[k];
    return t.sort()[Math.min(n - 1, Math.floor(0.95 * n))];
  }
}
