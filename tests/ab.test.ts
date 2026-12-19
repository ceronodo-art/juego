/**
 * Verificación A/B de la regla de oro (el gameplay NO cambia):
 *   1. bx bit a bit idéntico (base original vs nuevo con TODO apagado vs nuevo con TODO encendido)
 *   2. query() idéntico (mismos ids, mismo orden) en 10 000 AABB aleatorias
 *   3. trayectoria del jugador con entradas guionizadas idéntica con === (correr, saltar, trepar, wallrun, deslizar…)
 *   4. prueba por rayos de que cada caja eliminada del render es invisible desde cualquier posición libre
 * Uso:  npx tsx tests/ab.test.ts
 */
import "./harness";
import fs from "node:fs";
import { World as W0 } from "./baseline/game/world";
import { Player as P0 } from "./baseline/game/player";
import { World as W1 } from "../src/game/world";
import { Player as P1 } from "../src/game/player";
import { setOpts, OPT_NAMES } from "../src/game/opt";
import { mulberry32 } from "../src/game/rng";

type AnyWorld = { bx: Float32Array; nBoxes: number; query(a: number, b: number, c: number, d: number, e: number, f: number, out: number[]): number; spawn: { x: number; y: number; z: number }; spawnYaw: number };
const allOff = Object.fromEntries(OPT_NAMES.map((k) => [k, false]));
const allOn = Object.fromEntries(OPT_NAMES.map((k) => [k, true]));
const res: Record<string, unknown> = {};
let fails = 0;
const check = (name: string, ok: boolean, extra?: unknown) => { console.log(ok ? "  OK  " : " FAIL ", name, extra ?? ""); if (!ok) fails++; };

async function timed<T>(f: () => Promise<T>) { const t = performance.now(); const r = await f(); return [r, performance.now() - t] as const; }

