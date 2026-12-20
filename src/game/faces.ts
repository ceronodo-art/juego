/**
 * Máscara de CARAS visibles por caja (misma demostración que la poda de cajas, pero cara a cara).
 * Una cara se descarta si:
 *   · es la inferior apoyada en y = 0 (mira hacia abajo; ya no existe suelo bajo la huella),
 *   · está cubierta (la losa de 1 mm justo fuera de la cara está ocupada por otras cajas sólidas del MISMO chunk, solas o en unión),
 *   · otra cara COPLANAR con la misma normal y del mismo chunk la contiene entera (evita z-fighting entre ambas).
 * Además, una cara PARCIALMENTE tapada ya no se dibuja entera: `cuts` guarda, por cara, los rectángulos que la tapan (otras cajas apoyadas encima o pegadas,
 * o una cara coplanar de menor índice) y `faceCells` devuelve solo los trozos que se ven (losas apiladas, casetas sobre azoteas, bloques pegados…).
 * Las cajas con las 6 caras descartadas desaparecen (equivale a la poda anterior). Solo se usan cajas del mismo chunk:
 * comparten malla, visibilidad, material y pase de sombras, así que una cara y quien la tapa se dibujan siempre juntas.
 *
 * Bits: 0 = +Y, 1 = +X, 2 = −X, 3 = +Z, 4 = −Z, 5 = −Y.
 */
export interface BoxInst { x: number; y: number; z: number; sx: number; sy: number; sz: number }
export interface FaceReport { boxes: number; kept: number; facesTotal: number; facesKept: number; coveredFaces: number; groundBottoms: number; coplanarDropped: number; ms: number }

const FACE_A = [1, 0, 0, 2, 2, 1], FACE_S = [1, 1, -1, 1, -1, -1];
const T = 1e-4; // tolerancia de unión entre cajas contiguas (0.1 mm)
const D = 1e-3; // espesor de la losa exterior que debe estar ocupada (1 mm)

/** ¿La cara (eje a, signo s) de la caja i está cubierta? Devuelve -1 no, -2 cubierta por unión, j>=0 cubierta íntegra por la caja j. */
function faceCover(i: number, a: number, s: number, cand: number[], mn: Float64Array, mx: Float64Array, rects: number[]): number {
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


const O = 5e-4; // los recortes se encogen 0,5 mm: la cara visible se mete medio milímetro bajo lo que la tapa y nunca queda una rendija

/**
 * Trozos visibles de una cara (u0..u1 × v0..v1) tras quitar los rectángulos `cuts` y el hueco `hole` (anuncio). Se calcula sobre la rejilla de
 * coordenadas y se fusionan las celdas en pocos rectángulos; donde dos trozos visibles se tocan se solapan 1 mm (son la MISMA cara, con atributos
 * idénticos: el solape se ve igual y no puede quedar ninguna rendija). Devuelve [u0,u1,v0,v1, …]; vacío = no se ve nada.
 */
export function faceCells(u0: number, u1: number, v0: number, v1: number, cuts: number[] | undefined, hole?: number[]): number[] {
  const us = [u0, u1], vs = [v0, v1];
  const add = (r: ArrayLike<number>, k: number) => {
    for (const x of [r[k], r[k + 1]]) if (x > u0 && x < u1) us.push(x);
    for (const y of [r[k + 2], r[k + 3]]) if (y > v0 && y < v1) vs.push(y);
  };
  if (cuts) for (let k = 0; k < cuts.length; k += 4) add(cuts, k);
  if (hole) add(hole, 0);
  us.sort((a, b) => a - b); vs.sort((a, b) => a - b);
  const U = us.filter((x, i) => i === 0 || x - us[i - 1] > 1e-9), V = vs.filter((x, i) => i === 0 || x - vs[i - 1] > 1e-9);
  const nu = U.length - 1, nv = V.length - 1;
  const vis = new Uint8Array(nu * nv); // 1 = visible y sin asignar; 2 = asignada
  let any = false;
  for (let i = 0; i < nu; i++) {
    const um = (U[i] + U[i + 1]) / 2;
    for (let j = 0; j < nv; j++) {
      const vm = (V[j] + V[j + 1]) / 2;
      if (hole && um > hole[0] && um < hole[1] && vm > hole[2] && vm < hole[3]) continue;
      let covered = false;
      if (cuts) for (let k = 0; k < cuts.length; k += 4) if (um > cuts[k] && um < cuts[k + 1] && vm > cuts[k + 2] && vm < cuts[k + 3]) { covered = true; break; }
      if (!covered) { vis[i * nv + j] = 1; any = true; }
    }
  }
  if (!any) return [];
  const E = 1e-3, out: number[] = [];
  const ok = (i: number, j: number) => i >= 0 && i < nu && j >= 0 && j < nv && vis[i * nv + j] !== 0;
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    if (vis[i * nv + j] !== 1) continue;
    let i1 = i; while (i1 + 1 < nu && vis[(i1 + 1) * nv + j] === 1) i1++;
    let j1 = j;
    for (;;) { let full = j1 + 1 < nv; if (full) for (let q = i; q <= i1; q++) if (vis[q * nv + j1 + 1] !== 1) { full = false; break; } if (!full) break; j1++; }
    for (let q = i; q <= i1; q++) for (let r = j; r <= j1; r++) vis[q * nv + r] = 2;
    out.push(i, i1, j, j1);
  }
  const res: number[] = [];
  for (let k = 0; k < out.length; k += 4) {
    const i0 = out[k], i1 = out[k + 1], j0 = out[k + 2], j1 = out[k + 3];
    let a = U[i0], b = U[i1 + 1], c = V[j0], d = V[j1 + 1];
    let l = false, r = false, lo = false, hi = false;
    for (let q = j0; q <= j1; q++) { if (ok(i0 - 1, q)) l = true; if (ok(i1 + 1, q)) r = true; }
    for (let q = i0; q <= i1; q++) { if (ok(q, j0 - 1)) lo = true; if (ok(q, j1 + 1)) hi = true; }
    if (l) a -= E; if (r) b += E; if (lo) c -= E; if (hi) d += E;
    res.push(a, b, c, d);
  }
  return res;
}

