import * as THREE from "three";
import { PITCH, BLOCKS } from "./materials";
import { withAtmos } from "./atmosphere";
import { mulberry32 } from "./rng";

/**
 * La historia: un ciudadano que nunca ha salido de la ciudad (salir cuesta demasiado: el gobierno los divide en clases) sufre un accidente y queda en coma.
 * Todo se cuenta con letreros cortos. Los 12 faros guardan un recuerdo cada uno; el último, el faro del recuerdo, deshace la ciudad.
 */
export interface SignDef { h: string; t: string[] }

/** Letreros de inicio (cerca del punto de despertar). */
export const SIGNS_START: SignDef[] = [
  { h: "SECTOR CERO", t: ["CENTRO DE LA CIUDAD", "TODO PARTE DE AQUÍ"] },
  { h: "AVISO Nº 4471", t: ["ACCIDENTE EN ESTA CALLE", "UN HERIDO · SIN CONOCIMIENTO"] },
  { h: "TU CIUDAD", t: ["NADIE SALE", "NADIE ENTRA"] },
  { h: "12 FAROS", t: ["SUBE A CADA UNO", "Y RECUERDA"] },
];
/** Junto a cada faro: pistas sueltas. */
export const SIGNS_BEACON: SignDef[] = [
  { h: "NO TE DETENGAS", t: ["TODAVÍA HAY LUZ"] },
  { h: "¿LO OYES?", t: ["ALGO SUENA", "MUY LEJOS DE AQUÍ"] },
  { h: "NUNCA SALISTE", t: ["Y AUN ASÍ", "ESTÁS LEJOS"] },
  { h: "VISITAS", t: ["PERMITIDAS", "SIN HORARIO"] },
  { h: "ESTA CIUDAD", t: ["NO ES PARA SIEMPRE"] },
  { h: "ALGUIEN", t: ["TE ESPERA"] },
  { h: "RECUERDA", t: ["AUNQUE DUELA"] },
  { h: "SIGUE LA LUZ", t: ["ELLA SABE", "EL CAMINO"] },
  { h: "NO ESTÁS SOLO", t: ["AUNQUE LO PAREZCA"] },
  { h: "AVISO Nº 4473", t: ["EL CIUDADANO SIGUE AQUÍ", "SE AGRADECE PACIENCIA"] },
  { h: "AÚN HAY TIEMPO", t: ["PERO NO MUCHO"] },
  { h: "LO QUE RECUERDAS", t: ["ES LO QUE QUEDA"] },
];
/** La ciudad y sus clases: repartidos por las calles. */
export const SIGNS_CITY: SignDef[] = [
  { h: "CLASE A", t: ["SALIDA LIBRE"] },
  { h: "CLASE B", t: ["SALIDA CON PERMISO"] },
  { h: "CLASE C", t: ["SALIDA CERRADA"] },
  { h: "SALIR CUESTA", t: ["40 AÑOS DE SUELDO"] },
  { h: "CADA CLASE", t: ["EN SU SECTOR"] },
  { h: "EL MURO", t: ["TE CUIDA"] },
  { h: "SALIDAS ESTE AÑO", t: ["3"] },
  { h: "NADIE PREGUNTA", t: ["QUÉ HAY AFUERA"] },
  { h: "TU LUGAR", t: ["YA ESTÁ ASIGNADO"] },
  { h: "AHORRA PARA SALIR", t: ["AHORRA PARA SIEMPRE"] },
  { h: "SECTOR 07 · CLASE C", t: ["PASO RESTRINGIDO"] },
  { h: "PRECIO DE SALIDA", t: ["SUBE CADA AÑO"] },
  { h: "LA CIUDAD ES TODO", t: ["LO DE AFUERA", "NO IMPORTA"] },
  { h: "CLASE C", t: ["LA ESPERA", "ES TRABAJO"] },
  { h: "1 DE CADA 900", t: ["HA CRUZADO EL MURO"] },
  { h: "TRABAJA · AHORRA", t: ["ESPERA"] },
];

