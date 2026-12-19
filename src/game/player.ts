import * as THREE from "three";
import type { World } from "./world";

export interface Inp {
  f: number; r: number;
  sprint: boolean; jump: boolean; jumpPressed: boolean;
  crouch: boolean; crouchPressed: boolean;
  yaw: number; pitch: number;
}
export type PEvent = "jump" | "land" | "step" | "mantle" | "roll" | "walljump" | "slide" | "stagger";
export type Mode = "move" | "slide" | "wallrun" | "mantle" | "roll";

const R = 0.32;
const G = 24;
const JUMP = 8.4;
const STEP = 0.6;
const H_STAND = 1.8;
const H_LOW = 1.0;

export class Player {
  pos = new THREE.Vector3();
  vel = new THREE.Vector3();
  onGround = false;
  mode: Mode = "move";
  crouching = false;
  h = H_STAND;
  faceYaw = 0;

  // estado para animación / audio
  speed = 0;
  mantleP = 0;
  mantleHigh = false;
  rollP = 0;
  wallSide = 0;
  wallClimb = false;
  slideT = 0;
  landT = 1;
  landImpact = 0;
  stagger = 0;
  airT = 0;
  stridePhase = 0;
  sprinting = false;

  onEvent: (e: PEvent, v?: number) => void = () => {};

  private world: World;
  private q: number[] = [];
  private coyote = 0;
  private jumpBuf = 0;
  private crouchBuf = 0;
  private wallCd = 0;
  private mantleCd = 0;
  private jumped = false;
  // golpes horizontales del frame
  private hitIds: number[] = [];
  private hitNx: number[] = [];
  private hitNz: number[] = [];
  private speedBefore = 0;
  // slide
  private slideDir = new THREE.Vector2();
  private slideSpeed = 0;
  // roll
  private rollDir = new THREE.Vector2();
  private rollSpeed = 0;
  // mantle
  private mStart = new THREE.Vector3();
  private mTarget = new THREE.Vector3();
  private mDur = 0.5;
  private mEntry = 0;
  private mDir = new THREE.Vector2();
  // wallrun
  private wallN = new THREE.Vector2();
  private wallT = 0;
  private noHitT = 0;
  private wallSpeed = 0;
  private lastStepHalf = 0;

  constructor(world: World) {
    this.world = world;
  }

  respawn(p: THREE.Vector3, yaw: number) {
    this.pos.copy(p);
    this.world.contain(this.pos, null, R);
    this.vel.set(0, 0, 0);
    this.mode = "move";
    this.crouching = false;
    this.h = H_STAND;
    this.faceYaw = yaw + Math.PI;
    this.onGround = false;
    this.stagger = 0;
  }

  private canStand() {
    return !this.world.overlaps(this.pos.x - R, this.pos.y + H_LOW, this.pos.z - R, this.pos.x + R, this.pos.y + H_STAND, this.pos.z + R);
  }