(async () => {
  // ---------------------------------------------------------------- construcción (3 veces cada una para tiempos)
  const times: Record<string, number[]> = { base: [], off: [], on: [] };
  let w0!: W0, w1off!: W1, w1on!: W1;
  for (let rep = 0; rep < 3; rep++) {
    const a = new W0(false, true); const [, ta] = await timed(() => a.build()); times.base.push(ta); w0 = a;
    setOpts(allOff); const b = new W1(false, true); const [, tb] = await timed(() => b.build()); times.off.push(tb); w1off = b;
    setOpts(allOn); W1.keepBuilder = true; const c = new W1(false, true); const [, tc] = await timed(() => c.build()); times.on.push(tc); w1on = c;
  }
  const med = (a: number[]) => [...a].sort((x, y) => x - y)[1];
  res.generacion_ms_mediana_Node = { base: +med(times.base).toFixed(0), nuevoFlagsOff: +med(times.off).toFixed(0), nuevoFlagsOn: +med(times.on).toFixed(0), detalleOn: w1on.buildMs };
  console.log("generación (ms, mediana de 3, Node):", res.generacion_ms_mediana_Node);

  // ---------------------------------------------------------------- 1. bx bit a bit
  const bytes = (w: AnyWorld) => Buffer.from(w.bx.buffer, w.bx.byteOffset, w.bx.byteLength);
  const same = (a: Buffer, b: Buffer) => a.length === b.length && a.equals(b);
  console.log("1) bx bit a bit");
  check(`nBoxes base=${w0.nBoxes} off=${w1off.nBoxes} on=${w1on.nBoxes}`, w0.nBoxes === w1off.nBoxes && w0.nBoxes === w1on.nBoxes);
  check("bx base == nuevo(todo apagado)", same(bytes(w0 as never), bytes(w1off as never)));
  check("bx base == nuevo(todo encendido)", same(bytes(w0 as never), bytes(w1on as never)));

  // ---------------------------------------------------------------- 2. query() en 10 000 AABB
  console.log("2) query() en 10 000 AABB aleatorias");
  const rng = mulberry32(12345);
  const N = 10000; let hits = 0, bad = 0, nonEmpty = 0;
  const o0: number[] = [], o1: number[] = [], o2: number[] = [];
  for (let i = 0; i < N; i++) {
    let cx: number, cy: number, cz: number, hx: number, hy: number, hz: number;
    if (i % 2 === 0 && w0.nBoxes) { // centrada en una caja real (garantiza solapes)
      const k = Math.floor(rng() * w0.nBoxes) * 6, b = w0.bx;
      cx = (b[k] + b[k + 3]) / 2 + (rng() - 0.5) * 6; cy = (b[k + 1] + b[k + 4]) / 2 + (rng() - 0.5) * 6; cz = (b[k + 2] + b[k + 5]) / 2 + (rng() - 0.5) * 6;
      hx = 0.05 + rng() * 4; hy = 0.05 + rng() * 4; hz = 0.05 + rng() * 4;
    } else { cx = (rng() - 0.5) * 2700; cy = rng() * 220; cz = (rng() - 0.5) * 2700; hx = 0.05 + rng() * 30; hy = 0.05 + rng() * 30; hz = 0.05 + rng() * 30; }
    const n0 = w0.query(cx - hx, cy - hy, cz - hz, cx + hx, cy + hy, cz + hz, o0);
    const n1 = w1off.query(cx - hx, cy - hy, cz - hz, cx + hx, cy + hy, cz + hz, o1);
    const n2 = w1on.query(cx - hx, cy - hy, cz - hz, cx + hx, cy + hy, cz + hz, o2);
    hits += n0; if (n0) nonEmpty++;
    if (n0 !== n1 || n0 !== n2 || o0.some((v, j) => v !== o1[j] || v !== o2[j])) bad++;
  }
  check(`query idéntico (ids y orden) · ${N} consultas, ${nonEmpty} con solape, ${hits} ids devueltos`, bad === 0, bad ? `${bad} distintas` : "");

  // ---------------------------------------------------------------- 3. trayectoria del jugador
  console.log("3) trayectoria con entradas guionizadas (===)");
  const spawns: [number, number, number][] = [[0, 0.01, 0], [18.5, 0.01, 40], [-60, 0.01, 130], [384, 18.01, 20], [100, 0.01, -300], [-400, 0.01, 250], [250, 0.01, 250], [-250, 0.01, -90]];
  const run = (W: AnyWorld, PC: new (w: never) => { pos: { x: number; y: number; z: number }; vel: { x: number; y: number; z: number }; mode: string; respawn(p: unknown, yaw: number): void; update(dt: number, i: unknown): void; onEvent: ((e: string, v?: number) => void) | null }, si: number) => {
    const p = new PC(W as never), ev: Record<string, number> = {}; p.onEvent = (e) => { ev[e] = (ev[e] ?? 0) + 1; };
    const s = spawns[si], r = mulberry32(900 + si);
    p.respawn({ x: s[0], y: s[1], z: s[2], clone() { return this; } }, 0);
    const tr: number[] = []; const modes: string[] = [];
    let yaw = si * 0.8, f = 1, rt = 0, sprint = true, jumpHold = 0, crouch = 0, hold = 0;
    for (let t = 0; t < 4000; t++) {
      if (hold-- <= 0) { hold = 15 + Math.floor(r() * 50); yaw += (r() - 0.5) * 1.6; f = r() < 0.85 ? 1 : (r() < 0.5 ? 0 : -1); rt = r() < 0.7 ? 0 : (r() < 0.5 ? -1 : 1); sprint = r() < 0.8; }
      const jp = r() < 0.045; if (jp) jumpHold = 8 + Math.floor(r() * 20);
      const cp = r() < 0.02; if (cp) crouch = 20 + Math.floor(r() * 30);
      const inp = { f, r: rt, sprint, jump: jumpHold > 0, jumpPressed: jp, crouch: crouch > 0, crouchPressed: cp, yaw, pitch: 0 };
      jumpHold--; crouch--;
      p.update(1 / 60, inp);
      tr.push(p.pos.x, p.pos.y, p.pos.z, p.vel.x, p.vel.y, p.vel.z); if (t % 10 === 0) modes.push(p.mode);
    }
    return { tr, ev, modes };
  };
  const cover: Record<string, number> = {}; const modeCover: Record<string, number> = {};
  let trajBad = 0, steps = 0;
  for (let si = 0; si < spawns.length; si++) {
    const a = run(w0 as never, P0 as never, si), b = run(w1off as never, P1 as never, si), c = run(w1on as never, P1 as never, si);
    steps += a.tr.length / 6;
    let ok = true; for (let i = 0; i < a.tr.length; i++) if (a.tr[i] !== b.tr[i] || a.tr[i] !== c.tr[i]) { ok = false; break; }
    if (!ok || a.modes.join() !== c.modes.join() || JSON.stringify(a.ev) !== JSON.stringify(c.ev)) trajBad++;
    for (const [k, v] of Object.entries(a.ev)) cover[k] = (cover[k] ?? 0) + v;
    for (const m of a.modes) modeCover[m] = (modeCover[m] ?? 0) + 1;
  }
  check(`trayectoria idéntica con === en ${spawns.length} escenarios (${steps} pasos): ${JSON.stringify(cover)}`, trajBad === 0, trajBad ? `${trajBad} distintas` : "");
  console.log("     modos visitados (muestreo cada 10 pasos):", JSON.stringify(modeCover));
  res.trayectoria = { escenarios: spawns.length, pasos: steps, eventos: cover, modos: modeCover };

  // ---------------------------------------------------------------- 4. prueba por rayos de la poda
  console.log("4) poda de render: cada caja eliminada es invisible (rayos desde posiciones libres)");
  const src = w1on.src!; const removed = w1on.prunedBoxes; const nRem = removed.length / 6;
  const boxes: number[] = []; // todas las cajas sólidas ANTES de la poda (excluye far)
  src.solid.forEach((l, k) => { if (k < 0) return; for (const o of l) boxes.push(o.x - o.sx / 2, o.y - o.sy / 2, o.z - o.sz / 2, o.x + o.sx / 2, o.y + o.sy / 2, o.z + o.sz / 2); });
  const CELL = 12, OR = -1400, NC = Math.ceil(2800 / CELL) + 1; const grid: number[][] = Array.from({ length: NC * NC }, () => []);
  for (let i = 0; i < boxes.length / 6; i++) {
    const o = i * 6; const x0 = Math.max(0, Math.floor((boxes[o] - OR) / CELL)), x1 = Math.min(NC - 1, Math.floor((boxes[o + 3] - OR) / CELL));
    const z0 = Math.max(0, Math.floor((boxes[o + 2] - OR) / CELL)), z1 = Math.min(NC - 1, Math.floor((boxes[o + 5] - OR) / CELL));
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) grid[z * NC + x].push(i);
  }
  const stamp = new Int32Array(boxes.length / 6); let sid = 0;
  const slab = (o: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): [number, number] => {
    let t0 = -Infinity, t1 = Infinity;
    const O = [ox, oy, oz], D = [dx, dy, dz];
    for (let a = 0; a < 3; a++) {
      const lo = boxes[o + a], hi = boxes[o + 3 + a];
      if (Math.abs(D[a]) < 1e-12) { if (O[a] < lo || O[a] > hi) return [Infinity, -Infinity]; continue; }
      let ta = (lo - O[a]) / D[a], tb = (hi - O[a]) / D[a]; if (ta > tb) [ta, tb] = [tb, ta];
      t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
    }
    return t0 > t1 ? [Infinity, -Infinity] : [t0, t1];
  };
  const inside = (x: number, y: number, z: number) => {
    const cx = Math.floor((x - OR) / CELL), cz = Math.floor((z - OR) / CELL); if (cx < 0 || cz < 0 || cx >= NC || cz >= NC) return false;
    for (const i of grid[cz * NC + cx]) { const o = i * 6; if (x > boxes[o] - 0.05 && x < boxes[o + 3] + 0.05 && y > boxes[o + 1] - 0.05 && y < boxes[o + 4] + 0.05 && z > boxes[o + 2] - 0.05 && z < boxes[o + 5] + 0.05) return true; }
    return false;
  };
  // índice de cada caja eliminada dentro de `boxes`
  const idx = new Map<string, number>(); const kk = (a: ArrayLike<number>, o: number) => [0, 1, 2, 3, 4, 5].map((j) => Math.round(a[o + j] * 1000)).join(",");
  for (let i = 0; i < boxes.length / 6; i++) idx.set(kk(boxes, i * 6), i);
  const rr = mulberry32(777); let rays = 0, visibleHits = 0, unmatched = 0; const RAYS = 400; const byCat: Record<string, number> = {};
  for (let r = 0; r < nRem; r++) {
    const ai = idx.get(kk(removed, r * 6)); if (ai === undefined) { unmatched++; continue; }
    const ao = ai * 6;
    for (let k = 0; k < RAYS; k++) {
      // punto objetivo en la superficie (o dentro) de A y origen libre a 2–150 m en cualquier dirección (incluye por encima y por debajo de voladizos)
      const px = boxes[ao] + rr() * (boxes[ao + 3] - boxes[ao]), py = boxes[ao + 1] + rr() * (boxes[ao + 4] - boxes[ao + 1]), pz = boxes[ao + 2] + rr() * (boxes[ao + 5] - boxes[ao + 2]);
      const u = rr() * Math.PI * 2, v = Math.acos(2 * rr() - 1), d = 2 + Math.pow(rr(), 2) * 150;
      const ox = px + Math.sin(v) * Math.cos(u) * d, oy = py + Math.cos(v) * d, oz = pz + Math.sin(v) * Math.sin(u) * d;
      if (oy < 0.2 || inside(ox, oy, oz)) continue;
      const dx = px - ox, dy = py - oy, dz = pz - oz, L = Math.hypot(dx, dy, dz); const ux = dx / L, uy = dy / L, uz = dz / L;
      const [tA] = slab(ao, ox, oy, oz, ux, uy, uz); if (!isFinite(tA) || tA < 0) continue;
      rays++;
      // ¿alguna otra caja entra ANTES que A? (la primera superficie visible sería suya)
      sid++; let occluded = false;
      for (let s = 0; s <= tA && !occluded; s += CELL / 2) {
        const sx = ox + ux * s, sy = oy + uy * s, sz = oz + uz * s; const cx = Math.floor((sx - OR) / CELL), cz = Math.floor((sz - OR) / CELL);
        if (cx < 0 || cz < 0 || cx >= NC || cz >= NC) continue;
        for (const i of grid[cz * NC + cx]) {
          if (i === ai || stamp[i] === sid) continue; stamp[i] = sid;
          const [t0, t1] = slab(i * 6, ox, oy, oz, ux, uy, uz);
          if (t0 < tA - 1e-7 && t1 > 0) { occluded = true; break; }
        }
      }
      if (!occluded) { // último recurso: el punto de entrada de A puede estar en una celda no muestreada
        const ex = ox + ux * tA, ey = oy + uy * tA, ez = oz + uz * tA;
        if (!inside(ex + ux * 0.01, ey + uy * 0.01, ez + uz * 0.01) || true) { /* se comprueba abajo con barrido exhaustivo */ }
        let occ2 = false; for (let i = 0; i < boxes.length / 6 && !occ2; i++) { if (i === ai) continue; const o = i * 6; if (boxes[o] > Math.max(ox, ex) + 1 || boxes[o + 3] < Math.min(ox, ex) - 1 || boxes[o + 2] > Math.max(oz, ez) + 1 || boxes[o + 5] < Math.min(oz, ez) - 1) continue; const [t0, t1] = slab(o, ox, oy, oz, ux, uy, uz); if (t0 < tA - 1e-7 && t1 > 0) occ2 = true; }
        if (!occ2) { visibleHits++; byCat.visible = (byCat.visible ?? 0) + 1; }
      }
    }
  }
  check(`${nRem} cajas eliminadas · ${rays} rayos con A como primera caja alcanzada: visibles = ${visibleHits} (sin emparejar: ${unmatched})`, visibleHits === 0 && unmatched === 0);
  res.poda = { eliminadas: nRem, rayos: rays, rayosQueVenLaCaja: visibleHits, informe: w1on.prune, generado: w1on.genCounts };
  console.log("   informe de poda:", JSON.stringify(w1on.prune));

  fs.mkdirSync("docs/optimizacion-v3/datos", { recursive: true });
  fs.writeFileSync("docs/optimizacion-v3/datos/ab-test.json", JSON.stringify({ fails, ...res }, null, 1));
  console.log(fails === 0 ? "\nTODAS LAS COMPROBACIONES OK" : `\n${fails} COMPROBACIONES FALLIDAS`);
  process.exit(fails === 0 ? 0 : 1);
})();
