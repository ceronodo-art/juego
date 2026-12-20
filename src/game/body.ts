import * as THREE from "three";
import type { Player } from "./player";
import { BIKE } from "./bike";

const T = 0.46; // muslo
const S = 0.46; // pierna
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

export interface Pose {
  hipL: number; hipR: number; knL: number; knR: number;
  shL: number; shR: number; elL: number; elR: number;
  abL: number; abR: number;
  lean: number; twist: number; hipsY: number; pitch: number; roll: number; planted: number;
}
export const POSE_KEYS: (keyof Pose)[] = ["hipL", "hipR", "knL", "knR", "shL", "shR", "elL", "elR", "abL", "abR", "lean", "twist", "hipsY", "pitch", "roll", "planted"];

function wrapPi(a: number) {
  // por módulo: inmune a valores enormes/no finitos (un bucle while podía girar miles de millones de veces)
  if (!Number.isFinite(a)) return 0;
  return a - Math.round(a / (Math.PI * 2)) * Math.PI * 2;
}

export class Body {
  root = new THREE.Group();
  scarf = new THREE.Group();
  private hips = new THREE.Group();
  private torso = new THREE.Group();
  private head = new THREE.Group();
  private shL = new THREE.Group(); private shR = new THREE.Group();
  private elL = new THREE.Group(); private elR = new THREE.Group();
  private hpL = new THREE.Group(); private hpR = new THREE.Group();
  private knL = new THREE.Group(); private knR = new THREE.Group();
  private anL = new THREE.Group(); private anR = new THREE.Group();
  private cur: Pose;
  private tgt: Pose;
  private yaw = 0;
  private breath = 0;
  private chest!: THREE.Mesh;
  private stripe!: THREE.Mesh;
  private collar!: THREE.Mesh;
  private knot!: THREE.Mesh;
  private tails: Tail[] = [];
  private tmp = new THREE.Vector3();
  private lastPos = new THREE.Vector3();
  private scarfInit = true;
  private invT = new THREE.Matrix4();
  private spC = new Float32Array(24 * 3); // centros de las esferas de colisión del cuerpo (mundo)
  private spR = new Float32Array(24);
  private spN = 0;
  // primera persona: piezas que se ocultan si quedarían pegadas al ojo, y puntos de apoyo contra el suelo
  private fpParts: FpPart[] = [];
  private fpOn = false;
  private fpHid = false;
  private fpShaped = false;
  private ground: GroundPt[] = [];
  private gv = new THREE.Vector3();
  private rideOn = false;
  private footDown = 0; // 0 pedaleando, 1 pie izquierdo apoyado en el suelo al parar
  private pushT = 0; // 0 normal, 1 empujándose hacia atrás con los dos pies en el suelo
  private pushPhase = 0;
  private ik: [number, number] = [0, 0];

