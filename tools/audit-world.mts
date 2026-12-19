// Auditoría de geometría del mundo (sin GPU): construye el mundo real y comprueba el límite, el muro, el suelo, los carteles y las colisiones.
// Uso: npx tsx tools/audit-world.mts
import * as THREE from "three";
import { World } from "../src/game/world";
import { WALL_IN as E } from "../src/game/materials";
(globalThis as any).document = { createElement: () => ({ getContext: () => new Proxy({}, { get: (_t, p) => p === "measureText" ? () => ({ width: 10 }) : () => {}, set: () => true }), width: 0, height: 0 }) };
const w = new World(false, true);
await w.build();
const W = w as any;
let fails = 0;
const check = (name: string, ok: boolean, extra = "") => { console.log(`${ok ? "OK  " : "FAIL"} ${name} ${extra}`); if (!ok) fails++; };
const f = (n: number) => n.toFixed(2);
console.log("colliders", w.nBoxes, w.genCounts, "sellado:", w.sealReport);

// 1) nada fuera de ±E (salvo mallas del muro)
const wallMeshes = new Set<THREE.Object3D>(W.wallParts.map((p: any) => p.mesh));
const bad: Record<string, number> = {}; const samples: Record<string, string[]> = {};
const note = (k: string, s: string) => { bad[k] = (bad[k] ?? 0) + 1; ((samples[k] ??= []).length < 4) && samples[k].push(s); };
w.group.traverse((o) => {
  const m = o as any;
  if (wallMeshes.has(o)) return;
  if (m.isInstancedMesh) {
    const a = m.instanceMatrix.array as Float32Array;
    for (let i = 0; i < m.count; i++) {
      const k = i * 16, sx = a[k], sz = a[k + 10], x = a[k + 12], y = a[k + 13], z = a[k + 14];
      if (y < -50) continue; // mallas de calentamiento (ocultas tras compilar)
      if (Math.max(Math.abs(x) + sx / 2, Math.abs(z) + sz / 2) > E + 1e-4) note("instancia", `(${f(x)},${f(y)},${f(z)})`);
    }
  } else if (m.isMesh && m.geometry?.attributes.position) {
    const p = m.geometry.attributes.position.array as Float32Array;
    if (p[1] < -50 && p.length <= 12 * 8) return;
    for (let i = 0; i < p.length; i += 3) if (Math.abs(p[i]) > E + 1e-4 || Math.abs(p[i + 2]) > E + 1e-4) { note(m === w.ground ? "suelo" : "malla", `${f(p[i])},${f(p[i + 1])},${f(p[i + 2])}`); break; }
  } else if (m.isLineSegments) {
    const p = m.geometry.attributes.position.array as Float32Array;
    for (let i = 0; i < p.length; i += 3) if (Math.abs(p[i]) > E || Math.abs(p[i + 2]) > E) { note("cable", `${f(p[i])},${f(p[i + 1])},${f(p[i + 2])}`); break; }
  }
});
check("nada visible fuera del límite (cajas, emisivos, follaje, detalle, cables, suelo, carteles)", Object.keys(bad).length === 0, JSON.stringify(bad) + JSON.stringify(samples));
const glow = W.fx.glow as THREE.InstancedMesh | null;
if (glow) { let n = 0; const a = glow.instanceMatrix.array as Float32Array; for (let i = 0; i < glow.count; i++) if (Math.max(Math.abs(a[i * 16 + 12]), Math.abs(a[i * 16 + 14])) + 7.5 > E + 1e-4) n++; check("resplandores de farola dentro del límite", n === 0, `${n}`); }

// 2) suelo
const gp = w.ground.geometry.attributes.position.array as Float32Array; let gm = 0;
for (let i = 0; i < gp.length; i += 3) gm = Math.max(gm, Math.abs(gp[i]), Math.abs(gp[i + 2]));
check("suelo ≤ cara interior del muro", gm <= E + 1e-6, `max=${gm}`);

