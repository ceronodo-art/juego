/**
 * Poda de la LISTA DE RENDER (nunca la de colisión, nunca el RNG): descarta cajas que no pueden verse desde ninguna posición.
 *
 * Criterio (demostrable): una caja A es invisible si LAS 6 CARAS están cubiertas, es decir, el volumen inmediatamente exterior
 * a cada cara (losa de 1 mm) está ocupado por otras cajas sólidas del MISMO chunk (o la cara es la inferior apoyada en y=0, que
 * mira hacia abajo y queda tapada por el suelo). Un rayo de cámara que alcance una cara de A tendría que haber entrado antes en la
 * unión U de cajas por una cara cuyo exterior está libre: esa cara no está cubierta, su caja no se elimina y se dibuja primero.
 * Por eso el resultado no depende del orden de eliminación.
 *
 * Se usa solo el mismo chunk como "tapador": comparte mesh, visibilidad por distancia, frustum y material con A, así que A y quien
 * la tapa se dibujan o se descartan SIEMPRE juntos (sin agujeros por culling de chunks distintos).
 *
 * Caras coplanares (borde a ras) NO cuentan como cubiertas: ahí hay z-fighting en el original y se deja igual (candidato aparte).
 */
export interface BoxInst { x: number; y: number; z: number; sx: number; sy: number; sz: number }

export interface PruneReport {
  total: number;
  underground: number;   // y1 <= 0
  duplicates: number;    // AABB idéntica a otra anterior del mismo chunk
  contained: number;     // las 6 caras cubiertas por UNA sola caja (o suelo)
  union: number;         // las 6 caras cubiertas por la UNIÓN de varias
  removed: number;
  kept: number;
  boxesWithHiddenFace: number; // cajas que se conservan pero tienen ≥1 cara tapada (candidato a máscara de caras)
  hiddenFaces: number;         // nº total de caras tapadas en cajas conservadas (sin contar la inferior sobre y=0)
  hiddenAreaPct: number;       // % de la superficie de las cajas conservadas que está tapada (tope de lo que ganaría una máscara de caras)
  totalFaces: number;
  groundBottoms: number;       // cajas apoyadas en y=0 (cara inferior inútil)
  coplanarPairs: number;       // pares con cara coplanar solapada, misma normal (z-fighting potencial; NO se tocan)
  ms: number;
}

const FACE_A = [1, 0, 0, 2, 2, 1], FACE_S = [1, 1, -1, 1, -1, -1];
const T = 1e-4; // tolerancia de unión entre cajas contiguas (0.1 mm)
const D = 1e-3; // espesor de la losa exterior que debe estar ocupada (1 mm)

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

export function emptyReport(): PruneReport {
  return { total: 0, underground: 0, duplicates: 0, contained: 0, union: 0, removed: 0, kept: 0, boxesWithHiddenFace: 0, hiddenFaces: 0, hiddenAreaPct: 0, totalFaces: 0, groundBottoms: 0, coplanarPairs: 0, ms: 0 };
}

