import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { withAtmos } from "./atmosphere";

/**
 * Bicicleta: modelo sencillo (cuadro naranja desgastado, ruedas con radios, manillar, sillín, bielas y pedales) en 7 mallas con UN solo material
 * (colores por vértice) y una sombra de contacto. Sin texturas y sin sombras de mapa (como el cuerpo del jugador): ligera y con geometría compartida.
 * Coordenadas del marco: +z = adelante, +y = arriba, +x = izquierda del ciclista; el origen está en el suelo, entre los ejes de las ruedas.
 */
export const BIKE = {
  WHEEL_R: 0.34,
  REAR_Z: -0.52, FRONT_Z: 0.52,
  BB_Z: -0.06, BB_Y: 0.28, CRANK: 0.17,
  /** Articulación de la cadera sobre el sillín. */
  HIP_Z: -0.2, HIP_Y: 1.1,
  /** Eje de dirección (pivote del manillar) y agarres. */
  STEER_Z: 0.4, GRIP_Z: 0.29, GRIP_Y: 1.0, GRIP_X: 0.235,
};

const _c = new THREE.Color();
function paint(g: THREE.BufferGeometry, hex: number) {
  _c.setHex(hex);
  const n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = _c.r; a[i * 3 + 1] = _c.g; a[i * 3 + 2] = _c.b; }
  g.setAttribute("color", new THREE.BufferAttribute(a, 3));
  return g;
}
const UP = new THREE.Vector3(0, 1, 0);
type V3 = [number, number, number];
/** Tubo entre dos puntos (6 caras). */
function tube(a: V3, b: V3, r: number, hex: number) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), d = B.clone().sub(A), g = new THREE.CylinderGeometry(r, r, d.length(), 6, 1, false);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, d.normalize()));
  g.translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2);
  return paint(g, hex);
}
/** Caja centrada en (x, y, z); `rx` la inclina alrededor de X antes de colocarla. */
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rx = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx) g.rotateX(rx);
  g.translate(x, y, z);
  return paint(g, hex);
}
/** Cilindro con el eje a lo largo de X. */
function axleX(r: number, len: number, x: number, y: number, z: number, hex: number, seg = 10) {
  const g = new THREE.CylinderGeometry(r, r, len, seg, 1, false);
  g.rotateZ(Math.PI / 2); g.translate(x, y, z);
  return paint(g, hex);
}
function wheelGeo() {
  const parts: THREE.BufferGeometry[] = [];
  const tire = new THREE.TorusGeometry(0.31, 0.03, 8, 28); tire.rotateY(Math.PI / 2); parts.push(paint(tire, 0x101113));
  const rim = new THREE.TorusGeometry(0.278, 0.008, 4, 28); rim.rotateY(Math.PI / 2); parts.push(paint(rim, 0xa9acb0));
  for (let k = 0; k < 8; k++) { // 8 diámetros = 16 radios
    const s = new THREE.BoxGeometry(0.004, 0.556, 0.005); s.rotateX((k * Math.PI) / 8); parts.push(paint(s, 0xb6b9be));
  }
  parts.push(axleX(0.024, 0.11, 0, 0, 0, 0x6c6f75));
  return mergeGeometries(parts)!;
}

export class BikeRig {
  /** Posición y rumbo (sin inclinar): la sombra de contacto cuelga de aquí. */
  readonly root = new THREE.Group();
  private body = new THREE.Group(); // inclinación lateral
  private rear: THREE.Mesh;
  private front: THREE.Mesh;
  private steer = new THREE.Group();
  private crank = new THREE.Group();
  private pedalL: THREE.Mesh;
  private pedalR: THREE.Mesh;
  private geos: THREE.BufferGeometry[] = [];
  private mats: THREE.Material[] = [];
  private tex: THREE.Texture;

