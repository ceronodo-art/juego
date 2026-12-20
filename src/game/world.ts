import * as THREE from "three";
import { mulberry32, hash2, vnoise, clamp } from "./rng";
import { MAP_HALF, WALL_IN, PITCH, BLOCKS, makeConcrete, makeFoliage, makeBeamMaterial, makeEmissive } from "./materials";
import { withAtmos, collapseHook } from "./atmosphere";
import { layoutSigns, buildSignMesh, signBox, type Placed } from "./story";
import { makeTraffic, makeLampGlow } from "./cityfx";
import { maskFaces } from "./faces";

type RGB = [number, number, number];
interface Inst { x: number; y: number; z: number; sx: number; sy: number; sz: number; r: number; g: number; b: number; st: number }
/** Azotea registrada por la arquitectura: el equipamiento se coloca DESPUÉS, con comprobación de espacio libre (ver `dressRoofs`). */
interface Roof { x0: number; z0: number; x1: number; z1: number; h: number; big: boolean; c: RGB }
interface BoxOpts { c?: RGB; st?: number; col?: boolean; em?: boolean; det?: boolean; pc?: boolean }
/** Hueco en una cara de caja (la cara de la torre desaparece detrás de un anuncio): coordenadas absolutas en los ejes (u, w) de la cara. */
interface Hole { f: number; u0: number; u1: number; w0: number; w1: number; cells: number[] }
interface Rect { x0: number; x1: number; z0: number; z1: number; cx: number; cz: number; w: number; d: number }
type Rng = () => number;

const CH = 120; // tamaño de chunk de render (más fino = culling más ajustado)
const NCH = 21;
const CH_ORG = -MAP_HALF - 60;
const CS = 24; // celda del hash de colisión
const C_ORG = -1400;
const C_N = Math.ceil(2800 / CS) + 1;
const LH = 2.4; // altura de "nivel" (se puede subir con salto + trepa)
/** Transmitancia de niebla bajo la cual un chunk ya no aporta píxeles: exp(-(k)²) = 0.1 % ⇒ k = √ln(1000) ≈ 2.63 (margen extra para luces HDR). */
const FOG_CUT_K = Math.sqrt(Math.log(1000));
/**
 * Muro perimetral. Todo lo que bloquea es geometría VISIBLE y finita (colisión = lo que se dibuja; no hay plano invisible):
 *  - cuerpo: cara interior en ±WALL_IN que sube hasta WALL_BODY (más alto que cualquier superficie pisable de la ciudad, ≈ 238 m);
 *  - remate: voladizo de hormigón de WALL_CAP m de canto que avanza WALL_OVERHANG m hacia la ciudad (canto frontal + cara inferior);
 *  - cara superior (a WALL_TOP): solo se dibuja con la cámara por encima.
 * No hay cara exterior ni testas: fuera del muro no existe nada. La parte baja (0–WALL_H) conserva el hormigón y la sombra de siempre.
 */
const WALL_T = 30, WALL_H = 95, WALL_BODY = 260, WALL_CAP = 12, WALL_OVERHANG = 24;
const WALL_TOP = WALL_BODY + WALL_CAP;

const hwOf = (i: number) => (i % 4 === 0 ? 17 : 9);
const lineC = (i: number) => (i - BLOCKS / 2) * PITCH;

const PAL: RGB[] = [
  [1.0, 0.98, 0.94], [0.86, 0.9, 0.96], [1.1, 0.99, 0.86], [0.72, 0.74, 0.77], [0.97, 0.87, 0.8], [1.12, 1.1, 1.06],
];
const CONTAINER: RGB[] = [
  [1.15, 0.38, 0.26], [1.1, 0.75, 0.22], [0.25, 0.75, 0.8], [0.35, 0.47, 0.65], [0.75, 0.75, 0.7], [0.55, 0.16, 0.13],
];
const NEON: RGB[] = [[0.3, 2.8, 3.4], [3.6, 0.5, 1.4], [3.6, 1.8, 0.4], [0.6, 3.2, 1.2]];

export interface Beacon {
  pos: THREE.Vector3;
  name: string;
  found: boolean;
  beam: THREE.Mesh;
  mat: THREE.ShaderMaterial;
}

class Builder {
  solid = new Map<number, Inst[]>();
  emis = new Map<number, Inst[]>();
  foli = new Map<number, Inst[]>();
  det = new Map<number, Inst[]>();
  lines = new Map<number, number[]>();
  lamps: number[] = [];
  cb: number[] = [];
  /** Colisión de props (farolas, postes, mástiles, antenas, aires, barandillas…): va APARTE de cb para no alterar el índice que usa genDetail. */
  pc: number[] = [];
  roofs: Roof[] = [];
  /** Fachadas altas apoyadas en el suelo (aires de pared, bajantes). */
  hosts: number[] = [];
  // ---- ocupación: índice espacial de TODO lo colocado (sólidos, detalle y emisivos). Lo que se añade después (props) solo entra si el hueco está libre.
  private occ = new Map<number, number[]>();
  private oc: number[] = [];
  static key(x: number, z: number) {
    const ix = clamp(Math.floor((x - CH_ORG) / CH), 0, NCH - 1);
    const iz = clamp(Math.floor((z - CH_ORG) / CH), 0, NCH - 1);
    return iz * NCH + ix;
  }
  private push(map: Map<number, Inst[]>, key: number, i: Inst) {
    let a = map.get(key);
    if (!a) { a = []; map.set(key, a); }
    a.push(i);
  }
  private index(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
    const id = this.oc.length / 6;
    this.oc.push(x0, y0, z0, x1, y1, z1);
    for (let i = Math.floor(x0 / 8); i <= Math.floor(x1 / 8); i++) for (let j = Math.floor(z0 / 8); j <= Math.floor(z1 / 8); j++) {
      const k = i * 8192 + j;
      const l = this.occ.get(k);
      if (l) l.push(id); else this.occ.set(k, [id]);
    }
  }
  /** Reserva un volumen (copas de árbol, carteles) sin dibujar nada: lo que se coloque después no podrá entrar en él. */
  reserve(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) { this.index(x0, y0, z0, x1, y1, z1); }
  /** ¿Está libre el volumen? (nada colocado antes lo atraviesa; el simple contacto es libre). */
  free(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, tol = 0.03): boolean {
    const oc = this.oc;
    for (let i = Math.floor(x0 / 8); i <= Math.floor(x1 / 8); i++) for (let j = Math.floor(z0 / 8); j <= Math.floor(z1 / 8); j++) {
      const l = this.occ.get(i * 8192 + j);
      if (!l) continue;
      for (let q = 0; q < l.length; q++) {
        const o = l[q] * 6;
        if (oc[o] < x1 - tol && oc[o + 3] > x0 + tol && oc[o + 1] < y1 - tol && oc[o + 4] > y0 + tol && oc[o + 2] < z1 - tol && oc[o + 5] > z0 + tol) return false;
      }
    }
    return true;
  }
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, o: BoxOpts = {}): Inst | null {
    const sx = x1 - x0, sy = y1 - y0, sz = z1 - z0;
    if (sx <= 0.001 || sy <= 0.001 || sz <= 0.001) return null;
    const c = o.c ?? [1, 1, 1];
    const i: Inst = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: (z0 + z1) / 2, sx, sy, sz, r: c[0], g: c[1], b: c[2], st: o.st ?? 0 };
    const key = Builder.key(i.x, i.z);
    this.push(o.em ? this.emis : o.det ? this.det : this.solid, key, i);
    this.index(x0, y0, z0, x1, y1, z1);
    if (o.col !== false && !o.em && !o.det) {
      this.cb.push(x0, y0, z0, x1, y1, z1);
      if (y0 <= 0.5 && sy > 8 && sx >= 5 && sz >= 5) this.hosts.push(x0, y0, z0, x1, y1, z1);
    } else if (o.pc) this.pc.push(x0, y0, z0, x1, y1, z1);
    return i;
  }
  // caja por centro/tamaño
  cbx(cx: number, cz: number, w: number, d: number, y0: number, y1: number, o: BoxOpts = {}): Inst | null {
    return this.box(cx - w / 2, y0, cz - d / 2, cx + w / 2, y1, cz + d / 2, o);
  }
  seg(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
    const key = Builder.key((x0 + x1) / 2, (z0 + z1) / 2);
    let a = this.lines.get(key);
    if (!a) { a = []; this.lines.set(key, a); }
    a.push(x0, y0, z0, x1, y1, z1);
  }
  blob(x: number, y: number, z: number, sx: number, sy: number, sz: number, c: RGB) {
    this.push(this.foli, Builder.key(x, z), { x, y, z, sx, sy, sz, r: c[0], g: c[1], b: c[2], st: 0 });
  }
}

const tn = (c: RGB, rng: Rng, k = 0.07): RGB => [c[0] * (1 + (rng() - 0.5) * k * 2), c[1] * (1 + (rng() - 0.5) * k * 2), c[2] * (1 + (rng() - 0.5) * k * 2)];
const pick = <T,>(a: T[], rng: Rng): T => a[Math.floor(rng() * a.length) % a.length];
const rr = (rng: Rng, a: number, b: number) => a + (b - a) * rng();

// ---------------------------------------------------------------- caras de caja (mismo orden de bits que faces.ts: +Y, +X, −X, +Z, −Z, −Y)
const FA = [1, 0, 0, 2, 2, 1], FS = [1, 1, -1, 1, -1, -1];
const CU = [0, 1, 1, 0], CV = [0, 0, 1, 1];

/**
 * Descompone la cara `h.f` de la caja `o` en la rejilla 3×3 que deja `h` como celda central y devuelve las 8 celdas laterales (u0,u1,w0,w1).
 * Rejilla completa (no 4 tiras): no hay uniones en T, así que los bordes de las celdas son estancos (sin grietas de un píxel).
 */
function holeCells(o: Inst, h: Hole): number[] {
  const a = FA[h.f], u = (a + 1) % 3, w = (a + 2) % 3;
  const c = [o.x, o.y, o.z], z = [o.sx, o.sy, o.sz];
  const mnu = c[u] - z[u] / 2, mxu = c[u] + z[u] / 2, mnw = c[w] - z[w] / 2, mxw = c[w] + z[w] / 2;
  const u0 = Math.max(h.u0, mnu), u1 = Math.min(h.u1, mxu), w0 = Math.max(h.w0, mnw), w1 = Math.min(h.w1, mxw);
  if (u1 - u0 < 1e-6 || w1 - w0 < 1e-6) return [];
  const us = [mnu, u0, u1, mxu], ws = [mnw, w0, w1, mxw], out: number[] = [];
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
    if (i === 1 && j === 1) continue;
    if (us[i + 1] - us[i] > 1e-6 && ws[j + 1] - ws[j] > 1e-6) out.push(us[i], us[i + 1], ws[j], ws[j + 1]);
  }
  return out;
}

/** Escritor de caras con el formato de vértice de la malla de hormigón (posición, normal, aLoc, aSize, color). Cada cara puede ser un subrectángulo de la caja. */
class FaceBuf {
  private pos: Float32Array; private nor: Int8Array; private loc: Int8Array; private siz: Float32Array; private col: Float32Array; private idx: Uint16Array | Uint32Array;
  private v = 0; private q = 0;
  private c = [0, 0, 0]; private sz = [0, 0, 0]; private p = [0, 0, 0];
  constructor(readonly nf: number) {
    const nv = nf * 4;
    this.pos = new Float32Array(nv * 3); this.nor = new Int8Array(nv * 3); this.loc = new Int8Array(nv * 4); this.siz = new Float32Array(nv * 3); this.col = new Float32Array(nv * 3);
    this.idx = nv > 65535 ? new Uint32Array(nf * 6) : new Uint16Array(nf * 6);
  }
  /** Cara f de la caja o; (u0,u1,w0,w1) opcional = subrectángulo en coordenadas absolutas de los ejes (u, w) de la cara. */
  emit(o: Inst, f: number, u0?: number, u1?: number, w0?: number, w1?: number) {
    const { c, sz, p } = this;
    c[0] = o.x; c[1] = o.y; c[2] = o.z; sz[0] = o.sx; sz[1] = o.sy; sz[2] = o.sz;
    const a = FA[f], sg = FS[f], u = (a + 1) % 3, w = (a + 2) % 3;
    const pa = sg > 0 ? c[a] + sz[a] / 2 : c[a] - sz[a] / 2;
    if (u0 === undefined) { u0 = c[u] - sz[u] / 2; u1 = c[u] + sz[u] / 2; w0 = c[w] - sz[w] / 2; w1 = c[w] + sz[w] / 2; }
    for (let k = 0; k < 4; k++) {
      const kk = sg > 0 ? k : (4 - k) % 4; // orden inverso para caras negativas: sigue siendo antihorario visto desde fuera
      p[a] = pa; p[u] = CU[kk] ? u1! : u0; p[w] = CV[kk] ? w1! : w0!;
      const o3 = this.v * 3, o4 = this.v * 4;
      this.pos[o3] = p[0]; this.pos[o3 + 1] = p[1]; this.pos[o3 + 2] = p[2];
      this.nor[o3 + a] = sg * 127;
      this.loc[o4] = Math.round(((p[0] - c[0]) / sz[0]) * 254); this.loc[o4 + 1] = Math.round(((p[1] - c[1]) / sz[1]) * 254); this.loc[o4 + 2] = Math.round(((p[2] - c[2]) / sz[2]) * 254);
      this.loc[o4 + 3] = o.st;
      this.siz[o3] = o.sx; this.siz[o3 + 1] = o.sy; this.siz[o3 + 2] = o.sz;
      this.col[o3] = o.r; this.col[o3 + 1] = o.g; this.col[o3 + 2] = o.b;
      this.v++;
    }
    const b0 = this.v - 4;
    this.idx[this.q++] = b0; this.idx[this.q++] = b0 + 1; this.idx[this.q++] = b0 + 2; this.idx[this.q++] = b0; this.idx[this.q++] = b0 + 2; this.idx[this.q++] = b0 + 3;
  }
  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(this.nor, 3, true));
    g.setAttribute("aLoc", new THREE.BufferAttribute(this.loc, 4, true));
    g.setAttribute("aSize", new THREE.BufferAttribute(this.siz, 3));
    g.setAttribute("color", new THREE.BufferAttribute(this.col, 3));
    g.setIndex(new THREE.BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    return g;
  }
}

/** Árbol con espacio propio: tronco + copa deben caber sin tocar nada y reservan su volumen (los árboles no se solapan ni nacen dentro de muros/edificios). */
function tree(b: Builder, x: number, z: number, s: number, rng: Rng): boolean {
  const k = 2.2 * s;
  if (!b.free(x - k, 0, z - k, x + k, 6.2 * s, z + k)) return false;
  b.reserve(x - k, 0, z - k, x + k, 6.2 * s, z + k);
  b.cbx(x, z, 0.5 * s, 0.5 * s, 0, 2.6 * s, { c: [0.45, 0.33, 0.25], col: true });
  const cols: RGB[] = [[0.12, 0.28, 0.12], [0.25, 0.34, 0.1], [0.14, 0.3, 0.26], [0.55, 0.42, 0.1], [0.4, 0.12, 0.08]];
  const c = pick(cols, rng);
  for (let q = 0; q < 3; q++) {
    b.blob(x + (rng() - 0.5) * 1.0 * s, (2.6 + q * 0.9) * s, z + (rng() - 0.5) * 1.0 * s, (2.0 - q * 0.4) * s, (1.8 - q * 0.3) * s, (2.0 - q * 0.4) * s, tn(c, rng, 0.2));
  }
  return true;
}

