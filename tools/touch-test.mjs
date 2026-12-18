// Prueba de controles táctiles con multitouch REAL (CDP Input.dispatchTouchEvent → Pointer Events con pointerId independientes),
// rotación, mando simulado y pérdida/restauración de contexto WebGL. Emulación: NO sustituye a un dispositivo físico.
// Uso: node tools/touch-test.mjs <dist/index.html> <salida-prefijo> [ancho=844] [alto=390]
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const [, , file, out = "touch", W = "844", H = "390"] = process.argv;
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"] });
const ctx = await browser.newContext({ viewport: { width: +W, height: +H }, deviceScaleFactor: 1, hasTouch: true, isMobile: true, userAgent: "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36" });
const page = await ctx.newPage();
const logs = [], res = [];
page.on("console", (m) => { if (["error", "warning"].includes(m.type())) logs.push(m.type() + ": " + m.text().slice(0, 200)); });
page.on("pageerror", (e) => logs.push("pageerror: " + e.message));
await page.addInitScript(() => {
  try { localStorage.setItem("hh-input-v1", JSON.stringify({ touch: { fullscreen: false } })); } catch { /* sin storage */ }
  // mando simulado
  window.__pad = { axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })), connected: true, index: 0, id: "Test Pad (STANDARD GAMEPAD)", mapping: "standard" };
  navigator.getGamepads = () => [window.__pad];
});
const ok = (name, cond, extra = "") => { res.push({ name, pass: !!cond, extra }); console.log(cond ? "✔" : "✘", name, extra); };
const cdp = await ctx.newCDPSession(page);
const pts = new Map();
// CDP: cada evento lista SOLO los puntos que cambian (el resto de dedos sigue apoyado) → multitouch real con pointerId independientes
const send = (type, id, p) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: [{ x: p.x, y: p.y, id, radiusX: 8, radiusY: 8, force: 1 }] });
const down = async (id, x, y) => { pts.set(id, { x, y }); await send("touchStart", id, pts.get(id)); };
const move = async (id, x, y) => { pts.set(id, { x, y }); await send("touchMove", id, pts.get(id)); };
const up = async (id) => { const p = pts.get(id) ?? { x: 0, y: 0 }; pts.delete(id); await send("touchEnd", id, p); };
const frames = (n) => page.evaluate((n) => new Promise((r) => { const g = window.__game; const f0 = g.perf.stats.frames; const t = () => (g.perf.stats.frames - f0 >= n ? r() : setTimeout(t, 30)); t(); }), n);
const sleep = (ms) => page.waitForTimeout(ms);
const G = (fn) => page.evaluate(fn);

await page.goto("file://" + path.resolve(file));
await page.getByText("BÁSICO", { exact: true }).first().click();
await page.getByText("Generar ciudad").click();
await page.waitForFunction(() => window.__game && window.__game.ttpMs > 0, null, { timeout: 280000, polling: 500 });
await page.getByText("Toca para jugar").waitFor({ timeout: 20000 });
ok("detecta pantalla táctil y muestra «Toca para jugar»", true);
await page.screenshot({ path: out + "-menu.png" });

// entrar en juego tocando la pantalla
await page.touchscreen.tap(300, 120);
await page.waitForFunction(() => window.__game.locked === true, null, { timeout: 8000 });
ok("tap → entra en juego sin pointer lock", await G(() => window.__game.locked && !window.__game.plocked));
await page.waitForSelector(".tc-root.show", { timeout: 5000 });
ok("aparecen los controles táctiles", true);
await page.evaluate(() => { const g = window.__game; window.__ev = []; const e0 = g.onPlayerEvent; g.onPlayerEvent = function (e, v) { window.__ev.push(e); return e0.call(this, e, v); }; g.player.onEvent = (e, v) => g.onPlayerEvent(e, v ?? 0); });
await frames(4);
await page.screenshot({ path: out + "-landscape-playing.png" });

