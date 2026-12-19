/** Diagnóstico offline de "estructuras invisibles" (mismo análisis que el botón «informe» de ?debug=1, pero en Node). npx tsx tests/invisibles.ts */
import "./harness";
import fs from "node:fs";
import { World } from "../src/game/world";
import { matchBoxes } from "../src/game/prune";
import { setOpts, OPT_NAMES } from "../src/game/opt";

(async () => {
  setOpts(Object.fromEntries(OPT_NAMES.map((k) => [k, true]))); World.keepBuilder = true;
  const w = new World(false, true); await w.build();
  const src = w.src!;
  // instancias sólidas (previas a la poda, sin far) como AABB planas
  const flat: number[] = []; const dims: number[] = [];
  src.solid.forEach((l, k) => { if (k < 0) return; for (const o of l) { flat.push(o.x - o.sx / 2, o.y - o.sy / 2, o.z - o.sz / 2, o.x + o.sx / 2, o.y + o.sy / 2, o.z + o.sz / 2); dims.push(Math.min(o.sx, o.sz), o.sy); } });
  const m = matchBoxes(w.bx, flat);
  const aNoInst = m.aUnmatched;
  const mp = matchBoxes(w.bx, w.prunedBoxes); // colisiones cuya malla fue podada (están dentro de otra geometría)
  const aPruned = w.prunedBoxes.length / 6 - mp.bUnmatched;
  let noCol = 0, thin = 0, noColTall = 0; const noColKinds: Record<string, number> = {};
  for (let j = 0; j < m.bMatched.length; j++) if (!m.bMatched[j]) { noCol++; const mnn = dims[j * 2], hh = dims[j * 2 + 1] ; if (mnn < 0.6) thin++; if (hh > 8) noColTall++; const kind = mnn < 0.4 ? "poste/antena (<0.4 m)" : mnn < 1.2 ? "mástil/farola/tronco fino" : "otro"; noColKinds[kind] = (noColKinds[kind] ?? 0) + 1; }
  // distribución de la altura de lo que se puede atravesar y gigantes lejanos
  const far = w.chunkList.filter((c) => c.far);
  // z-fighting emisivo/pared: separación entre caras paralelas < 25 cm
  const near = 0.15, zf = (g: number) => Math.sqrt(g * near * 16777216);
  const gaps: number[] = []; let emTot = 0;
  src.emis.forEach((le, kk) => { const ls = src.solid.get(kk); emTot += le.length; if (!ls) return; for (const e of le) for (const s of ls) {
    const d = [Math.abs(e.x - s.x) - (e.sx + s.sx) / 2, Math.abs(e.y - s.y) - (e.sy + s.sy) / 2, Math.abs(e.z - s.z) - (e.sz + s.sz) / 2];
    const lt = d.filter((v) => v < 0).length, g = Math.max(...d);
    if (lt >= 2 && Math.abs(g) < 0.25 && Math.abs(g) > 1e-6) gaps.push(Math.abs(g)); } });
  gaps.sort((a, b) => a - b);
  const out = {
    a_AABB_sin_instancia_de_render: aNoInst,
    a2_AABB_cuya_malla_fue_podada_por_enterrada: aPruned,
    b_solidas_sin_AABB: { total: noCol, delgadas_lt_0_6m: thin, altas_gt_8m: noColTall, tipos: noColKinds },
    b_emisivas_sin_AABB: w.genCounts.emis, b_detalle_sin_AABB: w.genCounts.det, b_follaje_sin_AABB: w.genCounts.foli, b_gigantes_far_sin_AABB: w.genCounts.far,
    gigantes_lejanos: { sectores: far.length, dist_radial_min_m: Math.round(Math.min(...far.map((c) => c.farMin))), instancias: w.genCounts.far },
    poda: w.prune, tiempos_ms_Node: w.buildMs,
    zfight_emisivo_pared: { emisivosTotales: emTot, pares_a_menos_de_25cm: gaps.length, gapMin_cm: +(gaps[0] * 100).toFixed(1), z_fight_desde_d_m_para_gapMin: Math.round(zf(gaps[0])), mediana_cm: +(gaps[gaps.length >> 1] * 100).toFixed(1), z_fight_desde_d_m_mediana: Math.round(zf(gaps[gaps.length >> 1])) },
    resolucion_profundidad_cm: [10, 100, 300, 1000, 2000].map((d) => ({ d, cm: +((d * d) / (near * 16777216 - d) * 100).toFixed(2) })),
  };
  console.log(JSON.stringify(out, null, 1));
  fs.mkdirSync("docs/optimizacion-v3/datos", { recursive: true });
  fs.writeFileSync("docs/optimizacion-v3/datos/invisibles.json", JSON.stringify(out, null, 1));
})();