function parkourStairs(b: Builder, x: number, z: number, dx: number, dz: number, count: number, run: number, width: number, tint: RGB, rng: Rng) {
  for (let i = 1; i <= count; i++) {
    const a0 = (i - 1) * run, a1 = i * run;
    const px0 = dx !== 0 ? x + Math.min(a0 * dx, a1 * dx) : x - width / 2;
    const px1 = dx !== 0 ? x + Math.max(a0 * dx, a1 * dx) : x + width / 2;
    const pz0 = dz !== 0 ? z + Math.min(a0 * dz, a1 * dz) : z - width / 2;
    const pz1 = dz !== 0 ? z + Math.max(a0 * dz, a1 * dz) : z + width / 2;
    b.box(px0, 0, pz0, px1, LH * i, pz1, { c: tn(tint, rng, 0.05), st: 0 });
  }
}

// escalera sólida (cuña) de peldaños de 0.5m: se sube corriendo
function flight(b: Builder, x: number, z: number, dx: number, dz: number, n: number, rise: number, width: number, tint: RGB, rng: Rng, run = 1.0) {
  for (let i = 0; i < n; i++) {
    const a0 = i * run, a1 = (i + 1) * run + 0.01;
    const px0 = dx !== 0 ? x + Math.min(a0 * dx, a1 * dx) : x - width / 2;
    const px1 = dx !== 0 ? x + Math.max(a0 * dx, a1 * dx) : x + width / 2;
    const pz0 = dz !== 0 ? z + Math.min(a0 * dz, a1 * dz) : z - width / 2;
    const pz1 = dz !== 0 ? z + Math.max(a0 * dz, a1 * dz) : z + width / 2;
    b.box(px0, 0, pz0, px1, (i + 1) * rise, pz1, { c: tn(tint, rng, 0.03), st: 0 });
  }
}

// Escalera helicoidal colgada alrededor de un fuste: sube hasta la cima
function spiralStairs(b: Builder, cx: number, cz: number, w: number, d: number, H: number, startSide: number, tint: RGB, rng: Rng) {
  const sw = 3.8;
  const a = w / 2 + sw / 2, bb = d / 2 + sw / 2;
  const corners = [[-a, -bb], [a, -bb], [a, bb], [-a, bb]];
  const n = Math.ceil(H / 0.5);
  const rise = H / n;
  let count = 0, top = 0, side = startSide;
  const col = tn(tint, rng, 0.04);
  while (count < n) {
    const c0 = corners[side % 4], c1 = corners[(side + 1) % 4];
    const lx = c1[0] - c0[0], lz = c1[1] - c0[1];
    const len = Math.hypot(lx, lz);
    const ux = lx / len, uz = lz / len;
    const Ls = len - sw;
    const ns = Math.max(1, Math.round(Ls / 1.0));
    const sl = Ls / ns;
    for (let i = 0; i < ns && count < n; i++) {
      top = (count + 1) * rise;
      count++;
      const t = sw / 2 + (i + 0.5) * sl;
      const px = cx + c0[0] + ux * t, pz = cz + c0[1] + uz * t;
      const hx = Math.abs(ux) > 0.5 ? sl / 2 + 0.02 : sw / 2;
      const hz = Math.abs(uz) > 0.5 ? sl / 2 + 0.02 : sw / 2;
      b.box(px - hx, top - 1.0, pz - hz, px + hx, top, pz + hz, { c: col, st: 0 });
    }
    if (count < n) {
      // descanso en la esquina + pilar de apoyo
      const nc = corners[(side + 1) % 4];
      const px = cx + nc[0], pz = cz + nc[1];
      b.box(px - sw / 2, top - 1.0, pz - sw / 2, px + sw / 2, top, pz + sw / 2, { c: col, st: 0 });
      const sx = Math.sign(nc[0]), sz = Math.sign(nc[1]);
      b.box(px + sx * (sw / 2 - 1.4) - 0.7 + 0, 0, pz + sz * (sw / 2 - 1.4) - 0.7, px + sx * (sw / 2 - 1.4) + 0.7, top - 1.0, pz + sz * (sw / 2 - 1.4) + 0.7, { c: col, st: 0 });
    }
    side++;
  }
}

const GREY: RGB = [0.62, 0.64, 0.66], DARK: RGB = [0.2, 0.21, 0.23], RUST: RGB = [0.55, 0.28, 0.16], WHITE: RGB = [0.85, 0.85, 0.82];
const DET = { det: true, pc: true } as const;
const DETF = { det: true, pc: false } as const; // piezas finas: decoración sin colisión propia

/**
 * Equipamiento de una azotea, colocado al final con el espacio ya conocido: cada pieza solo entra si su volumen está libre y siempre
 * descansa sobre la propia azotea. Composición fija (no al azar): fila de equipos alineada con un colector de tubería detrás de ellos
 * (apoyado en soportes, termina en el primer y el último equipo), casetón de escalera en una esquina, depósito sobre patas en la esquina
 * opuesta y, en azoteas grandes, un mástil con base. Parapeto o barandilla con montantes, nunca barras sin apoyo.
 */
function dressRoof(b: Builder, r: Roof) {
  const { x0, z0, x1, z1, h: top } = r;
  const w = x1 - x0, d = z1 - z0;
  if (w < 6 || d < 6) return;
  const rng = mulberry32(Math.floor(hash2(Math.round(x0 * 7), Math.round(z0 * 7), 9091) * 1e9));
  let m = 0.7;
  // --- borde: parapeto (con un lado abierto) o barandilla
  if (rng() < 0.38) {
    const open = Math.floor(rng() * 4), t = 0.45, ph = 1.1;
    const seg = [[x0, z0, x1, z0 + t], [x0, z1 - t, x1, z1], [x0, z0 + t, x0 + t, z1 - t], [x1 - t, z0 + t, x1, z1 - t]];
    seg.forEach((q, i) => { if (i !== open && b.free(q[0], top, q[1], q[2], top + ph, q[3])) b.box(q[0], top, q[1], q[2], top + ph, q[3], { c: r.c }); });
    m = t + 0.7;
  } else if (rng() < 0.16) {
    const rh = 1.05, t = 0.06, step = 8;
    {
      const edge = (ax: number, ay: number, bx: number, by: number) => {
        const L = Math.hypot(bx - ax, by - ay), n = Math.max(1, Math.ceil(L / step));
        if (!b.free(Math.min(ax, bx) - t, top, Math.min(ay, by) - t, Math.max(ax, bx) + t, top + rh, Math.max(ay, by) + t, 0.1)) return;
        for (const hy of [rh, rh * 0.5]) b.box(Math.min(ax, bx), top + hy, Math.min(ay, by), Math.max(ax, bx) + (ax === bx ? t : 0), top + hy + t, Math.max(ay, by) + (ay === by ? t : 0), { c: DARK, ...DET });
        for (let i = 0; i <= n; i++) {
          const px = Math.min(Math.max(ax + ((bx - ax) * i) / n, x0), x1 - t), pz = Math.min(Math.max(ay + ((by - ay) * i) / n, z0), z1 - t);
          b.box(px, top, pz, px + t, top + rh, pz + t, { c: DARK, ...DET });
        }
      };
      edge(x0, z0, x1, z0); edge(x0, z1 - t, x1, z1 - t); edge(x0, z0, x0, z1); edge(x1 - t, z0, x1 - t, z1);
    }
    m = 0.9;
  }
  const ax0 = x0 + m, az0 = z0 + m, ax1 = x1 - m, az1 = z1 - m;
  const corner = Math.floor(rng() * 4);
  // --- casetón de escalera en una esquina
  if (rng() < 0.4 && w > 9 && d > 9) {
    const hp = rr(rng, 2.8, 3.6), sx = corner & 1 ? ax1 - 4.5 : ax0, sz = corner & 2 ? az1 - 4.5 : az0;
    if (b.free(sx, top, sz, sx + 4.5, top + hp, sz + 4.5)) b.box(sx, top, sz, sx + 4.5, top + hp, sz + 4.5, { c: r.c });
  }
  // --- fila de equipos + colector (eje largo de la azotea, borde contrario al casetón)
  const alongX = w >= d, L = alongX ? ax1 - ax0 : az1 - az0;
  const nMax = Math.min(4, Math.floor((L - 2) / 3));
  if (nMax >= 1 && rng() < 0.6) {
    const n = 1 + Math.floor(rng() * nMax), hu = rr(rng, 1.0, 1.5), len = n * 3.0 - 0.8;
    const lowSide = (alongX ? corner & 2 : corner & 1) ? true : false; // el lado contrario al casetón
    const u0 = (alongX ? ax0 : az0) + 1 + rng() * Math.max(0, L - 2 - len);
    const lo = alongX ? az0 : ax0, hi = alongX ? az1 : ax1;
    // colector a 0,22 m del borde útil; equipos detrás (hacia el interior); en el otro lado se invierte
    const tryRow = (low: boolean): boolean => {
      const pv0 = low ? lo : hi - 0.22, pv1 = pv0 + 0.22;
      const uv0 = low ? pv1 : pv0 - 1.4, uv1 = uv0 + 1.4;
      const v0 = Math.min(pv0, uv0), v1 = Math.max(pv1, uv1);
      const fr = alongX ? b.free(u0, top, v0, u0 + len, top + hu + 0.1, v1) : b.free(v0, top, u0, v1, top + hu + 0.1, u0 + len);
      if (!fr) return false;
      const bx = (ua: number, va: number, ub: number, vb: number, ya: number, yb: number, o: BoxOpts) => (alongX ? b.box(ua, ya, va, ub, yb, vb, o) : b.box(va, ya, ua, vb, yb, ub, o));
      for (let i = 0; i < n; i++) {
        const ua = u0 + i * 3.0;
        bx(ua, uv0, ua + 2.2, uv1, top, top + hu, { c: GREY, ...DET });
        bx(ua + 0.35, uv0 + 0.2, ua + 1.85, uv1 - 0.2, top + hu, top + hu + 0.08, { c: DARK, ...DETF });
        if (i < n - 1) bx(ua + 2.2 + 0.32, pv0, ua + 2.2 + 0.48, pv1, top, top + 0.45, { c: DARK, ...DET }); // soporte del colector entre equipos
      }
      bx(u0, pv0, u0 + len, pv1, top + 0.45, top + 0.67, { c: RUST, ...DET });
      return true;
    };
    if (!tryRow(lowSide)) tryRow(!lowSide);
  }
  // --- depósito sobre patas (esquina opuesta al casetón)
  if (r.big && rng() < 0.3 && w > 12 && d > 12) {
    const c2 = corner ^ 3, tx = c2 & 1 ? ax1 - 2.8 : ax0, tz = c2 & 2 ? az1 - 2.8 : az0;
    if (b.free(tx, top, tz, tx + 2.8, top + 3.7, tz + 2.8)) {
      for (const [lx, lz] of [[0.1, 0.1], [2.5, 0.1], [0.1, 2.5], [2.5, 2.5]]) b.box(tx + lx, top, tz + lz, tx + lx + 0.2, top + 1.4, tz + lz + 0.2, { c: DARK, ...DET });
      b.box(tx, top + 1.4, tz, tx + 2.8, top + 3.7, tz + 2.8, { c: RUST, ...DET });
    }
  }
  // --- mástil con placa base, travesaños y baliza roja en la punta
  if (r.big && rng() < 0.32) {
    const hg = rr(rng, 9, 18);
    for (let tr = 0; tr < 5; tr++) {
      const mx = rr(rng, ax0 + 2, ax1 - 2), mz = rr(rng, az0 + 2, az1 - 2);
      if (!b.free(mx - 0.9, top, mz - 0.9, mx + 0.9, top + hg + 0.9, mz + 0.9)) continue;
      b.box(mx - 0.35, top, mz - 0.35, mx + 0.35, top + 0.12, mz + 0.35, { c: DARK, ...DETF });
      b.box(mx - 0.15, top + 0.12, mz - 0.15, mx + 0.15, top + 0.12 + hg, mz + 0.15, { c: DARK, ...DET });
      for (let k = 1; k <= 3; k++) { const yy = top + 0.12 + hg * (0.3 + 0.2 * k); b.box(mx - 0.75, yy, mz - 0.04, mx + 0.75, yy + 0.05, mz + 0.04, { c: DARK, ...DETF }); }
      b.box(mx - 0.2, top + 0.12 + hg, mz - 0.2, mx + 0.2, top + 0.12 + hg + 0.4, mz + 0.2, { em: true, pc: true, c: [5, 0.25, 0.12] });
      break;
    }
  }
  // --- rótulo de neón pegado a la fachada +Z justo bajo el borde
  if (rng() < 0.09 && b.free(x0 + 0.3, top - 1.4, z1, x1 - 0.3, top - 1.0, z1 + 0.16)) {
    b.box(x0 + 0.3, top - 1.4, z1, x1 - 0.3, top - 1.0, z1 + 0.16, { em: true, c: pick(NEON, rng) });
  }
}

/** Aires de pared y bajantes: siempre pegados a una fachada continua (sin nada delante ni dentro) y la bajante apoyada en el suelo con abrazaderas. */
function dressFacades(b: Builder) {
  const hs = b.hosts, n = hs.length / 6;
  const H = (i: number, k: number) => hash2(i, k, 9091);
  for (let i = 0; i < n; i++) {
    const o = i * 6, x0 = hs[o], z0 = hs[o + 2], x1 = hs[o + 3], top = hs[o + 4], z1 = hs[o + 5];
    const sx = x1 - x0, sz = z1 - z0, sy = top;
    if (sy > 10 && H(i, 25) < 0.5) {
      const nU = 2 + ((H(i, 26) * 5) | 0);
      for (let j = 0; j < nU; j++) {
        const face = (H(i, 27 + j) * 4) | 0, t = H(i, 40 + j);
        const yy = 3.6 * (1 + ((H(i, 50 + j) * Math.max(1, sy / 3.6 - 3)) | 0)) + 0.55;
        const px = x0 + 1 + (sx - 3) * t, pz = z0 + 1 + (sz - 3) * t;
        const q = face === 0 ? [px, z1, px + 1.0, z1 + 0.45] : face === 1 ? [px, z0 - 0.45, px + 1.0, z0] : face === 2 ? [x1, pz, x1 + 0.45, pz + 1.0] : [x0 - 0.45, pz, x0, pz + 1.0];
        if (b.free(q[0], yy, q[1], q[2], yy + 0.65, q[3])) b.box(q[0], yy, q[1], q[2], yy + 0.65, q[3], { c: WHITE, ...DET });
      }
    }
    if (sy > 8 && H(i, 60) < 0.35) {
      const t = 0.5 + (sz - 1) * H(i, 61), pz = z0 + t, py1 = top - 0.9;
      if (b.free(x1, 0, pz - 0.1, x1 + 0.45, top, pz + 0.3)) {
        b.box(x1, 0, pz, x1 + 0.2, py1, pz + 0.2, { c: DARK, ...DET });
        b.box(x1, py1, pz - 0.1, x1 + 0.4, py1 + 0.4, pz + 0.3, { c: DARK, ...DET }); // tolva superior
        for (let y = 1.8; y < py1 - 0.5; y += 3.6) b.box(x1, y - 0.1, pz - 0.04, x1 + 0.28, y + 0.1, pz + 0.24, { c: DARK, ...DETF }); // abrazaderas
      }
    }
  }
}

