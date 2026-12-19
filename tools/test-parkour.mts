// Pruebas de parkour sin GPU (física real del juego). Uso: npx tsx tools/test-parkour.mts
// 1) escenarios sintéticos (vault, trepa, slide, voltereta, carrera y salto de pared, impulso al aterrizar)
// 2) los 12 miradores son alcanzables subiendo sus escaleras en el mundo real
import * as THREE from "three";
import { Player as PNew, type Inp } from "../src/game/player";
import { Player as POld } from "../src/game/player_old";
const Player = (process.env.OLD ? POld : PNew) as typeof PNew;

const R = 0.32;
class Mini {
  bx: Float32Array; nBoxes: number;
  constructor(boxes: number[][]) { this.bx = new Float32Array(boxes.flat()); this.nBoxes = boxes.length; }
  query(a: number, b: number, c: number, d: number, e: number, f: number, out: number[]) {
    out.length = 0;
    for (let i = 0; i < this.nBoxes; i++) { const o = i * 6, x = this.bx; if (x[o] < d && x[o + 3] > a && x[o + 1] < e && x[o + 4] > b && x[o + 2] < f && x[o + 5] > c) out.push(i); }
    return out.length;
  }
  overlaps(a: number, b: number, c: number, d: number, e: number, f: number) { return this.query(a, b, c, d, e, f, []) > 0; }
  contain() { return false; }
}
const inp = (o: Partial<Inp> = {}): Inp => ({ f: 1, r: 0, sprint: true, jump: false, jumpPressed: false, crouch: false, crouchPressed: false, yaw: 0, pitch: 0, ...o });
let fails = 0;
const check = (n: string, ok: boolean, e = "") => { console.log(`${ok ? "OK  " : "FAIL"} ${n} ${e}`); if (!ok) fails++; };
const mk = (boxes: number[][], x = 0, y = 0, z = 0) => { const p = new Player(new Mini(boxes) as never); p.respawn(new THREE.Vector3(x, y, z), 0); return p; };
const DT = 1 / 60;
// yaw 0 → avanzar hacia −Z
const run = (p: Player, sec: number, f: (t: number, p: Player) => Partial<Inp>, onStep?: (t: number, p: Player) => void) => {
  for (let i = 0; i < sec * 60; i++) { p.update(DT, inp(f(i * DT, p))); onStep?.(i * DT, p); }
};
const FLOOR: number[] = [];
const modes = (p: Player, sec: number, f: (t: number, p: Player) => Partial<Inp>) => { const m = new Set<string>(); run(p, sec, f, (_t, q) => m.add(q.mode)); return m; };