  update(dtRaw: number, inp: Inp) {
    const dt = Math.min(dtRaw, 0.05);
    const sinY = Math.sin(inp.yaw), cosY = Math.cos(inp.yaw);
    const fwdX = -sinY, fwdZ = -cosY, rgtX = cosY, rgtZ = -sinY;
    let wx = fwdX * inp.f + rgtX * inp.r, wz = fwdZ * inp.f + rgtZ * inp.r;
    const wl = Math.hypot(wx, wz);
    if (wl > 1) { wx /= wl; wz /= wl; }
    const hasInput = wl > 0.05;

    this.coyote -= dt; this.jumpBuf -= dt; this.crouchBuf -= dt; this.wallCd -= dt; this.mantleCd -= dt;
    this.stagger -= dt; this.landT += dt;
    if (inp.jumpPressed) this.jumpBuf = 0.14;
    if (inp.crouchPressed) this.crouchBuf = 0.35;

    this.hitIds.length = 0; this.hitNx.length = 0; this.hitNz.length = 0;
    this.speedBefore = Math.hypot(this.vel.x, this.vel.z);
    const wasGround = this.onGround;
    const vyBefore = this.vel.y;

    // ------------------------------------------------ MANTLE: movimiento dirigido
    if (this.mode === "mantle") {
      this.updateMantle(dt);
      return;
    }

    if (this.onGround) { this.coyote = 0.12; this.airT = 0; } else this.airT += dt;

    // ------------------------------------------------ control por modo
    if (this.mode !== "move") this.sprinting = false;
    if (this.mode === "move") {
      this.sprinting = inp.sprint && inp.f > 0.1 && !this.crouching;
      let maxSp = this.sprinting ? 9.6 : 6.4;
      if (this.crouching) maxSp = 2.8;
      if (this.stagger > 0) maxSp *= 0.45;

      if (this.onGround) {
        const tx = wx * maxSp, tz = wz * maxSp;
        const dx = tx - this.vel.x, dz = tz - this.vel.z;
        const len = Math.hypot(dx, dz);
        const acc = (hasInput ? 52 : 36) * dt;
        if (len <= acc) { this.vel.x = tx; this.vel.z = tz; } else { this.vel.x += (dx / len) * acc; this.vel.z += (dz / len) * acc; }
      } else if (hasInput) {
        const hs0 = Math.hypot(this.vel.x, this.vel.z);
        this.vel.x += wx * 15 * dt; this.vel.z += wz * 15 * dt;
        const hs1 = Math.hypot(this.vel.x, this.vel.z);
        const cap = Math.max(hs0, maxSp);
        if (hs1 > cap) { this.vel.x *= cap / hs1; this.vel.z *= cap / hs1; }
      }

      // agacharse / deslizar
      const hs = Math.hypot(this.vel.x, this.vel.z);
      if (this.onGround && inp.crouchPressed && hs > 6.4 && this.stagger <= 0) {
        this.mode = "slide";
        this.slideT = 0;
        this.slideDir.set(this.vel.x / hs, this.vel.z / hs);
        this.slideSpeed = Math.min(Math.max(hs, 8) * 1.12, 13);
        this.h = H_LOW; this.crouching = false;
        this.onEvent("slide");
      } else if (this.onGround) {
        if (inp.crouch) { this.crouching = true; this.h = H_LOW; }
        else if (this.crouching && this.canStand()) { this.crouching = false; this.h = H_STAND; }
      } else if (this.crouching && !inp.crouch && this.canStand()) { this.crouching = false; this.h = H_STAND; }

      // salto
      if (this.jumpBuf > 0 && this.coyote > 0 && this.stagger < 0.3 && this.mode === "move") {
        if (this.crouching && this.canStand()) { this.crouching = false; this.h = H_STAND; }
        if (!this.crouching) {
          this.vel.y = JUMP; this.onGround = false; this.coyote = 0; this.jumpBuf = 0; this.jumped = true;
          this.onEvent("jump");
        }
      }
      if (!this.onGround) {
        this.vel.y -= G * dt * (this.vel.y > 0 && !inp.jump && this.jumped ? 2.0 : 1);
        if (this.vel.y < -62) this.vel.y = -62;
      } else {
        this.vel.y = -2;
        this.jumped = false;
      }
    } else if (this.mode === "slide") {
      this.slideT += dt;
      this.slideSpeed = Math.max(0, this.slideSpeed * Math.exp(-0.75 * dt) - 1.6 * dt);
      if (hasInput) {
        this.slideDir.x += (wx - this.slideDir.x) * 1.6 * dt; this.slideDir.y += (wz - this.slideDir.y) * 1.6 * dt;
        this.slideDir.normalize();
      }
      this.vel.x = this.slideDir.x * this.slideSpeed; this.vel.z = this.slideDir.y * this.slideSpeed;
      this.vel.y = this.onGround ? -2 : this.vel.y - G * dt;
      if (this.jumpBuf > 0 && this.onGround) {
        this.vel.y = JUMP * 0.95; this.onGround = false; this.jumpBuf = 0; this.jumped = true;
        this.mode = "move";
        if (this.canStand()) { this.h = H_STAND; this.crouching = false; } else this.crouching = true;
        this.onEvent("jump");
      } else if (!this.onGround && this.slideT > 0.1) {
        this.mode = "move";
        if (this.canStand()) { this.h = H_STAND; this.crouching = false; } else this.crouching = true;
      } else if ((this.slideT > 0.3 && !inp.crouch) || this.slideSpeed < 3.2) {
        this.mode = "move";
        if (inp.crouch || !this.canStand()) { this.crouching = true; this.h = H_LOW; } else { this.crouching = false; this.h = H_STAND; }
      }
    } else if (this.mode === "roll") {
      this.rollP += dt / 0.62;
      this.rollSpeed = Math.max(4.8, this.rollSpeed - 3.5 * dt);
      this.vel.x = this.rollDir.x * this.rollSpeed; this.vel.z = this.rollDir.y * this.rollSpeed;
      this.vel.y = this.onGround ? -2 : this.vel.y - G * dt;
      if (this.rollP >= 1 || (this.rollP > 0.7 && this.jumpBuf > 0)) {
        this.mode = "move";
        if (this.canStand() && !inp.crouch) { this.h = H_STAND; this.crouching = false; } else { this.crouching = true; this.h = H_LOW; }
        if (this.jumpBuf > 0 && this.onGround && !this.crouching) {
          this.vel.y = JUMP; this.onGround = false; this.jumpBuf = 0; this.jumped = true; this.onEvent("jump");
        }
      }
    } else if (this.mode === "wallrun") {
      this.updateWallrun(dt, inp, fwdX, fwdZ, rgtX, rgtZ, wx, wz);
    }

    // ------------------------------------------------ integración con colisión (sub-pasos)
    const steps = Math.max(1, Math.ceil(dt / 0.01));
    const sd = dt / steps;
    const startGround = this.onGround;
    let landed = false;
    for (let s = 0; s < steps; s++) {
      const gnd = startGround || landed;
      this.pos.x += this.vel.x * sd;
      this.collideH(0, this.vel.x * sd, gnd);
      this.pos.z += this.vel.z * sd;
      this.collideH(1, this.vel.z * sd, gnd);
      landed = this.moveY(this.vel.y * sd, startGround && !this.jumped) || landed;
      this.world.contain(this.pos, this.vel, R); // límite del mapa: a ninguna altura se puede cruzar el plano interior del muro
    }
    this.onGround = landed;
    if (landed && this.vel.y > 0) this.vel.y = 0;

    // ------------------------------------------------ eventos tras el movimiento
    this.speed = Math.hypot(this.vel.x, this.vel.z);

    if (!wasGround && this.onGround && this.mode !== "wallrun") {
      const impact = -vyBefore;
      this.landT = 0; this.landImpact = impact;
      if (impact > 5.5 && this.mode === "move" && (this.crouchBuf > 0 || inp.crouch) && impact > 6.5) {
        this.mode = "roll"; this.rollP = 0;
        const hs = Math.hypot(this.vel.x, this.vel.z);
        if (hs > 1.5) this.rollDir.set(this.vel.x / hs, this.vel.z / hs); else if (hasInput) this.rollDir.set(wx, wz); else this.rollDir.set(fwdX, fwdZ);
        this.rollSpeed = Math.max(hs * 0.95, 6.8);
        this.h = H_LOW; this.crouching = false;
        this.onEvent("roll");
      } else if (this.mode === "move") {
        if (impact > 17) {
          this.stagger = 0.6; this.vel.x *= 0.3; this.vel.z *= 0.3;
          this.onEvent("stagger", impact);
        } else if (impact > 9) { this.vel.x *= 0.82; this.vel.z *= 0.82; }
        if (impact > 3.5) this.onEvent("land", impact);
      }
    }

    if (this.mode === "move" || this.mode === "wallrun") this.tryMantle(wx, wz, hasInput);
    if (this.mode === "move" && !this.onGround) this.tryWallrun(inp, fwdX, fwdZ, rgtX, rgtZ);

    // fase de zancada y pasos
    if (this.onGround && this.mode === "move" && this.speed > 0.8) {
      const cyc = 2.2 + 0.14 * this.speed;
      this.stridePhase += (this.speed * dt / cyc) * Math.PI * 2;
      const half = Math.floor(this.stridePhase / Math.PI);
      if (half !== this.lastStepHalf) { this.lastStepHalf = half; this.onEvent("step", this.speed); }
    } else if (this.mode === "wallrun" && !this.wallClimb) {
      this.stridePhase += (Math.max(this.speed, 5) * dt / 3.0) * Math.PI * 2;
      const half = Math.floor(this.stridePhase / Math.PI);
      if (half !== this.lastStepHalf) { this.lastStepHalf = half; this.onEvent("step", 6); }
    } else if (this.speed < 0.8 && this.onGround) {
      // reposo: mantener fase estable
      this.stridePhase += (Math.PI * 2 * Math.round(this.stridePhase / (Math.PI * 2)) - this.stridePhase) * Math.min(1, dt * 6);
    }

    // orientación del modelo
    let fy = this.faceYaw;
    if (this.mode === "slide") fy = Math.atan2(this.slideDir.x, this.slideDir.y);
    else if (this.mode === "roll") fy = Math.atan2(this.rollDir.x, this.rollDir.y);
    else if (this.mode === "wallrun") {
      if (this.wallClimb) fy = Math.atan2(-this.wallN.x, -this.wallN.y);
      else fy = Math.atan2(this.vel.x, this.vel.z);
    } else if (this.speed > 1.0) fy = Math.atan2(this.vel.x, this.vel.z);
    this.faceYaw = fy;
  }