const rect = (id) => page.evaluate((id) => { const r = document.querySelector(`.tc-btn[data-id="${id}"]`).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width }; }, id);
const jump = await rect("jump"), slide = await rect("slide"), sprintB = await rect("sprint"), cam = await rect("cam");
const state = () => page.evaluate(() => { const g = window.__game, p = g.player, h = g.input; return { f: h.touchF, r: h.touchR, sprint: h.touchSprint, jump: h.touchJumpDown, crouch: h.touchCrouchDown, yaw: g.yaw, pitch: g.pitch, y: p.pos.y, onGround: p.onGround, mode: p.mode, speed: p.speed, fp: g.fp, x: p.pos.x, z: p.pos.z }; });

// 1) pulgar izquierdo: joystick flotante analógico
const s0 = await state();
await down(1, 160, 250);
await move(1, 160, 225); // 25 px hacia arriba (≈ 40 % del radio)
await sleep(120);
const sA = await state();
ok("joystick analógico: empuje parcial → 0 < f < 1 y sin sprint", sA.f > 0.05 && sA.f < 0.8 && !sA.sprint, `f=${sA.f.toFixed(2)}`);
await move(1, 160, 160); // hasta el borde
await sleep(200);
const sB = await state();
ok("empujar hasta el borde → f≈1 y sprint", sB.f > 0.95 && sB.sprint, `f=${sB.f.toFixed(2)} sprint=${sB.sprint}`);
const stickVisible = await G(() => document.querySelector(".tc-stick").classList.contains("show"));
ok("el joystick aparece donde apoya el pulgar", stickVisible);

// 2) segundo dedo: cámara — el joystick NO se interrumpe
await down(2, 600, 140);
await move(2, 640, 140); await move(2, 700, 150); await move(2, 760, 150);
await sleep(250);
const sC = await state();
ok("dedo de cámara gira yaw sin soltar el joystick", Math.abs(sC.yaw - sB.yaw) > 0.3 && sC.f > 0.95, `Δyaw=${(sC.yaw - sB.yaw).toFixed(2)} f=${sC.f.toFixed(2)}`);

// 3) tercer dedo: SALTAR (con 2 dedos ya activos)
await down(3, jump.x, jump.y);
await sleep(60);
const sD = await state();
ok("SALTAR con 3 dedos simultáneos: pulsación registrada", sD.jump && sD.f > 0.95);
await page.waitForFunction(() => window.__ev.includes("jump"), null, { timeout: 20000, polling: 50 });
ok("el personaje salta (evento «jump» del juego) mientras corre y mira", true, `eventos=${(await G(() => window.__ev)).join(",")}`);
// arrastrar desde SALTAR mira (sprint + salto + giro con un pulgar)
const yawBefore = (await state()).yaw;
await move(3, jump.x - 60, jump.y - 10);
await sleep(200);
{ const q = await state(); ok("arrastrar desde SALTAR gira la cámara y mantiene el salto", Math.abs(q.yaw - yawBefore) > 0.1 && q.jump, `Δyaw=${(q.yaw - yawBefore).toFixed(2)} jump=${q.jump}`); }
await up(3);
await sleep(100);
const sF = await state();
ok("soltar SALTAR no cancela joystick ni cámara", !sF.jump && sF.f > 0.95, `jump=${sF.jump} f=${sF.f.toFixed(2)}`);
// 4) SLIDE mientras corre (cuarto dedo)
await up(2);
await page.waitForFunction(() => window.__game.player.onGround && window.__game.player.speed > 7, null, { timeout: 30000, polling: 100 });
await down(4, slide.x, slide.y);
await page.waitForFunction(() => window.__ev.includes("slide"), null, { timeout: 20000, polling: 50 }).then(() => ok("DESLIZAR en sprint inicia slide (evento «slide»)", true), () => ok("DESLIZAR en sprint inicia slide (evento «slide»)", false, `ev=${window.__ev}`));
ok("DESLIZAR mantiene crouch mientras el dedo está apoyado", (await state()).crouch);
await up(4);
// 5) botón de cámara (tap) con joystick activo
await down(5, cam.x, cam.y); await sleep(50); await up(5);
await sleep(100);
{ const q = await state(); ok("botón CÁMARA cambia 1ª/3ª persona sin soltar el joystick", q.fp === true && q.f > 0.95, `fp=${q.fp} f=${q.f.toFixed(2)}`); }
await down(5, cam.x, cam.y); await sleep(50); await up(5);
// 6) sprint toggle
await up(1);
await sleep(150);
const sH = await state();
ok("soltar el joystick pone f=0 y apaga el sprint de borde", sH.f === 0 && !sH.sprint);
await down(6, sprintB.x, sprintB.y); await sleep(60); await up(6); await sleep(80);
ok("botón SPRINT es toggle", (await state()).sprint === true);
await down(6, sprintB.x, sprintB.y); await sleep(60); await up(6);