// 3) muro: solo caras interior y superior; ninguna cara exterior/testa
let inner = 0, top = 0, other = 0, minY = 1e9, maxY = -1e9, tris = 0;
for (const p of W.wallParts as any[]) {
  const g = p.mesh.geometry as THREE.BufferGeometry, n = g.attributes.normal.array as Int8Array, pos = g.attributes.position.array as Float32Array;
  tris += g.index!.count / 3;
  for (let v = 0; v < n.length / 3; v++) {
    const nx = n[v * 3], ny = n[v * 3 + 1], nz = n[v * 3 + 2], x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    if (ny > 0) { top++; if (!p.top) other++; if (Math.abs(y - 95) > 1e-4) other++; }
    else if (p.top) other++;
    else {
      // la normal debe apuntar a la ciudad y el vértice estar en el plano ±E
      const okN = (nx < 0 && Math.abs(x - E) < 1e-4) || (nx > 0 && Math.abs(x + E) < 1e-4) || (nz < 0 && Math.abs(z - E) < 1e-4) || (nz > 0 && Math.abs(z + E) < 1e-4);
      if (okN && ny === 0) inner++; else other++;
      if (Math.abs(x) > E + 1e-4 || Math.abs(z) > E + 1e-4) other++;
    }
  }
}
check("muro: solo cara interior (en ±E, mirando a la ciudad) y cara superior (y=95)", other === 0 && inner > 0 && top > 0, `interior=${inner} superior=${top} otras=${other} triángulos=${tris} y∈[${minY},${maxY}]`);
// solapes de la cara superior: las 4 franjas no se pisan
const rects: number[][] = [];
for (const p of W.wallParts as any[]) if (p.top) { const g = p.mesh.geometry, pos = g.attributes.position.array as Float32Array; for (let q = 0; q < pos.length / 12; q++) { const xs = [0, 1, 2, 3].map((k) => pos[q * 12 + k * 3]), zs = [0, 1, 2, 3].map((k) => pos[q * 12 + k * 3 + 2]); rects.push([Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]); } }
let ov = 0; for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) { const a = rects[i], b = rects[j]; if (Math.min(a[1], b[1]) - Math.max(a[0], b[0]) > 1e-3 && Math.min(a[3], b[3]) - Math.max(a[2], b[2]) > 1e-3) ov++; }
check("cara superior sin solapes coplanares", ov === 0, `${rects.length} quads, ${ov} solapes`);

// 4) carteles: agujero + cartel en el mismo plano; ninguna cara completa detrás
const holes = W.holes as Map<any, any[]>;
let nh = 0, bad2 = 0;
for (const [o, hs] of holes) for (const h of hs) {
  nh++;
  if (!h.cells.length) bad2++;
}
check("carteles con agujero en la fachada", nh === w.signs.length && bad2 === 0, `${nh} agujeros, ${w.signs.length} carteles`);
// ninguna celda de la fachada solapa el cartel
let overlap = 0;
for (const [o, hs] of holes) for (const h of hs) {
  const a = [0, 1, 2, 0, 0, 1][h.f];
  void a;
  for (let k = 0; k < h.cells.length; k += 4) {
    const cu0 = h.cells[k], cu1 = h.cells[k + 1], cw0 = h.cells[k + 2], cw1 = h.cells[k + 3];
    if (Math.min(cu1, h.u1) - Math.max(cu0, h.u0) > 1e-5 && Math.min(cw1, h.w1) - Math.max(cw0, h.w0) > 1e-5) overlap++;
  }
}
check("las celdas de fachada no cubren el cartel", overlap === 0, `${overlap}`);

// 5) colisión: el muro ocupa todo el borde en cualquier altura
const bx = w.bx; let wallBoxes = 0;
for (let i = 0; i < w.nBoxes; i++) { const o = i * 6; if (bx[o + 4] > 5000) wallBoxes++; }
check("losas de colisión del muro (altura infinita)", wallBoxes === 4, `${wallBoxes}`);
let beyond = 0;
for (let i = 0; i < w.nBoxes; i++) { const o = i * 6; if (bx[o + 4] > 5000) continue; if (Math.max(Math.abs(bx[o]), Math.abs(bx[o + 3]), Math.abs(bx[o + 2]), Math.abs(bx[o + 5])) > E + 1e-4) beyond++; }
check("ningún otro colisionador cruza el límite", beyond === 0, `${beyond}`);
console.log("descartes grandes:", w.sealBig.length, w.sealBig.filter((o) => !(o.sx < 0.5 && o.sz < 0.5)).map((o) => [o.x, o.y, o.z, o.sx, o.sy, o.sz].map((n) => +n.toFixed(1)).join(" ")));
console.log(fails ? `\n${fails} FALLOS` : "\nTODO OK");
process.exit(fails ? 1 : 0);