  // ------------------------------------------------------------------ colisiones
  private collideH(axis: 0 | 1, d: number, prevGround: boolean) {
    const w = this.world, bx = w.bx, h = this.h;
    const n = w.query(this.pos.x - R, this.pos.y + 0.001, this.pos.z - R, this.pos.x + R, this.pos.y + h, this.pos.z + R, this.q);
    for (let k = 0; k < n; k++) {
      const o = this.q[k] * 6;
      if (!(bx[o] < this.pos.x + R && bx[o + 3] > this.pos.x - R && bx[o + 2] < this.pos.z + R && bx[o + 5] > this.pos.z - R && bx[o + 1] < this.pos.y + h && bx[o + 4] > this.pos.y + 0.001)) continue;
      const top = bx[o + 4];
      const rel = top - this.pos.y;
      if (rel <= STEP && prevGround && this.mode !== "wallrun") {
        if (!w.overlaps(this.pos.x - R, top + 0.001, this.pos.z - R, this.pos.x + R, top + h, this.pos.z + R)) {
          this.pos.y = top;
          continue;
        }
      }
      let nx = 0, nz = 0;
      if (axis === 0) {
        const dir = d > 0 ? -1 : d < 0 ? 1 : this.pos.x < (bx[o] + bx[o + 3]) / 2 ? -1 : 1;
        this.pos.x = dir < 0 ? bx[o] - R - 0.001 : bx[o + 3] + R + 0.001;
        if ((dir < 0 && this.vel.x > 0) || (dir > 0 && this.vel.x < 0)) this.vel.x = 0;
        nx = dir;
      } else {
        const dir = d > 0 ? -1 : d < 0 ? 1 : this.pos.z < (bx[o + 2] + bx[o + 5]) / 2 ? -1 : 1;
        this.pos.z = dir < 0 ? bx[o + 2] - R - 0.001 : bx[o + 5] + R + 0.001;
        if ((dir < 0 && this.vel.z > 0) || (dir > 0 && this.vel.z < 0)) this.vel.z = 0;
        nz = dir;
      }
      if (this.hitIds.length < 6) { this.hitIds.push(this.q[k]); this.hitNx.push(nx); this.hitNz.push(nz); }
    }
  }