/** ¿La cara (eje a, signo s) de la caja i está cubierta? Devuelve -1 no, -2 cubierta por unión, j>=0 cubierta íntegra por la caja j. */
export function faceCover(i: number, a: number, s: number, cand: number[], mn: Float64Array, mx: Float64Array, rects: number[]): number {
  const u = (a + 1) % 3, v = (a + 2) % 3;
  const p = s > 0 ? mx[i * 3 + a] : mn[i * 3 + a];
  const u0 = mn[i * 3 + u], u1 = mx[i * 3 + u], v0 = mn[i * 3 + v], v1 = mx[i * 3 + v];
  rects.length = 0;
  let single = -1;
  for (let k = 0; k < cand.length; k++) {
    const j = cand[k];
    const occ = s > 0 ? mn[j * 3 + a] <= p + T && mx[j * 3 + a] >= p + D : mx[j * 3 + a] >= p - T && mn[j * 3 + a] <= p - D;
    if (!occ) continue;
    const ru0 = Math.max(mn[j * 3 + u] - T, u0), ru1 = Math.min(mx[j * 3 + u] + T, u1);
    const rv0 = Math.max(mn[j * 3 + v] - T, v0), rv1 = Math.min(mx[j * 3 + v] + T, v1);
    if (ru1 <= ru0 || rv1 <= rv0) continue;
    if (ru0 <= u0 && ru1 >= u1 && rv0 <= v0 && rv1 >= v1) { if (single < 0) single = j; }
    rects.push(ru0, ru1, rv0, rv1);
  }
  if (single >= 0) return single;
  const nr = rects.length / 4;
  if (nr < 2) return -1;
  // cobertura de la unión por compresión de coordenadas
  const us = [u0, u1], vs = [v0, v1];
  for (let r = 0; r < nr; r++) { us.push(rects[r * 4], rects[r * 4 + 1]); vs.push(rects[r * 4 + 2], rects[r * 4 + 3]); }
  us.sort((x, y) => x - y); vs.sort((x, y) => x - y);
  for (let ui = 0; ui < us.length - 1; ui++) {
    if (us[ui + 1] - us[ui] <= 1e-9) continue;
    const um = (us[ui] + us[ui + 1]) / 2;
    if (um < u0 || um > u1) continue;
    for (let vi = 0; vi < vs.length - 1; vi++) {
      if (vs[vi + 1] - vs[vi] <= 1e-9) continue;
      const vm = (vs[vi] + vs[vi + 1]) / 2;
      if (vm < v0 || vm > v1) continue;
      let ok = false;
      for (let r = 0; r < nr; r++) {
        if (um >= rects[r * 4] && um <= rects[r * 4 + 1] && vm >= rects[r * 4 + 2] && vm <= rects[r * 4 + 3]) { ok = true; break; }
      }
      if (!ok) return -1;
    }
  }
  return -2;
}

/**
 * @param solid   mapa chunk → cajas sólidas (no se modifica)
 * @param removed si se pasa, recibe x0,y0,z0,x1,y1,z1 de cada caja eliminada
 */