export interface Chunk {
  cx: number; cz: number;
  solid: THREE.Mesh | null; foli: THREE.InstancedMesh | null; det: THREE.InstancedMesh | null; lines: THREE.LineSegments | null;
  lod: number;
}
/** Cajas emisivas (neones, balizas) de EG×EG chunks en UNA malla instanciada: son pocas y diminutas, no merecen una llamada de dibujo por chunk. */
const EG = 2;
interface EmisGroup { mesh: THREE.InstancedMesh; cx: number; cz: number }

/** Trozo de muro (hasta 4 segmentos de 96 m): `top` = cara superior (solo con la cámara por encima); si no, cara interior. */
interface WallPart { mesh: THREE.Mesh; top: boolean; x0: number; x1: number; z0: number; z1: number; lod: number }

export class World {
  group = new THREE.Group();
  beacons: Beacon[] = [];
  signs: THREE.Mesh[] = [];
  spawn = new THREE.Vector3(0, 0.01, 0);
  spawnYaw = -Math.PI * 0.75;
  // colisión
  bx!: Float32Array;
  nBoxes = 0;
  private cellStart!: Int32Array;
  private cellIds!: Int32Array;
  private stamp!: Int32Array;
  private stampId = 0;
  private chunks: Chunk[] = [];
  private emisGroups: EmisGroup[] = [];
  private shafts: { cx: number; cz: number; w: number; d: number; H: number; inst: Inst | null }[] = [];
  private terraces = new Map<string, { cells: { x0: number; x1: number; z0: number; z1: number; h: number }[][] }>();
  private low: boolean;
  shadows: boolean;

  constructor(low: boolean, shadows: boolean) {
    this.low = low;
    this.shadows = shadows;
  }

  stats = { chunks: 0, visible: 0 };
  fx!: { traffic: THREE.Points; glow: THREE.InstancedMesh | null };
  private sliceT = 0;
  private async slice(report?: (f: number, label: string) => void, f = 0, label = "") {
    if (performance.now() - this.sliceT > 9) {
      report?.(f, label);
      await new Promise<void>((r) => setTimeout(r, 0));
      this.sliceT = performance.now();
    }
  }

  /** Generación determinista y PROGRESIVA: cede el hilo cada ~9 ms para que la UI/pantalla de carga siga viva. */
  async build(report?: (f: number, label: string) => void) {
    this.sliceT = performance.now();
    const b = new Builder();
    const rng0 = mulberry32(20241);
    const types = this.planBlocks(rng0);
    for (let bi = 0; bi < BLOCKS; bi++) {
      for (let bj = 0; bj < BLOCKS; bj++) {
        this.genBlock(b, bi, bj, types[bi][bj]);
        await this.slice(report, ((bi * BLOCKS + bj) / (BLOCKS * BLOCKS)) * 0.55, "Vertiendo hormigón");
      }
    }
    report?.(0.56, "Puentes y viaductos");
    this.genViaducts(b, mulberry32(4242));
    this.genBridges(b, rng0);
    this.genBoundary();
    await this.slice(report, 0.6, "Rótulos");
    this.genSigns(mulberry32(31337));
    for (const v of this.signVols) b.reserve(v[0], v[1], v[2], v[3], v[4], v[5]);
    await this.slice(report, 0.64, "Calzadas");
    // primero la estructura completa; después, y solo en los huecos libres, el equipamiento (coches, farolas, azoteas, fachadas, postes)
    this.genRoads(b, mulberry32(777));
    await this.slice(report, 0.68, "Detalle urbano");
    for (const r of b.roofs) dressRoof(b, r);
    dressFacades(b);
    await this.slice(report, 0.74, "Servicios urbanos");
    this.genUtilities(b);
    this.genStory(b);
    this.seal(b);
    await this.slice(report, 0.8, "Mallas instanciadas");
    this.createMeshes(b);
    await this.slice(report, 0.88, "Colisión");
    this.buildCollision(b.cb.concat(b.pc, this.wallColliders()));
    await this.slice(report, 0.94, "Balizas");
    this.makeBeaconMeshes();
    this.fx = { traffic: makeTraffic(), glow: null };
    this.group.add(this.fx.traffic);
    if (b.lamps.length) { this.fx.glow = makeLampGlow(new Float32Array(b.lamps)); this.group.add(this.fx.glow); }
    this.stats.chunks = this.chunks.length;
    this.releaseBuildData();
    report?.(1, "Listo");
  }

  /** Tras construir: se sueltan los datos de generación (cajas fuente, huecos de carteles, azoteas…) para que el GC los recoja. */
  private releaseBuildData() {
    this.holes.clear(); this.wallSegs.length = 0; this.shafts.length = 0; this.terraces.clear(); this.signVols.length = 0;
  }

  // ----------------------------------------------------------------- planificación
  private planBlocks(rng: Rng) {
    const types: string[][] = [];
    for (let i = 0; i < BLOCKS; i++) {
      types[i] = [];
      for (let j = 0; j < BLOCKS; j++) {
        const d = Math.hypot(i + 0.5 - 12, j + 0.5 - 12) / 17;
        const r = hash2(i, j, 77);
        let t: string;
        if (d < 0.38) t = r < 0.42 ? "tower" : r < 0.76 ? "terrace" : r < 0.9 ? "plaza" : "slab";
        else if (d < 0.72) t = r < 0.14 ? "tower" : r < 0.62 ? "terrace" : r < 0.72 ? "plaza" : r < 0.82 ? "industrial" : r < 0.9 ? "garden" : "slab";
        else t = r < 0.06 ? "tower" : r < 0.3 ? "terrace" : r < 0.55 ? "industrial" : r < 0.75 ? "garden" : r < 0.88 ? "plaza" : "slab";
        types[i][j] = t;
      }
    }
    // torres-mirador: la primera junto al inicio, el resto separadas
    const chosen: [number, number][] = [[12, 12]];
    const cand: [number, number][] = [];
    for (let i = 1; i < BLOCKS - 1; i++) for (let j = 1; j < BLOCKS - 1; j++) cand.push([i, j]);
    for (let i = cand.length - 1; i > 0; i--) {
      const k = Math.floor(rng() * (i + 1));
      [cand[i], cand[k]] = [cand[k], cand[i]];
    }
    for (const c of cand) {
      if (chosen.length >= 12) break;
      if (chosen.every((o) => Math.hypot(o[0] - c[0], o[1] - c[1]) * PITCH > 340)) chosen.push(c);
    }
    const names = [
      "Corona del Sector Cero", "La Aguja", "Monolito Norte", "Torre Brasa", "El Faro Mudo", "Ojo de Hormigón",
      "Cumbre Siete", "Atalaya Oxidada", "El Vigía", "Vértice Sur", "Torre del Eco", "Cima del Silencio",
    ];
    chosen.forEach((c, i) => {
      types[c[0]][c[1]] = "beacon";
      this.bcMap.set(`${c[0]},${c[1]}`, i);
    });
    this.beaconNames = names;
    return types;
  }
  private beaconNames: string[] = [];
  private bcMap = new Map<string, number>();

  private rect(bi: number, bj: number): Rect {
    const x0 = lineC(bi) + hwOf(bi) + 3.5, x1 = lineC(bi + 1) - hwOf(bi + 1) - 3.5;
    const z0 = lineC(bj) + hwOf(bj) + 3.5, z1 = lineC(bj + 1) - hwOf(bj + 1) - 3.5;
    return { x0, x1, z0, z1, cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, w: x1 - x0, d: z1 - z0 };
  }

  private genBlock(b: Builder, bi: number, bj: number, type: string) {
    const rng = mulberry32(Math.floor(hash2(bi, bj, 5) * 1e9));
    const R = this.rect(bi, bj);
    const tint = tn(pick(PAL, rng), rng, 0.04);
    switch (type) {
      case "terrace": this.terrace(b, R, rng, tint, bi, bj); break;
      case "tower": this.tower(b, R, rng, tint, -1); break;
      case "beacon": {
        this.tower(b, R, rng, tint, this.bcMap.get(`${bi},${bj}`) ?? 0);
        break;
      }
      case "plaza": this.quadrants(b, R, rng, tint, ["pillars", "walls", "zigg", "monolith", "garden", "walls", "pillars"]); break;
      case "industrial": this.quadrants(b, R, rng, tint, ["containers", "containers", "warehouse", "pipes", "containers", "warehouse", "walls"]); break;
      case "garden": this.quadrants(b, R, rng, tint, ["garden", "garden", "garden", "walls", "zigg"]); break;
      case "slab": this.slab(b, R, rng, tint); break;
    }
  }

