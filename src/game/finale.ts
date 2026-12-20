import * as THREE from "three";

/**
 * Cinemática final: un cuarto de hospital sencillo en una ESCENA APARTE (sus luces no encarecen los materiales de la ciudad, que ni se dibuja).
 * Cama contra el cabecero (-z), máquina a su izquierda (+x), ventana a su derecha (-x) con el atardecer.
 * Visto desde la almohada: mira al techo, a los pies de la cama, gira a la máquina y luego a la ventana.
 */
export const EYE = new THREE.Vector3(0, 1.0, -1.78);
const MACH = new THREE.Vector3(1.5, 1.2, -1.78);
const WIN = new THREE.Vector3(-2.2, 1.62, -1.5);
const yawTo = (p: THREE.Vector3) => Math.atan2(-(p.x - EYE.x), -(p.z - EYE.z));
export const YAW_FRONT = Math.PI;
export const YAW_MACHINE = yawTo(MACH) + Math.PI * 2; // giro a la izquierda: π → ≈3π/2
export const YAW_WINDOW = yawTo(WIN);                  // giro a la derecha atravesando el frente: → ≈π/2
export const PITCH_MACHINE = Math.atan2(MACH.y - 0.1 - EYE.y, MACH.x - EYE.x);
export const PITCH_WINDOW = Math.atan2(WIN.y - EYE.y, EYE.x - WIN.x);

export class Finale {
  readonly scene = new THREE.Scene();
  readonly sun: THREE.DirectionalLight;
  private ecg = document.createElement("canvas");
  private ecgTex: THREE.CanvasTexture;
  private ecgG: CanvasRenderingContext2D;
  private trace = new Float32Array(240).fill(0);
  private lastX = 0; private spike = -1; private lastDraw = -1;
  private led: THREE.MeshBasicMaterial;
  private screenMat: THREE.MeshBasicMaterial;
  private geos: THREE.BufferGeometry[] = []; private mats: THREE.Material[] = [];
  private pulse = 0;