  private moveY(dy: number, snap: boolean): boolean {
    const w = this.world, bx = w.bx, h = this.h;
    const prevY = this.pos.y;
    this.pos.y += dy;
    let landed = false;
    if (this.pos.y <= 0) { this.pos.y = 0; if (this.vel.y < 0) this.vel.y = 0; landed = true; }
    const n = w.query(this.pos.x - R, this.pos.y, this.pos.z - R, this.pos.x + R, this.pos.y + h, this.pos.z + R, this.q);
    let best = -1e9;
    for (let k = 0; k < n; k++) {
      const o = this.q[k] * 6;
      if (dy <= 0) {
        if (prevY >= bx[o + 4] - 0.1 && bx[o + 4] > best) best = bx[o + 4];
      } else if (prevY + h <= bx[o + 1] + 0.1) {
        this.pos.y = bx[o + 1] - h; this.vel.y = 0;
      }
    }
    if (best > -1e8) { this.pos.y = Math.max(this.pos.y, best); if (this.vel.y < 0) this.vel.y = 0; landed = true; }
    if (!landed && snap && dy <= 0) {
      // pegarse al suelo al bajar escaleras
      const m = w.query(this.pos.x - R, this.pos.y - 0.55, this.pos.z - R, this.pos.x + R, this.pos.y + 0.001, this.pos.z + R, this.q);
      let top = -1e9;
      for (let k = 0; k < m; k++) {
        const t = bx[this.q[k] * 6 + 4];
        if (t <= this.pos.y + 0.001 && t > top) top = t;
      }
      if (this.pos.y < 0.55 && top < 0) top = 0;
      if (top > -1e8) { this.pos.y = top; if (this.vel.y < 0) this.vel.y = 0; landed = true; }
    }
    return landed;
  }

