// Pruebas de física sin GPU: contención del muro desde todas las rutas + colisión de props. Uso: npx tsx tools/test-containment.mts
import * as THREE from "three";
import { World } from "../src/game/world";
import { Player, type Inp } from "../src/game/player";
import { WALL_IN as E } from "../src/game/materials";
(globalThis as any).document = { createElement: () => ({ getContext: () => new Proxy({}, { get: (_t, p) => p === "measureText" ? () => ({ width: 10 }) : () => {}, set: () => true }), width: 0, height: 0 }) };
const w = new World(false, true);
await w.build();
const R = 0.32;
let seed = 12345; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const mkInp = (yaw: number, o: Partial<Inp> = {}): Inp => ({ f: 1, r: 0, sprint: true, jump: false, jumpPressed: false, crouch: false, crouchPressed: false, yaw, pitch: 0, ...o });
const yawTo = (dx: number, dz: number) => Math.atan2(-dx, -dz);
let fails = 0; const check = (n: string, ok: boolean, e = "") => { console.log(`${ok ? "OK  " : "FAIL"} ${n} ${e}`); if (!ok) fails++; };

// colisionadores altos y colisionadores "normales"
const bx = w.bx;
const tallBoxes: number[] = [];
for (let i = 0; i < w.nBoxes; i++) { const o = i * 6; if (bx[o + 4] < 5000) tallBoxes.push(i); }

function penetration(p: Player): number {
  // mayor solape (m) del cuerpo con algún colisionador (0 = no hay)
  let worst = 0; const h = p.h;
  const q: number[] = [];
  const n = w.query(p.pos.x - R, p.pos.y + 0.02, p.pos.z - R, p.pos.x + R, p.pos.y + h, p.pos.z + R, q);
  for (let k = 0; k < n; k++) {
    const o = q[k] * 6;
    const ox = Math.min(bx[o + 3], p.pos.x + R) - Math.max(bx[o], p.pos.x - R), oy = Math.min(bx[o + 4], p.pos.y + h) - Math.max(bx[o + 1], p.pos.y), oz = Math.min(bx[o + 5], p.pos.z + R) - Math.max(bx[o + 2], p.pos.z - R);
    worst = Math.max(worst, Math.min(ox, oy, oz));
  }
  return worst;
}

// 1) Carreras al muro desde toda la periferia (suelo), con salto, slide y trepa, 8 direcciones, incluidas las esquinas
{
  let maxOut = -1e9, worstH = 0, runs = 0, onTop = 0;
  const dirs: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  for (const [dx, dz] of dirs) for (let t = -1100; t <= 1100; t += 275) for (const aim of [0, 1]) {
    const p = new Player(w);
    const sx = dx !== 0 && dz === 0 ? E - 120 : dx !== 0 ? Math.sign(dx) * (E - 120) : t, sz = dz !== 0 && dx === 0 ? Math.sign(dz) * (E - 120) : dz !== 0 ? Math.sign(dz) * (E - 120) : t;
    const pos = new THREE.Vector3(dx === 0 ? t : Math.sign(dx) * (E - 120), 0.01, dz === 0 ? t : Math.sign(dz) * (E - 120));
    void sx; void sz;
    p.respawn(pos, 0);
    const jy = (dx === 0 ? 0 : 0); void jy;
    for (let f = 0; f < 60 * 25; f++) {
      const yaw = yawTo(dx + (aim ? 0.15 * dz : 0), dz - (aim ? 0.15 * dx : 0));
      p.update(1 / 60, mkInp(yaw, { jumpPressed: f % 41 === 0, jump: f % 41 < 20, crouchPressed: f % 97 === 50, crouch: f % 97 > 50 && f % 97 < 60 }));
      const out = Math.max(Math.abs(p.pos.x), Math.abs(p.pos.z)) + R - E;
      maxOut = Math.max(maxOut, out);
      if (p.pos.y > 90 && Math.max(Math.abs(p.pos.x), Math.abs(p.pos.z)) > E - 6) onTop++;
    }
    runs++;
  }
  check(`muro desde el suelo (${runs} carreras de 25 s, saltos/slide)`, maxOut <= 1e-6, `sobresalir máx=${maxOut.toFixed(4)} m`);
}

// 2) Desde azoteas y torres altas: teletransporte a la cima de torres cercanas al muro y carrera + salto hacia fuera
{
  // cajas altas (techo ≥ 60 m) cuyos bordes estén a < 120 m del muro
  const tops: { x: number; y: number; z: number; dx: number; dz: number }[] = [];
  for (const i of tallBoxes) {
    const o = i * 6, top = bx[o + 4];
    if (top < 60) continue;
    const cx = (bx[o] + bx[o + 3]) / 2, cz = (bx[o + 2] + bx[o + 5]) / 2;
    const dist = E - Math.max(Math.abs(cx), Math.abs(cz));
    if (dist > 140) continue;
    const dx = Math.abs(cx) >= Math.abs(cz) ? Math.sign(cx) : 0, dz = dx === 0 ? Math.sign(cz) : 0;
    tops.push({ x: cx, y: top, z: cz, dx, dz });
  }
  let maxOut = -1e9, aboveWall = 0, n = 0;
  for (const tp of tops) {
    for (const lateral of [0, 0.4, -0.4]) {
      const p = new Player(w);
      p.respawn(new THREE.Vector3(tp.x, tp.y + 0.02, tp.z), 0);
      for (let f = 0; f < 60 * 14; f++) {
        const yaw = yawTo(tp.dx + lateral * tp.dz, tp.dz - lateral * tp.dx);
        p.update(1 / 60, mkInp(yaw, { jumpPressed: f % 31 === 0, jump: f % 31 < 24 }));
        maxOut = Math.max(maxOut, Math.max(Math.abs(p.pos.x), Math.abs(p.pos.z)) + R - E);
        if (Math.max(Math.abs(p.pos.x), Math.abs(p.pos.z)) > E - 40 && p.pos.y > 95) aboveWall++;
      }
      n++;
    }
  }
  check(`muro desde azoteas/torres altas (${n} carreras desde ${tops.length} cimas)`, maxOut <= 1e-6, `sobresalir máx=${maxOut.toFixed(4)} m; frames sobre la cota del muro y cerca de él: ${aboveWall}`);
}