export function pruneSolids<I extends BoxInst>(solid: Map<number, I[]>, removed?: number[], opts: { coplanar?: boolean } = {}): { map: Map<number, I[]>; report: PruneReport } {
  const t0 = now();
  const rep = emptyReport();
  const out = new Map<number, I[]>();
  const rects: number[] = [];
  const diag = !!opts.coplanar; // diagnóstico completo (caras tapadas, z-fighting); en juego normal se corta antes
  let hiddenArea = 0, totalArea = 0;
  solid.forEach((list, key) => {
    const n = list.length;
    rep.total += n;
    const mn = new Float64Array(n * 3), mx = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      const o = list[i];
      mn[i * 3] = o.x - o.sx / 2; mn[i * 3 + 1] = o.y - o.sy / 2; mn[i * 3 + 2] = o.z - o.sz / 2;
      mx[i * 3] = o.x + o.sx / 2; mx[i * 3 + 1] = o.y + o.sy / 2; mx[i * 3 + 2] = o.z + o.sz / 2;
    }
    const keep = new Uint8Array(n).fill(1);
    const cand: number[] = [];
    // rejilla 2D (celdas de 16 m) con las cajas del chunk
    const GC = 16; let gox = Infinity, goz = Infinity;
    for (let i = 0; i < n; i++) { gox = Math.min(gox, mn[i * 3]); goz = Math.min(goz, mn[i * 3 + 2]); }
    gox -= 1; goz -= 1;
    const grid = new Map<number, number[]>(); const seen = new Int32Array(n); let sid = 0;
    for (let i = 0; i < n; i++) {
      const a0 = Math.floor((mn[i * 3] - gox) / GC), a1 = Math.floor((mx[i * 3] - gox) / GC), b0 = Math.floor((mn[i * 3 + 2] - goz) / GC), b1 = Math.floor((mx[i * 3 + 2] - goz) / GC);
      for (let gz = b0; gz <= b1; gz++) for (let gx = a0; gx <= a1; gx++) { const k = gz * 65536 + gx; const c = grid.get(k); if (c) c.push(i); else grid.set(k, [i]); }
    }
    for (let i = 0; i < n; i++) {
      if (mx[i * 3 + 1] <= 0) { keep[i] = 0; rep.underground++; continue; }
      // vecinos que tocan/solapan la caja inflada (rejilla espacial del chunk → evita O(n²))
      cand.length = 0;
      let dup = false;
      sid++;
      const gx0 = Math.floor((mn[i * 3] - D - gox) / GC), gx1 = Math.floor((mx[i * 3] + D - gox) / GC);
      const gz0 = Math.floor((mn[i * 3 + 2] - D - goz) / GC), gz1 = Math.floor((mx[i * 3 + 2] + D - goz) / GC);
      for (let gz = gz0; gz <= gz1; gz++) for (let gx = gx0; gx <= gx1; gx++) {
        const cell = grid.get(gz * 65536 + gx); if (!cell) continue;
        for (let q = 0; q < cell.length; q++) {
          const j = cell[q];
          if (j === i || seen[j] === sid) continue;
          seen[j] = sid;
          if (mn[j * 3] > mx[i * 3] + D || mx[j * 3] < mn[i * 3] - D || mn[j * 3 + 1] > mx[i * 3 + 1] + D || mx[j * 3 + 1] < mn[i * 3 + 1] - D ||
              mn[j * 3 + 2] > mx[i * 3 + 2] + D || mx[j * 3 + 2] < mn[i * 3 + 2] - D) continue;
          cand.push(j);
          if (j < i && keep[j]) {
            let same = true;
            for (let k = 0; k < 3; k++) if (Math.abs(mn[j * 3 + k] - mn[i * 3 + k]) > 1e-6 || Math.abs(mx[j * 3 + k] - mx[i * 3 + k]) > 1e-6) { same = false; break; }
            if (same) dup = true;
          }
        }
      }
      if (dup) { keep[i] = 0; rep.duplicates++; continue; }
      let allCovered = true, singleJ = -3, sameSingle = true, hidden = 0, hidArea = 0;
      const ex = mx[i * 3] - mn[i * 3], ey = mx[i * 3 + 1] - mn[i * 3 + 1], ez = mx[i * 3 + 2] - mn[i * 3 + 2];
      // caras en orden de "probabilidad de estar a la vista": techo primero. Sin diagnóstico se corta en la primera descubierta.
      for (let fi = 0; fi < 6 && (allCovered || diag); fi++) {
        const a = FACE_A[fi], s = FACE_S[fi];
        if (a === 1 && s < 0 && mn[i * 3 + 1] <= T) continue; // inferior apoyada en y=0: mira hacia abajo, la tapa el suelo
        const c = faceCover(i, a, s, cand, mn, mx, rects);
        if (c === -1) { allCovered = false; continue; }
        hidden++; hidArea += a === 0 ? ey * ez : a === 1 ? ex * ez : ex * ey;
        if (c === -2) sameSingle = false;
        else if (singleJ === -3) singleJ = c;
        else if (singleJ !== c) sameSingle = false;
      }
      if (allCovered) { keep[i] = 0; if (sameSingle) rep.contained++; else rep.union++; continue; }
      if (diag && hidden > 0) { rep.boxesWithHiddenFace++; rep.hiddenFaces += hidden; }
      if (diag) { hiddenArea += hidArea; totalArea += 2 * (ex * ey + ey * ez + ex * ez); rep.totalFaces += 6; }
      if (diag && mn[i * 3 + 1] <= T) rep.groundBottoms++;
    }
    // pares con caras coplanares solapadas (z-fighting potencial). Solo diagnóstico (opts.coplanar): O(n²)
    if (opts.coplanar) for (let i = 0; i < n; i++) {
      if (!keep[i]) continue;
      for (let j = i + 1; j < n; j++) {
        if (!keep[j]) continue;
        let hit = false;
        for (let a = 0; a < 3 && !hit; a++) {
          const u = (a + 1) % 3, v = (a + 2) % 3;
          const ou = Math.min(mx[i * 3 + u], mx[j * 3 + u]) - Math.max(mn[i * 3 + u], mn[j * 3 + u]);
          const ov = Math.min(mx[i * 3 + v], mx[j * 3 + v]) - Math.max(mn[i * 3 + v], mn[j * 3 + v]);
          if (ou <= 1e-4 || ov <= 1e-4) continue;
          if (Math.abs(mx[i * 3 + a] - mx[j * 3 + a]) < 1e-5) hit = true;
          else if (Math.abs(mn[i * 3 + a] - mn[j * 3 + a]) < 1e-5 && !(a === 1 && mn[i * 3 + 1] <= T)) hit = true; // la inferior sobre y=0 no se ve
        }
        if (hit) rep.coplanarPairs++;
      }
    }
    const kept: I[] = [];
    for (let i = 0; i < n; i++) {
      if (keep[i]) kept.push(list[i]);
      else { rep.removed++; removed?.push(mn[i * 3], mn[i * 3 + 1], mn[i * 3 + 2], mx[i * 3], mx[i * 3 + 1], mx[i * 3 + 2]); }
    }
    out.set(key, kept);
  });
  rep.kept = rep.total - rep.removed;
  rep.hiddenAreaPct = totalArea > 0 ? +((100 * hiddenArea) / totalArea).toFixed(2) : 0;
  rep.ms = now() - t0;
  return { map: out, report: rep };
}

