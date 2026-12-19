/**
 * Simulación OFFLINE con rasterizador por software (NO es una medición en GPU): usa la geometría REAL del juego, el mismo
 * World.update() (culling por distancia/niebla/oclusión), el mismo frustum culling y el mismo orden de dibujo que three.js
 * (renderOrder → material.id → z de la esfera de cada chunk) y cuenta los fragmentos que PASAN el test de profundidad
 * (= sombreados, suponiendo early-Z), por clase de shader. Compara "todo apagado" (= versión anterior) con "todo encendido".
 * Uso:  npx tsx tests/overdraw-sim.ts
 */
import "./harness";
import fs from "node:fs";
import * as THREE from "three";
import { World } from "../src/game/world";
import { setOpts, OPT_NAMES } from "../src/game/opt";
import { makeConcrete, makeSkyMaterial } from "../src/game/materials";

const W = 480, H = 270;
const POINTS = [
  { name: "P1 0 m fachada", x: 18.2, y: 0.01, z: 40, yaw: -Math.PI / 2, pitch: 0.02 },
  { name: "P2 31 m", x: 0, y: 31, z: 60, yaw: -Math.PI * 0.75, pitch: 0.05 },
  { name: "P3 14 m", x: 0, y: 14, z: -200, yaw: -Math.PI * 0.75, pitch: 0.05 },
  { name: "P4 17 m calle elevada", x: 384, y: 18.01, z: 0, yaw: 0, pitch: 0.03 },
  { name: "P5 85 m", x: 0, y: 85, z: 0, yaw: -Math.PI * 0.75, pitch: -0.08 },
];
// coste relativo por fragmento (ALU aproximadas del GLSL; SUPUESTO documentado, no medido)
const COST: Record<string, number> = { sky: 260, ground: 300, wall0: 320, wall1: 130, far: 70, emis: 20, foli: 90 };
const box = new THREE.BoxGeometry(1, 1, 1);
const bpos = box.attributes.position.array as Float32Array, bidx = box.index!.array as Uint16Array;

function classOf(mesh: THREE.InstancedMesh): string {
  const mat = mesh.material as THREE.Material & { customProgramCacheKey?: () => string };
  const k = mat.customProgramCacheKey ? mat.customProgramCacheKey() : "";
  if (k.startsWith("concrete")) { const lod = +k.split("-")[3]; return lod === 0 ? "wall0" : lod === 1 ? "wall1" : "far"; }
  if (k.startsWith("emissive")) return "emis";
  return "foli";
}

async function build(flags: string[] | 'all') {
  const on = flags === 'all' || flags.includes('order');
  setOpts(Object.fromEntries(OPT_NAMES.map((k) => [k, flags === 'all' || flags.includes(k)])));
  const skyMat = makeSkyMaterial(); const groundMat = makeConcrete(false, true); // mismo orden de creación que el motor (ids de material)
  const w = new World(false, true); await w.build();
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000), groundMat); ground.rotation.x = -Math.PI / 2; ground.renderOrder = on ? 2 : 0; ground.updateMatrixWorld(true);
  const sky = new THREE.Mesh(new THREE.SphereGeometry(100, 4, 4), skyMat); sky.renderOrder = on ? 3 : -1000;
  return { w, ground, sky, on };
}