/** Un recuerdo por faro, en el orden en que se descubren. El último (12) es el del accidente. */
export const MEMORIES: string[] = [
  "Mamá me sube a hombros para ver el muro de cerca.",
  "Cuento ventanas con mi hermana hasta que se enciende la luz.",
  "Papá vuelve del turno. Huele a polvo y a metal.",
  "Primer día de escuela. Todos con el mismo uniforme.",
  "En un papel dice mi clase. Nadie explica qué significa.",
  "Mi hermana dice que algún día saldremos. Nos reímos.",
  "Corro por las azoteas. Arriba nadie me pide papeles.",
  "Mamá cuenta monedas sobre la mesa. Siempre falta una.",
  "El vecino juntó lo suficiente y se fue. Nadie habló más de él.",
  "Mi hermana me regala un reloj roto. «Para cuando salgamos».",
  "Subo al faro más alto. Quiero ver dónde acaba el muro.",
  "Un cruce. Unos faros. Alguien gritó mi nombre.",
];

// ------------------------------------------------------------------ letreros en la ciudad
const SW = 4, ST = 0.5, SH = 2.4, SKIRT = 0.4; // ancho, grosor y alto del monolito; zócalo sin texto
export interface Placed { x: number; z: number; axisZ: boolean; def: SignDef }

/** Caja de colisión (y de reserva) de un monolito. */
export function signBox(p: Placed): [number, number, number, number, number, number] {
  const hx = p.axisZ ? SW / 2 : ST / 2, hz = p.axisZ ? ST / 2 : SW / 2;
  return [p.x - hx, 0, p.z - hz, p.x + hx, SH, p.z + hz];
}

const hwOf = (i: number) => (i % 4 === 0 ? 17 : 9);
const lineC = (i: number) => (i - BLOCKS / 2) * PITCH;
/** Centro de la banqueta (la calzada acaba en hw, la banqueta mide 3 m) y margen hasta el paso de cebra del cruce más cercano. */
const WALK_MID = 1.5, CROSS_CLEAR = 10;

/**
 * Coloca los monolitos con letrero SOBRE LA BANQUETA, paralelos a la calzada y de cara a ella (se leen corriendo por la calle y por la acera),
 * nunca sobre el asfalto, ni en un cruce, ni sobre el paso de cebra. Siempre en un hueco libre. Determinista.
 * `free` es la comprobación de volumen libre del generador de la ciudad.
 */