  // ----------------------------------------------------------------- megaestructura en terrazas
  private terrace(b: Builder, R: Rect, rng: Rng, tint: RGB, bi: number, bj: number) {
    const n = 4;
    const pw = R.w / n, pd = R.d / n;
    const maxK = 5 + Math.floor(rng() * 8);
    const k: number[][] = [];
    const cells: { x0: number; x1: number; z0: number; z1: number; h: number }[][] = [];
    for (let i = 0; i < n; i++) {
      k[i] = []; cells[i] = [];
      for (let j = 0; j < n; j++) {
        const t = vnoise(bi * 7.3 + i * 0.55, bj * 7.3 + j * 0.55, 5) * 0.65 + vnoise(bi * 3.1 + i * 1.7, bj * 3.1 + j * 1.7, 9) * 0.35;
        let v = 1 + Math.floor(t * maxK);
        if (i > 0) v = clamp(v, k[i - 1][j] - 1, k[i - 1][j] + 1);
        if (j > 0) v = clamp(v, k[i][j - 1] - 1, k[i][j - 1] + 1);
        k[i][j] = Math.max(1, v);
      }
    }
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        let x0 = R.x0 + i * pw + (i === 0 ? 0.2 : 1 + rng() * 1.6);
        let x1 = R.x0 + (i + 1) * pw - (i === n - 1 ? 0.2 : 1 + rng() * 1.6);
        let z0 = R.z0 + j * pd + (j === 0 ? 0.2 : 1 + rng() * 1.6);
        let z1 = R.z0 + (j + 1) * pd - (j === n - 1 ? 0.2 : 1 + rng() * 1.6);
        const h = k[i][j] * LH;
        cells[i][j] = { x0, x1, z0, z1, h };
        const style = pick([1, 1, 2, 2, 3, 0, 4, 3], rng);
        const c = tn(tint, rng, 0.06);
        const perimeter = i === 0 || j === 0 || i === n - 1 || j === n - 1;
        if (k[i][j] >= 3 && perimeter && rng() < 0.35) {
          b.box(x0, 0, z0, x1, h - 3.6, z1, { c, st: style });
          const ox0 = i === 0 ? x0 - 1.5 : x0, ox1 = i === n - 1 ? x1 + 1.5 : x1;
          const oz0 = j === 0 ? z0 - 1.5 : z0, oz1 = j === n - 1 ? z1 + 1.5 : z1;
          b.box(ox0, h - 3.6, oz0, ox1, h, oz1, { c: tn(tint, rng, 0.06), st: pick([0, 3], rng) });
          x0 = ox0; x1 = ox1; z0 = oz0; z1 = oz1;
        } else {
          b.box(x0, 0, z0, x1, h, z1, { c, st: style });
        }
        b.roofs.push({ x0, z0, x1, z1, h, big: k[i][j] >= 5, c });
      }
    }
    this.terraces.set(`${bi},${bj}`, { cells });
  }

  private genBridges(b: Builder, rng: Rng) {
    const n = 4;
    const bridge = (ax0: number, ax1: number, az0: number, az1: number, y: number, alongX: boolean) => {
      const c: RGB = [0.5, 0.5, 0.52];
      const len0 = alongX ? ax1 - ax0 : az1 - az0;
      // un puente solo existe si su volumen (y el pilar central, si lo lleva) está libre: no cruza viaductos, calles elevadas ni nada colocado antes
      if (!b.free(ax0, y - 1.0, az0, ax1, y + 0.9, az1)) return;
      if (len0 > 30 && !b.free((ax0 + ax1) / 2 - 1.6, 0, (az0 + az1) / 2 - 1.6, (ax0 + ax1) / 2 + 1.6, y - 1.0, (az0 + az1) / 2 + 1.6)) return;
      b.box(ax0, y - 1.0, az0, ax1, y, az1, { c, st: 0 });
      const t = 0.4, ph = 0.9;
      if (alongX) {
        b.box(ax0, y, az0, ax1, y + ph, az0 + t, { c });
        b.box(ax0, y, az1 - t, ax1, y + ph, az1, { c });
      } else {
        b.box(ax0, y, az0, ax0 + t, y + ph, az1, { c });
        b.box(ax1 - t, y, az0, ax1, y + ph, az1, { c });
      }
      const len = alongX ? ax1 - ax0 : az1 - az0;
      if (len > 30) {
        const mx = (ax0 + ax1) / 2, mz = (az0 + az1) / 2;
        b.cbx(mx, mz, 3.2, 3.2, 0, y - 1.0, { c: [0.45, 0.45, 0.47] });
      }
    };
    for (let bi = 0; bi < BLOCKS; bi++) {
      for (let bj = 0; bj < BLOCKS; bj++) {
        const A = this.terraces.get(`${bi},${bj}`);
        if (!A) continue;
        const B1 = this.terraces.get(`${bi + 1},${bj}`);
        if (B1 && rng() < 0.6) {
          const j = Math.floor(rng() * n);
          const ca = A.cells[n - 1][j], cb = B1.cells[0][j];
          if (Math.abs(ca.h - cb.h) <= LH + 0.01 && Math.min(ca.h, cb.h) >= 4.8) {
            const z0 = Math.max(ca.z0, cb.z0) + 1, z1 = Math.min(ca.z1, cb.z1) - 1;
            if (z1 - z0 > 4) {
              const mz = (z0 + z1) / 2, hw = Math.min(3, (z1 - z0) / 2);
              bridge(ca.x1, cb.x0, mz - hw, mz + hw, Math.min(ca.h, cb.h), true);
            }
          }
        }
        const B2 = this.terraces.get(`${bi},${bj + 1}`);
        if (B2 && rng() < 0.6) {
          const i = Math.floor(rng() * n);
          const ca = A.cells[i][n - 1], cb = B2.cells[i][0];
          if (Math.abs(ca.h - cb.h) <= LH + 0.01 && Math.min(ca.h, cb.h) >= 4.8) {
            const x0 = Math.max(ca.x0, cb.x0) + 1, x1 = Math.min(ca.x1, cb.x1) - 1;
            if (x1 - x0 > 4) {
              const mx = (x0 + x1) / 2, hw = Math.min(3, (x1 - x0) / 2);
              bridge(mx - hw, mx + hw, ca.z1, cb.z0, Math.min(ca.h, cb.h), false);
            }
          }
        }
      }
    }
  }

  // ----------------------------------------------------------------- torres
  private tower(b: Builder, R: Rect, rng: Rng, tint: RGB, beaconIdx: number) {
    const isB = beaconIdx >= 0;
    const w = isB ? rr(rng, 22, 28) : rr(rng, 18, 32);
    const d = isB ? rr(rng, 22, 28) : rr(rng, 18, 32);
    const H = isB ? rr(rng, 70, 125) : 60 + Math.pow(rng(), 1.5) * 170;
    const ox = isB ? 0 : rr(rng, -4, 4), oz = isB ? 0 : rr(rng, -4, 4);
    const cx = R.cx + ox, cz = R.cz + oz;
    const sh = pick([1, 2, 3, 4, 1, 2], rng);
    const c = tn(tint, rng, 0.05);
    const main = b.cbx(cx, cz, w, d, 0, H, { c, st: sh });
    if (isB) {
      spiralStairs(b, cx, cz, w, d, H, Math.floor(rng() * 4), tint, rng);
      // corona del mirador
      b.cbx(cx + w * 0.3, cz - d * 0.3, 5, 5, H, H + 3.4, { c: tn(tint, rng, 0.05) });
      b.cbx(cx - w * 0.3, cz + d * 0.3, 0.5, 0.5, H, H + 22, { c: [0.3, 0.3, 0.32], col: false, pc: true });
      b.cbx(cx - w * 0.3, cz + d * 0.3, 0.9, 0.9, H + 22, H + 22.9, { em: true, pc: true, c: [5, 0.25, 0.12] });
      // torres satélite que se pueden alcanzar saltando desde la escalera
      const corners: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
      corners.forEach((cr, idx) => {
        if (rng() < 0.65) {
          const sw = rr(rng, 8, 11);
          const px = cx + cr[0] * (w / 2 + 3.8 + 2.2 + sw / 2), pz = cz + cr[1] * (d / 2 + 3.8 + 2.2 + sw / 2);
          if (Math.abs(px - R.cx) + sw / 2 < R.w / 2 && Math.abs(pz - R.cz) + sw / 2 < R.d / 2) {
            const sH = rr(rng, 16, Math.min(60, H * 0.7)) + idx;
            b.cbx(px, pz, sw, sw, 0, sH, { c: tn(tint, rng, 0.08), st: pick([1, 2, 3], rng) });
            b.roofs.push({ x0: px - sw / 2, z0: pz - sw / 2, x1: px + sw / 2, z1: pz + sw / 2, h: sH, big: false, c: tint });
          }
        }
      });
      const bc = new THREE.Vector3(cx, H, cz);
      this.beacons.push({ pos: bc, name: this.beaconNames[beaconIdx % this.beaconNames.length], found: false, beam: null as unknown as THREE.Mesh, mat: null as unknown as THREE.ShaderMaterial });
      b.cbx(cx, cz, 2.2, 2.2, H, H + 0.6, { c: [0.25, 0.25, 0.27] });
      b.cbx(cx, cz, 1.0, 1.0, H + 0.6, H + 0.9, { em: true, pc: true, c: [0.4, 2.6, 3.0] });
    } else {
      // podio + voladizos + coronación
      const podium = rng() < 0.8;
      if (podium) {
        b.box(R.x0 + 2, 0, R.z0 + 2, R.x1 - 2, LH * 3, R.z1 - 2, { c: tn(tint, rng, 0.05), st: 3 });
        const side = Math.floor(rng() * 4);
        const pz = R.cz + rr(rng, -14, 14);
        // peldaños de parkour hacia el podio (desde fuera del bloque hacia dentro)
        if (side < 2) parkourStairs(b, side === 0 ? R.x0 + 2 - 3 * 3.2 : R.x1 - 2 + 3 * 3.2, pz, side === 0 ? 1 : -1, 0, 3, 3.2, 8, tint, rng);
      }
      b.cbx(cx, cz, w + 9, d + 9, H * 0.58, H * 0.58 + 6, { c: tn(tint, rng, 0.05), st: 3 });
      if (rng() < 0.6) b.cbx(cx, cz, w + 5, d + 5, H * 0.82, H * 0.82 + 3.5, { c: tn(tint, rng, 0.05), st: 0 });
      b.cbx(cx, cz, w * 0.55, d * 0.55, H, H + 9, { c: tn(tint, rng, 0.05), st: 2 });
      const mh = rr(rng, 20, 40);
      b.cbx(cx, cz, 0.6, 0.6, H + 9, H + 9 + mh, { c: [0.3, 0.3, 0.32], col: false, pc: true });
      b.cbx(cx, cz, 1.0, 1.0, H + 9 + mh, H + 10 + mh, { em: true, pc: true, c: [5, 0.25, 0.12] });
      if (rng() < 0.5) {
        const sx = cx + (rng() < 0.5 ? -1 : 1) * (w / 2 + 12);
        const sz2 = cz + (rng() < 0.5 ? -1 : 1) * (d / 2 + 6);
        if (Math.abs(sx - R.cx) < R.w / 2 - 5 && Math.abs(sz2 - R.cz) < R.d / 2 - 5) {
          const sH = rr(rng, 30, H * 0.6);
          b.cbx(sx, sz2, 9, 9, 0, sH, { c: tn(tint, rng, 0.08), st: pick([1, 2], rng) });
        }
      }
      if (H > 90) this.shafts.push({ cx, cz, w, d, H, inst: main });
      b.roofs.push({ x0: cx - w / 2, z0: cz - d / 2, x1: cx + w / 2, z1: cz + d / 2, h: H, big: true, c });
    }
  }

  // ----------------------------------------------------------------- losa sobre pilotis
  private slab(b: Builder, R: Rect, rng: Rng, tint: RGB) {
    const alongX = rng() < 0.5;
    const L = (alongX ? R.w : R.d) - 14;
    const W = 15;
    const y0 = 7.2, y1 = LH * 7;
    const c = tn(tint, rng, 0.05);
    const sx = alongX ? L : W, sz = alongX ? W : L;
    const cx = R.cx, cz = R.cz;
    b.cbx(cx, cz, sx, sz, y0, y1, { c, st: pick([2, 3], rng) });
    const m = Math.floor(L / 10);
    for (let i = 0; i <= m; i++) {
      const t = -L / 2 + 1.2 + (i * (L - 2.4)) / m;
      for (const s of [-1, 1]) {
        const px = alongX ? cx + t : cx + s * (W / 2 - 1.5);
        const pz = alongX ? cz + s * (W / 2 - 1.5) : cz + t;
        b.cbx(px, pz, 2.4, 2.4, 0, y0, { c: tn(tint, rng, 0.04), st: 0 });
      }
    }
    b.roofs.push({ x0: cx - sx / 2, z0: cz - sz / 2, x1: cx + sx / 2, z1: cz + sz / 2, h: y1, big: true, c });
    // peldaños de parkour paralelos a la losa, con salto final hacia la azotea
    const side = rng() < 0.5 ? -1 : 1;
    if (alongX) parkourStairs(b, cx - L / 2 + 2, cz + side * (W / 2 + 2.4 + 3.5), 1, 0, 7, 4.5, 7, tint, rng);
    else parkourStairs(b, cx + side * (W / 2 + 2.4 + 3.5), cz - L / 2 + 2, 0, 1, 7, 4.5, 7, tint, rng);
    // pasarela entre el último escalón y la losa (hueco de 2.4m: hay que saltar)
  }

  // ----------------------------------------------------------------- cuadrantes (plazas, industria, jardines)
  private quadrants(b: Builder, R: Rect, rng: Rng, tint: RGB, feats: string[]) {
    const hw = R.w / 2, hd = R.d / 2;
    for (let qi = 0; qi < 2; qi++) {
      for (let qj = 0; qj < 2; qj++) {
        const Q: Rect = {
          x0: R.x0 + qi * hw + 1.2, x1: R.x0 + (qi + 1) * hw - 1.2,
          z0: R.z0 + qj * hd + 1.2, z1: R.z0 + (qj + 1) * hd - 1.2,
          cx: 0, cz: 0, w: 0, d: 0,
        };
        Q.cx = (Q.x0 + Q.x1) / 2; Q.cz = (Q.z0 + Q.z1) / 2; Q.w = Q.x1 - Q.x0; Q.d = Q.z1 - Q.z0;
        this.feature(b, Q, rng, tint, pick(feats, rng));
      }
    }
  }

  private feature(b: Builder, Q: Rect, rng: Rng, tint: RGB, f: string) {
    switch (f) {
      case "pillars": {
        // retícula regular de pilares; las vigas solo unen dos pilares contiguos y se apoyan en ambos (a tope, sin atravesarlos)
        const sp = rr(rng, 7, 9.5);
        const nx = Math.floor(Q.w / sp), nz = Math.floor(Q.d / sp);
        const hs: number[][] = [];
        for (let i = 0; i < nx; i++) {
          hs[i] = [];
          for (let j = 0; j < nz; j++) {
            const px = Q.x0 + sp * (i + 0.5) + (Q.w - nx * sp) / 2, pz = Q.z0 + sp * (j + 0.5) + (Q.d - nz * sp) / 2;
            const h = rr(rng, 8, 20);
            hs[i][j] = h;
            b.cbx(px, pz, 1.8, 1.8, 0, h, { c: tn(tint, rng, 0.06), st: 0 });
            if (i > 0 && rng() < 0.35) {
              const ph = Math.min(hs[i - 1][j], h);
              const ppx = Q.x0 + sp * (i - 0.5) + (Q.w - nx * sp) / 2;
              b.box(ppx + 0.9, ph - 1.3, pz - 0.7, px - 0.9, ph, pz + 0.7, { c: tn(tint, rng, 0.05), st: 0 });
            }
          }
        }
        break;
      }
      case "walls": {
        // muros paralelos alineados a un mismo borde y cada vez más altos: una escalera de parkour, no piezas sueltas
        const alongX = rng() < 0.5;
        const rows = Math.floor((alongX ? Q.d : Q.w) / 6.5);
        const hts = [1.0, 1.3, 1.6, 2.0, 2.4, 3.0, 3.6];
        const flip = rng() < 0.5;
        const Lq = alongX ? Q.w : Q.d;
        const len = Math.max(9, Math.floor(Lq * 0.8));
        for (let r = 0; r < rows; r++) {
          const pos = (alongX ? Q.z0 : Q.x0) + 3 + r * 6.5;
          const h = hts[Math.min(hts.length - 1, flip ? rows - 1 - r : r)];
          const c = tn(tint, rng, 0.06);
          const start = (alongX ? Q.x0 : Q.z0) + (r % 2 ? Lq - len : 0);
          if (alongX) b.box(start, 0, pos - 0.4, start + len, h, pos + 0.4, { c, st: 0 });
          else b.box(pos - 0.4, 0, start, pos + 0.4, h, start + len, { c, st: 0 });
        }
        break;
      }
      case "zigg": {
        const half = Math.min(Q.w, Q.d) / 2 - 0.5;
        let topY = 0;
        for (let s = 0; s < 8; s++) {
          const hs = half - s * 1.8;
          if (hs < 2) break;
          topY = (s + 1) * 0.5;
          b.cbx(Q.cx, Q.cz, hs * 2, hs * 2, 0, topY, { c: tn(tint, rng, 0.03), st: 0 });
        }
        b.cbx(Q.cx, Q.cz, 3, 3, topY, topY + 7, { c: tn(tint, rng, 0.04), st: 0 });
        b.cbx(Q.cx, Q.cz, 0.5, 0.5, topY + 7, topY + 10, { em: true, pc: true, c: pick(NEON, rng) });
        break;
      }
      case "monolith": {
        const alongX = rng() < 0.5;
        const L = 13, T = 3.2, H = rr(rng, 22, 38);
        const sx = alongX ? L : T, sz = alongX ? T : L;
        b.cbx(Q.cx, Q.cz, sx + 6, sz + 6, 0, 0.5, { c: tn(tint, rng, 0.03), st: 0 });
        b.cbx(Q.cx, Q.cz, sx + 3, sz + 3, 0.5, 1.0, { c: tn(tint, rng, 0.03), st: 0 });
        b.cbx(Q.cx, Q.cz, sx, sz, 1.0, 1.0 + H, { c: [0.8, 0.8, 0.82], st: 0 });
        const n = pick(NEON, rng);
        if (alongX) {
          b.box(Q.cx - 0.3, 5, Q.cz + T / 2, Q.cx + 0.3, 1 + H * 0.85, Q.cz + T / 2 + 0.2, { em: true, c: n });
          b.box(Q.cx - 0.3, 5, Q.cz - T / 2 - 0.2, Q.cx + 0.3, 1 + H * 0.85, Q.cz - T / 2, { em: true, c: n });
        } else {
          b.box(Q.cx + T / 2, 5, Q.cz - 0.3, Q.cx + T / 2 + 0.2, 1 + H * 0.85, Q.cz + 0.3, { em: true, c: n });
          b.box(Q.cx - T / 2 - 0.2, 5, Q.cz - 0.3, Q.cx - T / 2, 1 + H * 0.85, Q.cz + 0.3, { em: true, c: n });
        }
        // arbolado: cuatro esquinas de la parcela, siempre fuera de la base del monolito
        for (const [sxn, szn] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) tree(b, Q.cx + sxn * (Q.w / 2 - 3.5), Q.cz + szn * (Q.d / 2 - 3.5), 1, rng);
        break;
      }
      case "containers": {
        // patio de contenedores: calles de 3,2 m entre hileras, bloques de pilas con la misma altura por bahía (altura creciente hacia el fondo),
        // un color por pila y huecos solo al final de cada hilera. Cada contenedor apoya entero sobre el de abajo.
        const alongX = rng() < 0.5;
        const rowsN = Math.floor((alongX ? Q.d : Q.w) / 5.6);
        const cols = Math.floor((alongX ? Q.w : Q.d) / 12.4);
        const hStep = 1 + Math.floor(rng() * 2);
        const rev = rng() < 0.5;
        for (let r = 0; r < rowsN; r++) {
          const pos = (alongX ? Q.z0 : Q.x0) + 2.8 + r * 5.6;
          const col = pick(CONTAINER, rng);
          const stackH = Math.min(3, 1 + Math.floor(((rev ? rowsN - 1 - r : r) * hStep) / Math.max(1, rowsN - 1) * 2 + 0.01));
          const used = cols - (rng() < 0.3 ? 1 : 0);
          for (let cI = 0; cI < used; cI++) {
            const along = (alongX ? Q.x0 : Q.z0) + 6.2 + cI * 12.4;
            for (let s2 = 0; s2 < stackH; s2++) {
              const cc = tn(col, rng, 0.05);
              if (alongX) b.cbx(along, pos, 12, 2.4, s2 * 2.6, (s2 + 1) * 2.6, { c: cc, st: 5 });
              else b.cbx(pos, along, 2.4, 12, s2 * 2.6, (s2 + 1) * 2.6, { c: cc, st: 5 });
            }
          }
        }
        break;
      }
      case "warehouse": {
        const w = Math.min(Q.w - 2, rr(rng, 20, 30)), d = Math.min(Q.d - 2, rr(rng, 18, 26)), h = rr(rng, 9, 14);
        b.cbx(Q.cx, Q.cz, w, d, 0, h, { c: tn(tint, rng, 0.08), st: pick([0, 3, 2], rng) });
        const uh = rr(rng, 1.8, 3.0);
        for (let i = 0; i < 4; i++) b.cbx(Q.cx - w / 2 + 3 + i * ((w - 6) / 3), Q.cz, 2.0, 1.6, h, h + uh, { c: [0.55, 0.57, 0.6] });
        const sx = Q.cx + w / 2 + 0.2;
        parkourStairs(b, sx, Q.cz - d / 2 + 4, 1, 0, Math.min(4, Math.floor((Q.x1 - sx) / 4.5)), 4.5, 6, tint, rng);
        break;
      }
      case "pipes": {
        // rack de tuberías: haz de 3 tubos en contacto sobre travesaños, que descansan en pórticos de dos pilares; cada haz termina en un pórtico
        const alongX = rng() < 0.5;
        const len = alongX ? Q.w - 2 : Q.d - 2;
        const lanes = 3;
        const cc: RGB[] = [[0.9, 0.5, 0.2], [0.6, 0.62, 0.65], [0.3, 0.6, 0.7]];
        for (let l = 0; l < lanes; l++) {
          const off = (l - 1) * 8;
          const px = alongX ? Q.cx : Q.cx + off, pz = alongX ? Q.cz + off : Q.cz;
          const m = Math.floor(len / 8);
          for (let i = 0; i <= m; i++) {
            const t = -len / 2 + (i * len) / m;
            const qx = alongX ? px + t : px, qz = alongX ? pz : pz + t;
            for (const sgn of [-1, 1]) b.cbx(alongX ? qx : qx + sgn * 1.2, alongX ? qz + sgn * 1.2 : qz, 1, 1, 0, 6.1, { c: [0.45, 0.45, 0.47] });
            // travesaño sobre los dos pilares (el haz de tubos descansa en él)
            if (alongX) b.cbx(qx, qz, 1, 3.7, 6.1, 6.5, { c: [0.45, 0.45, 0.47] }); else b.cbx(qx, qz, 3.7, 1, 6.1, 6.5, { c: [0.45, 0.45, 0.47] });
          }
          for (let p = 0; p < 3; p++) {
            const o2 = (p - 1) * 0.9;
            if (alongX) b.cbx(px, pz + o2, len, 0.9, 6.5, 7.4, { c: cc[p], st: 5 });
            else b.cbx(px + o2, pz, 0.9, len, 6.5, 7.4, { c: cc[p], st: 5 });
          }
        }
        break;
      }
      case "garden":
      default: {
        // jardín: bancales bajos paralelos y árboles en retícula con holgura (ninguno toca un muro ni a otro árbol)
        const alongX = rng() < 0.5;
        const lenB = Math.min(9, (alongX ? Q.w : Q.d) - 8);
        const nB = 2 + Math.floor(rng() * 2);
        const hB = rr(rng, 0.5, 1.6);
        for (let i = 0; i < nB; i++) {
          const t = (i + 0.5) / nB;
          const pos = alongX ? Q.z0 + 4 + t * (Q.d - 8) : Q.x0 + 4 + t * (Q.w - 8);
          const c0 = alongX ? Q.cx : Q.cz;
          if (alongX) b.box(c0 - lenB / 2, 0, pos - 0.4, c0 + lenB / 2, hB, pos + 0.4, { c: tn(tint, rng, 0.06), st: 0 });
          else b.box(pos - 0.4, 0, c0 - lenB / 2, pos + 0.4, hB, c0 + lenB / 2, { c: tn(tint, rng, 0.06), st: 0 });
        }
        const sp = 5.4;
        const nx = Math.max(1, Math.floor((Q.w - 4) / sp)), nz = Math.max(1, Math.floor((Q.d - 4) / sp));
        for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
          if (rng() < 0.3) continue;
          const px = Q.x0 + 2 + sp * (i + 0.5) + (Q.w - 4 - nx * sp) / 2 + (rng() - 0.5) * 0.8, pz = Q.z0 + 2 + sp * (j + 0.5) + (Q.d - 4 - nz * sp) / 2 + (rng() - 0.5) * 0.8;
          tree(b, px, pz, rr(rng, 0.9, 1.5), rng);
        }
        break;
      }
    }
  }

  // ----------------------------------------------------------------- calles: coches y farolas
  private genRoads(b: Builder, rng: Rng) {
    const carCols: RGB[] = [[0.35, 0.12, 0.1], [0.55, 0.5, 0.4], [0.25, 0.3, 0.36], [0.2, 0.2, 0.2], [0.5, 0.36, 0.14], [0.6, 0.6, 0.6]];
    const CHASSIS: RGB = [0.07, 0.07, 0.08];
    for (const axisZ of [true, false]) {
      for (let li = 0; li <= BLOCKS; li++) {
        const c = lineC(li), hw = hwOf(li);
        const viaduct = (axisZ && li === 16) || (!axisZ && li === 8);
        for (let k = 0; k < BLOCKS; k++) {
          const t0 = lineC(k) + hwOf(k) + 3, t1 = lineC(k + 1) - hwOf(k + 1) - 3;
          // coches aparcados en fila junto al bordillo, todos en el sentido de la calle y con separación fija; solo entra el que cabe libre
          for (const side of [-1, 1]) {
            if (rng() < 0.45) continue;
            const lat = side * (hw - 2.3);
            if (viaduct && Math.abs(lat) < 8.5) continue;
            let t = t0 + 5 + rng() * 10;
            const n = Math.floor(rng() * 3.2);
            for (let q = 0; q < n && t < t1 - 8; q++) {
              const truck = rng() < 0.15;
              const L = truck ? 10 : 4.6, W = truck ? 2.6 : 1.9, Hh = truck ? 3.2 : 0.8;
              const tc = t + L / 2;
              const col = tn(pick(carCols, rng), rng, 0.1);
              const px = axisZ ? c + lat : tc, pz = axisZ ? tc : c + lat;
              const bw = axisZ ? W : L, bd = axisZ ? L : W;
              t += L + 2.5 + rng() * 5;
              if (!b.free(px - bw / 2 - 0.5, 0, pz - bd / 2 - 0.5, px + bw / 2 + 0.5, 0.3 + Hh, pz + bd / 2 + 0.5)) continue;
              b.cbx(px, pz, bw * 0.84, bd * 0.84, 0, 0.3, { c: CHASSIS, st: 0 }); // bajos / ruedas: el coche apoya en el suelo
              b.cbx(px, pz, bw, bd, 0.3, 0.3 + Hh, { c: col, st: 5 });
              if (!truck) b.cbx(px, pz, axisZ ? 1.6 : 2.4, axisZ ? 2.4 : 1.6, 1.1, 1.65, { c: [col[0] * 0.5, col[1] * 0.5, col[2] * 0.5], st: 0 });
            }
          }
          // farolas
          for (let t = t0 + 6 + ((k * 7 + li * 3) % 5) * 5; t < t1 - 4; t += 48) {
            for (const s of [-1, 1]) {
              const lat = s * (hw + 1.4);
              const px = axisZ ? c + lat : t, pz = axisZ ? t : c + lat;
              const hx = axisZ ? px - s * 0.9 : px, hz = axisZ ? pz : pz - s * 0.9;
              if (!b.free(Math.min(px, hx) - 1.2, 0, Math.min(pz, hz) - 1.2, Math.max(px, hx) + 1.2, 9.15, Math.max(pz, hz) + 1.2)) continue;
              b.cbx(px, pz, 0.28, 0.28, 0, 9, { c: [0.22, 0.22, 0.24], col: false, pc: true });
              // luminaria: el brazo sale del poste (en contacto con él) y la lámpara cuelga de su extremo
              const hl = axisZ ? 1.9 : 0.55, hd = axisZ ? 0.55 : 1.9;
              const cxL = axisZ ? px - s * (0.14 + hl / 2) : px, czL = axisZ ? pz : pz - s * (0.14 + hd / 2);
              b.cbx(cxL, czL, hl, hd, 8.9, 9.15, { em: true, pc: true, c: [3.4, 2.0, 0.85] });
            }
          }
        }
      }
    }
  }

  // ----------------------------------------------------------------- viaductos elevados
  private genViaducts(b: Builder, rng: Rng) {
    const defs: { axisX: boolean; li: number; y: number }[] = [
      { axisX: true, li: 8, y: 12 },
      { axisX: false, li: 16, y: 18 },
    ];
    const col: RGB = [0.62, 0.62, 0.64];
    for (const v of defs) {
      const c = lineC(v.li);
      const segs = Math.floor((MAP_HALF * 2) / 48);
      for (let s = 0; s < segs; s++) {
        const t0 = -MAP_HALF + s * 48, t1 = t0 + 48, tm = (t0 + t1) / 2;
        const flightHere = s % 6 === 3;
        const hwv = 6;
        const slab = (a: number, bb: number, l0: number, l1: number, y0: number, y1: number, cc: RGB, st = 0) => {
          if (v.axisX) b.box(l0, y0, c + a, l1, y1, c + bb, { c: cc, st });
          else b.box(c + a, y0, l0, c + bb, y1, l1, { c: cc, st });
        };
        slab(-hwv, hwv, t0, t1 + 0.01, v.y - 1.6, v.y, col, 0);
        // parapetos
        if (!flightHere) slab(-hwv, -hwv + 0.5, t0, t1, v.y, v.y + 1.1, col);
        slab(hwv - 0.5, hwv, t0, t1, v.y, v.y + 1.1, col);
        // pilares
        slab(-2, 2, tm - 1.5, tm + 1.5, 0, v.y - 1.6, [0.55, 0.55, 0.57]);
        // luz rítmica bajo el borde
        slab(-0.2, 0.2, tm - 6, tm - 1.5, v.y - 1.75, v.y - 1.6, [0.3, 1.8, 2.4], 0);
        slab(-0.2, 0.2, tm + 1.5, tm + 6, v.y - 1.75, v.y - 1.6, [0.3, 1.8, 2.4], 0);
        if (flightHere) {
          const n = Math.round(v.y / 0.5);
          const dir = s % 2 === 0 ? 1 : -1;
          // la escalera queda centrada en la manzana (t1 es el eje del cruce): entre los pasos de cebra, nunca sobre un cruce
          const start = t1 - 48 - (dir * n) / 2;
          if (v.axisX) flight(b, start, c + hwv + 2.2, dir, 0, n, v.y / n, 4, col, rng);
          else flight(b, c + hwv + 2.2, start, 0, dir, n, v.y / n, 4, col, rng);
        }
      }
      // marcas emisivas a lo largo del borde
      for (let t = -MAP_HALF; t < MAP_HALF; t += 12) {
        const a = v.axisX ? [t, c - 5.35] : [c - 5.35, t]; // sobre la cubierta, junto al parapeto (no dentro de él)
        b.box(a[0], v.y, a[1], a[0] + (v.axisX ? 2 : 0.15), v.y + 0.15, a[1] + (v.axisX ? 0.15 : 2), { em: true, c: [3, 1.8, 0.6] });
      }
    }
  }

  // ----------------------------------------------------------------- muro perimetral
  /**
   * El muro se genera como datos (segmentos de 96 m idénticos a los de antes, para conservar el mismo hormigón) pero NO entra en el Builder:
   * así no recibe detalle de azotea (antenas, aires, barandillas, luces rojas), no entra en el suelo ni en la poda de caras, y solo se
   * crean sus caras visibles (interior, remate y cara superior) en `createWall`. Su colisión es la de esa misma geometría (ver `wallColliders`).
   */
  private wallSegs: { side: number; k: number; o: Inst }[] = [];
  private genBoundary() {
    const E = WALL_IN, T = WALL_T, H = WALL_H, seg = 96;
    const sideK = [0, 0, 0, 0];
    for (let t = -E - T; t < E + T; t += seg) {
      const t1 = Math.min(t + seg, E + T);
      const mk = (side: number, x0: number, z0: number, x1: number, z1: number) => {
        this.wallSegs.push({ side, k: sideK[side]++, o: { x: (x0 + x1) / 2, y: H / 2, z: (z0 + z1) / 2, sx: x1 - x0, sy: H, sz: z1 - z0, r: 0.55, g: 0.55, b: 0.57, st: 0 } });
      };
      mk(0, t, E, t1, E + T); mk(1, t, -E - T, t1, -E); mk(2, E, t, E + T, t1); mk(3, -E - T, t, -E, t1);
    }
  }
  /** Colisión del muro = su geometría visible: cuerpo macizo hasta WALL_BODY + voladizo (remate) encima. Nada por encima de WALL_TOP. */
  private wallColliders(): number[] {
    const E = WALL_IN, T = WALL_T, Y0 = -200, B = WALL_BODY, C = WALL_TOP, O = E - WALL_OVERHANG;
    return [
      -E - T, Y0, E, E + T, B, E + T, -E - T, Y0, -E - T, E + T, B, -E,
      E, Y0, -E - T, E + T, B, E + T, -E - T, Y0, -E - T, -E, B, E + T,
      -E - T, B, O, E + T, C, E + T, -E - T, B, -E - T, E + T, C, -O,
      O, B, -E - T, E + T, C, E + T, -E - T, B, -E - T, -O, C, E + T,
    ];
  }

  private genSigns(rng: Rng) {
    const texts = ["OBEDECE", "CONCRETO ES PAZ", "SECTOR 07 · VIGILADO", "NO MIRES ARRIBA", "TODO ESTÁ BIEN", "ORDEN · SILENCIO · LUZ"];
    const accents = ["#ff3a2a", "#ffb02a", "#36e0ff", "#ff3a8a", "#5dff9a", "#ff7a2a"];
    const mats = texts.map((t, i) => {
      const cv = document.createElement("canvas");
      cv.width = 1024; cv.height = 512;
      const g = cv.getContext("2d")!;
      g.fillStyle = "#07090c"; g.fillRect(0, 0, 1024, 512);
      g.strokeStyle = accents[i]; g.lineWidth = 14; g.strokeRect(18, 18, 988, 476);
      g.fillStyle = accents[i];
      g.textAlign = "center"; g.textBaseline = "middle";
      let fs = 150;
      g.font = `900 ${fs}px Impact, 'Arial Black', sans-serif`;
      while (g.measureText(t).width > 900 && fs > 40) { fs -= 6; g.font = `900 ${fs}px Impact, 'Arial Black', sans-serif`; }
      g.shadowColor = accents[i]; g.shadowBlur = 30;
      g.fillText(t, 512, 220);
      g.shadowBlur = 0;
      g.font = "600 44px monospace";
      g.globalAlpha = 0.8;
      g.fillText("— MINISTERIO DE LA CIUDAD —", 512, 400);
      g.globalAlpha = 0.12;
      for (let y = 0; y < 512; y += 4) { g.fillStyle = "#000"; g.fillRect(0, y, 1024, 2); }
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      const bm = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false });
      bm.onBeforeCompile = collapseHook; // solo se añade el desmoronamiento final: la niebla de los rótulos no cambia
      return bm;
    });
    const SW = 26, SH = 13;
    const list = [...this.shafts];
    for (let i = list.length - 1; i > 0; i--) { const k = Math.floor(rng() * (i + 1)); [list[i], list[k]] = [list[k], list[i]]; }
    // cara de la caja (índice de bit de faces.ts) por lado: 0 = +Z, 1 = −Z, 2 = +X, 3 = −X
    const FACE = [3, 4, 1, 2];
    const UDIR: [number, number][] = [[1, 0], [-1, 0], [0, -1], [0, 1]]; // sentido del eje horizontal del cartel (u) en (x, z)
    list.slice(0, 22).forEach((s, i) => {
      const face = Math.floor(rng() * 4);
      const y = s.H * rr(rng, 0.35, 0.7);
      const o = s.inst;
      if (!o) return;
      // El cartel va EXACTAMENTE sobre el plano de la fachada y a la fachada se le quita el trozo que queda detrás (agujero):
      // no hay dos superficies coplanares ni casi coplanares compitiendo (sin z-fighting a ninguna distancia).
      const alongX = face < 2; // el cartel se extiende en x (caras ±Z) o en z (caras ±X)
      const cu = alongX ? s.cx : s.cz;
      const plane = face === 0 ? o.z + o.sz / 2 : face === 1 ? o.z - o.sz / 2 : face === 2 ? o.x + o.sx / 2 : o.x - o.sx / 2;
      const hu0 = cu - SW / 2, hu1 = cu + SW / 2, hy0 = y - SH / 2, hy1 = y + SH / 2;
      // (u, w) de la cara: ±Z → u = x, w = y; ±X → u = y, w = z
      const hole: Hole = alongX ? { f: FACE[face], u0: hu0, u1: hu1, w0: hy0, w1: hy1, cells: [] } : { f: FACE[face], u0: hy0, u1: hy1, w0: hu0, w1: hu1, cells: [] };
      hole.cells = holeCells(o, hole);
      (this.holes.get(o) ?? this.holes.set(o, []).get(o)!).push(hole);
      // malla del cartel: cuatro vértices en coordenadas de mundo (idénticos bit a bit a los de las celdas vecinas), sin matriz
      const ud = UDIR[face];
      const P = (u: number, yy: number): [number, number, number] => alongX ? [u, yy, plane] : [plane, yy, u];
      // u = 0 en el extremo "izquierdo" visto desde fuera
      const uL = ud[0] + ud[1] > 0 ? hu0 : hu1, uR = ud[0] + ud[1] > 0 ? hu1 : hu0;
      const corners = [P(uL, hy0), P(uR, hy0), P(uR, hy1), P(uL, hy1)];
      const pos = new Float32Array(12), nor = new Float32Array(12);
      corners.forEach((c, k) => { pos.set(c, k * 3); nor[k * 3] = face === 2 ? 1 : face === 3 ? -1 : 0; nor[k * 3 + 2] = face === 0 ? 1 : face === 1 ? -1 : 0; });
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
      g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
      g.setIndex([0, 1, 2, 0, 2, 3]);
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, mats[i % mats.length]);
      m.matrixAutoUpdate = false;
      this.signs.push(m);
      this.signPos.push(alongX ? s.cx : plane, y, alongX ? plane : s.cz);
      this.group.add(m);
      // volumen que debe quedar libre de detalle instanciado (aires acondicionados, tuberías…) para que nada atraviese el cartel
      const n0 = face === 0 || face === 2 ? plane - 0.05 : plane - 0.7, n1 = face === 0 || face === 2 ? plane + 0.7 : plane + 0.05;
      this.signVols.push(alongX ? [hu0, hy0, n0, hu1, hy1, n1] : [n0, hy0, hu0, n1, hy1, hu1]);
    });
  }
  /** Letreros de la historia: monolitos en la banqueta (de cara a la calle), solo en huecos libres, con colisión y una única malla. */
  storySigns: Placed[] = [];
  /** Final de la historia: apaga haces, tráfico y brillo de farolas (flotarían en un mundo que se deshace). */
  hideFx = false;
  private genStory(b: Builder) {
    const free = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => b.free(x0, y0, z0, x1, y1, z1);
    this.storySigns = layoutSigns(this.beacons.map((bc) => ({ x: bc.pos.x, z: bc.pos.z })), free);
    for (const p of this.storySigns) { const v = signBox(p); b.pc.push(...v); b.reserve(...v); }
    const m = buildSignMesh(this.storySigns);
    this.group.add(m);
  }
  private holes = new Map<Inst, Hole[]>();
  private signPos: number[] = [];
  private signVols: number[][] = [];
  /** Mallas "solo sombra" con las caras COMPLETAS de las torres con agujero: el agujero no debe dejar pasar el sol en el mapa de sombras. */
  private signShadow: THREE.Mesh | null = null;

  // ----------------------------------------------------------------- postes, farolas y cableado
  private genUtilities(b: Builder) {
    const POLE: RGB = [0.2, 0.21, 0.22];
    const put = (ax: 0 | 1, li: number, side: number) => {
      const lc = lineC(li), hw = hwOf(li), spacing = hw > 10 ? 32 : 48;
      const off = lc + side * (hw + 1.3);
      const top = hw > 10 ? 9.5 : 8;
      let pv: [number, number] | null = null;
      for (let s = -MAP_HALF + 6 + ((li * 7) % spacing); s < MAP_HALF - 6; s += spacing) {
        const nl = Math.round((s + MAP_HALF) / PITCH);
        if (nl < 0 || nl > BLOCKS || Math.abs(s - lineC(nl)) < hwOf(nl) + 5.5) { pv = null; continue; }
        const px = ax === 0 ? off : s, pz = ax === 0 ? s : off;
        // el poste solo se coloca si el hueco (con holgura de 2 m) está libre: no se apoya en escaleras, coches ni farolas; si falta uno, no hay cable hacia él
        if (!b.free(px - 2.2, 0, pz - 2.2, px + 2.2, top, pz + 2.2)) { pv = null; continue; }
        b.box(px - 0.14, 0, pz - 0.14, px + 0.14, top, pz + 0.14, { c: POLE, det: true, pc: true });
        // travesaño con dos puntos de anclaje de cable
        if (ax === 0) b.box(px - 0.55, top - 0.45, pz - 0.05, px + 0.55, top - 0.38, pz + 0.05, { c: POLE, det: true, pc: true });
        else b.box(px - 0.05, top - 0.45, pz - 0.55, px + 0.05, top - 0.38, pz + 0.55, { c: POLE, det: true, pc: true });
        if (hash2(li * 131 + s, ax, 55) < 0.6) {
          const ex = ax === 0 ? px - side * 1.8 : px, ez = ax === 0 ? pz : pz - side * 1.8;
          if (ax === 0) {
            b.box(Math.min(px, ex), top - 0.18, pz - 0.04, Math.max(px, ex), top - 0.1, pz + 0.04, { c: POLE, det: true, pc: true });
            b.box(ex - 0.3, top - 0.24, pz - 0.15, ex + 0.3, top - 0.14, pz + 0.15, { em: true, pc: true, c: [3.4, 2.3, 1.1], st: 1 });
          } else {
            b.box(px - 0.04, top - 0.18, Math.min(pz, ez), px + 0.04, top - 0.1, Math.max(pz, ez), { c: POLE, det: true, pc: true });
            b.box(px - 0.15, top - 0.24, ez - 0.3, px + 0.15, top - 0.14, ez + 0.3, { em: true, pc: true, c: [3.4, 2.3, 1.1], st: 1 });
          }
          b.lamps.push(ex, 0, ez);
        }
        if (pv) {
          for (const lat of [-0.45, 0.45]) {
            const ax0 = ax === 0 ? off + lat : pv[0], az0 = ax === 0 ? pv[1] : off + lat;
            const ax1 = ax === 0 ? off + lat : px, az1 = ax === 0 ? pz : off + lat;
            const y = top - 0.4;
            let lx = ax0, ly = y, lz = az0;
            for (let k = 1; k <= 4; k++) {
              const t = k / 4;
              const nx = ax0 + (ax1 - ax0) * t, nz = az0 + (az1 - az0) * t, ny = y - 4 * 0.6 * t * (1 - t);
              b.seg(lx, ly, lz, nx, ny, nz);
              lx = nx; ly = ny; lz = nz;
            }
          }
        }
        pv = [px, pz];
      }
    };
    for (let li = 0; li <= BLOCKS; li++) {
      const ave = hwOf(li) > 10;
      for (const ax of [0, 1] as const) {
        put(ax, li, 1);
        if (ave) put(ax, li, -1);
      }
    }
  }

  // ----------------------------------------------------------------- sellado del límite
  /** Qué se eliminó por tocar/cruzar el límite o por estorbar a un cartel (para auditoría). */
  /** Cajas sólidas grandes (>3 m) descartadas por el sellado (debería estar vacío: los edificios no llegan al muro). Solo para auditoría. */
  /**
   * ÚNICO punto de control del límite: nada de lo generado (cajas, emisivos, follaje, detalle, cables, resplandores, colisión) puede
   * tocar el exterior del plano interior del muro (±WALL_IN). Todo lo que lo cruza o queda fuera se descarta; no se recorta, para no
   * deformar patrones/colisión de objetos (farolas, coches y postes de las calles exteriores nacían sobre/dentro del muro).
   * También despeja el detalle instanciado que quedaría delante o dentro de un cartel.
   */
  private seal(b: Builder) {
    const E = WALL_IN, r = { solid: 0, emis: 0, foli: 0, det: 0, lines: 0, lamps: 0, colliders: 0 };
    const inBox = (o: Inst, ext = 0) => {
      const hx = ext || o.sx / 2, hz = ext || o.sz / 2;
      return Math.abs(o.x) + hx <= E && Math.abs(o.z) + hz <= E;
    };
    const filt = (m: Map<number, Inst[]>, k: "solid" | "emis" | "foli" | "det", test: (o: Inst) => boolean) => {
      m.forEach((l, key) => { const n = l.filter(test); r[k] += l.length - n.length; m.set(key, n); });
    };
    filt(b.solid, "solid", (o) => inBox(o));
    filt(b.emis, "emis", (o) => inBox(o));
    filt(b.foli, "foli", (o) => inBox(o, Math.max(o.sx, o.sz))); // icosaedro escalado: el radio es la escala
    filt(b.det, "det", (o) => inBox(o));
    const boxes = (a: number[], k: "colliders") => {
      const out: number[] = [];
      for (let i = 0; i < a.length; i += 6) {
        if (Math.max(Math.abs(a[i]), Math.abs(a[i + 3]), Math.abs(a[i + 2]), Math.abs(a[i + 5])) <= E) for (let j = 0; j < 6; j++) out.push(a[i + j]);
        else r[k]++;
      }
      return out;
    };
    b.cb = boxes(b.cb, "colliders");
    b.pc = boxes(b.pc, "colliders");
    b.lines.forEach((l, key) => {
      const out: number[] = [];
      for (let i = 0; i < l.length; i += 6) {
        let ok = true;
        for (let j = 0; j < 6; j += 3) if (Math.abs(l[i + j]) > E || Math.abs(l[i + j + 2]) > E) ok = false;
        if (ok) for (let j = 0; j < 6; j++) out.push(l[i + j]); else r.lines++;
      }
      b.lines.set(key, out);
    });
    const GL = 7.5; // semilado del resplandor de farola (cityfx: 15 m)
    const lamps: number[] = [];
    for (let i = 0; i < b.lamps.length; i += 3) {
      if (Math.abs(b.lamps[i]) + GL <= E && Math.abs(b.lamps[i + 2]) + GL <= E) lamps.push(b.lamps[i], b.lamps[i + 1], b.lamps[i + 2]); else r.lamps++;
    }
    b.lamps = lamps;
  }

  // ----------------------------------------------------------------- meshes
  private matC0!: THREE.MeshStandardMaterial; // instanciados (detalle cercano)
  private matC1!: THREE.MeshStandardMaterial;
  private matS0!: THREE.MeshStandardMaterial; // mallas de chunk con solo las caras visibles
  private matS1!: THREE.MeshStandardMaterial;
  private warm: THREE.Mesh[] = [];
  ground!: THREE.Mesh;

  /** Malla de un chunk con SOLO las caras visibles (máscara de maskFaces): 4 vértices por cara, atributos por vértice. Las caras con anuncio llevan agujero. */
  private solidGeometry(list: Inst[], mask: Uint8Array, useHoles = true): { geo: THREE.BufferGeometry; faces: number } {
    const holes = useHoles && this.holes.size ? this.holes : null;
    const holeOf = (o: Inst, f: number): Hole | null => {
      const hs = holes?.get(o);
      if (!hs) return null;
      for (const h of hs) if (h.f === f && h.cells.length) return h;
      return null;
    };
    let nf = 0;
    for (let i = 0; i < list.length; i++) for (let f = 0; f < 6; f++) {
      if ((mask[i] >> f) & 1) continue;
      const h = holes ? holeOf(list[i], f) : null;
      nf += h ? h.cells.length / 4 : 1;
    }
    const buf = new FaceBuf(nf);
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      for (let f = 0; f < 6; f++) {
        if ((mask[i] >> f) & 1) continue;
        const h = holes ? holeOf(o, f) : null;
        if (h) for (let k = 0; k < h.cells.length; k += 4) buf.emit(o, f, h.cells[k], h.cells[k + 1], h.cells[k + 2], h.cells[k + 3]);
        else buf.emit(o, f);
      }
    }
    return { geo: buf.geometry(), faces: nf };
  }

  /**
   * Suelo recortado: la unión de las huellas de todo lo que descansa sobre y = 0 se RESTA del plano. No existe geometría de suelo bajo
   * edificios ni estructuras (barrido por franjas en X + fusión de franjas contiguas; cada trozo se agranda 2 cm para no dejar grietas).
   * Fuera del muro no hay suelo.
   */
  private buildGround(solid: Map<number, Inst[]>, mat: THREE.Material) {
    const E = WALL_IN;
    const R: number[] = [];
    solid.forEach((l) => {
      for (const o of l) {
        if (o.y - o.sy / 2 > 0.01) continue;
        const x0 = Math.max(-E, o.x - o.sx / 2), x1 = Math.min(E, o.x + o.sx / 2), z0 = Math.max(-E, o.z - o.sz / 2), z1 = Math.min(E, o.z + o.sz / 2);
        if (x1 - x0 > 1e-3 && z1 - z0 > 1e-3) R.push(x0, x1, z0, z1);
      }
    });
    const quads: number[] = []; // x0,x1,z0,z1
    // El plano se divide en losetas de 48 m: el barrido por franjas se hace SOLO dentro de cada loseta (un barrido global generaba ~700 000
    // trozos); las losetas sin nada encima se funden en una tira por fila.
    const TS = 48, NT = Math.ceil((2 * E) / TS);
    const tiles: number[][] = new Array(NT * NT);
    for (let i = 0; i < R.length; i += 4) {
      const a0 = Math.max(0, Math.floor((R[i] + E) / TS)), a1 = Math.min(NT - 1, Math.floor((R[i + 1] + E) / TS));
      const b0 = Math.max(0, Math.floor((R[i + 2] + E) / TS)), b1 = Math.min(NT - 1, Math.floor((R[i + 3] + E) / TS));
      for (let tz = b0; tz <= b1; tz++) for (let tx = a0; tx <= a1; tx++) {
        const k = tz * NT + tx, t0x = -E + tx * TS, t0z = -E + tz * TS;
        const x0 = Math.max(R[i], t0x), x1 = Math.min(R[i + 1], t0x + TS), z0 = Math.max(R[i + 2], t0z), z1 = Math.min(R[i + 3], t0z + TS);
        if (x1 - x0 < 1e-6 || z1 - z0 < 1e-6) continue;
        (tiles[k] ??= []).push(x0, x1, z0, z1);
      }
    }
    const sweep = (L: number[], tx0: number, tx1: number, tz0: number, tz1: number) => {
      const n = L.length / 4;
      const order = Array.from({ length: n }, (_, q) => q).sort((a, b) => L[a * 4] - L[b * 4]);
      const xsSet = new Set<number>([tx0, tx1]);
      for (let q = 0; q < n; q++) { xsSet.add(L[q * 4]); xsSet.add(L[q * 4 + 1]); }
      const xs = [...xsSet].sort((a, b) => a - b);
      let active: number[] = [], next = 0, sig: number[] = [], sigX0 = xs[0];
      const flush = (xEnd: number) => { for (let k = 0; k < sig.length; k += 2) if (sig[k + 1] - sig[k] > 1e-4 && xEnd - sigX0 > 1e-4) quads.push(sigX0, xEnd, sig[k], sig[k + 1]); };
      for (let k = 0; k < xs.length - 1; k++) {
        const xa = xs[k], xb = xs[k + 1];
        if (xb - xa < 1e-6) continue;
        while (next < n && L[order[next] * 4] <= xa + 1e-9) active.push(order[next++]);
        active = active.filter((q) => L[q * 4 + 1] > xa + 1e-9);
        const iv = active.map((q) => [L[q * 4 + 2], L[q * 4 + 3]]).sort((a, b) => a[0] - b[0]);
        const free: number[] = [];
        let cur = tz0;
        for (const [z0, z1] of iv) { if (z0 > cur + 1e-6) free.push(cur, z0); if (z1 > cur) cur = z1; }
        if (cur < tz1 - 1e-6) free.push(cur, tz1);
        let same = free.length === sig.length;
        if (same) for (let q = 0; q < free.length; q++) if (free[q] !== sig[q]) { same = false; break; }
        if (!same) { flush(xa); sig = free; sigX0 = xa; }
      }
      flush(xs[xs.length - 1]);
    };
    for (let tz = 0; tz < NT; tz++) {
      const z0 = -E + tz * TS, z1 = Math.min(E, z0 + TS);
      let run = -1;
      for (let tx = 0; tx <= NT; tx++) {
        const empty = tx < NT && !tiles[tz * NT + tx];
        if (empty && run < 0) run = tx;
        if (!empty && run >= 0) { quads.push(-E + run * TS, Math.min(E, -E + tx * TS), z0, z1); run = -1; }
        if (tx < NT && !empty) sweep(tiles[tz * NT + tx], -E + tx * TS, Math.min(E, -E + (tx + 1) * TS), z0, z1);
      }
    }
    const nq = quads.length / 4, G = 0.02;
    const pos = new Float32Array(nq * 12), nor = new Int8Array(nq * 12), idx = new Uint32Array(nq * 6);
    for (let i = 0; i < nq; i++) {
      const x0 = Math.max(-E, quads[i * 4] - G), x1 = Math.min(E, quads[i * 4 + 1] + G), z0 = Math.max(-E, quads[i * 4 + 2] - G), z1 = Math.min(E, quads[i * 4 + 3] + G); // nunca más allá de la cara interior del muro
      const o = i * 12;
      pos.set([x0, 0, z0, x0, 0, z1, x1, 0, z1, x1, 0, z0], o);
      for (let k = 0; k < 4; k++) nor[o + k * 3 + 1] = 127;
      idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(nor, 3, true));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeBoundingSphere();
    this.ground = new THREE.Mesh(g, mat);
    this.ground.matrixAutoUpdate = false;
    this.ground.receiveShadow = true;
    this.ground.renderOrder = 10; // después de toda la ciudad (early-Z), antes del cielo
    this.group.add(this.ground);
  }

  private createMeshes(b: Builder) {
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const icoGeo = new THREE.IcosahedronGeometry(1, 0);
    this.matC0 = makeConcrete(this.low, false, 0);
    this.matC1 = makeConcrete(this.low, false, 1);
    this.matS0 = makeConcrete(this.low, false, 0, true);
    this.matS1 = makeConcrete(this.low, false, 1, true);
    const matE = makeEmissive();
    const matF = makeFoliage();
    const lineMat = withAtmos(new THREE.LineBasicMaterial({ color: 0x0c0d0f }));
    // caras visibles por caja (la colisión NO se toca)
    const fm = maskFaces(b.solid);
    this.buildGround(b.solid, makeConcrete(this.low, true));
    const make = (geo: THREE.BufferGeometry, mat: THREE.Material, list: Inst[], shadow: boolean) => {
      const n = list.length;
      const g = geo.clone();
      const mesh = new THREE.InstancedMesh(g, mat, n);
      const arr = mesh.instanceMatrix.array as Float32Array;
      const col = new Float32Array(n * 3);
      const st = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const o = list[i];
        const k = i * 16;
        arr[k] = o.sx; arr[k + 1] = 0; arr[k + 2] = 0; arr[k + 3] = 0;
        arr[k + 4] = 0; arr[k + 5] = o.sy; arr[k + 6] = 0; arr[k + 7] = 0;
        arr[k + 8] = 0; arr[k + 9] = 0; arr[k + 10] = o.sz; arr[k + 11] = 0;
        arr[k + 12] = o.x; arr[k + 13] = o.y; arr[k + 14] = o.z; arr[k + 15] = 1;
        col[i * 3] = o.r; col[i * 3 + 1] = o.g; col[i * 3 + 2] = o.b;
        st[i] = o.st;
      }
      mesh.instanceColor = new THREE.InstancedBufferAttribute(col, 3);
      g.setAttribute("aStyle", new THREE.InstancedBufferAttribute(st, 1));
      mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
      mesh.computeBoundingSphere();
      mesh.matrixAutoUpdate = false;
      mesh.castShadow = shadow && this.shadows;
      mesh.receiveShadow = true;
      return mesh;
    };
    const eg = new Map<number, Inst[]>();
    b.emis.forEach((l, key) => {
      const gk = Math.floor(Math.floor(key / NCH) / EG) * NCH + Math.floor((key % NCH) / EG);
      const a = eg.get(gk);
      if (a) for (const o of l) a.push(o); else eg.set(gk, l.slice());
    });
    eg.forEach((list, gk) => {
      if (!list.length) return;
      const m = make(boxGeo, matE, list, false);
      m.receiveShadow = false;
      this.group.add(m);
      this.emisGroups.push({ mesh: m, cx: CH_ORG + ((gk % NCH) * EG + EG / 2) * CH, cz: CH_ORG + (Math.floor(gk / NCH) * EG + EG / 2) * CH });
    });
    const keys = new Set<number>([...fm.map.keys(), ...b.foli.keys(), ...b.det.keys(), ...b.lines.keys()]);
    keys.forEach((key) => {
      const sm = fm.map.get(key), f = b.foli.get(key), d = b.det.get(key), ln = b.lines.get(key);
      const ix = key % NCH, iz = Math.floor(key / NCH);
      const cx = CH_ORG + (ix + 0.5) * CH, cz = CH_ORG + (iz + 0.5) * CH;
      const ch: Chunk = { cx, cz, solid: null, foli: null, det: null, lines: null, lod: 0 };
      if (sm && sm.list.length) {
        const { geo, faces } = this.solidGeometry(sm.list, sm.mask);
        if (faces > 0) {
          const m = new THREE.Mesh(geo, this.matS0);
          m.matrixAutoUpdate = false; m.castShadow = this.shadows; m.receiveShadow = true;
          ch.solid = m; this.group.add(m);
        }
      }
      if (f && f.length) { ch.foli = make(icoGeo, matF, f, true); this.group.add(ch.foli); }
      if (d && d.length) { ch.det = make(boxGeo, this.matC0, d, false); this.group.add(ch.det); }
      if (ln && ln.length) {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(ln), 3));
        ch.lines = new THREE.LineSegments(g, lineMat);
        ch.lines.matrixAutoUpdate = false;
        g.computeBoundingSphere();
        this.group.add(ch.lines);
      }
      this.chunks.push(ch);
    });
    this.createWall();
    this.createSignShadow();
    // mini-mallas que fuerzan la compilación de los shaders del anillo medio antes del primer frame (evita tirón al cruzar de anillo)
    const wg = boxGeo.clone();
    wg.setAttribute("aStyle", new THREE.InstancedBufferAttribute(new Float32Array(1), 1));
    const w1 = new THREE.InstancedMesh(wg, this.matC1, 1);
    w1.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array([1, 1, 1]), 3);
    const sg = this.solidGeometry([{ x: 0, y: -80, z: 0, sx: 0.01, sy: 0.01, sz: 0.01, r: 1, g: 1, b: 1, st: 0 }], new Uint8Array([0]));
    const w2 = new THREE.Mesh(sg.geo, this.matS1);
    for (const w of [w1, w2]) { w.position.set(0, -80, 0); w.frustumCulled = false; this.group.add(w); this.warm.push(w); }
  }

  // ----------------------------------------------------------------- muro: cara interior + remate (voladizo) + cara superior
  private wallParts: WallPart[] = [];
  private wallVis: Uint8Array = new Uint8Array(0);
  private createWall() {
    const E = WALL_IN, O = E - WALL_OVERHANG, GROUP = 4;
    interface Item { o: Inst; f: number; u0: number; u1: number; w0: number; w1: number }
    type Kind = "low" | "up" | "cap" | "top";
    const groups = new Map<string, { kind: Kind; items: Item[] }>();
    const add = (key: string, kind: Kind, it: Item) => { let g = groups.get(key); if (!g) { g = { kind, items: [] }; groups.set(key, g); } g.items.push(it); };
    const INNER = [4, 3, 2, 1]; // −Z, +Z, −X, +X: la cara que mira a la ciudad en cada lado (+Z, −Z, +X, −X)
    const SG = [1, -1, 1, -1];  // signo del lado (+Z, −Z, +X, −X)
    const clip = (a: number, b: number, lo: number, hi: number): [number, number] | null => { const x = Math.max(a, lo), y = Math.min(b, hi); return y - x > 1e-6 ? [x, y] : null; };
    for (const { side, k, o } of this.wallSegs) {
      const gk = Math.floor(k / GROUP), zWall = side < 2, sg = SG[side];
      const lo = zWall ? o.x - o.sx / 2 : o.z - o.sz / 2, hi = zWall ? o.x + o.sx / 2 : o.z + o.sz / 2; // tramo a lo largo del muro
      // cara interior (u,w): lados ±Z → (x, y); lados ±X → (y, z). Se recorta a [−E, E]: la parte tras la esquina no existe.
      // Tres losas de WALL_H apiladas con las MISMAS dimensiones (mismo hormigón/tinte); la última se corta en WALL_BODY. Solo la baja proyecta sombra.
      const ci = clip(lo, hi, -E, E);
      if (ci) for (let t = 0; t * WALL_H < WALL_BODY; t++) {
        const ot: Inst = t === 0 ? o : { ...o, y: o.y + t * WALL_H };
        const y0 = t * WALL_H, y1 = Math.min(WALL_BODY, y0 + WALL_H);
        add(`${t === 0 ? "l" : "u"}${side}_${gk}`, t === 0 ? "low" : "up", zWall ? { o: ot, f: INNER[side], u0: ci[0], u1: ci[1], w0: y0, w1: y1 } : { o: ot, f: INNER[side], u0: y0, u1: y1, w0: ci[0], w1: ci[1] });
      }
      // remate: caja [E−OVERHANG, E+T] × [WALL_BODY, WALL_TOP]. Lados ±X solo en |z| ≤ E−OVERHANG (las esquinas las cubren los lados ±Z: sin solapes coplanares).
      const cl = zWall ? [lo, hi] : clip(lo, hi, -O, O);
      if (!cl) continue;
      const nLo = sg > 0 ? O : -(E + WALL_T), nHi = sg > 0 ? E + WALL_T : -O; // extensión del remate en la normal del lado
      const cx = zWall ? (cl[0] + cl[1]) / 2 : (nLo + nHi) / 2, cz = zWall ? (nLo + nHi) / 2 : (cl[0] + cl[1]) / 2;
      const cap: Inst = { x: cx, y: WALL_BODY + WALL_CAP / 2, z: cz, sx: zWall ? cl[1] - cl[0] : nHi - nLo, sy: WALL_CAP, sz: zWall ? nHi - nLo : cl[1] - cl[0], r: 0.5, g: 0.5, b: 0.52, st: 0 };
      const fy0 = WALL_BODY, fy1 = WALL_TOP;
      // canto frontal (mira a la ciudad), en el plano ±O; en los lados ±Z solo entre las esquinas del hueco
      const fl = zWall ? clip(cl[0], cl[1], -O, O) : cl;
      if (fl) {
        if (zWall) add(`c${side}_${gk}`, "cap", { o: cap, f: INNER[side], u0: fl[0], u1: fl[1], w0: fy0, w1: fy1 });
        else add(`c${side}_${gk}`, "cap", { o: cap, f: INNER[side], u0: fy0, u1: fy1, w0: fl[0], w1: fl[1] });
      }
      // cara inferior (−Y, (u,w) = (z,x)): la franja visible entre el canto y el plano del muro
      const nA = sg > 0 ? O : -E, nB = sg > 0 ? E : -O;
      const ul = zWall ? clip(lo, hi, -E, E) : cl;
      if (ul) add(`c${side}_${gk}`, "cap", zWall ? { o: cap, f: 5, u0: nA, u1: nB, w0: ul[0], w1: ul[1] } : { o: cap, f: 5, u0: ul[0], u1: ul[1], w0: nA, w1: nB });
      // cara superior (+Y): solo con la cámara por encima de WALL_TOP
      add(`t${side}_${gk}`, "top", zWall ? { o: cap, f: 0, u0: nLo, u1: nHi, w0: cl[0], w1: cl[1] } : { o: cap, f: 0, u0: cl[0], u1: cl[1], w0: nLo, w1: nHi });
    }
    groups.forEach((g) => {
      const buf = new FaceBuf(g.items.length);
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const it of g.items) {
        buf.emit(it.o, it.f, it.u0, it.u1, it.w0, it.w1);
        const a = FA[it.f], u = (a + 1) % 3, w = (a + 2) % 3;
        const c = [it.o.x, it.o.y, it.o.z], z = [it.o.sx, it.o.sy, it.o.sz];
        const pa = FS[it.f] > 0 ? c[a] + z[a] / 2 : c[a] - z[a] / 2;
        const rng: number[][] = [[0, 0], [0, 0], [0, 0]];
        rng[a] = [pa, pa]; rng[u] = [it.u0, it.u1]; rng[w] = [it.w0, it.w1];
        x0 = Math.min(x0, rng[0][0]); x1 = Math.max(x1, rng[0][1]); z0 = Math.min(z0, rng[2][0]); z1 = Math.max(z1, rng[2][1]);
      }
      const m = new THREE.Mesh(buf.geometry(), this.matS0);
      m.matrixAutoUpdate = false;
      m.castShadow = g.kind === "low" && this.shadows; // solo la parte baja proyecta sombra (sol por detrás del muro); lo demás no añade ni quita ninguna sombra
      m.receiveShadow = true;
      m.visible = g.kind !== "top";
      m.frustumCulled = true;
      this.group.add(m);
      this.wallParts.push({ mesh: m, top: g.kind === "top", x0, x1, z0, z1, lod: 0 });
    });
    this.wallVis = new Uint8Array(this.wallParts.length);
  }
  private createSignShadow() {
    if (!this.holes.size) return;
    const list: Inst[] = [], mask: number[] = [];
    this.holes.forEach((hs, o) => {
      let m = 0x3f;
      for (const h of hs) if (h.cells.length) m &= ~(1 << h.f);
      if (m !== 0x3f) { list.push(o); mask.push(m); }
    });
    if (!list.length) return;
    const { geo } = this.solidGeometry(list, Uint8Array.from(mask), false);
    const mat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
    const m = new THREE.Mesh(geo, mat);
    m.matrixAutoUpdate = false; m.castShadow = this.shadows; m.receiveShadow = false; m.visible = false; // solo existe durante el pase de sombras
    this.group.add(m);
    this.signShadow = m;
  }
  /** Tras compilar los shaders, las mallas de calentamiento dejan de dibujarse. */
  finishWarm() { for (const w of this.warm) w.visible = false; }

  // ----------------------------------------------------------------- colisión
  /** Hash espacial en formato CSR (dos Int32Array: sin arrays por celda, sin GC y con acceso contiguo). */
  private buildCollision(cb: number[]) {
    this.nBoxes = cb.length / 6;
    const bx = this.bx = new Float32Array(cb);
    this.stamp = new Int32Array(this.nBoxes);
    const range = (id: number) => {
      const o = id * 6;
      return [clamp(Math.floor((bx[o] - C_ORG) / CS), 0, C_N - 1), clamp(Math.floor((bx[o + 3] - C_ORG) / CS), 0, C_N - 1),
        clamp(Math.floor((bx[o + 2] - C_ORG) / CS), 0, C_N - 1), clamp(Math.floor((bx[o + 5] - C_ORG) / CS), 0, C_N - 1)];
    };
    const start = new Int32Array(C_N * C_N + 1);
    for (let id = 0; id < this.nBoxes; id++) {
      const [x0, x1, z0, z1] = range(id);
      for (let cz = z0; cz <= z1; cz++) for (let cx = x0; cx <= x1; cx++) start[cz * C_N + cx + 1]++;
    }
    for (let i = 0; i < C_N * C_N; i++) start[i + 1] += start[i];
    const ids = new Int32Array(start[C_N * C_N]), fill = start.slice(0, C_N * C_N);
    for (let id = 0; id < this.nBoxes; id++) {
      const [x0, x1, z0, z1] = range(id);
      for (let cz = z0; cz <= z1; cz++) for (let cx = x0; cx <= x1; cx++) ids[fill[cz * C_N + cx]++] = id;
    }
    this.cellStart = start; this.cellIds = ids;
  }

  /** Devuelve ids de cajas que se solapan (estrictamente) con el AABB. */
  query(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number, out: number[]): number {
    out.length = 0;
    this.stampId++;
    const cx0 = clamp(Math.floor((minX - C_ORG) / CS), 0, C_N - 1);
    const cx1 = clamp(Math.floor((maxX - C_ORG) / CS), 0, C_N - 1);
    const cz0 = clamp(Math.floor((minZ - C_ORG) / CS), 0, C_N - 1);
    const cz1 = clamp(Math.floor((maxZ - C_ORG) / CS), 0, C_N - 1);
    const bx = this.bx, start = this.cellStart, ids = this.cellIds, stamp = this.stamp, sid = this.stampId;
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const c = cz * C_N + cx;
        for (let k = start[c], e = start[c + 1]; k < e; k++) {
          const id = ids[k];
          if (stamp[id] === sid) continue;
          stamp[id] = sid;
          const o = id * 6;
          if (bx[o] < maxX && bx[o + 3] > minX && bx[o + 1] < maxY && bx[o + 4] > minY && bx[o + 2] < maxZ && bx[o + 5] > minZ) out.push(id);
        }
      }
    }
    return out.length;
  }
  private tmp: number[] = [];
  overlaps(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): boolean {
    return this.query(minX, minY, minZ, maxX, maxY, maxZ, this.tmp) > 0;
  }

  // ----------------------------------------------------------------- balizas y utilería lejana
  private makeBeaconMeshes() {
    const geo = new THREE.CylinderGeometry(1.4, 2.2, 700, 24, 1, true);
    for (const bc of this.beacons) {
      bc.mat = makeBeamMaterial(new THREE.Color(1.0, 0.55, 0.15));
      bc.beam = new THREE.Mesh(geo, bc.mat);
      bc.beam.position.set(bc.pos.x, bc.pos.y + 350, bc.pos.z);
      bc.beam.renderOrder = 5;
      this.group.add(bc.beam);
    }
  }

  // ----------------------------------------------------------------- por frame
  private lastCam = new THREE.Vector3(1e9, 0, 0);
  private lastCfg = { view: -1, mid: -1, detail: -1, cables: false, night: false, den: -1, above: false };
  /**
   * Visibilidad por chunk, SIN oclusión: un chunk se dibuja si alguna parte suya puede ser visible (rango de niebla + frustum de three
   * sobre la esfera real de su malla). Los chunks se ordenan por ANILLOS de distancia (renderOrder cerca→lejos) para que el early-Z
   * de la GPU descarte el relleno de lo tapado. Cero asignaciones; si la cámara apenas se movió (< 0,5 m) y nada cambió, no se recalcula.
   */
  setHideFx(v: boolean) { if (this.hideFx === v) return; this.hideFx = v; this.lastCfg.view = -1; if (this.fx) this.fx.traffic.visible = !v; }
  update(cam: THREE.Vector3, cfg: { view: number; mid: number; detail: number; cables: boolean; night: number; fogDen: number }) {
    const night = cfg.night > 0.04, above = cam.y > WALL_TOP, den = Math.round(cfg.fogDen * 1e6);
    const k = this.lastCfg;
    if (k.view === cfg.view && k.mid === cfg.mid && k.detail === cfg.detail && k.cables === cfg.cables && k.night === night && k.den === den && k.above === above && cam.distanceToSquared(this.lastCam) < 0.25) return;
    k.view = cfg.view; k.mid = cfg.mid; k.detail = cfg.detail; k.cables = cfg.cables; k.night = night; k.den = den; k.above = above; this.lastCam.copy(cam);
    // Distancia a la que la niebla FogExp2 deja < 0.1 % de transmitancia: T(d) = exp(-(ρ·d)²) ⇒ d = 2.63/ρ (la niebla de altura solo añade opacidad)
    const cull = Math.min(cfg.view * 1.55 + 130, cfg.fogDen > 0 ? FOG_CUT_K / cfg.fogDen : Infinity);
    const chs = this.chunks, n = chs.length;
    let vis = 0;
    for (let i = 0; i < n; i++) {
      const ch = chs[i];
      const dx = ch.cx - cam.x, dz = ch.cz - cam.z;
      const dc = Math.sqrt(dx * dx + dz * dz);
      const nd = Math.max(0, dc - 85);          // distancia mínima al cuadrado del chunk (LOD / detalle)
      const ndCull = Math.max(0, dc - 140);     // + holgura de cajas que sobresalen del chunk (losas, viaductos)
      const show = ndCull < cull;
      if (show) vis++;
      if (ch.lod === 0 && nd > cfg.mid + 15) { ch.lod = 1; if (ch.solid) ch.solid.material = this.matS1; if (ch.det) ch.det.material = this.matC1; }
      else if (ch.lod === 1 && nd < cfg.mid - 15) { ch.lod = 0; if (ch.solid) ch.solid.material = this.matS0; if (ch.det) ch.det.material = this.matC0; }
      const ro = nd < 60 ? 0 : nd < 130 ? 1 : nd < 220 ? 2 : nd < 350 ? 3 : nd < 550 ? 4 : nd < 850 ? 5 : 6;
      if (ch.solid) { ch.solid.visible = show; ch.solid.renderOrder = ro; }
      if (ch.foli) { ch.foli.visible = show && nd < cfg.view * 1.1; ch.foli.renderOrder = ro; }
      if (ch.det) { ch.det.visible = show && nd < cfg.detail; ch.det.renderOrder = ro; }
      if (ch.lines) ch.lines.visible = show && cfg.cables && nd < 420;
    }
    // emisivos agrupados: visibles si algún chunk de su grupo lo es (margen = radio del grupo)
    for (const g of this.emisGroups) {
      const dx = g.cx - cam.x, dz = g.cz - cam.z, nd = Math.max(0, Math.sqrt(dx * dx + dz * dz) - 85 * (EG - 1) - 85);
      g.mesh.visible = Math.max(0, nd - 55) < cull;
      g.mesh.renderOrder = nd < 60 ? 0 : nd < 130 ? 1 : nd < 220 ? 2 : nd < 350 ? 3 : nd < 550 ? 4 : nd < 850 ? 5 : 6;
    }
    // muro: cara interior, remate y parte alta (siempre que estén en rango de niebla) y cara superior (SOLO con la cámara por encima del remate:
    // desde abajo sería una cara trasera descartada por el rasterizador, así que apagarla no cambia ningún píxel).
    for (const wp of this.wallParts) {
      const dx = Math.max(wp.x0 - cam.x, 0, cam.x - wp.x1), dz = Math.max(wp.z0 - cam.z, 0, cam.z - wp.z1);
      const d = Math.sqrt(dx * dx + dz * dz);
      const show = d < cull && (!wp.top || above);
      const m = wp.mesh;
      m.visible = show;
      if (!show) continue;
      if (wp.lod === 0 && d > cfg.mid + 15) { wp.lod = 1; m.material = this.matS1; }
      else if (wp.lod === 1 && d < cfg.mid - 15) { wp.lod = 0; m.material = this.matS0; }
      m.renderOrder = d < 60 ? 0 : d < 130 ? 1 : d < 220 ? 2 : d < 350 ? 3 : d < 550 ? 4 : d < 850 ? 5 : 6;
    }
    this.stats.visible = vis;
    const sp = this.signPos, sr = cfg.view * 1.5;
    for (let i = 0; i < this.signs.length; i++) this.signs[i].visible = Math.hypot(sp[i * 3] - cam.x, sp[i * 3 + 2] - cam.z) < sr;
    // los haces de los miradores (cilindros de 700 m) solo se dibujan dentro del rango de niebla
    for (const bc of this.beacons) bc.beam.visible = !this.hideFx && Math.hypot(bc.pos.x - cam.x, bc.pos.z - cam.z) < cull + 60;
    if (this.fx && this.fx.glow) this.fx.glow.visible = night && !this.hideFx;
  }

  // ----------------------------------------------------------------- pase de sombras
  private svis = new Uint8Array(0);
  /**
   * El pase de sombras NO depende de lo que ve la cámara: cualquier chunk con geometría que proyecte sombra (torres a >1 km con el sol
   * bajo, edificios tras la cámara o ya fuera de la niebla) debe dibujarse en el shadow map. Se activan todos los emisores y three
   * descarta con el frustum de la LUZ lo que no cae en su ventana. Tras el pase se restauran los flags de la cámara.
   */
  beginShadowPass() {
    const chs = this.chunks;
    if (this.svis.length < chs.length * 2) this.svis = new Uint8Array(chs.length * 2);
    for (let i = 0; i < chs.length; i++) {
      const ch = chs[i];
      this.svis[i * 2] = ch.solid?.visible ? 1 : 0; this.svis[i * 2 + 1] = ch.foli?.visible ? 1 : 0;
      if (ch.solid) ch.solid.visible = true;
      if (ch.foli) ch.foli.visible = true;
    }
    // la parte baja del muro proyecta sombra con su cara interior (sol al otro lado); las torres con cartel proyectan con la cara COMPLETA
    for (let i = 0; i < this.wallParts.length; i++) { const wp = this.wallParts[i]; this.wallVis[i] = wp.mesh.visible ? 1 : 0; if (wp.mesh.castShadow) wp.mesh.visible = true; }
    if (this.signShadow) this.signShadow.visible = true;
  }
  endShadowPass() {
    const chs = this.chunks;
    for (let i = 0; i < chs.length; i++) {
      const ch = chs[i];
      if (ch.solid) ch.solid.visible = this.svis[i * 2] === 1;
      if (ch.foli) ch.foli.visible = this.svis[i * 2 + 1] === 1;
    }
    for (let i = 0; i < this.wallParts.length; i++) this.wallParts[i].mesh.visible = this.wallVis[i] === 1;
    if (this.signShadow) this.signShadow.visible = false;
  }

  /**
   * Red de seguridad contra el «tunneling» a la altura del muro: el cuerpo y el remate ya bloquean con su colisión real; esto solo recoloca
   * al punto (radio r) si algún paso numérico lo dejara dentro. Solo actúa por debajo de WALL_TOP (donde existe geometría): por encima
   * del remate no hay nada, y nada pisable llega tan alto. Devuelve true si tuvo que mover algo.
   */
  contain(p: THREE.Vector3, v: THREE.Vector3 | null, r: number): boolean {
    if (p.y > WALL_TOP) return false;
    const L = WALL_IN - r - 0.001;
    let hit = false;
    if (p.x > L) { p.x = L; if (v && v.x > 0) v.x = 0; hit = true; } else if (p.x < -L) { p.x = -L; if (v && v.x < 0) v.x = 0; hit = true; }
    if (p.z > L) { p.z = L; if (v && v.z > 0) v.z = 0; hit = true; } else if (p.z < -L) { p.z = -L; if (v && v.z < 0) v.z = 0; hit = true; }
    return hit;
  }

  /**
   * Punto de pie libre más cercano a `p` (anillos crecientes alrededor): sobre el suelo o la azotea más alta que haya justo debajo
   * (nunca sobre postes ni piezas finas) y con la cápsula del jugador libre de sólidos. Se usa al apagar el vuelo de pruebas.
   */
  safeSpot(p: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    const R = 0.4, E = WALL_IN - 2, q = this.tmp, bx = this.bx;
    const surface = (x: number, z: number, yMax: number) => {
      let top = 0;
      const n = this.query(x - R, -1, z - R, x + R, yMax, z + R, q);
      for (let k = 0; k < n; k++) {
        const o = q[k] * 6;
        if (bx[o + 3] - bx[o] >= 1 && bx[o + 5] - bx[o + 2] >= 1 && bx[o + 4] <= yMax && bx[o + 4] > top) top = bx[o + 4];
      }
      return top;
    };
    for (let r = 0; r <= 90; r += 1.5) {
      const n = r === 0 ? 1 : Math.max(8, Math.ceil((Math.PI * 2 * r) / 1.5));
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2, x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r;
        if (Math.abs(x) > E || Math.abs(z) > E) continue;
        const y = surface(x, z, Math.max(0.5, p.y + 0.6));
        if (!this.overlaps(x - R, y + 0.05, z - R, x + R, y + 1.85, z + R)) return out.set(x, y + 0.02, z);
      }
    }
    return out.copy(this.spawn);
  }

  /** ¿Fuera del recinto del muro? (no debería ocurrir: solo se usa como último recurso para devolver al jugador a un punto seguro). */
  outside(p: THREE.Vector3): boolean { return Math.abs(p.x) > WALL_IN || Math.abs(p.z) > WALL_IN; }

  /**
   * Aparta la cámara de cualquier sólido: el near plane (0.15 m) con FOV/aspecto altos recorta una esfera de ~0.3-0.45 m alrededor del ojo;
   * si toca un muro se vería el interior hueco (caras traseras descartadas) y el vacío bajo el edificio. Empuja por el eje de menor penetración.
   */
  clearCamera(p: THREE.Vector3, r: number) {
    const q = this.tmp;
    for (let it = 0; it < 6; it++) {
      if (this.query(p.x - r, p.y - r, p.z - r, p.x + r, p.y + r, p.z + r, q) === 0) return;
      const bx = this.bx;
      let bestD = Infinity, ax = -1, sg = 0;
      for (let k = 0; k < q.length; k++) {
        const o = q[k] * 6;
        const cand: [number, number, number][] = [
          [bx[o + 3] - (p.x - r), 0, 1], [(p.x + r) - bx[o], 0, -1],
          [bx[o + 4] - (p.y - r), 1, 1], [(p.y + r) - bx[o + 1], 1, -1],
          [bx[o + 5] - (p.z - r), 2, 1], [(p.z + r) - bx[o + 2], 2, -1],
        ];
        for (const [d, a, s] of cand) if (d < bestD) { bestD = d; ax = a; sg = s; }
      }
      if (ax < 0) return;
      if (ax === 0) p.x += sg * bestD; else if (ax === 1) p.y += sg * bestD; else p.z += sg * bestD;
    }
  }
}