function simulate(S: Awaited<ReturnType<typeof build>>, p: (typeof POINTS)[number], fogMul: number) {
  const cam = new THREE.PerspectiveCamera(58, W / H, 0.15, 6000);
  const fx = -Math.sin(p.yaw) * Math.cos(p.pitch), fy = Math.sin(p.pitch), fz = -Math.cos(p.yaw) * Math.cos(p.pitch);
  cam.position.set(p.x - fx * 4.2, Math.max(0.3, p.y + 1.58 - fy * 4.2 + 0.18), p.z - fz * 4.2);
  cam.rotation.set(p.pitch, p.yaw, 0, "YXZ"); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  const pv = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  const fr = new THREE.Frustum().setFromProjectionMatrix(pv);
  const den = (1.35 / 1250) * fogMul * 0.82;
  for (let i = 0; i < 3; i++) S.w.update(cam.position, fr, { view: 1250, mid: 280, detail: 260, cables: true, night: 0, fogDen: den }, false);
  // lista de dibujo opaca como three: renderOrder, material.id, z
  type Item = { mesh: THREE.Object3D; ro: number; mid: number; z: number; cls: string };
  const items: Item[] = []; const v = new THREE.Vector3();
  let inst = { wall0: 0, wall1: 0, far: 0, emis: 0, foli: 0 } as Record<string, number>; let calls = 0;
  S.w.group.traverse((o) => {
    const m = o as THREE.InstancedMesh;
    if (!m.isInstancedMesh || !m.visible || (m.material as THREE.Material).transparent) return;
    if (!fr.intersectsObject(m)) return;
    v.copy(m.boundingSphere!.center).applyMatrix4(m.matrixWorld).applyMatrix4(pv);
    const cls = classOf(m); inst[cls] += m.count; calls++;
    items.push({ mesh: m, ro: m.renderOrder, mid: (m.material as THREE.Material).id, z: v.z, cls });
  });
  items.push({ mesh: S.ground, ro: S.ground.renderOrder, mid: (S.ground.material as THREE.Material).id, z: 0.99, cls: "ground" });
  items.push({ mesh: S.sky, ro: S.sky.renderOrder, mid: (S.sky.material as THREE.Material).id, z: 1, cls: "sky" });
  items.sort((a, b) => a.ro - b.ro || a.mid - b.mid || a.z - b.z);

  const depth = new Float32Array(W * H).fill(1);
  const frag: Record<string, number> = { sky: 0, ground: 0, wall0: 0, wall1: 0, far: 0, emis: 0, foli: 0 };
  const e = pv.elements; let tris = 0;
  const tri = (cls: string, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) => {
    // clip space
    const cl = (x: number, y: number, z: number) => [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14], e[3] * x + e[7] * y + e[11] * z + e[15]];
    let poly = [cl(ax, ay, az), cl(bx, by, bz), cl(cx, cy, cz)];
    const out: number[][] = [];
    for (let i = 0; i < poly.length; i++) { // plano near: z + w >= 0
      const A = poly[i], B = poly[(i + 1) % poly.length]; const da = A[2] + A[3], db = B[2] + B[3];
      if (da >= 0) out.push(A);
      if ((da >= 0) !== (db >= 0)) { const t = da / (da - db); out.push([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t, A[3] + (B[3] - A[3]) * t]); }
    }
    poly = out; if (poly.length < 3) return;
    tris++;
    const P = poly.map((q) => [(q[0] / q[3] * 0.5 + 0.5) * W, (1 - (q[1] / q[3] * 0.5 + 0.5)) * H, q[2] / q[3]]);
    for (let k = 1; k < P.length - 1; k++) {
      const a = P[0], b = P[k], c = P[k + 1];
      const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
      if (cls !== "sky" && area >= 0) continue; // cara trasera (en pantalla y hacia abajo, frontal = área negativa)
      if (cls === "sky" && area <= 0 && false) continue;
      const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))), x1 = Math.min(W - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
      const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))), y1 = Math.min(H - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
      if (x1 < x0 || y1 < y0) continue;
      const inv = 1 / area;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const w0 = ((b[0] - px) * (c[1] - py) - (c[0] - px) * (b[1] - py)) * inv, w1 = ((c[0] - px) * (a[1] - py) - (a[0] - px) * (c[1] - py)) * inv, w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = w0 * a[2] + w1 * b[2] + w2 * c[2];
        const i = y * W + x;
        if (z <= depth[i]) { frag[cls]++; if (cls !== "sky") depth[i] = z; }
      }
    }
  };
  const mv = new THREE.Matrix4(), tmp = new THREE.Vector3();
  for (const it of items) {
    if (it.cls === "sky") { for (let i = 0; i < W * H; i++) if (1 <= depth[i]) frag.sky++; continue; } // z = w → profundidad 1.0, sin escritura
    if (it.cls === "ground") {
      const Y = 0, R = 4500;
      const g = [[-R, Y, -R], [R, Y, -R], [R, Y, R], [-R, Y, R]];
      tri("ground", ...(g[0] as [number, number, number]), ...(g[2] as [number, number, number]), ...(g[1] as [number, number, number]));
      tri("ground", ...(g[0] as [number, number, number]), ...(g[3] as [number, number, number]), ...(g[2] as [number, number, number]));
      continue;
    }
    const m = it.mesh as THREE.InstancedMesh;
    for (let n = 0; n < m.count; n++) {
      m.getMatrixAt(n, mv);
      const el = mv.elements;
      for (let t = 0; t < bidx.length; t += 3) {
        const q: number[] = [];
        for (let k = 0; k < 3; k++) { tmp.set(bpos[bidx[t + k] * 3], bpos[bidx[t + k] * 3 + 1], bpos[bidx[t + k] * 3 + 2]); q.push(tmp.x * el[0] + el[12], tmp.y * el[5] + el[13], tmp.z * el[10] + el[14]); }
        tri(it.cls, q[0], q[1], q[2], q[3], q[4], q[5], q[6], q[7], q[8]);
      }
    }
  }
  const cost = Object.entries(frag).reduce((s, [k, n]) => s + n * COST[k], 0);
  const costNoSky = cost - frag.sky * COST.sky;
  return { frag, cost, costNoSky, calls: calls + 2, inst, tris, visibleChunks: S.w.stats.visible, fogInv: S.w.stats.fogInvisible };
}