/**
 * Empareja cajas de colisión (A, p. ej. Float32Array bx) con cajas de render (B, lista plana x0,y0,z0,x1,y1,z1) con tolerancia.
 * Devuelve cuántas A no tienen B (= paredes invisibles) y qué B no tienen A (= instancias atravesables). Solo diagnóstico.
 */
export function matchBoxes(A: ArrayLike<number>, B: ArrayLike<number>, tol = 5e-3): { aUnmatched: number; bUnmatched: number; bMatched: Uint8Array } {
  const nA = A.length / 6, nB = B.length / 6, CS = 8;
  const buckets = new Map<number, number[]>();
  const bk = (x: number, z: number) => Math.floor(x / CS) * 100003 + Math.floor(z / CS);
  for (let j = 0; j < nB; j++) { const k = bk((B[j * 6] + B[j * 6 + 3]) / 2, (B[j * 6 + 2] + B[j * 6 + 5]) / 2); const l = buckets.get(k); if (l) l.push(j); else buckets.set(k, [j]); }
  const bMatched = new Uint8Array(nB); let aUnmatched = 0;
  for (let i = 0; i < nA; i++) {
    const cx = (A[i * 6] + A[i * 6 + 3]) / 2, cz = (A[i * 6 + 2] + A[i * 6 + 5]) / 2; let found = false;
    for (let dx = -1; dx <= 1 && !found; dx++) for (let dz = -1; dz <= 1 && !found; dz++) {
      const l = buckets.get(bk(cx + dx * CS, cz + dz * CS)); if (!l) continue;
      for (const j of l) {
        let ok = true; for (let k = 0; k < 6; k++) if (Math.abs(A[i * 6 + k] - B[j * 6 + k]) > tol) { ok = false; break; }
        if (ok) { found = true; bMatched[j] = 1; break; }
      }
    }
    if (!found) aUnmatched++;
  }
  let bUnmatched = 0; for (let j = 0; j < nB; j++) if (!bMatched[j]) bUnmatched++;
  return { aUnmatched, bUnmatched, bMatched };
}
