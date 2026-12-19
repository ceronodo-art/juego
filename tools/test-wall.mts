// Pruebas del muro con la física real (sin GPU). Uso: npx tsx tools/test-wall.mts
// Intenta cruzar/escalar el muro desde la calle, esquinas, azoteas altas y posiciones extremas; comprueba que el bloqueo es geometría visible.
import * as THREE from "three";
import { World, WALL_LIMITS } from "../src/game/world";
import { Player, type Inp } from "../src/game/player";
import { WALL_IN as E } from "../src/game/materials";
(globalThis as any).document = { createElement: () => ({ getContext: () => new Proxy({}, { get: (_t, p) => p === "measureText" ? () => ({ width: 10 }) : () => {}, set: () => true }), width: 0, height: 0 }) };
const w = new World(false, true);
await w.build();
const R = 0.32, DT = 1 / 60, O = E - WALL_LIMITS.overhang;
const inp = (yaw: number, o: Partial<Inp> = {}): Inp => ({ f: 1, r: 0, sprint: true, jump: false, jumpPressed: false, crouch: false, crouchPressed: false, yaw, pitch: 0, ...o });
const yawTo = (dx: number, dz: number) => Math.atan2(-dx, -dz);
let fails = 0; const check = (n: string, ok: boolean, e = "") => { console.log(`${ok ? "OK  " : "FAIL"} ${n} ${e}`); if (!ok) fails++; };
const bx = w.bx, nReal = w.nBoxes - 12;
const out = (p: Player) => Math.max(Math.abs(p.pos.x), Math.abs(p.pos.z)) + R - E;

