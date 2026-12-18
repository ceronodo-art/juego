// Perfil por sección del hilo principal (ms/frame) durante la ruta determinista. Uso: node tools/profile.mjs <index.html> <tier> [segundos=3]
import { chromium } from "playwright";
import path from "node:path";
const [, , file, tier = "medium", SECS = "3"] = process.argv;
const NAMES = { low: "BÁSICO", medium: "EQUILIBRADO", high: "CINEMÁTICO", ultra: "ULTRA" };
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"] });
const page = await (await browser.newContext({ viewport: { width: 640, height: 360 } })).newPage();
await page.addInitScript(() => { let s = 123456789; Math.random = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 1000003) / 1000003; }; });
await page.goto("file://" + path.resolve(file));
await page.getByText(NAMES[tier], { exact: true }).first().click();
await page.getByText("Generar ciudad").click();
await page.waitForFunction(() => window.__game && window.__game.ttpMs > 0, null, { timeout: 280000, polling: 500 });
const r = await page.evaluate(async (secs) => {
  const g = window.__game, acc = {}, wrap = (o, name, label) => { const f = o[name]; if (!f) return; o[name] = function (...a) { const t = performance.now(); const x = f.apply(this, a); (acc[label] ??= []).push(performance.now() - t); return x; }; };
  wrap(g.world, "update", "world.update (visibilidad/oclusión)"); wrap(g.body, "update", "body.update (animación)");
  wrap(g, "updateCamera", "updateCamera"); wrap(g, "updateAudio", "updateAudio"); wrap(g, "updateHud", "updateHud"); wrap(g, "updateLights", "updateLights");
  wrap(g, "applyEnv", "applyEnv"); wrap(g.post, "render", "post.render (envío de comandos GL)"); wrap(g.scene, "updateMatrixWorld", "scene.updateMatrixWorld");
  wrap(g.renderer, "render", "renderer.render (todas las pasadas)");
  let nodes = 0; g.scene.traverse(() => nodes++);
  const rep = await g.benchmark(secs, false);
  const out = {};
  for (const [k, v] of Object.entries(acc)) { v.sort((a, b) => a - b); out[k] = { mean: +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(3), p95: +v[Math.floor(v.length * 0.95)].toFixed(3), n: v.length }; }
  return { nodes, cpu50: rep.cpu50, cpu95: rep.cpu95, cpuMean: rep.cpuMean, sections: out };
}, +SECS);
console.log(JSON.stringify(r, null, 1));
await browser.close();