  // ------------------------------------------------------------------ trepar / vault
  private tryMantle(wx: number, wz: number, hasInput: boolean) {
    if (this.mantleCd > 0 || this.hitIds.length === 0 || !hasInput) return;
    if (this.mode === "move" && this.stagger > 0) return;
    const bx = this.world.bx;
    for (let k = 0; k < this.hitIds.length; k++) {
      const nx = this.hitNx[k], nz = this.hitNz[k];
      const into = -(wx * nx + wz * nz);
      if (into < 0.4) continue;
      const o = this.hitIds[k] * 6;
      const top = bx[o + 4];
      const rel = top - this.pos.y;
      const maxRel = this.onGround ? 1.65 : 2.35;
      if (rel < STEP + 0.05 || rel > maxRel) continue;
      let tx = this.pos.x - nx * (R + 0.3), tz = this.pos.z - nz * (R + 0.3);
      if (Math.abs(nx) > 0.5 && bx[o + 3] - bx[o] < 1.3) tx = (bx[o] + bx[o + 3]) / 2;
      if (Math.abs(nz) > 0.5 && bx[o + 5] - bx[o + 2] < 1.3) tz = (bx[o + 2] + bx[o + 5]) / 2;
      if (this.world.overlaps(tx - R, top + 0.03, tz - R, tx + R, top + H_STAND, tz + R)) continue;
      // columna libre sobre la posición actual
      if (this.world.overlaps(this.pos.x - R, this.pos.y + this.h, this.pos.z - R, this.pos.x + R, top + H_STAND, this.pos.z + R)) continue;
      this.mode = "mantle";
      this.mStart.copy(this.pos);
      this.mTarget.set(tx, top, tz);
      this.mantleHigh = rel > 1.15;
      this.mDur = this.mantleHigh ? 0.62 : 0.45;
      this.mantleP = 0;
      this.mEntry = Math.max(this.speedBefore, 4);
      this.mDir.set(-nx, -nz);
      this.wallN.set(nx, nz);
      this.vel.set(0, 0, 0);
      this.h = H_STAND; this.crouching = false;
      this.onGround = false;
      this.onEvent("mantle");
      return;
    }
  }

  private updateMantle(dt: number) {
    this.mantleP = Math.min(1, this.mantleP + dt / this.mDur);
    const p = this.mantleP;
    const up = Math.min(1, p / 0.62);
    const fw = Math.max(0, (p - 0.5) / 0.5);
    const e = (t: number) => t * t * (3 - 2 * t);
    this.pos.x = this.mStart.x + (this.mTarget.x - this.mStart.x) * e(fw);
    this.pos.z = this.mStart.z + (this.mTarget.z - this.mStart.z) * e(fw);
    this.pos.y = this.mStart.y + (this.mTarget.y - this.mStart.y) * e(up);
    this.world.contain(this.pos, null, R);
    this.faceYaw = Math.atan2(this.mDir.x, this.mDir.y);
    this.speed = 0;
    if (p >= 1) {
      this.mode = "move";
      this.pos.copy(this.mTarget);
      this.world.contain(this.pos, null, R);
      this.onGround = true;
      const s = Math.min(this.mEntry * 0.8, 7.0);
      this.vel.set(this.mDir.x * s, -2, this.mDir.y * s);
      this.mantleCd = 0.3;
      this.landT = 0.2; this.landImpact = 0;
    }
  }