// 0) geometría: el remate no invade nada y nada pisable llega a la altura del remate
{
  let invade = 0, standTop = 0;
  for (let i = 0; i < nReal; i++) {
    const o = i * 6, ext = Math.max(Math.abs(bx[o]), Math.abs(bx[o + 3]), Math.abs(bx[o + 2]), Math.abs(bx[o + 5]));
    if (ext > O - 0.001 && bx[o + 4] > WALL_LIMITS.body - 1) invade++;
    if (bx[o + 3] - bx[o] > 1.5 && bx[o + 5] - bx[o + 2] > 1.5) standTop = Math.max(standTop, bx[o + 4]);
  }
  check("el remate no invade ninguna estructura", invade === 0);
  check("cuerpo del muro más alto que toda superficie pisable (margen ≥ 15 m)", standTop + 15 < WALL_LIMITS.body, `techo pisable=${standTop.toFixed(1)} m · cuerpo=${WALL_LIMITS.body} m · remate hasta ${WALL_LIMITS.top} m`);
}
// 1) desde el suelo: carreras con saltos/slide/trepa hacia el muro desde 8 direcciones y todos los puntos del perímetro (incluidas esquinas)
{
  let maxOut = -1e9, runs = 0;
  const dirs: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  for (const [dx, dz] of dirs) for (let t = -1100; t <= 1100; t += 275) for (const aim of [0, 0.35]) {
    const p = new Player(w);
    p.respawn(new THREE.Vector3(dx === 0 ? t : Math.sign(dx) * (E - 110), 0.01, dz === 0 ? t : Math.sign(dz) * (E - 110)), 0);
    for (let f = 0; f < 60 * 20; f++) {
      const yaw = yawTo(dx + aim * dz, dz - aim * dx);
      p.update(DT, inp(yaw, { jumpPressed: f % 41 === 0, jump: f % 41 < 24, crouchPressed: f % 97 === 50, crouch: f % 97 > 50 && f % 97 < 60 }));
      maxOut = Math.max(maxOut, out(p));
    }
    runs++;
  }
  check(`muro desde la calle (${runs} carreras de 20 s con saltos/slide)`, maxOut <= 1e-6, `sobresalir máx=${maxOut.toFixed(4)} m`);
}
// 2) pegado al muro: trepar sin parar (avanzar + saltar + patada de pared) desde distintos puntos y esquinas
{
  let maxOut = -1e9, maxY = 0, runs = 0;
  const pts: [number, number, number, number][] = [];
  for (const t of [-1100, -300, 500, 1100]) pts.push([t, E - 1, 0, 1], [t, -E + 1, 0, -1], [E - 1, t, 1, 0], [-E + 1, t, -1, 0]);
  pts.push([E - 1, E - 1, 1, 1], [-E + 1, E - 1, -1, 1], [E - 1, -E + 1, 1, -1], [-E + 1, -E + 1, -1, -1]);
  for (const [x, z, dx, dz] of pts) for (const mode of [0, 1]) {
    const p = new Player(w);
    p.respawn(new THREE.Vector3(x - dx * 0.5, 0.01, z - dz * 0.5), 0);
    for (let f = 0; f < 60 * 40; f++) {
      const yaw = yawTo(dx, dz) + (mode ? Math.sin(f / 30) * 0.4 : 0);
      p.update(DT, inp(yaw, { jump: true, jumpPressed: f % (mode ? 17 : 29) === 0 }));
      maxOut = Math.max(maxOut, out(p));
      maxY = Math.max(maxY, p.pos.y);
    }
    runs++;
  }
  check(`trepar el muro sin parar (${runs} intentos de 40 s)`, maxOut <= 1e-6, `salida máx=${maxOut.toFixed(4)} m · altura máx alcanzada=${maxY.toFixed(1)} m`);
  check("no se llega al remate trepando (altura < cuerpo)", maxY < WALL_LIMITS.body - 5, `${maxY.toFixed(1)} m < ${WALL_LIMITS.body} m`);
}
// 3) azoteas/torres altas cerca del muro: correr y saltar hacia fuera
{
  const tops: { x: number; y: number; z: number; dx: number; dz: number }[] = [];
  for (let i = 0; i < nReal; i++) {
    const o = i * 6, top = bx[o + 4];
    if (top < 40 || bx[o + 3] - bx[o] < 4) continue;
    const cx = (bx[o] + bx[o + 3]) / 2, cz = (bx[o + 2] + bx[o + 5]) / 2, d = E - Math.max(Math.abs(cx), Math.abs(cz));
    if (d > 150) continue;
    const dx = Math.abs(cx) >= Math.abs(cz) ? Math.sign(cx) : 0, dz = dx === 0 ? Math.sign(cz) : 0;
    tops.push({ x: cx, y: top, z: cz, dx, dz });
  }
  let maxOut = -1e9, n = 0, maxY = 0;
  for (const tp of tops) for (const lat of [0, 0.5, -0.5]) {
    const p = new Player(w);
    p.respawn(new THREE.Vector3(tp.x, tp.y + 0.02, tp.z), 0);
    for (let f = 0; f < 60 * 14; f++) {
      p.update(DT, inp(yawTo(tp.dx + lat * tp.dz, tp.dz - lat * tp.dx), { jumpPressed: f % 31 === 0, jump: f % 31 < 24 }));
      maxOut = Math.max(maxOut, out(p));
      maxY = Math.max(maxY, p.pos.y);
    }
    n++;
  }
  check(`desde azoteas y torres cercanas al muro (${n} saltos de 14 s)`, maxOut <= 1e-6, `salida máx=${maxOut.toFixed(4)} m · altura máx=${maxY.toFixed(1)} m`);
}
// 4) posiciones extremas (más allá de lo alcanzable): pegado al muro y al remate a alturas hasta el borde superior
{
  let maxOut = -1e9, n = 0;
  for (const [sx, sz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1]] as [number, number][]) for (const y0 of [150, 230, 256, 262, 268]) for (const back of [4, 14, 30]) {
    const p = new Player(w);
    p.respawn(new THREE.Vector3(sx * (E - back), y0, sz * (E - back)), 0);
    if (w.overlaps(p.pos.x - R, p.pos.y, p.pos.z - R, p.pos.x + R, p.pos.y + 1.8, p.pos.z + R)) continue; // posición inicial dentro de un sólido: no es una ruta
    let mo = -1e9;
    for (let f = 0; f < 60 * 8; f++) {
      p.update(DT, inp(yawTo(sx, sz), { jump: true, jumpPressed: f % 20 === 0 }));
      mo = Math.max(mo, out(p));
    }
    if (mo > 1e-6) console.log(`   fuga: lado (${sx},${sz}) y0=${y0} a ${back} m → ${mo.toFixed(2)}`);
    maxOut = Math.max(maxOut, mo);
    n++;
  }
  check(`pegado al muro/remate a alturas extremas (${n} casos hasta ${WALL_LIMITS.top} m)`, maxOut <= 1e-6, `salida máx=${maxOut.toFixed(4)} m`);
}
console.log(fails ? `\n${fails} FALLOS` : "\nTodo OK");
process.exit(fails ? 1 : 0);