// --- vault / trepa: SALTAR obligatorio
{
  const wall = [[-3, 0, -12, 3, 1.0, -11]];
  let p = mk(wall, 0, 0, 0); let ms = modes(p, 3, (t) => ({ jump: t > 0.5 && t < 2.2, jumpPressed: Math.abs(t - 1.0) < 1e-3 || (t > 0.98 && t < 1.0) }));
  // sprint hacia el obstáculo; se pulsa saltar a ~4 m del borde
  p = mk(wall, 0, 0, 0);
  let vault = false, endSpeed = 0, z0 = 0;
  run(p, 3, (t, q) => ({ jump: q.pos.z < -6.5 && q.pos.z > -11.5 && t > 0.2, jumpPressed: false }), (t, q) => { if (q.mode === "mantle" && q.vault) vault = true; if (q.pos.z < -13.5 && !z0) { z0 = 1; endSpeed = q.speed; } });
  check("vault de obstáculo de 1 m a sprint con SALTAR (sin parar)", vault && p.pos.z < -13, `speed salida=${endSpeed.toFixed(1)} z=${p.pos.z.toFixed(1)}`);
  p = mk(wall, 0, 0, 0); ms = modes(p, 3, () => ({}));
  check("SIN pulsar saltar no se trepa solo", !ms.has("mantle") && p.pos.z > -11.5, `z=${p.pos.z.toFixed(2)}`);
}
// --- trepa de borde alto (1.5 m) parado
{
  const b = [[-3, 0, -3, 3, 1.5, -2]];
  const p = mk(b, 0, 0, 0);
  let ym = 0; const ms = new Set<string>();
  run(p, 3, (t) => ({ sprint: false, jump: t > 0.7, jumpPressed: Math.abs(t - 0.7) < DT }), (_t, q) => { ms.add(q.mode); ym = Math.max(ym, q.pos.y); });
  check("trepa de un borde de 1,5 m (SALTAR + avanzar)", ms.has("mantle") && ym > 1.4, `y máx=${ym.toFixed(2)}`);
}
// --- slide y roll
{
  const p = mk([], 0, 0, 0);
  let slideSp = 0, slid = false;
  run(p, 2, (t) => ({ crouchPressed: Math.abs(t - 0.9) < DT / 2 }), (_t, q) => { if (q.mode === "slide") { slid = true; slideSp = Math.max(slideSp, q.speed); } });
  check("slide en sprint con DESLIZAR", slid && slideSp > 9, `pico=${slideSp.toFixed(1)}`);
  const q = mk([[-50, 0, -50, 50, 0.001, 50]], 0, 6, 0); // caída de 6 m
  let rolled = false, sp0 = 0, spEnd = 0;
  run(q, 2.5, (t) => ({ crouchPressed: t > 0.55 && t < 0.58, crouch: t > 0.55 && t < 0.9 }), (_t, p2) => { if (p2.mode === "roll" && !rolled) { rolled = true; sp0 = p2.speed; } if (rolled && p2.mode === "move" && !spEnd) spEnd = p2.speed; });
  check("voltereta al caer con DESLIZAR", rolled, `vel=${sp0.toFixed(1)} salida=${spEnd.toFixed(1)}`);
}
// --- aterrizaje encadenado: saltar al caer conserva la velocidad
{
  const mkDrop = (jumpOnLand: boolean) => {
    const p = mk([[-50, 0, -50, 50, 0.001, 50]], 0, 3, 0); p.vel.z = -9.6;
    let after = 0; let landed = false;
    run(p, 1.2, (t) => ({ jump: jumpOnLand, jumpPressed: jumpOnLand && t > 0.3 && t < 0.34 }), (_t, q) => { if (q.onGround && !landed) { landed = true; } if (landed && !after) after = q.speed; });
    return after;
  };
  const a = mkDrop(true), b = mkDrop(false);
  check("caer de 3 m en carrera: saltar al aterrizar conserva el impulso", a > 9.2 && a >= b, `con salto=${a.toFixed(2)} sin=${b.toFixed(2)}`);
}
// --- carrera de pared + salto de pared
{
  const wall = [[-30, 0, -40, 30, 40, -39]]; // pared a lo largo de X en z=-39..-40, cara en z=-39
  const p = mk(wall, -20, 0, -36.5);
  let wr = false, wj = false, vyMax = -9;
  p.onEvent = (e) => { if (e === "walljump") wj = true; };
  // sprint en diagonal hacia la pared, saltar, luego saltar de nuevo en la pared
  run(p, 3, (t) => ({ yaw: -0.9, jump: (t > 0.2 && t < 0.7) || (t > 1.1 && t < 1.2), jumpPressed: Math.abs(t - 0.2) < DT || Math.abs(t - 1.1) < DT }), (_t, q) => { if (q.mode === "wallrun") { wr = true; vyMax = Math.max(vyMax, q.pos.y); } });
  check("carrera por pared tras salto diagonal", wr, `altura máx=${vyMax.toFixed(1)}`);
  check("salto de pared desde la carrera", wj);
}
{
  // patada de pared: caer pegado a una pared y pulsar SALTAR sin avanzar
  const wall = [[-30, 0, -40, 30, 60, -39]];
  const p = mk(wall, 0, 30, -38.6);
  let kicked = false; p.onEvent = (e) => { if (e === "walljump") kicked = true; };
  run(p, 1, (t) => ({ f: 0, sprint: false, jumpPressed: Math.abs(t - 0.1) < DT / 2 }));
  check("patada de pared al caer (SALTAR junto a la pared)", kicked, `vy=${p.vel.y.toFixed(1)}`);
}

