// Mide FPS / frame-time / draw calls / instancias en los 5 puntos fijos, calidad y resolución elegidas, para A/B de flags.
// Requiere `playwright` instalado FUERA del proyecto (NODE_PATH) y una GPU real (--gpu) para que el FPS signifique algo.
// Uso:  node tools/measure5.mjs <dist/index.html> <low|medium|high|ultra> "<query>" <salida.json> [segundos=4] [--gpu]
//   A (todo apagado = versión anterior):  node tools/measure5.mjs dist/index.html high "opt=none" A.json 5 --gpu
//   B (todo encendido):                    node tools/measure5.mjs dist/index.html high ""         B.json 5 --gpu
//   una sola optimización apagada:         ... "off=order"   /  solo una encendida: "opt=none&on=order"
// En el móvil: abre  dist/index.html?debug=1  (HTTPS o npm run preview) y pulsa «medir5» en el panel (el resultado queda en el panel y en la consola).
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const [, , file, tier = "high", query = "", out = "medida.json", SECS = "4", ...flags] = process.argv;
const gpu = flags.includes("--gpu");
const NAMES = { low: "BÁSICO", medium: "EQUILIBRADO", high: "CINEMÁTICO", ultra: "ULTRA" };
const browser = await chromium.launch({
  args: gpu ? ["--ignore-gpu-blocklist", "--enable-gpu-rasterization", "--enable-zero-copy"]
    : ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl", "--disable-gpu-vsync"],
});
const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })).newPage();
const logs = []; page.on("console", (m) => { if (["error", "warning"].includes(m.type())) logs.push(m.text().slice(0, 200)); });
let s = 123456789; // Math.random determinista (polvo, dirigibles…)
await page.addInitScript(() => { let s = 123456789; Math.random = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 1000003) / 1000003; }; });
void s;
await page.goto("file://" + path.resolve(file) + "?debug=1" + (query ? "&" + query : ""));
await page.getByText(NAMES[tier], { exact: true }).first().click();
await page.getByText("Generar ciudad").click();
await page.waitForFunction(() => window.__game && window.__game.ttpMs > 0 && window.__dbg, null, { timeout: 280000, polling: 500 });
const res = await page.evaluate((secs) => window.__dbg.measureAll(secs), +SECS);
const ov = await page.evaluate(() => { window.__dbg.goto(4); return window.__dbg.measureOverdraw(); });
fs.writeFileSync(out, JSON.stringify({ tier, query, gpu, res, overdrawP5: ov, logs }, null, 1));
console.table(res.rows);
console.log("generación (ms):", JSON.stringify(res.build), "· poda:", JSON.stringify(res.poda));
await browser.close();