  constructor() {
    const jacket = new THREE.MeshStandardMaterial({ color: 0x2c3238, roughness: 0.75 });
    const accent = new THREE.MeshStandardMaterial({ color: 0xff6a2b, roughness: 0.6, emissive: 0x3a1000 });
    const pants = new THREE.MeshStandardMaterial({ color: 0x1b1d21, roughness: 0.85 });
    const skin = new THREE.MeshStandardMaterial({ color: 0xc58e6c, roughness: 0.7 });
    const shoe = new THREE.MeshStandardMaterial({ color: 0xd9d4c8, roughness: 0.7 });
    const sole = new THREE.MeshStandardMaterial({ color: 0x15161a, roughness: 0.9 });
    const glove = new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.6 });
    const visor = new THREE.MeshStandardMaterial({ color: 0x0a1418, roughness: 0.2, metalness: 0.6, emissive: 0x0fb4d6, emissiveIntensity: 0.9 });
    const beanie = new THREE.MeshStandardMaterial({ color: 0x1a1c20, roughness: 0.9 });

    const cap = (r: number, len: number, m: THREE.Material) => {
      const g = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 4, 10), m);
      g.castShadow = true;
      return g;
    };
    const bx = (x: number, y: number, z: number, m: THREE.Material) => {
      const g = new THREE.Mesh(new THREE.BoxGeometry(x, y, z), m);
      g.castShadow = true;
      return g;
    };

    this.root.add(this.hips);
    const pelvis = bx(0.33, 0.2, 0.2, pants); this.hips.add(pelvis);
    this.torso.position.y = 0.08; this.hips.add(this.torso);
    const chest = cap(0.16, 0.26, jacket); chest.scale.set(1.18, 1, 0.82); chest.position.y = 0.28; this.torso.add(chest); this.chest = chest;
    const stripe = bx(0.4, 0.05, 0.24, accent); stripe.position.y = 0.4; this.torso.add(stripe); this.stripe = stripe;
    const pack = bx(0.28, 0.4, 0.15, pants); pack.position.set(0, 0.3, -0.17); this.torso.add(pack);
    const packA = bx(0.2, 0.06, 0.16, accent); packA.position.set(0, 0.46, -0.17); this.torso.add(packA);
    const neck = cap(0.045, 0.06, skin); neck.position.y = 0.58; this.torso.add(neck);

    this.head.position.y = 0.66; this.torso.add(this.head);
    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.115, 14, 12), skin); skull.position.y = 0.08; skull.castShadow = true; this.head.add(skull);
    const hat = new THREE.Mesh(new THREE.SphereGeometry(0.125, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), beanie); hat.position.y = 0.095; hat.castShadow = true; this.head.add(hat);
    const vis = bx(0.17, 0.045, 0.05, visor); vis.position.set(0, 0.09, 0.105); this.head.add(vis);

    const arm = (sh: THREE.Group, el: THREE.Group, side: number) => {
      sh.position.set(0.235 * side, 0.5, 0);
      this.torso.add(sh);
      const sleeve = cap(0.058, 0.22, jacket); sleeve.position.y = -0.16; sh.add(sleeve);
      el.position.y = -0.31; sh.add(el);
      const fore = cap(0.05, 0.2, jacket); fore.position.y = -0.14; el.add(fore);
      const cuff = bx(0.11, 0.04, 0.11, accent); cuff.position.y = -0.25; el.add(cuff);
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.06, 10, 8), glove); hand.position.y = -0.31; hand.castShadow = true; el.add(hand);
    };
    arm(this.shL, this.elL, 1);
    arm(this.shR, this.elR, -1);

    const leg = (hp: THREE.Group, kn: THREE.Group, an: THREE.Group, side: number) => {
      hp.position.set(0.1 * side, -0.04, 0);
      this.hips.add(hp);
      const th = cap(0.088, 0.3, pants); th.position.y = -0.23; hp.add(th);
      kn.position.y = -T; hp.add(kn);
      const sh = cap(0.07, 0.3, pants); sh.position.y = -0.23; kn.add(sh);
      an.position.y = -S; kn.add(an);
      const foot = bx(0.11, 0.08, 0.28, shoe); foot.position.set(0, -0.04, 0.07); an.add(foot);
      const so = bx(0.115, 0.03, 0.29, sole); so.position.set(0, -0.075, 0.07); an.add(so);
    };
    leg(this.hpL, this.knL, this.anL, 1);
    leg(this.hpR, this.knR, this.anR, -1);

    // bufanda: cuello (aro de tela pegado al torso, sin física) + nudo + dos colas de tela que cuelgan por ATRÁS y se mueven con física (ver updateScarf)
    const scarfMat = accent.clone(); scarfMat.side = THREE.DoubleSide;
    this.collar = new THREE.Mesh(new THREE.TorusGeometry(0.105, 0.036, 8, 22), scarfMat);
    this.collar.rotation.x = Math.PI / 2 - 0.12; this.collar.scale.set(1.12, 1, 0.8); this.collar.position.set(0, 0.545, -0.005);
    this.torso.add(this.collar);
    this.knot = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 8), scarfMat);
    this.knot.position.set(-0.098, 0.535, -0.062); this.torso.add(this.knot);
    this.tails.push(makeTail(8, 0.112, 0.125, 0.092, -0.088, 0.53, -0.07, 0, scarfMat), makeTail(7, 0.1, 0.105, 0.085, -0.112, 0.525, -0.045, 2.1, scarfMat));
    for (const t of this.tails) this.scarf.add(t.mesh);
    this.cur = this.idlePose();
    this.tgt = this.idlePose();

    // piezas que pueden quedar cerca del ojo (la cabeza, el cuello de tela y la bufanda ya se ocultan enteros en 1ª persona)
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      for (let a: THREE.Object3D | null = m; a; a = a.parent) if (a === this.head) return;
      if (m === this.collar || m === this.knot) return;
      m.geometry.computeBoundingSphere();
      this.fpParts.push({ mesh: m, pos: m.geometry.attributes.position.array as Float32Array, sph: m.geometry.boundingSphere!, near: false, far: m === this.stripe ? 0.5 : 0 });
    });
    // puntos del cuerpo que no deben hundirse en el suelo (objeto, x, y, z, radio)
    const gp = (o: THREE.Object3D, x: number, y: number, z: number, r: number) => this.ground.push({ o, x, y, z, r });
    gp(this.hips, 0, 0, 0, 0.1); gp(this.torso, 0, 0.28, 0, 0.17); gp(this.torso, 0, 0.14, -0.245, 0); gp(this.torso, 0, 0.46, -0.245, 0);
    gp(this.head, 0, 0.08, 0, 0.12);
    for (const [hp, kn, an, el, sh] of [[this.hpL, this.knL, this.anL, this.elL, this.shL], [this.hpR, this.knR, this.anR, this.elR, this.shR]]) {
      gp(hp, 0, -0.23, 0, 0.088); gp(kn, 0, -0.23, 0, 0.07); gp(sh, 0, -0.16, 0, 0.058); gp(el, 0, -0.31, 0, 0.06);
      for (const sx of [-0.0575, 0.0575]) { gp(an, sx, -0.09, 0.215, 0); gp(an, sx, -0.09, -0.075, 0); } // suela: las cuatro esquinas
    }
  }

  private idlePose(): Pose {
    return { hipL: 0.04, hipR: 0.04, knL: 0.08, knR: 0.08, shL: 0.05, shR: 0.05, elL: 0.2, elR: 0.2, abL: 0.1, abR: 0.1, lean: 0.03, twist: 0, hipsY: 1.0, pitch: 0, roll: 0, planted: 1 };
  }

  private setIdle(t: Pose) {
    const i = this.idlePose();
    for (const k of POSE_KEYS) t[k] = i[k];
  }


  /** Aplica la pose actual (`cur`) a las articulaciones. */
  private applyJoints() {
    const c = this.cur;
    this.hpL.rotation.x = -c.hipL; this.hpR.rotation.x = -c.hipR;
    this.knL.rotation.x = c.knL; this.knR.rotation.x = c.knR;
    const ankL = clamp(c.hipL - c.knL, -0.6, 0.6) * 0.6 * c.planted;
    const ankR = clamp(c.hipR - c.knR, -0.6, 0.6) * 0.6 * c.planted;
    this.anL.rotation.x = ankL + (1 - c.planted) * 0.4; this.anR.rotation.x = ankR + (1 - c.planted) * 0.4;
    this.hpL.rotation.z = -0.03; this.hpR.rotation.z = 0.03;
    this.shL.rotation.x = -c.shL; this.shR.rotation.x = -c.shR;
    this.shL.rotation.z = c.abL; this.shR.rotation.z = -c.abR;
    this.elL.rotation.x = -c.elL; this.elR.rotation.x = -c.elR;
    this.torso.rotation.x = c.lean;
    this.torso.rotation.y = c.twist;
    const plantedY = 0.125 + Math.max(T * Math.cos(c.hipL) + S * Math.cos(c.hipL - c.knL), T * Math.cos(c.hipR) + S * Math.cos(c.hipR - c.knR));
    this.hips.position.y = c.hipsY * (1 - c.planted) + plantedY * c.planted;
    this.hips.rotation.x = c.pitch;
    this.hips.rotation.z = c.roll;

  }

  /**
   * Pose dirigida (cinemática): escribe la pose directamente, sin Player. El cuerpo es el mismo de siempre; en primera persona
   * se ven torso, brazos, manos y piernas (la cabeza queda oculta) tal cual.
   */
  cine(pos: THREE.Vector3, camYaw: number, pose: Pose) {
    const c = this.cur;
    for (const k of POSE_KEYS) c[k] = pose[k];
    this.yaw = camYaw + Math.PI;
    this.root.position.copy(pos);
    this.root.rotation.y = this.yaw;
    this.applyJoints();
    this.groundClamp(); // sentado / en cuclillas: nada (pies incluidos) por debajo del suelo
    this.head.rotation.set(0, 0, 0);
    this.fpOn = true;
    this.head.visible = false;
    this.scarf.visible = false; this.collar.visible = false; this.knot.visible = false;
    this.scarfInit = true; // al soltarse la cinemática la bufanda nace colgando de su sitio (sin saltos desde donde se quedó)
  }
  /** Al terminar la cinemática: cabeza y bufanda visibles desde el primer frame en que la cámara se aleja (sin aparecer tarde). */
  reveal() { this.fpOn = false; this.scarfInit = true; this.head.visible = true; this.scarf.visible = true; this.collar.visible = true; this.knot.visible = true; this.fpRestore(); }
  /** Posición de los ojos en mundo (a la altura de la visera y por delante del cuello, como los de una persona), para la cámara en primera persona. */
  headWorld(out: THREE.Vector3) {
    this.head.updateWorldMatrix(true, false);
    out.set(0, 0.09, 0.085).applyMatrix4(this.head.matrixWorld);
    return out;
  }

  /**
   * Evita que el cuerpo se hunda en el suelo: calcula el punto más bajo (con su radio) y, si queda por debajo de la raíz (el suelo), sube las caderas
   * lo justo. Se usa donde el cuerpo está en el suelo (cinemática inicial, deslizamiento) para que pies, espalda y manos se apoyen, no se entierren.
   */
  private groundClamp() {
    this.root.updateMatrixWorld(true);
    let low = Infinity;
    for (const g of this.ground) { const y = this.gv.set(g.x, g.y, g.z).applyMatrix4(g.o.matrixWorld).y - g.r; if (y < low) low = y; }
    const lift = this.root.position.y - low;
    if (lift > 0) { this.hips.position.y += lift; this.root.updateMatrixWorld(true); }
  }

  /**
   * Primera persona: oculta las piezas del cuerpo que quedarían a menos de `HIDE` m del ojo (pegadas a la lente o con la cámara dentro: se verían
   * enormes o cortadas por el plano cercano). Con histéresis para que no parpadeen. Se llama con la posición FINAL de la cámara, cada frame.
   */
  fpClear(eye: THREE.Vector3, hide: number) {
    this.fpShape(this.fpOn);
    if (!this.fpOn) { this.fpRestore(); return; }
    this.root.updateMatrixWorld(true);
    const HIDE = hide, ex = eye.x, ey = eye.y, ez = eye.z;
    this.fpHid = true;
    for (const f of this.fpParts) {
      const e = f.mesh.matrixWorld.elements, c = f.sph.center;
      const cx = e[0] * c.x + e[4] * c.y + e[8] * c.z + e[12], cy = e[1] * c.x + e[5] * c.y + e[9] * c.z + e[13], cz = e[2] * c.x + e[6] * c.y + e[10] * c.z + e[14];
      const sc = Math.max(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.hypot(e[8], e[9], e[10]));
      const lim = Math.max(f.far, HIDE) + (f.near ? 0.05 : 0);
      let near = false;
      if (Math.hypot(cx - ex, cy - ey, cz - ez) - f.sph.radius * sc < lim) {
        const v = f.pos, l2 = lim * lim;
        for (let i = 0; i < v.length; i += 3) {
          const x = v[i], y = v[i + 1], z = v[i + 2];
          const dx = e[0] * x + e[4] * y + e[8] * z + e[12] - ex, dy = e[1] * x + e[5] * y + e[9] * z + e[13] - ey, dz = e[2] * x + e[6] * y + e[10] * z + e[14] - ez;
          if (dx * dx + dy * dy + dz * dz < l2) { near = true; break; }
        }
      }
      f.near = near; f.mesh.visible = !near;
    }
  }
  /**
   * El ojo queda ~0,2 m sobre la parte alta del pecho: con el plano cercano de la cámara (0,15 m) se vería enorme y cortado al mirar hacia abajo.
   * En primera persona el pecho se ve como lo vería una persona: algo más bajo y estrecho (la parte alta, que el ojo nunca ve bien, no existe),
   * con la franja naranja sobre él. En tercera persona vuelve a su forma de siempre.
   */
  private fpShape(on: boolean) {
    if (on === this.fpShaped) return;
    this.fpShaped = on;
    if (on) { this.chest.scale.set(1.18 * 0.92, 0.7, 0.82 * 0.92); this.chest.position.y = -0.01 + 0.29 * 0.7; this.stripe.position.y = 0.285; this.stripe.scale.set(1, 1, 1.2); }
    else { this.chest.scale.set(1.18, 1, 0.82); this.chest.position.y = 0.28; this.stripe.position.y = 0.4; this.stripe.scale.set(1, 1, 1); }
  }
  private fpRestore() {
    if (!this.fpHid) return;
    this.fpHid = false;
    for (const f of this.fpParts) { f.mesh.visible = true; f.near = false; }
  }

  update(dt: number, p: Player, camYaw: number, camPitch: number, fp: boolean, time: number) {
    if (p.riding) { this.rideUpdate(dt, p, camYaw, camPitch, fp, time); return; }
    if (this.rideOn) this.rideReset();
    const t = this.tgt;
    this.setIdle(t);
    const ph = p.stridePhase;
    const sp = p.speed;
    const u = clamp(sp / 9.6, 0, 1);
    let rate = 16;

    this.breath += dt * 1.6;
    t.lean += Math.sin(this.breath) * 0.012;
    t.shL += Math.sin(this.breath) * 0.02; t.shR += Math.sin(this.breath) * 0.02;

    if (p.mode === "roll") {
      t.hipL = 1.9; t.hipR = 1.9; t.knL = 2.4; t.knR = 2.4;
      t.shL = 1.3; t.shR = 1.3; t.elL = 2.0; t.elR = 2.0; t.abL = 0.15; t.abR = 0.15;
      t.lean = 1.0; t.hipsY = 0.5; t.planted = 0;
      const e = p.rollP; const ee = e * e * (3 - 2 * e);
      t.pitch = ee * Math.PI * 2;
      rate = 30;
    } else if (p.mode === "mantle" && p.vault) {
      // salto de obstáculo: manos apoyadas, piernas recogidas que pasan por encima y se extienden al caer
      const m = p.mantleP;
      t.planted = 0; rate = 24;
      if (m < 0.5) {
        t.shL = 1.5; t.shR = 1.5; t.elL = 0.25; t.elR = 0.25; t.abL = 0.45; t.abR = 0.45;
        t.hipL = 1.5; t.knL = 1.7; t.hipR = 0.9; t.knR = 1.9; t.lean = 0.6; t.hipsY = 0.9;
      } else {
        t.shL = 0.4; t.shR = 0.4; t.elL = 0.5; t.elR = 0.5; t.abL = 0.3; t.abR = 0.3;
        t.hipL = 0.7; t.knL = 0.5; t.hipR = -0.1; t.knR = 0.4; t.lean = 0.3; t.hipsY = 0.98;
      }
    } else if (p.mode === "mantle") {
      const m = p.mantleP;
      if (m < 0.55) {
        t.shL = 2.7; t.shR = 2.7; t.elL = 0.5; t.elR = 0.5; t.abL = 0.25; t.abR = 0.25;
        t.hipL = p.mantleHigh ? 0.2 : 1.0; t.knL = p.mantleHigh ? 0.7 : 1.4;
        t.hipR = -0.25; t.knR = 0.5;
        t.lean = 0.18; t.hipsY = 0.95;
      } else {
        t.shL = 0.5; t.shR = 0.5; t.elL = 1.1; t.elR = 1.1; t.abL = 0.2; t.abR = 0.2;
        t.hipL = 1.5; t.knL = 1.7; t.hipR = 0.3; t.knR = 1.6;
        t.lean = 0.7; t.hipsY = 0.85;
      }
      t.planted = 0; rate = 20;
    } else if (p.mode === "slide") {
      t.pitch = -1.2; t.hipsY = 0.42; t.planted = 0;
      t.hipL = 0.15; t.knL = 0.12; t.hipR = 0.5; t.knR = 0.9;
      t.shL = -0.5; t.shR = 0.6; t.elL = 0.4; t.elR = 0.5; t.abL = 0.75; t.abR = 0.55;
      t.lean = 0.5; rate = 18;
    } else if (p.mode === "wallrun") {
      const side = p.wallSide;
      t.planted = 0; t.hipsY = 0.98;
      if (p.wallClimb) {
        const c = time * 11;
        t.shL = 2.6 + Math.sin(c) * 0.2; t.shR = 2.6 - Math.sin(c) * 0.2; t.elL = 0.5; t.elR = 0.5; t.abL = 0.3; t.abR = 0.3;
        t.hipL = 0.6 + Math.sin(c) * 0.7; t.hipR = 0.6 - Math.sin(c) * 0.7; t.knL = 1.2 + Math.cos(c) * 0.6; t.knR = 1.2 - Math.cos(c) * 0.6;
        t.lean = 0.25;
      } else {
        t.hipL = Math.sin(ph) * 0.9; t.hipR = -Math.sin(ph) * 0.9;
        t.knL = 0.3 + Math.max(0, Math.cos(ph)) * 1.3; t.knR = 0.3 + Math.max(0, -Math.cos(ph)) * 1.3;
        t.shL = -Math.sin(ph) * 0.8; t.shR = Math.sin(ph) * 0.8; t.elL = 1.2; t.elR = 1.2;
        t.roll = 0.42 * side; t.lean = 0.2;
        // brazo hacia la pared (el lado -x es la derecha del personaje)
        if (side > 0) { t.abR = 1.35; t.shR = 0.7; t.elR = 0.3; } else { t.abL = 1.35; t.shL = 0.7; t.elL = 0.3; }
      }
      rate = 20;
    } else if (!p.onGround) {
      t.planted = 0; t.hipsY = 0.98;
      const vy = p.vel.y;
      if (vy > 0.5) {
        t.hipL = 0.95; t.knL = 1.35; t.hipR = -0.05; t.knR = 0.7;
        t.shL = 2.2; t.shR = 2.0; t.elL = 0.4; t.elR = 0.5; t.abL = 0.3; t.abR = 0.3;
        t.lean = 0.12;
      } else {
        const k = clamp(-vy / 12, 0, 1);
        t.hipL = 0.55 - 0.3 * k; t.knL = 0.6 - 0.3 * k; t.hipR = 0.1; t.knR = 0.4;
        t.shL = 0.9 - 0.5 * k; t.shR = 0.9 - 0.5 * k; t.elL = 0.3; t.elR = 0.3; t.abL = 1.0 + 0.35 * k; t.abR = 1.0 + 0.35 * k;
        t.lean = 0.1 + 0.2 * k;
      }
      rate = 12;
    } else {
      // suelo: ciclo de carrera
      const A = 0.3 + 0.75 * Math.pow(u, 0.8);
      const K = 0.35 + 1.25 * u;
      if (sp > 0.6) {
        t.hipL = Math.sin(ph) * A; t.hipR = -Math.sin(ph) * A;
        t.knL = K * (0.1 + 0.9 * Math.max(0, Math.cos(ph))); t.knR = K * (0.1 + 0.9 * Math.max(0, -Math.cos(ph)));
        const aA = A * 0.95;
        t.shL = -Math.sin(ph) * aA; t.shR = Math.sin(ph) * aA;
        const ef = 0.3 + 1.3 * u;
        t.elL = ef + 0.25 * Math.max(0, Math.sin(ph)); t.elR = ef + 0.25 * Math.max(0, -Math.sin(ph));
        t.abL = 0.1 + 0.08 * u; t.abR = 0.1 + 0.08 * u;
        t.lean = 0.04 + 0.34 * u;
        t.twist = Math.sin(ph) * 0.18 * u;
      }
      if (p.crouching) {
        t.hipL += 1.05; t.hipR += 1.05; t.knL += 1.9; t.knR += 1.9; t.lean += 0.45; t.shL += 0.3; t.shR += 0.3;
      }
      const dip = p.landImpact > 4 ? clamp(p.landImpact / 18, 0, 1) * Math.max(0, 1 - p.landT / 0.28) : 0;
      if (dip > 0 || p.stagger > 0) {
        const d = Math.max(dip, p.stagger > 0 ? 0.6 : 0);
        t.hipL += 0.9 * d; t.hipR += 0.9 * d; t.knL += 1.5 * d; t.knR += 1.5 * d; t.lean += 0.5 * d;
        t.shL += 0.5 * d; t.shR += 0.5 * d; t.abL += 0.4 * d; t.abR += 0.4 * d;
      }
      rate = sp > 0.6 ? 28 : 14;
    }

    // suavizado de pose
    const k = 1 - Math.exp(-rate * dt);
    const c = this.cur;
    for (const key of POSE_KEYS) c[key] += (t[key] - c[key]) * k;
    if (p.mode === "roll") c.pitch = t.pitch;
    if (p.mode !== "roll" && c.pitch > Math.PI) c.pitch -= Math.PI * 2;

    // yaw del modelo
    const targetYaw = fp ? camYaw + Math.PI : p.faceYaw;
    const yr = p.mode === "move" ? (fp ? 18 : 12) : 22;
    this.yaw += wrapPi(targetYaw - this.yaw) * (1 - Math.exp(-yr * dt));

    // aplicar
    this.root.position.copy(p.pos);
    this.root.rotation.y = this.yaw;
    this.applyJoints();
    if (p.mode === "slide") this.groundClamp();
    this.fpOn = fp;

    // cabeza mira hacia donde mira la cámara
    const dy = clamp(wrapPi(camYaw + Math.PI - this.yaw), -1.0, 1.0);
    this.head.rotation.y = fp ? 0 : dy * 0.55 - c.twist;
    this.head.rotation.x = fp ? 0 : clamp(-camPitch * 0.6 - c.lean * 0.5 - c.pitch * 0.0, -0.7, 0.5) + (p.mode === "slide" ? 0.8 : 0);
    this.head.visible = !fp;

    this.updateScarf(dt, p, fp, time);
  }

  // ------------------------------------------------------------------ en bicicleta
  /**
   * Cinemática inversa plana (2 segmentos de 0,31–0,46 m) en el plano z–y del marco de la bici: (dz, dy) = vector de la articulación al objetivo.
   * Devuelve [ángulo del primer segmento medido desde «abajo» (+ = hacia delante) cuando la rodilla/codo se dobla hacia delante, flexión de la articulación].
   */
  private solve(l1: number, l2: number, dz: number, dy: number) {
    const d = clamp(Math.hypot(dz, dy), Math.abs(l1 - l2) + 0.01, (l1 + l2) * 0.999);
    const base = Math.atan2(dz, -dy);
    const a = Math.acos(clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1));
    const k = Math.PI - Math.acos(clamp((l1 * l1 + l2 * l2 - d * d) / (2 * l1 * l2), -1, 1));
    this.ik[0] = base; this.ik[1] = a; // base + a (pierna) / base − a (brazo)
    return k;
  }
  /**
   * Pose del ciclista: cadera sobre el sillín, pies en los pedales y manos en los puños (los dos extremos de cada pierna y brazo se resuelven con IK, así que
   * pedales y manillar giran con el pie y la mano pegados). El tronco se inclina hacia delante con la velocidad y se endereza al frenar; la bici se
   * inclina en las curvas y el cuerpo la sigue solo en parte.
   */
  private rideUpdate(dt: number, p: Player, camYaw: number, camPitch: number, fp: boolean, time: number) {
    const t = this.tgt, c = this.cur;
    this.setIdle(t);
    if (!this.rideOn) { this.rideOn = true; this.root.rotation.order = "YXZ"; }
    const w = p.rideT * p.rideT * (3 - 2 * p.rideT);
    this.breath += dt * 1.6;
    // al parar baja el pie izquierdo al suelo; hacia atrás se empuja con los dos pies en el suelo, sin pedalear
    const stopped = p.bv > -0.05 && !p.pedalling && (p.speed < 0.35 || (p.braking && p.speed < 1.3)); // prepara el pie antes de parar del todo
    this.footDown += ((stopped ? 1 : 0) - this.footDown) * (1 - Math.exp(-8 * dt));
    const pushing = p.bv < -0.05;
    this.pushT += ((pushing ? 1 : 0) - this.pushT) * (1 - Math.exp(-8 * dt));
    if (pushing) this.pushPhase += dt * (2.2 + Math.abs(p.bv) * 3.2);
    const fd = this.footDown * (1 - this.pushT), pt = this.pushT;
    const lean = 0.78 + 0.2 * clamp(p.speed / 11.5, 0, 1) - (p.braking ? 0.14 : 0) + Math.sin(this.breath) * 0.01;
    const hipsY = BIKE.HIP_Y + 0.04;
    // piernas: tobillo sobre el pedal (la planta del pie, girada 0,4 rad, apoya con la bola del pie sobre el pedal)
    const th = p.crank, cr = BIKE.CRANK, hz = BIKE.HIP_Z, hy = BIKE.HIP_Y;
    for (let side = 0; side < 2; side++) { // 0 = izquierda, 1 = derecha (la biela derecha está en fase)
      const ph = side === 1 ? th : th + Math.PI;
      const pz = BIKE.BB_Z + cr * Math.sin(ph), py = BIKE.BB_Y - cr * Math.cos(ph);
      let az = pz - 0.081, ay = py + 0.136; // tobillo sobre el pedal
      if (side === 0 && fd > 0) { az += (-0.04 - az) * fd; ay += (0.1 - ay) * fd; } // pie izquierdo al suelo al parar
      if (pt > 0) { // hacia atrás: pasos alternos con los dos pies en el suelo
        const sp = this.pushPhase + side * Math.PI;
        az += (-0.02 + Math.sin(sp) * 0.22 - az) * pt;
        ay += (0.1 + Math.max(0, Math.cos(sp)) * 0.07 - ay) * pt;
      }
      const kn = this.solve(T, S, az - hz, ay - hy);
      const hip = this.ik[0] + this.ik[1];
      if (side === 0) { t.hipL = hip; t.knL = kn; } else { t.hipR = hip; t.knR = kn; }
    }
    // brazos: mano en el puño (el manillar gira con la dirección)
    const tz = hz + 0.5 * Math.sin(lean), ty = hipsY + 0.08 + 0.5 * Math.cos(lean);
    const dl = -p.steer * 0.35, cs = Math.cos(dl), sn = Math.sin(dl), gz0 = BIKE.GRIP_Z - BIKE.STEER_Z;
    for (let side = 0; side < 2; side++) {
      const gx = side === 0 ? BIKE.GRIP_X : -BIKE.GRIP_X;
      const gz = BIKE.STEER_Z + (-gx * sn + gz0 * cs);
      const el = this.solve(0.31, 0.31, gz - tz, BIKE.GRIP_Y - ty);
      const a1 = this.ik[0] - this.ik[1];
      if (side === 0) { t.shL = a1 + lean; t.elL = el; } else { t.shR = a1 + lean; t.elR = el; }
    }
    t.abL = 0.05; t.abR = 0.05; // manos siempre en los puños
    t.lean = lean; t.hipsY = hipsY; t.planted = 0; t.twist = -p.steer * 0.1;

    // suavizado solo mientras sube (después la pose sigue exacta a los pedales y al manillar)
    const k = p.rideT < 1 ? 1 - Math.exp(-16 * dt) : 1;
    for (const key of POSE_KEYS) c[key] += (t[key] - c[key]) * k;

    this.yaw = p.rideT < 1 ? this.yaw + wrapPi(p.heading - this.yaw) * (1 - Math.exp(-14 * dt)) : p.heading;
    this.root.position.copy(p.pos);
    this.root.rotation.y = this.yaw;
    this.root.rotation.z = p.lean * w;
    this.applyJoints();
    // pierna de apoyo ligeramente salida e inclinación del cuerpo hacia ese lado (izquierda) al parar; rodilla interior fuera en curvas
    this.hpL.rotation.z = -0.03 + 0.28 * Math.max(fd, pt) + Math.max(0, -p.steer) * clamp(p.speed / 6, 0, 1) * 0.25;
    this.hpR.rotation.z = 0.03 - 0.28 * pt - Math.max(0, p.steer) * clamp(p.speed / 6, 0, 1) * 0.25;
    this.hips.position.x = 0;
    this.hips.position.z = hz * w;
    this.torso.rotation.z = -p.lean * 0.3 * w; // el cuerpo no se inclina tanto como la bici
    if (p.pedalling) { const sw = Math.sin(p.crank); this.torso.rotation.z += sw * 0.045 * w; this.hips.position.y += Math.abs(Math.cos(p.crank)) * 0.012 * w; } // balanceo y rebote con cada pedalada
    if (p.braking && p.speed > 1) this.hips.position.z += 0.03 * w; // el peso se va hacia delante al frenar
    this.fpOn = fp;
    // la cabeza mira hacia donde mira la cámara, pero sin soltar el rumbo (vista de frente al pedalear)
    const dy = clamp(wrapPi(camYaw + Math.PI - this.yaw), -1.0, 1.0);
    this.head.rotation.y = fp ? 0 : dy * 0.55 - c.twist;
    this.head.rotation.x = fp ? 0 : clamp(-lean * 0.8 - camPitch * 0.5, -1.0, 0.5);
    this.head.visible = !fp;
    this.updateScarf(dt, p, fp, time);
  }
  /** Al bajar: la cadera, el tronco y la inclinación vuelven a su sitio de a pie. */
  private rideReset() {
    this.rideOn = false;
    this.hips.position.z = 0; this.hips.position.x = 0; this.root.rotation.z = 0; this.torso.rotation.z = 0;
  }

  /**
   * Bufanda con física de tela barata: dos colas (cadenas de Verlet de 7–8 puntos, ~15 puntos en total) que cuelgan por la espalda desde el nudo.
   * Fuerzas: gravedad, viento suave con ráfagas, ARRASTRE del aire relativo a la tela (al correr se tienden hacia atrás, al caer suben, al
   * saltar se arrastran por la inercia) y aleteo lateral que crece con la velocidad. Restricciones: longitud de cada tramo + una rigidez de
   * doblez mínima (no hay pliegues imposibles ni «tabla»). Colisiones: ~18 esferas que siguen la cabeza, el torso, los brazos y las piernas
   * (con su pose real), la mochila (caja), el suelo bajo los pies y la pared en trepa/carrera por pared. Sin asignaciones por frame.
   */
  private updateScarf(dt: number, p: Player, fp: boolean, time: number) {
    const vis = !fp;
    this.scarf.visible = vis; this.collar.visible = vis; this.knot.visible = vis;
    dt = clamp(dt, 0.001, 1 / 30);
    this.torso.updateWorldMatrix(true, false);
    const tm = this.torso.matrixWorld;
    this.hpL.updateWorldMatrix(false, false); this.hpR.updateWorldMatrix(false, false);
    this.knL.updateWorldMatrix(false, false); this.knR.updateWorldMatrix(false, false);
    this.shL.updateWorldMatrix(false, false); this.shR.updateWorldMatrix(false, false);
    this.elL.updateWorldMatrix(false, false); this.elR.updateWorldMatrix(false, false);
    this.head.updateWorldMatrix(false, false);
    // esferas de colisión (mundo)
    this.spN = 0;
    this.sph(tm, 0, 0.16, 0, 0.18); this.sph(tm, 0, 0.36, 0, 0.18); this.sph(tm, 0, 0.5, -0.01, 0.16);
    this.sph(tm, 0.2, 0.47, 0, 0.1); this.sph(tm, -0.2, 0.47, 0, 0.1);
    this.sph(this.head.matrixWorld, 0, 0.08, 0, 0.15);
    this.sph(this.shL.matrixWorld, 0, -0.16, 0, 0.08); this.sph(this.shR.matrixWorld, 0, -0.16, 0, 0.08);
    this.sph(this.elL.matrixWorld, 0, -0.14, 0, 0.07); this.sph(this.elR.matrixWorld, 0, -0.14, 0, 0.07);
    this.sph(this.hips.matrixWorld, 0, 0.0, 0, 0.16);
    this.sph(this.hpL.matrixWorld, 0, -0.14, 0, 0.11); this.sph(this.hpL.matrixWorld, 0, -0.33, 0, 0.1);
    this.sph(this.knL.matrixWorld, 0, -0.12, 0, 0.085); this.sph(this.knL.matrixWorld, 0, -0.3, 0, 0.075);
    this.sph(this.hpR.matrixWorld, 0, -0.14, 0, 0.11); this.sph(this.hpR.matrixWorld, 0, -0.33, 0, 0.1);
    this.sph(this.knR.matrixWorld, 0, -0.12, 0, 0.085); this.sph(this.knR.matrixWorld, 0, -0.3, 0, 0.075);
    if (p.riding) { this.sph(this.root.matrixWorld, 0, 0.36, BIKE.REAR_Z, 0.3); this.sph(this.root.matrixWorld, 0, 0.99, BIKE.HIP_Z - 0.02, 0.13); } // rueda trasera y sillín
    this.invT.copy(tm).invert();
    const inv = this.invT.elements, te = tm.elements;
    // direcciones del cuerpo (mundo): derecha y arriba del torso
    const rx = te[0], ry = te[1], rz = te[2];

    const tooFar = this.lastPos.distanceToSquared(p.pos) > 9;
    this.lastPos.copy(p.pos);
    if (this.scarfInit || tooFar) {
      this.scarfInit = false;
      for (const t of this.tails) {
        this.tmp.set(t.ax, t.ay, t.az).applyMatrix4(tm);
        for (let i = 0; i < t.n; i++) { // cuelgan en vertical desde el nudo
          t.x[i] = t.px[i] = this.tmp.x; t.y[i] = t.py[i] = this.tmp.y - i * t.seg * 0.9; t.z[i] = t.pz[i] = this.tmp.z - i * 0.004;
        }
      }
    }
    const sub = dt > 1 / 45 ? 2 : 1, h = dt / sub, spd = p.speed, sp1 = clamp(spd / 9.6, 0, 1);
    const floorY = p.pos.y + 0.035;
    const wallOn = p.mode === "wallrun" || p.mode === "mantle";
    const wnx = p.wallN.x, wnz = p.wallN.y;
    for (let s = 0; s < sub; s++) {
      const tt = time + s * h;
      // viento: base lenta + ráfagas (m/s)
      const gust = 0.55 + 0.45 * Math.sin(tt * 0.7 + 1.3) * Math.sin(tt * 0.31);
      const wx = (1.1 * Math.sin(tt * 0.19) + 0.5 * Math.sin(tt * 0.53 + 1.7)) * gust;
      const wz = (0.9 * Math.sin(tt * 0.13 + 0.8) + 0.45 * Math.sin(tt * 0.41)) * gust;
      for (const t of this.tails) {
        // ancla en el nudo (cinemático: sigue al torso)
        this.tmp.set(t.ax, t.ay, t.az).applyMatrix4(tm);
        t.x[0] = this.tmp.x; t.y[0] = this.tmp.y; t.z[0] = this.tmp.z;
        for (let i = 1; i < t.n; i++) {
          const f = i / (t.n - 1);
          const vx = (t.x[i] - t.px[i]) / h, vy = (t.y[i] - t.py[i]) / h, vz = (t.z[i] - t.pz[i]) / h;
          const c = 2.3 + 1.3 * f; // arrastre del aire (la punta es más ligera)
          const wk = 0.55 + 0.9 * f;
          const fl = Math.sin(tt * (6.5 + i * 0.9) + t.ph + i * 1.7) * (0.5 + 4.2 * sp1) * f; // aleteo lateral
          const ax = c * (wx * wk - vx) + rx * fl;
          const ay = -9.0 + c * (0.0 - vy) + 5.5 * sp1 * f + ry * fl;
          const az = c * (wz * wk - vz) + rz * fl;
          const nx = t.x[i] + (t.x[i] - t.px[i]) * 0.992 + ax * h * h;
          const ny = t.y[i] + (t.y[i] - t.py[i]) * 0.992 + ay * h * h;
          const nz = t.z[i] + (t.z[i] - t.pz[i]) * 0.992 + az * h * h;
          t.px[i] = t.x[i]; t.py[i] = t.y[i]; t.pz[i] = t.z[i];
          t.x[i] = nx; t.y[i] = ny; t.z[i] = nz;
        }
        for (let it = 0; it < 4; it++) {
          for (let i = 1; i < t.n; i++) { // longitud de tramo
            let dx = t.x[i] - t.x[i - 1], dy = t.y[i] - t.y[i - 1], dz = t.z[i] - t.z[i - 1];
            const d = Math.hypot(dx, dy, dz) || 1e-6, k = (d - t.seg) / d, w = i === 1 ? 1 : 0.5;
            dx *= k; dy *= k; dz *= k;
            t.x[i] -= dx * w; t.y[i] -= dy * w; t.z[i] -= dz * w;
            if (i > 1) { t.x[i - 1] += dx * 0.5; t.y[i - 1] += dy * 0.5; t.z[i - 1] += dz * 0.5; }
          }
          for (let i = 2; i < t.n; i++) { // rigidez de doblez mínima (suave): evita pliegues bruscos
            let dx = t.x[i] - t.x[i - 2], dy = t.y[i] - t.y[i - 2], dz = t.z[i] - t.z[i - 2];
            const d = Math.hypot(dx, dy, dz) || 1e-6, min = t.seg * 1.9;
            if (d < min) {
              const k = (min - d) / d * 0.5, w = i === 2 ? 1 : 0.5;
              dx *= k; dy *= k; dz *= k;
              t.x[i] += dx * w; t.y[i] += dy * w; t.z[i] += dz * w;
              if (i > 2) { t.x[i - 2] -= dx * 0.5; t.y[i - 2] -= dy * 0.5; t.z[i - 2] -= dz * 0.5; }
            }
          }
          for (let i = 1; i < t.n; i++) this.collide(t, i, inv, floorY, wallOn, wnx, wnz, p);
        }
      }
    }
    for (const t of this.tails) this.skin(t, rx, ry, rz, time, sp1);
  }

  /** Añade una esfera de colisión (centro local → mundo). */
  private sph(m: THREE.Matrix4, x: number, y: number, z: number, r: number) {
    const e = m.elements, n = this.spN++;
    this.spC[n * 3] = e[0] * x + e[4] * y + e[8] * z + e[12]; this.spC[n * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]; this.spC[n * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
    this.spR[n] = r;
  }

  /** Empuja el punto i fuera del cuerpo (esferas + mochila), del suelo y de la pared. */
  private collide(t: Tail, i: number, inv: Float32Array | number[], floorY: number, wallOn: boolean, wnx: number, wnz: number, p: Player) {
    let x = t.x[i], y = t.y[i], z = t.z[i];
    const M = 0.03; // medio ancho de la tela + holgura
    for (let k = 0; k < this.spN; k++) {
      const dx = x - this.spC[k * 3], dy = y - this.spC[k * 3 + 1], dz = z - this.spC[k * 3 + 2], r = this.spR[k] + M;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < r * r) {
        const d = Math.sqrt(d2) || 1e-5, f = r / d;
        x = this.spC[k * 3] + dx * f; y = this.spC[k * 3 + 1] + dy * f; z = this.spC[k * 3 + 2] + dz * f;
      }
    }
    // mochila: caja en el espacio del torso
    const e = inv as Float32Array;
    let lx = e[0] * x + e[4] * y + e[8] * z + e[12], ly = e[1] * x + e[5] * y + e[9] * z + e[13], lz = e[2] * x + e[6] * y + e[10] * z + e[14];
    const x0 = -0.14 - M, x1 = 0.14 + M, y0 = 0.08 - M, y1 = 0.5 + M, z0 = -0.245 - M, z1 = -0.095 + M;
    if (lx > x0 && lx < x1 && ly > y0 && ly < y1 && lz > z0 && lz < z1) {
      const dl = lx - x0, dr = x1 - lx, dt2 = y1 - ly, db = ly - y0, dbk = lz - z0;
      const m = Math.min(dl, dr, dt2, db, dbk);
      if (m === dbk) lz = z0; else if (m === dl) lx = x0; else if (m === dr) lx = x1; else if (m === dt2) ly = y1; else ly = y0;
      const te = this.torso.matrixWorld.elements;
      x = te[0] * lx + te[4] * ly + te[8] * lz + te[12]; y = te[1] * lx + te[5] * ly + te[9] * lz + te[13]; z = te[2] * lx + te[6] * ly + te[10] * lz + te[14];
    }
    if (y < floorY) y = floorY;
    if (wallOn) { const dd = wnx * (x - p.pos.x) + wnz * (z - p.pos.z) + 0.29; if (dd < 0) { x -= wnx * dd; z -= wnz * dd; } }
    t.x[i] = x; t.y[i] = y; t.z[i] = z;
  }

  /** Malla de la cola: cinta con el ancho orientado hacia el costado del cuerpo y una torsión que crece con la velocidad. */
  private skin(t: Tail, rx: number, ry: number, rz: number, time: number, sp1: number) {
    const pos = t.pos.array as Float32Array, nor = t.nor.array as Float32Array;
    for (let i = 0; i < t.n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(t.n - 1, i + 1);
      let tx = t.x[b] - t.x[a], ty = t.y[b] - t.y[a], tz = t.z[b] - t.z[a];
      const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
      // lado = derecha del cuerpo sin la componente a lo largo de la tela
      const dot = rx * tx + ry * ty + rz * tz;
      let sx = rx - tx * dot, sy = ry - ty * dot, sz = rz - tz * dot;
      let sl = Math.hypot(sx, sy, sz);
      if (sl < 1e-3) { sx = 0; sy = 0; sz = 1; sl = 1; }
      sx /= sl; sy /= sl; sz /= sl;
      const f = i / (t.n - 1), tw = Math.sin(time * 4.2 + t.ph + i * 0.8) * (0.15 + 1.2 * sp1) * f; // torsión
      // n = t × s ; s' = s cos + n sin
      const nx0 = ty * sz - tz * sy, ny0 = tz * sx - tx * sz, nz0 = tx * sy - ty * sx;
      const c = Math.cos(tw), sn = Math.sin(tw);
      sx = sx * c + nx0 * sn; sy = sy * c + ny0 * sn; sz = sz * c + nz0 * sn;
      const nx = ty * sz - tz * sy, ny = tz * sx - tx * sz, nz = tx * sy - ty * sx;
      const w = (t.w0 + (t.w1 - t.w0) * f) * 0.5;
      const o = i * 6;
      pos[o] = t.x[i] + sx * w; pos[o + 1] = t.y[i] + sy * w; pos[o + 2] = t.z[i] + sz * w;
      pos[o + 3] = t.x[i] - sx * w; pos[o + 4] = t.y[i] - sy * w; pos[o + 5] = t.z[i] - sz * w;
      nor[o] = nor[o + 3] = nx; nor[o + 1] = nor[o + 4] = ny; nor[o + 2] = nor[o + 5] = nz;
    }
    t.pos.needsUpdate = true; t.nor.needsUpdate = true;
  }
}

