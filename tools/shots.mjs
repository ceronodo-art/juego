// Capturas de verificación visual (Chromium headless / SwiftShader). Uso: node tools/shots.mjs <dist/index.html> <prefijo> [tier=medium] [ancho=960] [alto=540]
// Requiere `playwright` fuera del proyecto (NODE_PATH). Funciona con la versión anterior y la nueva.
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
const [, , file, out, tier = "medium", W = "960", H = "540"] = process.argv;
const NAMES = { low: "BÁSICO", medium: "EQUILIBRADO", high: "CINEMÁTICO", ultra: "ULTRA" };
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"] });
const page = await (await browser.newContext({ viewport: { width: +W, height: +H }, deviceScaleFactor: 1 })).newPage();
const logs = [];
page.on("console", (m) => { if (["error", "warning"].includes(m.type())) logs.push(m.type() + ": " + m.text().slice(0, 300)); });
page.on("pageerror", (e) => logs.push("pageerror: " + e.message));
await page.addInitScript(() => { let s = 123456789; Math.random = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 1000003) / 1000003; }; });
await page.goto("file://" + path.resolve(file));
await page.getByText(NAMES[tier], { exact: true }).first().click();
await page.getByText("Generar ciudad").click();
await page.waitForFunction(() => window.__game && window.__game.ttpMs > 0, null, { timeout: 280000, polling: 500 });
await page.evaluate(() => { const g = window.__game; cancelAnimationFrame(g.raf); g.attract = false; g.locked = false; });
const E = 1158;
// busca la torre más alta junto al muro +X (y +Z) y una torre con cartel
const info = await page.evaluate(() => {
  const g = window.__game, w = g.world, bx = w.bx; let best = null, best2 = null;
  for (let i = 0; i < w.nBoxes; i++) { const o = i * 6; if (bx[o + 4] > 5000) continue; const top = bx[o + 4]; const cx = (bx[o] + bx[o + 3]) / 2, cz = (bx[o + 2] + bx[o + 5]) / 2, sx = bx[o + 3] - bx[o], sz = bx[o + 5] - bx[o + 2];
    if (sx < 14 || sz < 14) continue;
    if (cx > 900 && Math.abs(cz) < 800 && (!best || top > best.top)) best = { x: cx, z: cz, top, sx, sz };
    if (cz > 900 && Math.abs(cx) < 800 && (!best2 || top > best2.top)) best2 = { x: cx, z: cz, top, sx, sz };
  }
  const signs = (w.signPos ? w.signs.map((s, i) => [w.signPos[i * 3], w.signPos[i * 3 + 1], w.signPos[i * 3 + 2]]) : []);
  return { best, best2, signs };
});
console.log(JSON.stringify(info.best), JSON.stringify(info.best2), info.signs.length);
const views = [];
const ex = info.best, ez = info.best2;
views.push({ name: "01-calle-muro-interior", env: 0, x: E - 40, y: 0.01, z: 0, yaw: -Math.PI / 2, pitch: 0.18, fp: false });
views.push({ name: "02-calle-muro-esquina", env: 1, x: E - 60, y: 0.01, z: E - 60, yaw: -Math.PI * 0.75, pitch: 0.12, fp: false });
views.push({ name: "03-torre-hacia-fuera-atardecer", env: 0, x: ex.x + ex.sx / 2 - 0.7, y: ex.top + 0.05, z: ex.z, yaw: -Math.PI / 2, pitch: -0.08, fp: true });
views.push({ name: "04-torre-hacia-abajo-muro", env: 0, x: ex.x + ex.sx / 2 - 0.7, y: ex.top + 0.05, z: ex.z, yaw: -Math.PI / 2, pitch: -0.5, fp: true });
views.push({ name: "05-torre-mediodia-fuera", env: 1, x: ex.x + ex.sx / 2 - 0.7, y: ex.top + 0.05, z: ex.z, yaw: -Math.PI / 2, pitch: -0.25, fp: true });
views.push({ name: "06-torre-noche-fuera", env: 2, x: ex.x + ex.sx / 2 - 0.7, y: ex.top + 0.05, z: ex.z, yaw: -Math.PI / 2, pitch: -0.2, fp: true });
views.push({ name: "07-torre-esquina-amanecer", env: 3, x: ez.x, y: ez.top + 0.05, z: ez.z + ez.sz / 2 - 0.7, yaw: Math.PI, pitch: -0.3, fp: true });
views.push({ name: "08-torre-mira-ciudad", env: 0, x: ex.x - ex.sx / 2 + 0.7, y: ex.top + 0.05, z: ex.z, yaw: Math.PI / 2, pitch: -0.12, fp: true });
// carteles: lejos y cerca
info.signs.slice(0, 4).forEach((s, i) => {
  views.push({ name: `1${i}-cartel-lejos`, env: 1, x: s[0], y: 0.01, z: s[2], yaw: 0, pitch: 0.3, fp: false, look: { from: [s[0], s[1], s[2]], dist: 600 } });
});
const order = process.env.ONLY ? process.env.ONLY.split(",") : null;
for (const v of views) {
  if (order && !order.some((o) => v.name.startsWith(o))) continue;
  const url = await page.evaluate((v) => {
    const g = window.__game, w = g.world;
    g.setEnv(v.env);
    g.player.respawn({ x: v.x, y: v.y, z: v.z, clone() { return this; } }, 0);
    if (v.fp !== g.fp) g.toggleCamera();
    g.yaw = v.yaw; g.pitch = v.pitch; g.pivotY = 0; g.shake = 0;
    g.time = 10; g.camDist = 4.2; g.fov = 58; g.roll = 0; g.dip = 0; g.bob = 0; g.post.expInit = false; g.cb.onToast = () => {};
    for (let i = 0; i < 14; i++) g.frame(1 / 60);
    return document.querySelector("canvas").toDataURL("image/png");
  }, v).catch((e) => { console.log("captura falló", v.name, e.message); return null; });
  if (url) { fs.writeFileSync(`${out}-${v.name}.png`, Buffer.from(url.split(",")[1], "base64")); console.log("ok", v.name); }
}
console.log("consola:", logs.length ? logs : "sin errores/avisos");
await browser.close();