  constructor(shadows: boolean) {
    const sc = this.scene;
    sc.background = new THREE.Color(0x07080a);
    const M = (c: number | string, r = 0.9, m = 0) => { const x = new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m }); this.mats.push(x); return x; };
    const wall = M(0xd7dacf, 0.95), floor = M(0x8f9a94, 0.55), ceil = M(0xe6e6e1, 0.95), base = M(0x6f7a75, 0.8), metal = M(0xaab1b5, 0.5, 0.35);
    const linen = M(0xf1f1ec, 0.92), blanket = M(0x9cc2c3, 0.95), dark = M(0x2a2e31, 0.6, 0.2), wood = M(0xb8a182, 0.8), curtain = M(0xc5cfd5, 0.98), pale = M(0xe9ebe6, 0.7);
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material, cast = true) => {
      const g = new THREE.BoxGeometry(w, h, d); this.geos.push(g);
      const o = new THREE.Mesh(g, m); o.position.set(x, y, z); o.castShadow = cast && shadows; o.receiveShadow = shadows; o.matrixAutoUpdate = false; o.updateMatrix(); sc.add(o); return o;
    };
    const X0 = -2.2, X1 = 2.2, Z0 = -2.7, Z1 = 2.7, Y1 = 2.8;
    // suelo, techo y muros (el de la ventana, con hueco: 4 piezas, para que la luz entre solo por él)
    box(X1 - X0, 0.1, Z1 - Z0, 0, -0.05, 0, floor, false); box(X1 - X0, 0.1, Z1 - Z0, 0, Y1 + 0.05, 0, ceil);
    box(X1 - X0 + 0.6, Y1, 0.3, 0, Y1 / 2, Z0 - 0.15, wall); box(X1 - X0 + 0.6, Y1, 0.3, 0, Y1 / 2, Z1 + 0.15, wall);
    box(0.3, Y1, Z1 - Z0, X1 + 0.15, Y1 / 2, 0, wall);
    const wz0 = -2.3, wz1 = -0.7, wy0 = 0.9, wy1 = 2.25;
    box(0.3, wy0, Z1 - Z0, X0 - 0.15, wy0 / 2, 0, wall); box(0.3, Y1 - wy1, Z1 - Z0, X0 - 0.15, (Y1 + wy1) / 2, 0, wall);
    box(0.3, wy1 - wy0, wz0 - Z0, X0 - 0.15, (wy0 + wy1) / 2, (Z0 + wz0) / 2, wall); box(0.3, wy1 - wy0, Z1 - wz1, X0 - 0.15, (wy0 + wy1) / 2, (wz1 + Z1) / 2, wall);
    for (const [x, z, w, d] of [[0, Z0 + 0.03, X1 - X0, 0.06], [0, Z1 - 0.03, X1 - X0, 0.06], [X1 - 0.03, 0, 0.06, Z1 - Z0], [X0 + 0.03, 0, 0.06, Z1 - Z0]]) box(w, 0.12, d, x, 0.06, z, base, false);
    // ventana: marco, travesaño central y alféizar; cortinas a los lados
    const wc = (wz0 + wz1) / 2;
    box(0.08, 0.05, wz1 - wz0, X0 + 0.02, wy1 - 0.025, wc, pale); box(0.08, 0.05, wz1 - wz0, X0 + 0.02, wy0 + 0.025, wc, pale);
    box(0.08, wy1 - wy0, 0.05, X0 + 0.02, (wy0 + wy1) / 2, wz0 + 0.025, pale); box(0.08, wy1 - wy0, 0.05, X0 + 0.02, (wy0 + wy1) / 2, wz1 - 0.025, pale);
    box(0.06, wy1 - wy0, 0.04, X0 + 0.02, (wy0 + wy1) / 2, wc, pale); box(0.06, 0.04, wz1 - wz0, X0 + 0.02, (wy0 + wy1) / 2 + 0.1, wc, pale);
    box(0.28, 0.04, wz1 - wz0 + 0.2, X0 + 0.1, wy0 - 0.02, wc, pale);
    box(0.1, 1.75, 0.4, X0 + 0.1, 1.55, wz0 - 0.05, curtain); box(0.1, 1.75, 0.34, X0 + 0.1, 1.55, wz1 + 0.04, curtain);
    box(0.04, 0.04, 2.4, X0 + 0.1, 2.5, wc, metal, false);

    // atardecer (textura) + disco solar HDR
    const sk = document.createElement("canvas"); sk.width = 1024; sk.height = 512;
    const g = sk.getContext("2d")!;
    const hz = 512 * (1 - 7 / 60); // el horizonte (y = 1 m) queda a 7/60 desde abajo
    const gr = g.createLinearGradient(0, 0, 0, hz);
    gr.addColorStop(0, "#1f2a66"); gr.addColorStop(0.3, "#6a4a98"); gr.addColorStop(0.55, "#e0607e"); gr.addColorStop(0.8, "#ff8a3c"); gr.addColorStop(1, "#ffc060");
    g.fillStyle = gr; g.fillRect(0, 0, 1024, 512);
    const sx = 512 + (-3.2 + 1.5) / 120 * 1024, sy = 512 * (1 - (3.6 + 6) / 60);
    const rg = g.createRadialGradient(sx, sy, 2, sx, sy, 260); rg.addColorStop(0, "rgba(255,240,200,.95)"); rg.addColorStop(0.15, "rgba(255,190,110,.6)"); rg.addColorStop(1, "rgba(255,150,80,0)");
    g.fillStyle = rg; g.fillRect(0, 0, 1024, 512);
    g.fillStyle = "rgba(255,150,130,.35)"; for (let i = 0; i < 9; i++) { g.beginPath(); g.ellipse(120 + i * 105, 120 + (i * 53) % 90, 90, 9, 0, 0, 7); g.fill(); }
    g.fillStyle = "rgba(120,60,100,.28)"; for (let i = 0; i < 6; i++) { g.beginPath(); g.ellipse(80 + i * 170, 190 + (i * 37) % 50, 110, 7, 0, 0, 7); g.fill(); }
    g.fillStyle = "#1a1220"; // silueta lejana: colinas, azoteas y árboles
    let x = 0; let s = 7;
    const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
    while (x < 1024) { const w = 14 + rnd() * 40, h = 4 + rnd() * 20 + (x > 600 && x < 800 ? 14 : 0); g.fillRect(x, hz - h, w, h + 60); x += w; }
    g.beginPath(); g.moveTo(0, hz); for (let i = 0; i <= 1024; i += 16) g.lineTo(i, hz - 6 - Math.sin(i * 0.011) * 5 - Math.sin(i * 0.037) * 3); g.lineTo(1024, 512); g.lineTo(0, 512); g.fill();
    for (let i = 0; i < 60; i++) { g.fillStyle = "rgba(255,210,150,.9)"; g.fillRect(rnd() * 1024, hz - rnd() * 18, 2, 2); }
    const skyTex = new THREE.CanvasTexture(sk); skyTex.colorSpace = THREE.SRGBColorSpace;
    const skyMat = new THREE.MeshBasicMaterial({ map: skyTex, color: new THREE.Color(0.8, 0.76, 0.72), toneMapped: false }); this.mats.push(skyMat);
    const sg = new THREE.PlaneGeometry(120, 60); this.geos.push(sg);
    const skyM = new THREE.Mesh(sg, skyMat); skyM.rotation.y = Math.PI / 2; skyM.position.set(-32, 24, -1.5); sc.add(skyM);
    const dg = new THREE.CircleGeometry(1.5, 32); this.geos.push(dg);
    const dm = new THREE.MeshBasicMaterial({ color: new THREE.Color(7, 3.6, 1.4), toneMapped: false }); this.mats.push(dm);
    const disc = new THREE.Mesh(dg, dm); disc.rotation.y = Math.PI / 2; disc.position.set(-31.5, 3.6, -3.2); sc.add(disc);

    // cama (cabecero contra -z), almohada y manta
    const BZ = -1.05;
    box(1.0, 0.1, 2.15, 0, 0.42, BZ, metal); box(0.92, 0.2, 2.05, 0, 0.57, BZ, linen); box(0.92, 0.04, 2.05, 0, 0.69, BZ, linen);
    box(1.0, 0.95, 0.07, 0, 0.9, -2.17, pale); box(1.0, 0.5, 0.07, 0, 0.55, 0.0, pale);
    for (const [lx, lz] of [[-0.45, -2.05], [0.45, -2.05], [-0.45, 0], [0.45, 0]]) box(0.05, 0.38, 0.05, lx, 0.19, lz, metal);
    for (const sx2 of [-0.51, 0.51]) { box(0.03, 0.03, 1.2, sx2, 0.93, -1.3, metal); box(0.03, 0.3, 0.03, sx2, 0.8, -1.8, metal); box(0.03, 0.3, 0.03, sx2, 0.8, -0.7, metal); }
    box(0.56, 0.13, 0.4, 0, 0.78, -1.82, linen); box(0.94, 0.09, 1.15, 0, 0.77, -0.52, blanket); box(0.95, 0.12, 0.3, 0, 0.78, -1.08, linen);
    // máquina: monitor sobre carro con ruedas, cable a la cama y LED
    box(0.55, 0.05, 0.55, MACH.x, 0.09, MACH.z, dark); box(0.05, 0.95, 0.05, MACH.x + 0.1, 0.55, MACH.z, metal);
    for (const [dx, dz] of [[-0.24, -0.24], [0.24, -0.24], [-0.24, 0.24], [0.24, 0.24]]) box(0.06, 0.06, 0.06, MACH.x + dx, 0.03, MACH.z + dz, dark, false);
    box(0.24, 0.4, 0.56, MACH.x, MACH.y, MACH.z, dark); box(0.3, 0.16, 0.4, MACH.x, 0.8, MACH.z, dark);
    this.ecg.width = 256; this.ecg.height = 128;
    this.ecgG = this.ecg.getContext("2d")!;
    this.ecgTex = new THREE.CanvasTexture(this.ecg); this.ecgTex.colorSpace = THREE.SRGBColorSpace;
    this.screenMat = new THREE.MeshBasicMaterial({ map: this.ecgTex, color: new THREE.Color(1.5, 1.5, 1.5), toneMapped: false });
    const scg = new THREE.PlaneGeometry(0.46, 0.3); this.geos.push(scg);
    const screen = new THREE.Mesh(scg, this.screenMat); screen.rotation.y = -Math.PI / 2; screen.position.set(MACH.x - 0.122, MACH.y + 0.01, MACH.z); sc.add(screen);
    this.led = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.2, 3, 0.8), toneMapped: false });
    const lg = new THREE.BoxGeometry(0.02, 0.02, 0.05); this.geos.push(lg);
    const led = new THREE.Mesh(lg, this.led); led.position.set(MACH.x - 0.122, MACH.y - 0.2, MACH.z + 0.2); sc.add(led);
    const cableCurve = new THREE.CatmullRomCurve3([new THREE.Vector3(MACH.x - 0.12, 0.85, MACH.z + 0.05), new THREE.Vector3(1.0, 0.55, -1.7), new THREE.Vector3(0.65, 0.62, -1.55), new THREE.Vector3(0.3, 0.8, -1.4)]);
    const tg = new THREE.TubeGeometry(cableCurve, 20, 0.009, 5, false); this.geos.push(tg);
    const cable = new THREE.Mesh(tg, dark); sc.add(cable);
    // suero, silla, armario y puerta
    box(0.05, 2.0, 0.05, 1.05, 1.0, -0.45, metal); box(0.5, 0.04, 0.05, 1.05, 2.0, -0.45, metal); box(0.4, 0.04, 0.4, 1.05, 0.03, -0.45, dark, false);
    const bag = new THREE.MeshStandardMaterial({ color: 0xdfeaea, roughness: 0.3, transparent: true, opacity: 0.7 }); this.mats.push(bag);
    box(0.13, 0.24, 0.05, 1.05, 1.8, -0.45, bag);
    box(0.5, 0.05, 0.48, -1.6, 0.46, 1.1, dark); box(0.5, 0.5, 0.05, -1.6, 0.72, 1.33, dark);
    for (const [cx, cz] of [[-1.82, 0.9], [-1.38, 0.9], [-1.82, 1.3], [-1.38, 1.3]]) box(0.04, 0.44, 0.04, cx, 0.22, cz, metal, false);
    box(0.5, 0.78, 0.46, 1.92, 0.39, 1.3, pale); box(0.95, 2.05, 0.06, 0.9, 1.025, Z1 - 0.03, wood); box(0.04, 0.04, 0.2, 0.55, 1.0, Z1 - 0.08, metal, false);
    box(1.2, 0.04, 0.4, 0, Y1 - 0.02, -0.4, pale, false);

    // luces: sol rasante por la ventana (con sombras si el nivel las usa), relleno cálido/frío y el brillo verde del monitor
    const sun = this.sun = new THREE.DirectionalLight(0xff9a55, 4.2);
    sun.position.set(-31.5, 3.6, -3.2); sun.target.position.set(0.3, 0.7, -0.8);
    if (shadows) {
      sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024);
      const c = sun.shadow.camera; c.left = -4; c.right = 4; c.top = 4; c.bottom = -4; c.near = 20; c.far = 50;
      sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03; sun.shadow.autoUpdate = false;
    }
    sc.add(sun, sun.target);
    sc.add(new THREE.HemisphereLight(0xffd6b0, 0x4b4440, 0.7));
    const fill = new THREE.PointLight(0xa8ffd0, 0.35, 1.5, 2); fill.position.set(MACH.x - 0.4, MACH.y, MACH.z); sc.add(fill);
    const warm = new THREE.PointLight(0xff9c5e, 1.6, 6, 2); warm.position.set(-1.3, 1.5, -1.5); sc.add(warm);
    sc.updateMatrixWorld(true);
    this.drawEcg(0, 1);
  }

  /** Latido: lanza el complejo QRS en la posición actual del barrido y enciende el LED. */
  beat() { this.spike = 0; this.pulse = 1; }

  private drawEcg(t: number, brightness: number) {
    const g = this.ecgG, W = 256, H = 128;
    const x = Math.floor((t * 52) % 240);
    // avanzar el barrido y escribir la forma de onda en las columnas recorridas
    const SHAPE = [0, 0, -3, -6, -3, 0, 4, -52, 26, 0, 0, 0, -5, -10, -13, -10, -5, 0];
    let i = this.lastX;
    while (i !== x) {
      i = (i + 1) % 240;
      let v = 0;
      if (this.spike >= 0 && this.spike < SHAPE.length) { v = SHAPE[this.spike]; this.spike++; } else if (this.spike >= SHAPE.length) this.spike = -1;
      this.trace[i] = v;
    }
    this.lastX = x;
    g.fillStyle = "#031008"; g.fillRect(0, 0, W, H);
    g.strokeStyle = "rgba(60,255,140,.07)"; g.lineWidth = 1;
    for (let k = 0; k < W; k += 16) { g.beginPath(); g.moveTo(k, 0); g.lineTo(k, H); g.stroke(); }
    for (let k = 0; k < H; k += 16) { g.beginPath(); g.moveTo(0, k); g.lineTo(W, k); g.stroke(); }
    g.strokeStyle = "#47ff94"; g.lineWidth = 2.2; g.shadowColor = "#47ff94"; g.shadowBlur = 5;
    g.beginPath();
    let pen = false;
    for (let k = 0; k < 240; k++) {
      const gap = ((k - x + 240) % 240) < 10; // borrado delante del cursor
      if (gap) { pen = false; continue; }
      const px = k + 4, py = 72 + this.trace[k];
      if (!pen) { g.moveTo(px, py); pen = true; } else g.lineTo(px, py);
    }
    g.stroke(); g.shadowBlur = 0;
    g.fillStyle = "#47ff94"; g.font = "bold 22px monospace"; g.textAlign = "left"; g.fillText("72", 8, 24);
    g.fillStyle = "#4fd8ff"; g.fillText("98", 8, 116);
    g.fillStyle = "#ffd75a"; g.font = "bold 14px monospace"; g.fillText("120/80", 168, 118);
    this.screenMat.color.setScalar(1.25 + 0.5 * brightness);
    this.ecgTex.needsUpdate = true;
  }

  /** `t` = segundos de cinemática. El monitor se redibuja a ~20 Hz. */
  update(t: number, dt: number) {
    this.pulse = Math.max(0, this.pulse - dt * 4);
    this.led.color.setRGB(0.2 + 0.4 * this.pulse, 0.9 + 3.6 * this.pulse, 0.3 + 0.9 * this.pulse);
    if (t - this.lastDraw > 0.05) { this.lastDraw = t; this.drawEcg(t, this.pulse); }
  }
  dispose() { for (const g of this.geos) g.dispose(); for (const m of this.mats) m.dispose(); this.ecgTex.dispose(); }
}