// 7) zona de toques fantasma (palma enorme) ignorada
await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 200, y: 200, id: 9, radiusX: 150, radiusY: 150, force: 1 }] });
await sleep(80);
ok("toque de palma (contacto enorme) ignorado", !(await G(() => document.querySelector(".tc-stick").classList.contains("show"))));
await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

// 8) pointercancel libera solo ese dedo
await down(1, 160, 260); await move(1, 160, 200);
await down(2, 600, 150);
await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
await sleep(100);
ok("touchcancel libera todo sin dejar botones pegados", (await state()).f === 0 && !(await state()).jump);
pts.clear();

// 9) rotación a vertical con un dedo apoyado en un botón
await down(1, jump.x, jump.y); await sleep(50);
await page.setViewportSize({ width: +H, height: +W });
await sleep(900);
const inView = await page.evaluate(() => [...document.querySelectorAll(".tc-btn")].filter((e) => e.style.display !== "none").every((e) => { const r = e.querySelector(".tc-face").getBoundingClientRect(); return r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1; }));
ok("rotar a vertical: todos los botones dentro de pantalla", inView);
ok("rotar no pierde el botón pulsado", (await state()).jump === true);
await up(1);
await page.screenshot({ path: out + "-portrait-playing.png" });
const jP = await rect("jump");
ok("layout vertical distinto del horizontal (SALTAR reubicado)", Math.abs(jP.y - jump.y) > 50);
await page.setViewportSize({ width: 600, height: 960 }); await sleep(700); // tablet pequeña vertical
await page.screenshot({ path: out + "-tablet-small-portrait.png" });
await page.setViewportSize({ width: 1180, height: 820 }); await sleep(700); // tablet grande horizontal
await page.screenshot({ path: out + "-tablet-large-landscape.png" });
await page.setViewportSize({ width: +W, height: +H }); await sleep(700);

// 10) pausa desde botón → vuelve el menú; controles ocultos; todo suelto
const pb = await rect("pause");
await down(7, pb.x, pb.y); await sleep(50); await up(7);
await page.waitForFunction(() => window.__game.locked === false, null, { timeout: 6000 }).catch(() => {});
{
  const lk = await G(() => window.__game.locked), cls = await G(() => document.querySelector('.tc-btn[data-id="pause"]').className + ' | top=' + document.elementFromPoint(66, 55)?.className + ' | vp=' + innerWidth + 'x' + innerHeight);
  ok("botón PAUSA pausa el juego y oculta los controles", !lk && !(await G(() => document.querySelector(".tc-root").classList.contains("show"))), `locked=${lk} btn=${cls} rect=${JSON.stringify(pb)}`);
  if (lk) { await page.evaluate(() => window.__game.pause()); pts.clear(); }
}
await page.getByText("Ajustes de control").first().click();
await page.waitForSelector("[role=dialog]");
await page.screenshot({ path: out + "-settings.png" });
await page.getByText("Editar disposición de botones").click();
await page.waitForSelector(".tc-root.edit.show");
const j0 = await rect("jump");
await down(8, j0.x, j0.y); await move(8, j0.x - 120, j0.y - 60); await up(8); await sleep(100);
const j1 = await rect("jump");
ok("editor: arrastrar SALTAR cambia su posición", Math.abs(j1.x - j0.x) > 60);
await page.screenshot({ path: out + "-editor.png" });
await page.locator(".tc-edit button[data-a=\"s+\"]").click();
const j2 = await rect("jump");
ok("editor: tamaño + agranda el botón", j2.w > j1.w);
const saved = await G(() => JSON.parse(localStorage.getItem("hh-input-v1") || "{}"));
await sleep(400);
const saved2 = await G(() => JSON.parse(localStorage.getItem("hh-input-v1") || "{}"));
ok("preferencias guardadas en localStorage", !!saved2.touch && Object.keys(saved2.touch.layoutL).includes("jump"), JSON.stringify(saved2.touch?.layoutL?.jump));
await page.locator(".tc-edit button[data-a=\"reset\"]").click();
await sleep(100);
const j3 = await rect("jump");
ok("editor: Restablecer devuelve la posición por defecto", Math.abs(j3.x - j0.x) < 3);
await page.locator(".tc-edit button[data-a=\"done\"]").click();
await page.getByText("Toca para jugar").waitFor();
void saved;

