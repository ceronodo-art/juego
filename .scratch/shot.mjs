import { chromium } from "/tmp/tools/node_modules/playwright/index.mjs";
const tier = process.argv[2] || "BÁSICO";
const shots = JSON.parse(process.argv[3] || "[]");
const b = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"] });
const pg = await b.newPage({ viewport: { width: 960, height: 540 } });
const errs = [];
pg.on("pageerror", (e) => errs.push("pageerror " + e.message));
pg.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") errs.push(m.type() + " " + m.text().slice(0, 300)); });
await pg.goto("http://127.0.0.1:5173/");
await pg.getByText(tier, { exact: true }).click();
await pg.getByText("Generar ciudad").click();
try { await pg.waitForFunction(() => document.body.innerText.includes("Entrar en la ciudad"), null, { timeout: 420000 }); } catch (e) { console.log("TIMEOUT; texto:", (await pg.evaluate(() => document.body.innerText)).slice(0, 400)); console.log(errs.join("\n")); await b.close(); process.exit(1); }
console.log("listo; errores hasta ahora:", errs.length);
for (const s of shots) {
  await pg.evaluate((s) => {
    const g = window.__game; const p = g.player;
    p.pos.set(s.x, s.y, s.z); p.vel.set(0, 0, 0);
    g.yaw = s.yaw; g.pitch = s.pitch; g.fp = true; g.attract = false; g.pivotY = 0;
    for (let i = 0; i < 3; i++) g.frame(0.016);
  }, s);
  await pg.waitForTimeout(400);
  await pg.evaluate(() => { const g = window.__game; g.frame(0.016); });
  await pg.screenshot({ path: `.scratch/${s.name}.png` });
  console.log("shot", s.name);
}
console.log(errs.slice(0, 12).join("\n"));
await b.close();