export function layoutSigns(beacons: { x: number; z: number }[], free: (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => boolean): Placed[] {
  const cands: { x: number; z: number; axisZ: boolean }[] = [];
  for (const alongX of [false, true]) { // calle que corre a lo largo de x (z = const) o de z (x = const)
    for (let li = 1; li < BLOCKS; li++) {
      const hw = hwOf(li);
      for (let k = 0; k < BLOCKS; k++) {
        const t0 = lineC(k) + hwOf(k) + CROSS_CLEAR, t1 = lineC(k + 1) - hwOf(k + 1) - CROSS_CLEAR;
        for (const f of [0.12, 0.3, 0.5, 0.7, 0.88]) {
          const t = t0 + (t1 - t0) * f;
          for (const side of [-1, 1]) {
            const lat = lineC(li) + side * (hw + WALK_MID);
            cands.push(alongX ? { x: t, z: lat, axisZ: true } : { x: lat, z: t, axisZ: false });
          }
        }
      }
    }
  }
  const placed: Placed[] = [];
  const put = (def: SignDef, tx: number, tz: number, minGap: number) => {
    const sorted = cands.map((c) => ({ c, d: Math.hypot(c.x - tx, c.z - tz) })).sort((a, b) => a.d - b.d);
    for (const { c } of sorted) {
      if (placed.some((q) => Math.hypot(q.x - c.x, q.z - c.z) < minGap)) continue;
      const p: Placed = { x: c.x, z: c.z, axisZ: c.axisZ, def };
      const b = signBox(p);
      if (!free(b[0] - 0.6, 0, b[2] - 0.6, b[3] + 0.6, SH + 0.6, b[5] + 0.6)) continue;
      placed.push(p);
      return;
    }
  };
  SIGNS_START.forEach((d, i) => { const a = [[52, 0], [0, 52], [-52, 0], [0, -52]][i]; put(d, a[0], a[1], 20); });
  beacons.forEach((b, i) => put(SIGNS_BEACON[i % SIGNS_BEACON.length], b.x, b.z, 40));
  const rng = mulberry32(5150);
  let n = 0;
  for (let gx = 0; gx < 4; gx++) for (let gz = 0; gz < 4; gz++) {
    const tx = -750 + gx * 500 + (rng() - 0.5) * 260, tz = -750 + gz * 500 + (rng() - 0.5) * 260;
    put(SIGNS_CITY[n++ % SIGNS_CITY.length], tx, tz, 60);
  }
  return placed;
}

const CW = 384, CHH = 192, COLS = 5; // celda del atlas (2:1)

/** Un solo atlas y UNA sola malla para todos los letreros (1 llamada de dibujo, ~15 triángulos por monolito). */
export function buildSignMesh(placed: Placed[]): THREE.Mesh {
  const cells = placed.length + 1; // la última celda es hormigón liso
  const rows = Math.ceil(cells / COLS);
  const cv = document.createElement("canvas");
  cv.width = COLS * CW; cv.height = rows * CHH;
  const g = cv.getContext("2d")!;
  const FONT = "Impact, 'Arial Narrow', 'Arial Black', sans-serif";
  const origin = (i: number): [number, number] => [(i % COLS) * CW, Math.floor(i / COLS) * CHH];
  placed.forEach((p, i) => {
    const [ox, oy] = origin(i);
    g.fillStyle = "#101214"; g.fillRect(ox, oy, CW, CHH);
    g.strokeStyle = "#b9b4a6"; g.lineWidth = 4; g.strokeRect(ox + 8, oy + 8, CW - 16, CHH - 16);
    g.fillStyle = "#ff6a2b"; g.fillRect(ox + 8, oy + 8, CW - 16, 36);
    g.textAlign = "center"; g.textBaseline = "middle";
    g.fillStyle = "#101214";
    let fs = 26; g.font = `${fs}px ${FONT}`;
    while (g.measureText(p.def.h).width > CW - 50 && fs > 12) { fs -= 1; g.font = `${fs}px ${FONT}`; }
    g.fillText(p.def.h, ox + CW / 2, oy + 27);
    const n = p.def.t.length, avail = CHH - 52 - 16, lineH = Math.min(58, avail / n);
    g.fillStyle = "#ece6d6";
    p.def.t.forEach((line, k) => {
      let f = Math.floor(lineH * 0.82); g.font = `${f}px ${FONT}`;
      while (g.measureText(line).width > CW - 46 && f > 12) { f -= 1; g.font = `${f}px ${FONT}`; }
      g.fillText(line, ox + CW / 2, oy + 52 + 8 + lineH * (k + 0.5));
    });
  });
  { const [ox, oy] = origin(placed.length); g.fillStyle = "#7b7973"; g.fillRect(ox, oy, CW, CHH); }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4; tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter;
  const W = cv.width, H = cv.height;

  const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[], n: number[], u0: number, v0: number, u1: number, v1: number) => {
    const o = pos.length / 3;
    pos.push(...a, ...b, ...c, ...d);
    for (let i = 0; i < 4; i++) nor.push(...n);
    uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
    idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  };
  const flat = (() => { const [ox, oy] = origin(placed.length); const u = (ox + CW / 2) / W, v = 1 - (oy + CHH / 2) / H, e = 0.002; return [u - e, v - e, u + e, v + e] as const; })();
  placed.forEach((p, i) => {
    const n: [number, number, number] = p.axisZ ? [0, 0, 1] : [1, 0, 0];
    const r: [number, number, number] = p.axisZ ? [1, 0, 0] : [0, 0, -1];
    const hw = SW / 2, ht = ST / 2;
    const P = (s: number, t: number, y: number) => [p.x + r[0] * s + n[0] * t, y, p.z + r[2] * s + n[2] * t];
    const [ox, oy] = origin(i);
    const tu0 = (ox + 1.5) / W, tu1 = (ox + CW - 1.5) / W, tv1 = 1 - (oy + 1.5) / H, tv0 = 1 - (oy + CHH - 1.5) / H;
    // caras frontal y trasera (mismo texto en las dos: se lee desde ambos sentidos de la calle)
    quad(P(-hw, ht, SKIRT), P(hw, ht, SKIRT), P(hw, ht, SH), P(-hw, ht, SH), n, tu0, tv0, tu1, tv1);
    quad(P(hw, -ht, SKIRT), P(-hw, -ht, SKIRT), P(-hw, -ht, SH), P(hw, -ht, SH), [-n[0], 0, -n[2]], tu0, tv0, tu1, tv1);
    // zócalo, laterales y tapa: hormigón liso
    quad(P(-hw, ht, 0), P(hw, ht, 0), P(hw, ht, SKIRT), P(-hw, ht, SKIRT), n, ...flat);
    quad(P(hw, -ht, 0), P(-hw, -ht, 0), P(-hw, -ht, SKIRT), P(hw, -ht, SKIRT), [-n[0], 0, -n[2]], ...flat);
    quad(P(hw, ht, 0), P(hw, -ht, 0), P(hw, -ht, SH), P(hw, ht, SH), r, ...flat);
    quad(P(-hw, -ht, 0), P(-hw, ht, 0), P(-hw, ht, SH), P(-hw, -ht, SH), [-r[0], 0, -r[2]], ...flat);
    quad(P(-hw, ht, SH), P(hw, ht, SH), P(hw, -ht, SH), P(-hw, -ht, SH), [0, 1, 0], ...flat);
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  const mat = withAtmos(new THREE.MeshStandardMaterial({ map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.2, roughness: 0.9, metalness: 0 }));
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = true; m.receiveShadow = true; m.matrixAutoUpdate = false;
  return m;
}

// ------------------------------------------------------------------ escenas de los recuerdos (lienzo 2D, se dibuja una vez al aparecer)
export const MEM_W = 640, MEM_H = 360;
type G = CanvasRenderingContext2D;
const grad = (g: G, y0: number, y1: number, c0: string, c1: string) => { const q = g.createLinearGradient(0, y0, 0, y1); q.addColorStop(0, c0); q.addColorStop(1, c1); g.fillStyle = q; g.fillRect(0, 0, MEM_W, MEM_H); };
const skyline = (g: G, base: number, seed: number, col: string, hMin: number, hMax: number) => {
  const r = mulberry32(seed); g.fillStyle = col;
  for (let x = -10; x < MEM_W; ) { const w = 22 + r() * 40, h = hMin + r() * (hMax - hMin); g.fillRect(x, base - h, w, h + 400); x += w + r() * 4; }
};
const person = (g: G, x: number, y: number, h: number, col: string) => {
  g.fillStyle = col;
  g.beginPath(); g.arc(x, y - h * 0.9, h * 0.085, 0, 7); g.fill();
  g.beginPath(); g.moveTo(x - h * 0.13, y - h * 0.8); g.lineTo(x + h * 0.13, y - h * 0.8); g.lineTo(x + h * 0.16, y - h * 0.34); g.lineTo(x - h * 0.16, y - h * 0.34); g.closePath(); g.fill();
  g.fillRect(x - h * 0.12, y - h * 0.36, h * 0.09, h * 0.36); g.fillRect(x + h * 0.03, y - h * 0.36, h * 0.09, h * 0.36);
};
const windows = (g: G, x0: number, y0: number, cols: number, rows: number, w: number, h: number, gap: number, lit: number, seed: number) => {
  const r = mulberry32(seed);
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) { g.fillStyle = r() < lit ? "#ffd48a" : "#2a1d17"; g.fillRect(x0 + i * (w + gap), y0 + j * (h + gap), w, h); }
};
const SCENES: ((g: G) => void)[] = [
  (g) => { grad(g, 0, 300, "#f2b27a", "#8e5a45"); g.fillStyle = "#4a3a34"; g.fillRect(360, 0, 280, 360); for (let y = 20; y < 360; y += 30) { g.fillStyle = "#3a2d29"; g.fillRect(360, y, 280, 2); }
    person(g, 210, 340, 250, "#1d1512"); person(g, 210, 142, 90, "#1d1512"); },
  (g) => { grad(g, 0, 360, "#2b2a3c", "#5a3b36"); windows(g, 70, 30, 9, 6, 42, 38, 14, 0.18, 7); person(g, 270, 360, 130, "#0f0b0a"); person(g, 340, 360, 105, "#0f0b0a"); },
  (g) => { grad(g, 0, 360, "#3a2a22", "#6b4630"); g.fillStyle = "#ffcf86"; g.fillRect(240, 40, 170, 320); person(g, 325, 360, 300, "#140d0a"); g.fillStyle = "#140d0a"; g.fillRect(350, 250, 30, 24); person(g, 150, 360, 110, "#140d0a"); },
  (g) => { grad(g, 0, 360, "#bdb09a", "#6b6457"); g.fillStyle = "#4b463e"; g.fillRect(0, 40, 640, 120); for (let i = 0; i < 12; i++) person(g, 60 + i * 48, 330 - (i % 2) * 10, 120, "#2a2622"); },
  (g) => { grad(g, 0, 360, "#4a3a30", "#2a201b"); g.save(); g.translate(320, 170); g.rotate(-0.05); g.fillStyle = "#e8dfc8"; g.fillRect(-150, -120, 300, 240); g.fillStyle = "#2b2420"; g.font = "bold 190px Impact, 'Arial Black', sans-serif"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText("C", 0, 6); g.restore(); g.fillStyle = "#1a120e"; g.beginPath(); g.ellipse(470, 330, 120, 50, 0.3, 0, 7); g.fill(); },
  (g) => { grad(g, 0, 300, "#ffb27a", "#7a4a52"); g.fillStyle = "#ffe2a8"; g.beginPath(); g.arc(470, 230, 60, 0, 7); g.fill(); skyline(g, 270, 3, "#3b2630", 20, 90); g.fillStyle = "#1c1214"; g.fillRect(0, 290, 640, 80); person(g, 250, 292, 80, "#0d0809"); person(g, 285, 292, 70, "#0d0809"); },
  (g) => { grad(g, 0, 360, "#f7b26e", "#6e4054"); g.fillStyle = "#ffe7b0"; g.beginPath(); g.arc(460, 140, 90, 0, 7); g.fill(); g.fillStyle = "#1b1315"; g.fillRect(0, 270, 230, 120); g.fillRect(400, 270, 240, 120); g.save(); g.translate(315, 150); g.rotate(-0.35); person(g, 0, 0, 90, "#0d0809"); g.restore(); },
  (g) => { grad(g, 0, 360, "#1d1510", "#0b0807"); const l = g.createRadialGradient(320, 190, 10, 320, 230, 260); l.addColorStop(0, "rgba(255,206,130,0.95)"); l.addColorStop(1, "rgba(255,206,130,0)"); g.fillStyle = l; g.fillRect(0, 0, 640, 360);
    g.fillStyle = "#3a2a20"; g.fillRect(170, 230, 300, 18); for (let i = 0; i < 9; i++) { g.fillStyle = "#e6b85c"; g.beginPath(); g.ellipse(230 + i * 28, 224, 11, 4, 0, 0, 7); g.fill(); } person(g, 540, 360, 240, "#0a0605"); },
  (g) => { grad(g, 0, 360, "#394255", "#6d5a55"); g.fillStyle = "#2d2a2e"; g.fillRect(0, 0, 640, 360); g.fillStyle = "#ffe9c2"; g.beginPath(); g.moveTo(250, 360); g.lineTo(250, 130); g.arc(320, 130, 70, Math.PI, 0); g.lineTo(390, 360); g.fill(); person(g, 320, 290, 90, "#17120f"); for (let i = 0; i < 5; i++) person(g, 80 + i * 36, 360, 130 - i * 4, "#0d0a09"); },
  (g) => { grad(g, 0, 360, "#3a2f2c", "#5d463a"); g.fillStyle = "#d8c9a6"; g.beginPath(); g.arc(320, 180, 120, 0, 7); g.fill(); g.strokeStyle = "#3a2d24"; g.lineWidth = 4; for (let i = 0; i < 12; i++) { const a = (i / 12) * 6.283; g.beginPath(); g.moveTo(320 + Math.cos(a) * 104, 180 + Math.sin(a) * 104); g.lineTo(320 + Math.cos(a) * 116, 180 + Math.sin(a) * 116); g.stroke(); }
    g.lineWidth = 7; g.beginPath(); g.moveTo(320, 180); g.lineTo(320, 100); g.moveTo(320, 180); g.lineTo(380, 205); g.stroke(); g.lineWidth = 3; g.beginPath(); g.moveTo(250, 90); g.lineTo(300, 175); g.lineTo(285, 270); g.stroke(); },
  (g) => { grad(g, 0, 360, "#2c3258", "#e69a6a"); skyline(g, 330, 11, "#241b25", 30, 120); g.fillStyle = "#1a1319"; g.fillRect(290, 40, 60, 330); g.fillStyle = "#ffcf86"; g.beginPath(); g.moveTo(320, 40); g.lineTo(640, 0); g.lineTo(640, 80); g.closePath(); g.globalAlpha = 0.5; g.fill(); g.globalAlpha = 1; person(g, 320, 40, 26, "#ffcf86"); },
  (g) => { grad(g, 0, 360, "#0a0c14", "#1b1620"); g.fillStyle = "#15131a"; g.fillRect(0, 250, 640, 110); for (let i = 0; i < 5; i++) { g.fillStyle = "#f4ead6"; g.fillRect(40 + i * 130, 296, 70, 6); }
    for (const x of [210, 430]) { const l = g.createRadialGradient(x, 200, 4, x, 200, 190); l.addColorStop(0, "rgba(255,248,224,1)"); l.addColorStop(0.25, "rgba(255,214,150,0.75)"); l.addColorStop(1, "rgba(255,170,90,0)"); g.fillStyle = l; g.fillRect(0, 0, 640, 360); }
    person(g, 320, 300, 120, "#000"); },
];

/** Dibuja el recuerdo `i` con el aspecto de una foto vieja: sepia, viñeta y grano. */
export function drawMemory(cv: HTMLCanvasElement, i: number) {
  cv.width = MEM_W; cv.height = MEM_H;
  const g = cv.getContext("2d")!;
  SCENES[Math.min(i, SCENES.length - 1)](g);
  g.globalCompositeOperation = "soft-light"; g.fillStyle = "rgba(255,196,130,0.55)"; g.fillRect(0, 0, MEM_W, MEM_H);
  g.globalCompositeOperation = "source-over";
  const v = g.createRadialGradient(MEM_W / 2, MEM_H / 2, MEM_H * 0.35, MEM_W / 2, MEM_H / 2, MEM_W * 0.62);
  v.addColorStop(0, "rgba(0,0,0,0)"); v.addColorStop(1, "rgba(0,0,0,0.78)"); g.fillStyle = v; g.fillRect(0, 0, MEM_W, MEM_H);
  const r = mulberry32(900 + i);
  for (let k = 0; k < 900; k++) { g.fillStyle = r() < 0.5 ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.08)"; g.fillRect(r() * MEM_W, r() * MEM_H, 1.5, 1.5); }
}