export function maskFaces<I extends BoxInst>(solid: Map<number, I[]>): { map: Map<number, { list: I[]; mask: Uint8Array; cuts: Map<number, number[]> }>; report: FaceReport } {
  const t0 = performance.now();
  const rep: FaceReport = { boxes: 0, kept: 0, facesTotal: 0, facesKept: 0, coveredFaces: 0, groundBottoms: 0, coplanarDropped: 0, ms: 0 };
  const out = new Map<number, { list: I[]; mask: Uint8Array; cuts: Map<number, number[]> }>();
  const rects: number[] = [];
  solid.forEach((list, key) => {
    const n = list.length;
    rep.boxes += n;
    const mn = new Float64Array(n * 3), mx = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      const o = list[i];
      mn[i * 3] = o.x - o.sx / 2; mn[i * 3 + 1] = o.y - o.sy / 2; mn[i * 3 + 2] = o.z - o.sz / 2;
      mx[i * 3] = o.x + o.sx / 2; mx[i * 3 + 1] = o.y + o.sy / 2; mx[i * 3 + 2] = o.z + o.sz / 2;
    }
    const GC = 16; let gox = Infinity, goz = Infinity;
    for (let i = 0; i < n; i++) { gox = Math.min(gox, mn[i * 3]); goz = Math.min(goz, mn[i * 3 + 2]); }
    gox -= 1; goz -= 1;
    const grid = new Map<number, number[]>();
    for (let i = 0; i < n; i++) {
      const a0 = Math.floor((mn[i * 3] - gox) / GC), a1 = Math.floor((mx[i * 3] - gox) / GC), b0 = Math.floor((mn[i * 3 + 2] - goz) / GC), b1 = Math.floor((mx[i * 3 + 2] - goz) / GC);
      for (let gz = b0; gz <= b1; gz++) for (let gx = a0; gx <= a1; gx++) { const k = gz * 65536 + gx; const c = grid.get(k); if (c) c.push(i); else grid.set(k, [i]); }
    }
    const seen = new Int32Array(n); let sid = 0;
    const mask = new Uint8Array(n); // 1 = cara oculta
    const dead = new Uint8Array(n);
    const cand: number[] = [];
    const keepList: I[] = [], keepMask: number[] = [];
    const cuts = new Map<number, number[]>(); // clave: índice en keepList × 6 + cara
    // 1ª pasada: cajas enterradas y duplicadas exactas (la más antigua manda)
    for (let i = 0; i < n; i++) if (mx[i * 3 + 1] <= 0) dead[i] = 1;
    const candOf = (i: number) => {
      cand.length = 0; sid++;
      const gx0 = Math.floor((mn[i * 3] - D - gox) / GC), gx1 = Math.floor((mx[i * 3] + D - gox) / GC);
      const gz0 = Math.floor((mn[i * 3 + 2] - D - goz) / GC), gz1 = Math.floor((mx[i * 3 + 2] + D - goz) / GC);
      for (let gz = gz0; gz <= gz1; gz++) for (let gx = gx0; gx <= gx1; gx++) {
        const cell = grid.get(gz * 65536 + gx); if (!cell) continue;
        for (let q = 0; q < cell.length; q++) {
          const j = cell[q];
          if (j === i || seen[j] === sid || dead[j]) continue;
          seen[j] = sid;
          if (mn[j * 3] > mx[i * 3] + D || mx[j * 3] < mn[i * 3] - D || mn[j * 3 + 1] > mx[i * 3 + 1] + D || mx[j * 3 + 1] < mn[i * 3 + 1] - D ||
              mn[j * 3 + 2] > mx[i * 3 + 2] + D || mx[j * 3 + 2] < mn[i * 3 + 2] - D) continue;
          cand.push(j);
        }
      }
    };
    for (let i = 0; i < n; i++) {
      if (dead[i]) continue;
      candOf(i);
      for (const j of cand) {
        if (j >= i) continue;
        let same = true;
        for (let k = 0; k < 3; k++) if (Math.abs(mn[j * 3 + k] - mn[i * 3 + k]) > 1e-6 || Math.abs(mx[j * 3 + k] - mx[i * 3 + k]) > 1e-6) { same = false; break; }
        if (same) { dead[i] = 1; break; }
      }
    }
    for (let i = 0; i < n; i++) {
      if (dead[i]) continue;
      candOf(i);
      let m = 0, kept = 0;
      const pend = new Map<number, number[]>();
      for (let fi = 0; fi < 6; fi++) {
        rep.facesTotal++;
        const a = FACE_A[fi], s = FACE_S[fi];
        if (a === 1 && s < 0 && mn[i * 3 + 1] <= T) { m |= 1 << fi; rep.groundBottoms++; continue; }
        if (faceCover(i, a, s, cand, mn, mx, rects) !== -1) { m |= 1 << fi; rep.coveredFaces++; continue; }
        // partes de la cara que otra caja tapa (apoyada encima o pegada) o que otra cara COPLANAR de menor índice ya dibuja (nunca dos superficies en el mismo plano)
        const u = (a + 1) % 3, v = (a + 2) % 3;
        const p = s > 0 ? mx[i * 3 + a] : mn[i * 3 + a];
        const u0 = mn[i * 3 + u], u1 = mx[i * 3 + u], v0 = mn[i * 3 + v], v1 = mx[i * 3 + v];
        const cr: number[] = [];
        for (const j of cand) {
          const occ = s > 0 ? mn[j * 3 + a] <= p + T && mx[j * 3 + a] >= p + D : mx[j * 3 + a] >= p - T && mn[j * 3 + a] <= p - D;
          const cop = !occ && j < i && Math.abs((s > 0 ? mx[j * 3 + a] : mn[j * 3 + a]) - p) <= T;
          if (!occ && !cop) continue;
          const c0 = Math.max(mn[j * 3 + u] + O, u0), c1 = Math.min(mx[j * 3 + u] - O, u1), d0 = Math.max(mn[j * 3 + v] + O, v0), d1 = Math.min(mx[j * 3 + v] - O, v1);
          if (c1 > c0 && d1 > d0) cr.push(c0, c1, d0, d1);
        }
        if (cr.length) {
          if (faceCells(u0, u1, v0, v1, cr).length === 0) { m |= 1 << fi; rep.coplanarDropped++; continue; }
          pend.set(fi, cr);
        }
        kept++;
      }
      rep.facesKept += kept;
      if (kept > 0) { pend.forEach((cr, fi) => cuts.set(keepList.length * 6 + fi, cr)); keepList.push(list[i]); keepMask.push(m); }
    }
    rep.kept += keepList.length;
    mask.set(keepMask);
    out.set(key, { list: keepList, mask: mask.subarray(0, keepList.length), cuts });
  });
  rep.ms = performance.now() - t0;
  return { map: out, report: rep };
}