// 3) Fuzz de parkour: posiciones/entradas aleatorias, incluidos viaductos y esquinas; el jugador nunca pisa fuera ni se incrusta en un colisionador
{
  let maxOut = -1e9, maxPen = 0, n = 0, worstAt = "";
  for (let r = 0; r < 220; r++) {
    const p = new Player(w);
    // salida aleatoria: calles/viaductos/esquinas cerca del borde
    const edge = rnd() < 0.7;
    const x = edge ? (rnd() < 0.5 ? -1 : 1) * (E - 10 - rnd() * 90) : (rnd() - 0.5) * 2 * (E - 10);
    const z = edge ? (rnd() - 0.5) * 2 * (E - 10) : (rnd() - 0.5) * 2 * (E - 10);
    const [sx, sz] = rnd() < 0.5 ? [x, z] : [z, x];
    const onViaduct = rnd() < 0.2;
    p.respawn(new THREE.Vector3(onViaduct ? sx : sx, onViaduct ? 12.02 : 0.01, onViaduct ? -1152 + 8 * 96 + (rnd() - 0.5) * 8 : sz), 0);
    let yaw = rnd() * Math.PI * 2;
    for (let f = 0; f < 60 * 12; f++) {
      if (f % 50 === 0) yaw += (rnd() - 0.5) * 1.5;
      p.update(1 / 60, mkInp(yaw, { f: rnd() < 0.05 ? 0 : 1, r: rnd() < 0.2 ? (rnd() < 0.5 ? 1 : -1) : 0, jumpPressed: rnd() < 0.04, jump: rnd() < 0.5, crouchPressed: rnd() < 0.01, crouch: rnd() < 0.05 }));
      maxOut = Math.max(maxOut, Math.max(Math.abs(p.pos.x), Math.abs(p.pos.z)) + R - E);
      if (f % 3 === 0 && p.mode !== "mantle") { const pen = penetration(p); if (pen > maxPen) { maxPen = pen; worstAt = `${p.pos.x.toFixed(1)},${p.pos.y.toFixed(1)},${p.pos.z.toFixed(1)} ${p.mode}`; } }
    }
    n++;
  }
  check(`fuzz de parkour (${n} rutas de 12 s)`, maxOut <= 1e-6, `sobresalir máx=${maxOut.toFixed(4)} m`);
  check("sin incrustarse en colisionadores (solape ≤ 4 cm)", maxPen <= 0.04, `máx=${maxPen.toFixed(3)} m en ${worstAt}`);
}

// 4) Forzar al jugador fuera del límite (bug hipotético): la sujeción lo devuelve
{
  const p = new Player(w);
  for (const [x, y, z] of [[E + 5, 300, 0], [-E - 40, 10, E + 9], [0, 99, -E - 3]]) {
    p.respawn(new THREE.Vector3(x, y, z), 0);
    p.update(1 / 60, mkInp(0, { f: 0 }));
    check(`reaparecer fuera (${x},${y},${z}) → dentro`, Math.max(Math.abs(p.pos.x), Math.abs(p.pos.z)) + R <= E + 1e-6, `pos=${p.pos.x.toFixed(2)},${p.pos.z.toFixed(2)}`);
  }
}

// 5) Colisión de props: correr contra farolas/postes/mástiles desde 4 lados → el cuerpo no los atraviesa
{
  const props: number[] = [];
  for (let i = 0; i < w.nBoxes; i++) {
    const o = i * 6; const sx = bx[o + 3] - bx[o], sz = bx[o + 5] - bx[o + 2], sy = bx[o + 4] - bx[o + 1];
    if (bx[o + 4] > 5000) continue;
    if (bx[o + 1] < 0.01 && sx < 0.35 && sz < 0.35 && sy > 7 && sy < 10.5) props.push(i); // farolas y postes
  }
  let tested = 0, pierced = 0;
  for (let k = 0; k < props.length; k += Math.max(1, Math.floor(props.length / 120))) {
    const o = props[k] * 6, cx = (bx[o] + bx[o + 3]) / 2, cz = (bx[o + 2] + bx[o + 5]) / 2;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const p = new Player(w);
      p.respawn(new THREE.Vector3(cx - dx * 4, 0.01, cz - dz * 4), 0);
      let crossed = false;
      for (let f = 0; f < 60 * 2.5; f++) {
        p.update(1 / 60, mkInp(yawTo(dx, dz), { sprint: false }));
        // atravesar = estar al otro lado del eje del poste
        if ((p.pos.x - cx) * dx + (p.pos.z - cz) * dz > 0.05 && Math.abs((p.pos.x - cx) * dz) + Math.abs((p.pos.z - cz) * dx) < 0.1) crossed = true;
      }
      tested++; if (crossed) pierced++;
    }
  }
  check(`farolas/postes sólidos (${props.length} encontrados, ${tested} choques)`, tested > 0 && pierced === 0, `atravesados: ${pierced}`);
}
console.log(fails ? `\n${fails} FALLOS` : "\nTODO OK");
process.exit(fails ? 1 : 0);