  // ------------------------------------------------------------------ carrera en pared
  private tryWallrun(inp: Inp, fwdX: number, fwdZ: number, rgtX: number, rgtZ: number) {
    if (this.wallCd > 0 || inp.f < 0.1 || this.hitIds.length === 0 || this.vel.y < -10) return;
    const bx = this.world.bx;
    for (let k = 0; k < this.hitIds.length; k++) {
      const o = this.hitIds[k] * 6;
      if (bx[o + 4] < this.pos.y + 2.6) continue; // pared lo bastante alta
      if (bx[o + 3] - bx[o] < 0.9 && bx[o + 5] - bx[o + 2] < 0.9) continue; // columna fina
      const nx = this.hitNx[k], nz = this.hitNz[k];
      const facing = -(fwdX * nx + fwdZ * nz);
      if (facing < 0.55 && this.speedBefore < 3.8) continue;
      this.mode = "wallrun";
      this.wallN.set(nx, nz);
      this.wallT = 0; this.noHitT = 0;
      this.wallClimb = facing > 0.55;
      this.wallSpeed = Math.max(this.speedBefore, 7.0);
      this.wallSide = -(nx * rgtX + nz * rgtZ) > 0 ? 1 : -1;
      return;
    }
  }

  private updateWallrun(dt: number, inp: Inp, fwdX: number, fwdZ: number, rgtX: number, rgtZ: number, wx: number, wz: number) {
    this.wallT += dt;
    // ¿seguimos tocando la pared? (los golpes del frame anterior ya no valen: usamos el empuje constante)
    const nx = this.wallN.x, nz = this.wallN.y;
    const touching = this.world.overlaps(this.pos.x - R - 0.12, this.pos.y + 0.5, this.pos.z - R - 0.12, this.pos.x + R + 0.12, this.pos.y + 1.6, this.pos.z + R + 0.12);
    if (touching) this.noHitT = 0; else this.noHitT += dt;
    const facing = -(fwdX * nx + fwdZ * nz);
    this.wallClimb = facing > 0.55;
    this.wallSide = -(nx * rgtX + nz * rgtZ) > 0 ? 1 : -1;

    const end = (cd = 0.35) => { this.mode = "move"; this.wallCd = cd; };
    if (this.onGround) { end(); return; }
    if (this.jumpBuf > 0) {
      this.jumpBuf = 0;
      if (this.wallClimb) { this.vel.set(nx * 7.0 + wx * 2.0, 8.8, nz * 7.0 + wz * 2.0); }
      else {
        const dot = fwdX * nx + fwdZ * nz;
        const tx = fwdX - nx * dot, tz = fwdZ - nz * dot;
        const tl = Math.hypot(tx, tz) || 1;
        const sp = Math.max(this.wallSpeed, 7) * 0.9;
        this.vel.set(nx * 5.8 + (tx / tl) * sp, 8.6, nz * 5.8 + (tz / tl) * sp);
      }
      this.jumped = true;
      this.onEvent("walljump");
      end(0.4);
      return;
    }
    if (this.noHitT > 0.16 || inp.f < 0.1) { end(); return; }

    if (this.wallClimb) {
      if (this.wallT > 0.9) { end(0.5); return; }
      this.vel.x = -nx * 1.6; this.vel.z = -nz * 1.6;
      this.vel.y = 6.4 * Math.max(0.05, 1 - this.wallT / 0.9);
    } else {
      if (this.wallT > 1.8) { end(0.5); return; }
      const dot = fwdX * nx + fwdZ * nz;
      let tx = fwdX - nx * dot, tz = fwdZ - nz * dot;
      const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
      this.wallSpeed = Math.max(6, this.wallSpeed - 0.8 * dt);
      this.vel.x = tx * this.wallSpeed - nx * 1.6; this.vel.z = tz * this.wallSpeed - nz * 1.6;
      this.vel.y = this.wallT < 0.18 ? Math.max(this.vel.y, 2.6) : this.vel.y - 5.5 * dt;
    }
  }
}