// ------------------------------------------------------------------ mundo real: miradores
const { World } = await import("../src/game/world");
(globalThis as any).document = { createElement: () => ({ getContext: () => new Proxy({}, { get: (_t, k) => k === "measureText" ? () => ({ width: 10 }) : () => {}, set: () => true }), width: 0, height: 0 }) };
const w = new World(false, true); await w.build();
{
  let ok = 0;
  const bx = w.bx;
  for (const b of w.beacons) {
    // peldaños de la escalera helicoidal: losas de 1 m de canto, <5 m de lado, en el anillo del fuste; se recorren en orden de altura
    const q: number[] = [];
    const n = w.query(b.pos.x - 40, 0, b.pos.z - 40, b.pos.x + 40, b.pos.y + 1, b.pos.z + 40, q);
    const steps: { x: number; z: number; top: number }[] = [];
    for (let k = 0; k < n; k++) {
      const o = q[k] * 6, sx = bx[o + 3] - bx[o], sz = bx[o + 5] - bx[o + 2], th = bx[o + 4] - bx[o + 1];
      const cxx = (bx[o] + bx[o + 3]) / 2, czz = (bx[o + 2] + bx[o + 5]) / 2;
      if (Math.hypot(cxx - b.pos.x, czz - b.pos.z) < 24 && sx < 5 && sz < 5 && Math.abs(th - 1) < 0.02 && bx[o + 4] <= b.pos.y + 0.5) steps.push({ x: (bx[o] + bx[o + 3]) / 2, z: (bx[o + 2] + bx[o + 5]) / 2, top: bx[o + 4] });
    }
    steps.sort((a, c) => a.top - c.top || a.x - c.x);
    const p = new Player(w);
    const s0 = steps[0];
    const dl = Math.hypot(s0.x - b.pos.x, s0.z - b.pos.z) || 1;
    p.respawn(new THREE.Vector3(s0.x + ((s0.x - b.pos.x) / dl) * 2, 0.01, s0.z + ((s0.z - b.pos.z) / dl) * 2), 0);
    let i = 0, best = 0, stuck = 0, lastI = -1;
    for (let f = 0; f < 60 * 400; f++) {
      while (i < steps.length - 1 && Math.hypot(steps[i].x - p.pos.x, steps[i].z - p.pos.z) < 0.9 && p.pos.y > steps[i].top - 0.3) i++;
      if (i !== lastI) { lastI = i; stuck = 0; } else stuck++;
      if (stuck > 60 * 12) break;
      const last = i === steps.length - 1 && p.pos.y > steps[i].top - 0.3;
      const t = last ? { x: b.pos.x, z: b.pos.z } : steps[i];
      const yaw = Math.atan2(-(t.x - p.pos.x), -(t.z - p.pos.z));
      p.update(DT, inp({ yaw, sprint: false, jump: stuck > 90, jumpPressed: stuck > 90 && f % 40 === 0 }));
      best = Math.max(best, p.pos.y);
      if (p.pos.y > b.pos.y - 1 && i >= steps.length - 1) break; // en la azotea del mirador (el último tramo hasta la baliza es llano)
    }
    const reached = Math.hypot(b.pos.x - p.pos.x, b.pos.z - p.pos.z) < 20 && p.pos.y > b.pos.y - 1;
    if (reached) ok++;
    console.log(`  mirador «${b.name}» altura ${b.pos.y.toFixed(0)} m (${steps.length} peldaños) → máx ${best.toFixed(1)} m ${reached ? "ALCANZADO" : "NO alcanzado (peldaño " + i + ")"}`);
  }
  check(`miradores alcanzables subiendo (${ok}/${w.beacons.length})`, ok === w.beacons.length);
}
console.log(fails ? `\n${fails} FALLOS` : "\nTodo OK");
process.exit(fails ? 1 : 0);