(async () => {
  const off = await build([]), ord = await build(["order"]), on = await build("all");
  const rows: unknown[] = []; const tab: string[] = [];
  const tot = (f: Record<string, number>) => Object.values(f).reduce((x, y) => x + y, 0);
  for (const fogMul of [1.0, 1.7]) {
    for (const p of POINTS) {
      const a = simulate(off, p, fogMul), o = simulate(ord, p, fogMul), b = simulate(on, p, fogMul);
      rows.push({ punto: p.name, fogMul, antes: a, soloOrden: o, despues: b });
      tab.push(`${p.name.padEnd(22)} fogMul ${fogMul} | frag/píxel ${(tot(a.frag) / (W * H)).toFixed(2)} → solo orden ${(tot(o.frag) / (W * H)).toFixed(2)} → todo ${(tot(b.frag) / (W * H)).toFixed(2)}`
        + ` | sky ${(a.frag.sky / 1000).toFixed(0)}k→${(b.frag.sky / 1000).toFixed(0)}k suelo ${(a.frag.ground / 1000).toFixed(0)}k→${(b.frag.ground / 1000).toFixed(0)}k`
        + ` | coste rel. (antes=100): solo orden ${(100 * o.cost / a.cost).toFixed(0)}, todo ${(100 * b.cost / a.cost).toFixed(0)} [sin contar cielo: ${(100 * o.costNoSky / a.costNoSky).toFixed(0)}/${(100 * b.costNoSky / a.costNoSky).toFixed(0)}] | draws ${a.calls}→${b.calls} · chunks ${a.visibleChunks}→${b.visibleChunks}`);
    }
  }
  console.log(tab.join("\n"));
  fs.mkdirSync("docs/optimizacion-v3/datos", { recursive: true });
  fs.writeFileSync("docs/optimizacion-v3/datos/overdraw-sim.json", JSON.stringify({ resolucion: `${W}x${H}`, supuestoCoste: COST, rows }, null, 1));
  fs.writeFileSync("docs/optimizacion-v3/datos/overdraw-sim.txt", tab.join("\n"));
})();
