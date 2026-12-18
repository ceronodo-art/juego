// Compara dos ejecuciones de bench.mjs: capturas (píxel a píxel) + traza determinista de gameplay + métricas.
// Uso: node tools/compare.mjs <prefijo-antes> <prefijo-después>      (requiere `pngjs` fuera del proyecto: NODE_PATH)
import fs from "node:fs";
import { PNG } from "pngjs";
const [, , A, B] = process.argv;
const views = ["atardecer-calle", "mediodia", "noche", "amanecer-azotea"];
const out = { images: {}, trace: {}, metrics: {} };
for (const v of views) {
  const fa = `${A}-${v}.png`, fb = `${B}-${v}.png`;
  if (!fs.existsSync(fa) || !fs.existsSync(fb)) continue;
  const a = PNG.sync.read(fs.readFileSync(fa)), b = PNG.sync.read(fs.readFileSync(fb));
  let sum = 0, max = 0, over = 0, n = a.width * a.height;
  const diff = new PNG({ width: a.width, height: a.height });
  for (let i = 0; i < n; i++) {
    let d = 0;
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(a.data[i * 4 + c] - b.data[i * 4 + c]));
    sum += d; if (d > max) max = d; if (d > 8) over++;
    const k = Math.min(255, d * 8); diff.data[i * 4] = k; diff.data[i * 4 + 1] = k; diff.data[i * 4 + 2] = k; diff.data[i * 4 + 3] = 255;
  }
  fs.writeFileSync(`${B}-diff-${v}.png`, PNG.sync.write(diff));
  out.images[v] = { identical: max === 0, meanAbsDiff: +(sum / n).toFixed(4), maxDiff: max, pixelsOver8: +(100 * over / n).toFixed(4) + " %" };
}
if (fs.existsSync(`${A}-trace.json`) && fs.existsSync(`${B}-trace.json`)) {
const ta = JSON.parse(fs.readFileSync(`${A}-trace.json`)), tb = JSON.parse(fs.readFileSync(`${B}-trace.json`));
let maxPos = 0, maxVel = 0, modeDiff = 0;
const n = Math.min(ta.trace.length, tb.trace.length);
for (let i = 0; i < n; i++) {
  const p = ta.trace[i], q = tb.trace[i];
  maxPos = Math.max(maxPos, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]));
  maxVel = Math.max(maxVel, Math.hypot(p[3] - q[3], p[4] - q[4], p[5] - q[5]));
  if (p[6] !== q[6]) modeDiff++;
}
out.trace = { framesA: ta.trace.length, framesB: tb.trace.length, maxPosDiff_m: maxPos, maxVelDiff_ms: maxVel, modeMismatches: modeDiff, eventsA: ta.events.map((e) => e[1]).join(","), eventsB: tb.events.map((e) => e[1]).join(","), eventsIdentical: JSON.stringify(ta.events) === JSON.stringify(tb.events) };
const ra = JSON.parse(fs.readFileSync(`${A}-report.json`)), rb = JSON.parse(fs.readFileSync(`${B}-report.json`));
const keys = ["fpsAvg", "ft50", "ft95", "ft99", "cpu50", "cpu95", "cpuMean", "gpuMs", "calls", "callsMax", "tris", "uploadKB", "heapMB", "geoms", "textures", "programs", "chunksVisible", "chunksOccluded"];
for (const k of keys) out.metrics[k] = { antes: +(+ra.rep[k]).toFixed(3), despues: +(+rb.rep[k]).toFixed(3) };
out.metrics.ttp_ms = { antes: +ra.ttp.toFixed(0), despues: +rb.ttp.toFixed(0) };
out.metrics.route = { antes: ra.rep.route, despues: rb.rep.route };
}
console.log(JSON.stringify(out, null, 1));
fs.writeFileSync(`${B}-compare.json`, JSON.stringify(out, null, 1));
