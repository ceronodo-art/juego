import * as THREE from "three";
import type { Player } from "./player";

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
  private scarfPts: THREE.Vector3[] = [];
  private scarfMesh: THREE.Mesh[] = [];
  private tmp = new THREE.Vector3();
  private lastPos = new THREE.Vector3();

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
    const chest = cap(0.16, 0.26, jacket); chest.scale.set(1.18, 1, 0.82); chest.position.y = 0.28; this.torso.add(chest);
    const stripe = bx(0.4, 0.05, 0.24, accent); stripe.position.y = 0.4; this.torso.add(stripe);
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

    // bufanda con física
    const sg = new THREE.BoxGeometry(0.12, 0.02, 1);
    for (let i = 0; i < 6; i++) {
      this.scarfPts.push(new THREE.Vector3());
      const m = new THREE.Mesh(sg, accent);
      m.castShadow = true;
      this.scarfMesh.push(m);
      this.scarf.add(m);
    }
    this.cur = this.idlePose();
    this.tgt = this.idlePose();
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
    this.head.rotation.set(0, 0, 0);
    this.head.visible = false;
    this.scarf.visible = false;
  }
  /** Mano derecha en mundo (para comprobar el encuadre en las pruebas). */
  handWorld(out: THREE.Vector3, left = false) {
    (left ? this.elL : this.elR).updateWorldMatrix(true, false);
    return out.set(0, -0.31, 0).applyMatrix4((left ? this.elL : this.elR).matrixWorld);
  }

  /** Posición del ojo (cabeza) en mundo, para la cámara en primera persona. */
  headWorld(out: THREE.Vector3) {
    this.head.updateWorldMatrix(true, false);
    out.set(0, 0.1, 0).applyMatrix4(this.head.matrixWorld);
    return out;
  }

  update(dt: number, p: Player, camYaw: number, camPitch: number, fp: boolean, time: number) {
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

    // cabeza mira hacia donde mira la cámara
    const dy = clamp(wrapPi(camYaw + Math.PI - this.yaw), -1.0, 1.0);
    this.head.rotation.y = fp ? 0 : dy * 0.55 - c.twist;
    this.head.rotation.x = fp ? 0 : clamp(-camPitch * 0.6 - c.lean * 0.5 - c.pitch * 0.0, -0.7, 0.5) + (p.mode === "slide" ? 0.8 : 0);
    this.head.visible = !fp;

    this.updateScarf(dt, p, fp, time);
  }

  private updateScarf(dt: number, p: Player, fp: boolean, time: number) {
    this.scarf.visible = !fp;
    if (fp) return;
    this.torso.updateWorldMatrix(true, false);
    const neck = this.tmp.set(0, 0.55, -0.05).applyMatrix4(this.torso.matrixWorld);
    const pts = this.scarfPts;
    if (this.lastPos.lengthSq() === 0) { for (const q of pts) q.copy(neck); }
    this.lastPos.copy(p.pos);
    pts[0].copy(neck);
    const seg = 0.17;
    const k = 1 - Math.exp(-14 * dt);
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1], q = pts[i];
      const tx = prev.x - p.vel.x * 0.05 + Math.sin(time * 6 + i) * 0.015 * (1 + p.speed * 0.2);
      const ty = prev.y - 0.07 + Math.min(p.vel.y, 6) * -0.01 + Math.sin(time * 5 + i * 0.7) * 0.01 * p.speed * 0.2;
      const tz = prev.z - p.vel.z * 0.05;
      q.x += (tx - q.x) * k; q.y += (ty - q.y) * k; q.z += (tz - q.z) * k;
      const dx = q.x - prev.x, dyy = q.y - prev.y, dz = q.z - prev.z;
      const d = Math.hypot(dx, dyy, dz) || 1;
      q.set(prev.x + (dx / d) * seg, prev.y + (dyy / d) * seg, prev.z + (dz / d) * seg);
    }
    for (let i = 0; i < this.scarfMesh.length - 1; i++) {
      const a = pts[i], b = pts[i + 1], m = this.scarfMesh[i];
      m.position.set((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
      m.lookAt(b);
      m.scale.set(1 - i * 0.07, 1, a.distanceTo(b) + 0.01);
    }
    this.scarfMesh[this.scarfMesh.length - 1].visible = false;
  }
}