// 11) mando simulado
await page.evaluate(() => { const e = new Event("gamepadconnected"); e.gamepad = window.__pad; window.dispatchEvent(e); });
await page.evaluate(() => { window.__pad.buttons[9] = { pressed: true, value: 1 }; }); // Start: continuar
await frames(3);
await page.evaluate(() => { window.__pad.buttons[9] = { pressed: false, value: 0 }; });
ok("mando: Start entra/continúa en el juego", await G(() => window.__game.locked));
await page.evaluate(() => { window.__pad.axes = [0, -0.5, 0.8, 0]; });
await frames(3);
const pd = await page.evaluate(() => ({ f: window.__game.input.padF, y: window.__game.yaw, lookX: 0 }));
ok("mando: stick izquierdo analógico → f parcial; zona muerta/curva aplicadas", pd.f > 0.05 && pd.f < 0.5, `f=${pd.f.toFixed(2)}`);
const yaw0 = await G(() => window.__game.yaw);
await frames(4);
ok("mando: stick derecho gira la cámara", Math.abs((await G(() => window.__game.yaw)) - yaw0) > 0.2);
await page.evaluate(() => { window.__pad.axes = [0, 0, 0, 0]; window.__pad.buttons[0] = { pressed: true, value: 1 }; });
await frames(2);
ok("mando: A = salto (held)", await G(() => window.__game.input.padJumpDown));
await page.evaluate(() => { window.__pad.buttons[0] = { pressed: false, value: 0 }; window.__pad.buttons[9] = { pressed: true, value: 1 }; });
await frames(3);
await page.evaluate(() => { window.__pad.buttons[9] = { pressed: false, value: 0 }; });
ok("mando: Start pausa", !(await G(() => window.__game.locked)));

// 12) pérdida y restauración de contexto WebGL con la partida intacta
await page.evaluate(() => window.__game.play());
await sleep(300);
const before = await G(() => ({ x: window.__game.player.pos.x, z: window.__game.player.pos.z, t: window.__game.time }));
await page.evaluate(() => { const gl = document.querySelector("canvas").getContext("webgl2"); window.__lose = gl.getExtension("WEBGL_lose_context"); window.__lose.loseContext(); });
await sleep(600);
ok("contexto perdido: el juego se pausa, sin excepciones", await G(() => window.__game.ctxLost === true && window.__game.locked === false));
await page.evaluate(() => window.__lose.restoreContext());
await sleep(2500);
const after = await G(() => ({ x: window.__game.player.pos.x, z: window.__game.player.pos.z, t: window.__game.time, lost: window.__game.ctxLost }));
ok("contexto restaurado: la partida conserva su estado y el bucle sigue", !after.lost && Math.abs(after.x - before.x) < 3 && after.t > before.t, JSON.stringify({ before, after }));
await page.screenshot({ path: out + "-after-restore.png" });

// 13) visibilidad: pestaña oculta → pausa
await page.evaluate(() => window.__game.play());
await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); });
await sleep(200);
ok("pestaña oculta → pausa automática", !(await G(() => window.__game.locked)));
await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); document.dispatchEvent(new Event("visibilitychange")); });

fs.writeFileSync(out + "-results.json", JSON.stringify({ viewport: [W, H], results: res, consoleLogs: logs }, null, 1));
console.log(`\n${res.filter((r) => r.pass).length}/${res.length} comprobaciones OK · consola:`, logs.length ? logs : "sin errores");
await browser.close();