  constructor() {
    const mat = withAtmos(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.3 }));
    this.mats.push(mat);
    const mk = (g: THREE.BufferGeometry) => { this.geos.push(g); return new THREE.Mesh(g, mat); };
    const O = 0xc9461d, D = 0x141518, M = 0xb0b3b8;
    const { BB_Z: bz, BB_Y: by, REAR_Z: rz, STEER_Z: sz, GRIP_Y: gy, GRIP_Z: gz } = BIKE;

    // cuadro (estático)
    const frame = mergeGeometries([
      tube([0, by, bz], [0, 0.78, -0.2], 0.016, O),               // tubo del sillín
      tube([0, 0.76, -0.19], [0, 0.79, 0.37], 0.017, O),          // tubo superior
      tube([0, by, bz], [0, 0.66, 0.4], 0.019, O),                // tubo diagonal
      tube([0, 0.83, 0.36], [0, 0.64, 0.4], 0.022, O),            // tubo de dirección
      ...[-1, 1].flatMap((s) => [
        tube([0.06 * s, by, bz], [0.05 * s, 0.34, rz], 0.01, O),    // vainas inferiores
        tube([0.012 * s, 0.76, -0.19], [0.05 * s, 0.34, rz], 0.01, O), // vainas superiores
      ]),
      tube([0, 0.78, -0.2], [0, 1.0, -0.2], 0.014, M),            // tija
      box(0.15, 0.045, 0.16, 0, 1.017, -0.24, 0x2e211a), box(0.07, 0.04, 0.12, 0, 1.019, -0.1, 0x2e211a), // sillín
      box(0.006, 0.011, 0.47, -0.075, 0.3725, -0.29, 0x2a2c30, Math.atan2(0.015, 0.46)), // cadena (tramo superior)
      box(0.006, 0.011, 0.47, -0.075, 0.2475, -0.29, 0x2a2c30, Math.atan2(0.105, 0.46)), // cadena (tramo inferior)
    ])!;
    this.body.add(mk(frame));

    // ruedas (una sola geometría compartida)
    const wg = wheelGeo(); this.geos.push(wg);
    this.rear = new THREE.Mesh(wg, mat); this.rear.position.set(0, BIKE.WHEEL_R, rz);
    this.front = new THREE.Mesh(wg, mat); this.front.position.set(0, BIKE.WHEEL_R, BIKE.FRONT_Z - sz);
    this.body.add(this.rear);

    // dirección: horquilla, potencia, manillar y puños (pivote en el eje de dirección; coordenadas locales: z − STEER_Z)
    const zl = (z: number) => z - sz;
    const steerG = mergeGeometries([
      ...[-1, 1].map((s) => tube([0.04 * s, 0.34, zl(0.52)], [0.045 * s, 0.64, zl(0.41)], 0.013, O)), // brazos de la horquilla
      tube([-0.045, 0.64, zl(0.41)], [0.045, 0.64, zl(0.41)], 0.014, O),                               // corona
      tube([0, 0.62, zl(0.4)], [0, 0.83, zl(0.36)], 0.012, M),                                         // pipa
      tube([0, 0.83, zl(0.36)], [0, gy - 0.01, zl(gz + 0.04)], 0.014, M),                              // potencia
      tube([-0.25, gy, zl(gz)], [0.25, gy, zl(gz)], 0.011, M),                                         // manillar
      axleX(0.017, 0.12, 0.2, gy, zl(gz), D), axleX(0.017, 0.12, -0.2, gy, zl(gz), D),                 // puños
      axleX(0.03, 0.05, 0, 0.9, zl(0.43), 0xe8e2c8, 8),                                                // faro
    ])!;
    this.steer.position.set(0, 0, sz);
    this.steer.add(mk(steerG), this.front);
    this.body.add(this.steer);

    // bielas, plato y pedales (los pedales contrarrestan el giro de la biela para quedarse planos)
    const ring = new THREE.CylinderGeometry(0.085, 0.085, 0.008, 18); ring.rotateZ(Math.PI / 2); ring.translate(-0.07, 0, 0);
    const arms = mergeGeometries([
      box(0.016, BIKE.CRANK, 0.024, -0.085, -BIKE.CRANK / 2, 0, 0x7b7e84),
      box(0.016, BIKE.CRANK, 0.024, 0.085, BIKE.CRANK / 2, 0, 0x7b7e84),
      paint(ring, 0xa9acb0),
    ])!;
    this.crank.position.set(0, by, bz);
    this.crank.add(mk(arms));
    const pedal = box(0.1, 0.02, 0.1, 0, 0, 0, 0x1b1c1f); this.geos.push(pedal);
    this.pedalR = new THREE.Mesh(pedal, mat); this.pedalR.position.set(-0.13, -BIKE.CRANK, 0);
    this.pedalL = new THREE.Mesh(pedal, mat); this.pedalL.position.set(0.13, BIKE.CRANK, 0);
    this.crank.add(this.pedalR, this.pedalL);
    this.body.add(this.crank);
    this.root.add(this.body);

    // sombra de contacto: elipse suave oscura bajo la bici (siempre dinámica, sin mapa de sombras)
    const cv = document.createElement("canvas"); cv.width = cv.height = 64;
    const cx = cv.getContext("2d")!, gr = cx.createRadialGradient(32, 32, 2, 32, 32, 32);
    gr.addColorStop(0, "rgba(255,255,255,1)"); gr.addColorStop(0.55, "rgba(255,255,255,0.55)"); gr.addColorStop(1, "rgba(255,255,255,0)");
    cx.fillStyle = gr; cx.fillRect(0, 0, 64, 64);
    this.tex = new THREE.CanvasTexture(cv);
    const bm = new THREE.MeshBasicMaterial({ color: 0x000000, alphaMap: this.tex, transparent: true, opacity: 0.4, depthWrite: false, fog: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    this.mats.push(bm);
    const pg = new THREE.PlaneGeometry(1, 1); pg.rotateX(-Math.PI / 2); this.geos.push(pg);
    const blob = new THREE.Mesh(pg, bm);
    blob.scale.set(0.9, 1, 2.1); blob.position.y = 0.025;
    this.root.add(blob);
  }

  /** Coloca la bici (en el suelo, `y`) con rumbo `heading` (avanza hacia (sin, cos)), inclinada `lean` rad (+ = a la derecha), manillar `steer` (−1…1, + = derecha). */
  pose(x: number, y: number, z: number, heading: number, lean: number, steer: number, wheel: number, crank: number) {
    this.root.position.set(x, y, z);
    this.root.rotation.y = heading;
    this.body.rotation.z = lean;
    this.steer.rotation.y = -steer * 0.35;
    this.rear.rotation.x = wheel; this.front.rotation.x = wheel;
    this.crank.rotation.x = -crank;
    this.pedalR.rotation.x = crank; this.pedalL.rotation.x = crank;
    this.root.updateMatrixWorld(true);
  }

  dispose() {
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
    this.tex.dispose();
  }
}