/** `far`: distancia mínima propia (m) de las piezas anchas y muy llamativas (la franja naranja del pecho), que de cerca se verían como una losa. */
interface FpPart { mesh: THREE.Mesh; pos: Float32Array; sph: THREE.Sphere; near: boolean; far: number }
interface GroundPt { o: THREE.Object3D; x: number; y: number; z: number; r: number }
interface Tail {
  n: number; seg: number; w0: number; w1: number; ax: number; ay: number; az: number; ph: number;
  x: Float32Array; y: Float32Array; z: Float32Array; px: Float32Array; py: Float32Array; pz: Float32Array;
  pos: THREE.BufferAttribute; nor: THREE.BufferAttribute; mesh: THREE.Mesh;
}
function makeTail(n: number, seg: number, w0: number, w1: number, ax: number, ay: number, az: number, ph: number, mat: THREE.Material): Tail {
  const g = new THREE.BufferGeometry();
  const pos = new THREE.BufferAttribute(new Float32Array(n * 6), 3), nor = new THREE.BufferAttribute(new Float32Array(n * 6), 3);
  pos.setUsage(THREE.DynamicDrawUsage); nor.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute("position", pos); g.setAttribute("normal", nor);
  const idx: number[] = [];
  for (let i = 0; i < n - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  g.setIndex(idx);
  const mesh = new THREE.Mesh(g, mat); mesh.frustumCulled = false; mesh.castShadow = true;
  const f = () => new Float32Array(n);
  return { n, seg, w0, w1, ax, ay, az, ph, x: f(), y: f(), z: f(), px: f(), py: f(), pz: f(), pos, nor, mesh };
}
