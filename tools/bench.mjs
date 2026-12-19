// Benchmark + capturas deterministas (Chromium headless / SwiftShader, o GPU real con --gpu).
// Uso:  node tools/bench.mjs <dist/index.html> <low|medium|high|ultra> <salida-prefijo> [ancho=640] [alto=360] [segundos=3] [--gpu] [--cap-only] [--no-cap]
// Requiere `playwright` instalado FUERA del proyecto (NODE_PATH) y `pngjs` para tools/diff.mjs.
// Funciona con la versión anterior y la nueva (usa solo miembros comunes de Engine: frame, raf, setEnv, player, yaw, pitch, benchmark).
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const [, , file, tier = "medium", out = "bench", W = "640", H = "360", SECS = "3", ...flags] = process.argv;
const gpu = flags.includes("--gpu");
const NAMES = { auto: "AUTOMÁTICO", low: "BÁSICO", medium: "EQUILIBRADO", high: "CINEMÁTICO", ultra: "ULTRA" };

const browser = await chromium.launch({
  args: gpu ? ["--ignore-gpu-blocklist", "--enable-gpu-rasterization"]
    : ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl", "--disable-gpu-vsync"],
});
const ctx = await browser.newContext({ viewport: { width: +W, height: +H }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const logs = [];
page.on("console", (m) => { if (["error", "warning"].includes(m.type())) logs.push(m.type() + ": " + m.text().slice(0, 200)); });
page.on("pageerror", (e) => logs.push("pageerror: " + e.message));
// Math.random determinista (polvo, dirigibles, humo…) para que las capturas sean comparables
await page.addInitScript(() => {
  let s = 123456789;
  Math.random = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 1000003) / 1000003; };
});
const t0 = Date.now();
await page.goto("file://" + path.resolve(file) + (process.env.QUERY ? "?" + process.env.QUERY : "")); // QUERY="opt=none" para la versión sin optimizaciones
await page.getByText(NAMES[tier], { exact: true }).first().click();
await page.getByText("Generar ciudad").click();
await page.waitForFunction(() => window.__game && window.__game.ttpMs > 0, null, { timeout: 280000, polling: 500 });
const ttp = await page.evaluate(() => window.__game.ttpMs);
console.log("tiempo hasta primer frame jugable (ms desde navegación):", ttp.toFixed(0), "· pared:", Date.now() - t0);

const capOnly = flags.includes("--cap-only");
if (!capOnly) {
// traza determinista: posición/velocidad/modo por frame + eventos de gameplay
await page.evaluate(() => {
  const g = window.__game; window.__trace = []; window.__events = [];
  const f0 = g.frame;
  g.frame = function (dt) { f0.call(this, dt); const p = this.player; if (this.bench) window.__trace.push([+p.pos.x.toFixed(4), +p.pos.y.toFixed(4), +p.pos.z.toFixed(4), +p.vel.x.toFixed(4), +p.vel.y.toFixed(4), +p.vel.z.toFixed(4), p.mode]); };
  const e0 = g.onPlayerEvent;
  g.onPlayerEvent = function (e, v) { if (this.bench) window.__events.push([this.bench.n, e]); return e0.call(this, e, v); };
  g.player.onEvent = (e, v) => g.onPlayerEvent(e, v ?? 0);
});
const rep = await page.evaluate((s) => window.__game.benchmark(s, false), +SECS);
const trace = await page.evaluate(() => ({ trace: window.__trace, events: window.__events }));
fs.writeFileSync(out + "-report.json", JSON.stringify({ tier, W, H, ttp, rep, logs }, null, 1));
fs.writeFileSync(out + "-trace.json", JSON.stringify(trace));
console.log(JSON.stringify(rep));

}
if (flags.includes("--no-cap")) { console.log("errores/avisos de consola:", logs.length ? logs : "ninguno"); await browser.close(); process.exit(0); }
// capturas deterministas (mismo ambiente, cámara y semilla)
await page.evaluate(() => { const g = window.__game; cancelAnimationFrame(g.raf); g.attract = false; g.locked = false; });
const views = [
  { env: 0, x: 0, y: 0, z: 0, yaw: null, pitch: 0.1, n: 12, name: "atardecer-calle" },
  { env: 1, x: 0, y: 0, z: 0, yaw: 1.2, pitch: 0.05, n: 12, name: "mediodia" },
  { env: 2, x: 0, y: 0, z: 0, yaw: 2.2, pitch: 0.12, n: 12, name: "noche" },
  { env: 3, x: 0, y: 55, z: 0, yaw: 0.6, pitch: -0.1, n: 12, name: "amanecer-azotea" },
];
for (const v of views) {
  const url = await page.evaluate((v) => {
    const g = window.__game, w = g.world;
    g.setEnv(v.env);
    g.player.respawn({ x: w.spawn.x + v.x, y: w.spawn.y + v.y, z: w.spawn.z + v.z, clone() { return this; } }, w.spawnYaw);
    g.yaw = v.yaw ?? w.spawnYaw; g.pitch = v.pitch; g.pivotY = 0; g.shake = 0;
    // estado de suavizados reiniciado: la captura no depende de lo que pasó antes (tiempo, exposición, cámara, FOV)
    g.time = 10; g.camDist = 4.2; g.fov = 58; g.roll = 0; g.dip = 0; g.bob = 0; g.post.expInit = false; g.cb.onToast = () => {};
    for (let i = 0; i < v.n; i++) g.frame(1 / 60);
    return document.querySelector("canvas").toDataURL("image/png");
  }, v).catch((e) => { console.log("captura falló", v.name, e.message); return null; });
  if (url) fs.writeFileSync(`${out}-${v.name}.png`, Buffer.from(url.split(",")[1], "base64"));
}
console.log("errores/avisos de consola:", logs.length ? logs : "ninguno");
await browser.close();
