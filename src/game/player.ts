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
const BIKE_R = 0.4;      // radio de colisión de la bici (más ancha que a pie: manillar y ruedas)
const BIKE_STEP = 0.1;   // solo baches: ni peldaños ni bordillos altos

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
  /** Salto rápido sobre un obstáculo bajo (conserva el impulso); si es false y mode === "mantle" es una trepa. */
  vault = false;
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

  // bicicleta (cuando `riding`, la física de a pie no corre: ver updateBike)
  riding = false;
  /** 0→1 al subir: el cuerpo camina hasta el sillín y la bici ya no se mueve sola hasta llegar. */
  rideT = 1;
  /** Rumbo de la bici (mismo criterio que faceYaw: avanza hacia (sin, cos)). */
  heading = 0;
  /** Velocidad con signo a lo largo del rumbo (m/s). */
  bv = 0;
  /** Dirección suavizada (−1…1, + = derecha) e inclinación visual de la bici (rad, + = hacia la derecha). */
  steer = 0;
  lean = 0;
  /** Ángulos de la rueda y de la biela (rad) y estado de pedaleo / freno, para la animación y el sonido. */
  wheel = 0;
  crank = 0;
  pedalling = false;
  braking = false;

  onEvent: (e: PEvent, v?: number) => void = () => {};

  private world: World;
  private q: number[] = [];
  private coyote = 0;
  private jumpBuf = 0;
  private intentT = 0; // el jugador acaba de pulsar saltar: autoriza trepar/saltar un borde aunque suelte el botón un instante
  private crouchBuf = 0;
  private wallCd = 0;
  private mantleCd = 0;
  private kickCd = 0;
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
  readonly wallN = new THREE.Vector2(); // normal (x, z) de la pared que se toca (la bufanda no la atraviesa)
  private tmpN = new THREE.Vector2();
  private wallDir = new THREE.Vector2(); // sentido de la carrera a lo largo de la pared (conserva el impulso de entrada)
  private wallT = 0;
  private noHitT = 0;
  private wallSpeed = 0;
  private lastStepHalf = 0;
  // bicicleta: radio de colisión y escalón máximo propios (la bici no sube peldaños)
  private rad = R;
  private step = STEP;
  private mFrom = new THREE.Vector2();
  private mTo = new THREE.Vector2();
  private revT = 0;
  private bumpCd = 0;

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
    this.riding = false; this.rad = R; this.step = STEP; this.bv = 0; this.lean = 0; this.pedalling = false; this.braking = false;
  }

  // ------------------------------------------------------------------ bicicleta
  /** Sube a la bici aparcada en (x, z) con ese rumbo: el cuerpo camina hasta el sillín en ~0,45 s. */
  mount(x: number, z: number, heading: number, parkedLean: number) {
    this.mFrom.set(this.pos.x, this.pos.z); this.mTo.set(x, z);
    this.riding = true; this.rideT = 0;
    this.heading = heading; this.faceYaw = heading;
    this.bv = 0; this.steer = 0; this.lean = parkedLean; this.revT = 0; this.bumpCd = 0;
    this.pedalling = false; this.braking = false;
    this.mode = "move"; this.crouching = false; this.h = H_STAND; this.sprinting = false;
    this.vel.set(0, -2, 0); this.speed = 0;
    this.rad = BIKE_R; this.step = BIKE_STEP;
  }
  /**
   * Baja de la bici: devuelve al jugador a pie en el primer hueco libre junto a ella (izquierda, derecha, detrás, delante; si no, encima).
   * La bici se queda donde estaba: quien llama guarda su posición ANTES de bajar. Se conserva un poco del impulso.
   */
  dismount() {
    const d = Math.sin(this.heading), e = Math.cos(this.heading), cx = this.pos.x, cz = this.pos.z, keep = this.bv;
    this.riding = false; this.rad = R; this.step = STEP; this.rideT = 1;
    this.pedalling = false; this.braking = false; this.lean = 0; this.steer = 0; this.bv = 0;
    const w = this.world;
    for (const [ox, oz] of [[e, -d], [-e, d], [-d, -e], [d, e]]) { // izquierda del rumbo, derecha, atrás, delante
      const x = cx + ox * 0.95, z = cz + oz * 0.95;
      if (Math.abs(x) < 1150 && Math.abs(z) < 1150 && !w.overlaps(x - R, this.pos.y + 0.05, z - R, x + R, this.pos.y + H_STAND, z + R)) { this.pos.x = x; this.pos.z = z; break; }
    }
    this.mode = "move"; this.crouching = false; this.h = H_STAND; this.onGround = true; this.stagger = 0;
    const k = Math.min(Math.abs(keep), 4) * Math.sign(keep) * 0.5;
    this.vel.set(d * k, -2, e * k);
    this.speed = Math.abs(k);
    this.faceYaw = this.heading;
    this.mantleCd = 0.1;
  }
  /** ¿Puede subirse ahora? (a pie, en el suelo, sin tropiezo ni acrobacia en curso). */
  get canRide() { return !this.riding && this.mode === "move" && this.onGround && this.stagger <= 0; }

  private canStand() {
    return !this.world.overlaps(this.pos.x - R, this.pos.y + H_LOW, this.pos.z - R, this.pos.x + R, this.pos.y + H_STAND, this.pos.z + R);
  }

  update(dtRaw: number, inp: Inp) {
    const dt = Math.min(dtRaw, 0.05);
    if (this.riding) { this.updateBike(dt, inp); return; }
    const sinY = Math.sin(inp.yaw), cosY = Math.cos(inp.yaw);
    const fwdX = -sinY, fwdZ = -cosY, rgtX = cosY, rgtZ = -sinY;
    let wx = fwdX * inp.f + rgtX * inp.r, wz = fwdZ * inp.f + rgtZ * inp.r;
    const wl = Math.hypot(wx, wz);
    if (wl > 1) { wx /= wl; wz /= wl; }
    const hasInput = wl > 0.05;

    this.coyote -= dt; this.jumpBuf -= dt; this.intentT -= dt; this.crouchBuf -= dt; this.wallCd -= dt; this.mantleCd -= dt; this.kickCd -= dt;
    this.stagger -= dt; this.landT += dt;
    if (inp.jumpPressed) { this.jumpBuf = 0.18; this.intentT = 0.3; }
    if (inp.jump) this.intentT = Math.max(this.intentT, 0.08);
    if (inp.crouchPressed) this.crouchBuf = 0.4;

    this.speedBefore = Math.hypot(this.vel.x, this.vel.z);
    const wasGround = this.onGround;
    const vyBefore = this.vel.y;

    // ------------------------------------------------ MANTLE: movimiento dirigido
    if (this.mode === "mantle") {
      this.updateMantle(dt);
      return;
    }

    if (this.onGround) { this.coyote = 0.14; this.airT = 0; } else this.airT += dt;

    // ------------------------------------------------ control por modo
    if (this.mode !== "move") this.sprinting = false;
    if (this.mode === "move") {
      this.sprinting = inp.sprint && inp.f > 0.1 && !this.crouching;
      let maxSp = this.sprinting ? 9.6 : 6.4;
      if (this.crouching) maxSp = 2.8;
      if (this.stagger > 0) maxSp *= 0.45;

      if (this.onGround) {
        const hs0 = Math.hypot(this.vel.x, this.vel.z);
        const align = hasInput && hs0 > 0.1 ? (this.vel.x * wx + this.vel.z * wz) / (hs0 * wl) : 0;
        if (hs0 > maxSp + 0.4 && align > 0.2) {
          // impulso acumulado (tras caída, salto de pared, deslizamiento o voltereta): girar REDIRIGE la velocidad y solo se pierde poco a poco
          const k = Math.min(1, 9 * dt), dx = this.vel.x / hs0 + (wx / wl - this.vel.x / hs0) * k, dz = this.vel.z / hs0 + (wz / wl - this.vel.z / hs0) * k;
          const dl = Math.hypot(dx, dz) || 1;
          const hs1 = Math.max(maxSp, hs0 - (2.6 + 2.4 * (1 - align)) * dt);
          this.vel.x = (dx / dl) * hs1; this.vel.z = (dz / dl) * hs1;
        } else {
          const tx = wx * maxSp, tz = wz * maxSp;
          const dx = tx - this.vel.x, dz = tz - this.vel.z;
          const len = Math.hypot(dx, dz);
          const acc = (hasInput ? 52 : 36) * dt;
          if (len <= acc) { this.vel.x = tx; this.vel.z = tz; } else { this.vel.x += (dx / len) * acc; this.vel.z += (dz / len) * acc; }
        }
      } else if (hasInput) {
        const hs0 = Math.hypot(this.vel.x, this.vel.z);
        this.vel.x += wx * 15 * dt; this.vel.z += wz * 15 * dt;
        const hs1 = Math.hypot(this.vel.x, this.vel.z);
        const cap = Math.max(hs0, maxSp);
        if (hs1 > cap) { this.vel.x *= cap / hs1; this.vel.z *= cap / hs1; }
      }

      // agacharse / deslizar
      const hs = Math.hypot(this.vel.x, this.vel.z);
      if (this.onGround && inp.crouchPressed && hs > 5.8 && this.stagger <= 0) {
        this.startSlide(hs);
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
        this.vel.y -= G * dt * (this.vel.y > 0 && !inp.jump && this.jumped ? 2.0 : inp.jump && Math.abs(this.vel.y) < 1.8 ? 0.82 : 1);
        if (this.vel.y < -62) this.vel.y = -62;
      } else {
        this.vel.y = -2;
        this.jumped = false;
      }
    } else if (this.mode === "slide") {
      this.slideT += dt;
      this.slideSpeed = Math.max(0, this.slideSpeed * Math.exp(-0.62 * dt) - 1.4 * dt);
      if (hasInput) {
        this.slideDir.x += (wx - this.slideDir.x) * 2.2 * dt; this.slideDir.y += (wz - this.slideDir.y) * 2.2 * dt;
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
      this.rollSpeed = Math.max(4.8, this.rollSpeed - 3.0 * dt);
      if (hasInput) { this.rollDir.x += (wx - this.rollDir.x) * 1.8 * dt; this.rollDir.y += (wz - this.rollDir.y) * 1.8 * dt; this.rollDir.normalize(); }
      this.vel.x = this.rollDir.x * this.rollSpeed; this.vel.z = this.rollDir.y * this.rollSpeed;
      this.vel.y = this.onGround ? -2 : this.vel.y - G * dt;
      if (this.rollP >= 1 || (this.rollP > 0.45 && this.jumpBuf > 0)) {
        this.mode = "move";
        if (this.canStand() && !inp.crouch) { this.h = H_STAND; this.crouching = false; } else { this.crouching = true; this.h = H_LOW; }
        if (this.jumpBuf > 0 && this.onGround && !this.crouching) {
          this.vel.y = JUMP; this.onGround = false; this.jumpBuf = 0; this.jumped = true; this.onEvent("jump");
        }
      }
    } else if (this.mode === "wallrun") {
      this.updateWallrun(dt, inp, fwdX, fwdZ, wx, wz);
    }

    // ------------------------------------------------ integración con colisión (sub-pasos)
    // (hasta aquí los golpes son los del frame anterior: sirven para decidir si SALTAR trepa o salta de la pared)
    this.hitIds.length = 0; this.hitNx.length = 0; this.hitNz.length = 0;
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
      this.world.contain(this.pos, this.vel, this.rad); // límite del mapa: a ninguna altura se puede cruzar el plano interior del muro
    }
    this.onGround = landed;
    if (landed && this.vel.y > 0) this.vel.y = 0;

    // ------------------------------------------------ eventos tras el movimiento
    this.speed = Math.hypot(this.vel.x, this.vel.z);

    if (!wasGround && this.onGround && this.mode !== "wallrun") {
      const impact = -vyBefore;
      this.landT = 0; this.landImpact = impact;
      const hsL = Math.hypot(this.vel.x, this.vel.z);
      if (impact > 5.8 && this.mode === "move" && (this.crouchBuf > 0 || inp.crouch)) {
        this.mode = "roll"; this.rollP = 0;
        if (hsL > 1.5) this.rollDir.set(this.vel.x / hsL, this.vel.z / hsL); else if (hasInput) this.rollDir.set(wx, wz); else this.rollDir.set(fwdX, fwdZ);
        this.rollSpeed = Math.max(hsL * 0.97, 6.8);
        this.h = H_LOW; this.crouching = false;
        this.onEvent("roll");
      } else if (impact > 2.5 && this.mode === "move" && this.crouchBuf > 0 && hsL > 5.8 && this.stagger <= 0) {
        this.startSlide(hsL); // aterrizar en carrera con «deslizar» pulsado: se convierte en slide sin perder velocidad
        this.onEvent("land", impact);
      } else if (this.mode === "move") {
        if (impact > 17) {
          this.stagger = 0.6; this.vel.x *= 0.35; this.vel.z *= 0.35;
          this.onEvent("stagger", impact);
        } else if (impact > 9 && this.jumpBuf <= 0) { const f = 0.9 - 0.14 * Math.min(1, (impact - 9) / 8); this.vel.x *= f; this.vel.z *= f; } // saltar al caer encadena sin penalización
        if (impact > 3.5) this.onEvent("land", impact);
      }
    }

    if (this.mode === "move" || this.mode === "wallrun") this.tryMantle(wx, wz, hasInput, inp.jump || this.intentT > 0);
    if (this.mode === "move" && !this.onGround) this.tryWall(inp, fwdX, fwdZ);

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
    const w = this.world, bx = w.bx, h = this.h, R = this.rad;
    const n = w.query(this.pos.x - R, this.pos.y + 0.001, this.pos.z - R, this.pos.x + R, this.pos.y + h, this.pos.z + R, this.q);
    for (let k = 0; k < n; k++) {
      const o = this.q[k] * 6;
      if (!(bx[o] < this.pos.x + R && bx[o + 3] > this.pos.x - R && bx[o + 2] < this.pos.z + R && bx[o + 5] > this.pos.z - R && bx[o + 1] < this.pos.y + h && bx[o + 4] > this.pos.y + 0.001)) continue;
      const top = bx[o + 4];
      const rel = top - this.pos.y;
      if (rel <= this.step && prevGround && this.mode !== "wallrun") {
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
    const w = this.world, bx = w.bx, h = this.h, R = this.rad;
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

  // ------------------------------------------------------------------ bicicleta
  /**
   * Ir en bici: W / stick adelante = pedalear (acelera poco a poco hacia la velocidad de crucero; SPRINT = pedalear fuerte), S / C / stick atrás = frenar
   * (ya parada, S mantenida da marcha atrás lenta), A D = girar (la bici se inclina; parada gira muy poco, para poder despegarse de un muro). Sin saltos,
   * trepas ni paredes. Colisión: la misma del jugador (cápsula más ancha, sin peldaños); contra un muro pierde velocidad en vez de quedarse empujando.
   */
  private updateBike(dt: number, inp: Inp) {
    this.stagger -= dt; this.landT += dt; this.mantleCd -= dt; this.bumpCd -= dt;
    this.mode = "move"; this.sprinting = false; this.crouching = false; this.h = H_STAND; this.jumped = false;
    if (this.rideT < 1) { // subiendo: el cuerpo camina hasta el sillín (la bici espera quieta)
      this.rideT = Math.min(1, this.rideT + dt / 0.45);
      const e = this.rideT * this.rideT * (3 - 2 * this.rideT);
      this.pos.x = this.mFrom.x + (this.mTo.x - this.mFrom.x) * e; this.pos.z = this.mFrom.y + (this.mTo.y - this.mFrom.y) * e;
      this.world.contain(this.pos, null, this.rad);
      this.vel.set(0, -2, 0); this.speed = 0; this.onGround = true;
      this.faceYaw = this.heading;
      this.lean += (0 - this.lean) * (1 - Math.exp(-5 * dt));
      return;
    }
    const ground = this.onGround;
    const vyBefore = this.vel.y;
    let v = this.bv;
    const th = Math.max(0, inp.f), brake = Math.max(0, -inp.f, inp.crouch ? 1 : 0);
    const full = inp.sprint ? 11.5 : 8.2, cap = full * Math.min(1, th * 1.1);
    const roll = 0.25 + 0.006 * v * v; // resistencia a la rodadura + aire (m/s²)
    this.pedalling = false; this.braking = false;
    if (ground) {
      if (brake > 0.05 && v > 0.05) { // frenar
        v = Math.max(0, v - (2.5 + 7.5 * Math.min(1, brake)) * (0.55 + 0.45 * Math.min(1, v / 4)) * dt);
        this.braking = true; this.revT = 0;
      } else if (th > 0.05 && v < cap) { // pedalear: aproximación suave a la velocidad objetivo (poco a poco)
        const pulse = 0.72 + 0.55 * Math.abs(Math.sin(this.crank)); // empuje por pedalada: fuerte en la bajada del pedal, suave entre pedaladas
        v += Math.min((cap - v) * (inp.sprint ? 0.5 : 0.65), inp.sprint ? 3.0 : 2.4) * pulse * dt;
        this.pedalling = true; this.revT = 0;
      } else if (v > 0) { // rueda libre
        v = Math.max(0, v - roll * dt);
        if (th > 0.05 && v <= cap + 0.05) this.pedalling = true;
        this.revT = 0;
      }
      // marcha atrás lenta: solo parada del todo y con ATRÁS mantenido un instante
      if (inp.f < -0.3 && v <= 0.05) { this.revT += dt; if (this.revT > 0.3) v = Math.max(-1.6, v - 2.0 * dt); }
      else if (v < 0) v = Math.min(0, v + 3.0 * dt);
      if (inp.f >= -0.3 && v >= 0) this.revT = 0;
    }
    // giro: más ágil despacio, más abierto a velocidad; parada casi no gira (paso a paso)
    const av = Math.abs(v);
    this.steer += (inp.r - this.steer) * (1 - Math.exp(-7 * dt));
    const omega = this.steer * (2.1 / (1 + 0.24 * av)) * (0.25 + 0.75 * Math.min(1, av / 0.8)); // + = derecha
    this.heading -= omega * (v < -0.1 ? -1 : 1) * dt;
    const lt = Math.max(-0.45, Math.min(0.45, Math.atan((v * omega) / 9.81) * 0.8)) + (av < 0.35 && !this.pedalling && v > -0.05 ? -0.07 : 0); // parada, la bici se recarga hacia el pie de apoyo (izquierda)
    const wob = av > 0.2 && av < 2.2 ? Math.sin(this.wheel * 2.4) * 0.02 * (1 - av / 2.2) : 0; // balanceo natural a paso lento
    this.lean += (lt + wob - this.lean) * (1 - Math.exp(-6 * dt));
    const dx = Math.sin(this.heading), dz = Math.cos(this.heading);
    this.vel.x = dx * v; this.vel.z = dz * v;
    this.vel.y = ground ? -2 : Math.max(-62, this.vel.y - G * dt);

    // integración con colisión (sub-pasos, igual que a pie)
    const sx = this.pos.x, sz = this.pos.z;
    const steps = Math.max(1, Math.ceil(dt / 0.01)), sd = dt / steps;
    let landed = false;
    for (let s = 0; s < steps; s++) {
      const gnd = ground || landed;
      this.pos.x += this.vel.x * sd; this.collideH(0, this.vel.x * sd, gnd);
      this.pos.z += this.vel.z * sd; this.collideH(1, this.vel.z * sd, gnd);
      landed = this.moveY(this.vel.y * sd, ground) || landed;
      this.world.contain(this.pos, this.vel, this.rad);
    }
    this.onGround = landed;
    if (landed && this.vel.y > 0) this.vel.y = 0;
    // lo que de verdad avanzó a lo largo del rumbo: un muro de frente la detiene; rozarlo en ángulo conserva la parte que desliza
    const along = ((this.pos.x - sx) * dx + (this.pos.z - sz) * dz) / dt;
    const lost = v > 0 ? v - Math.max(0, along) : v < 0 ? Math.min(0, along) - v : 0;
    if (lost > 0.01) {
      if (lost > 4 && this.bumpCd <= 0) { this.bumpCd = 0.35; this.onEvent("land", lost * 0.9); }
      v = v > 0 ? Math.max(0, Math.min(v, along)) : Math.min(0, Math.max(v, along));
    }
    this.bv = v;
    this.vel.x = dx * v; this.vel.z = dz * v;
    this.speed = Math.abs(v);
    if (!ground && this.onGround && vyBefore < -3.5) { this.landT = 0; this.landImpact = -vyBefore; this.onEvent("land", -vyBefore); }

    // animación: rueda ligada a la velocidad; biela ligada a ella al pedalear y, en rueda libre, se detiene con los pedales a nivel
    this.wheel += (v / 0.34) * dt;
    // pedaleo hacia DELANTE como en la realidad: arriba el pedal avanza, abajo retrocede (la biela gira en sentido contrario al avance)
    if (this.pedalling && v > -0.01) this.crank -= Math.min(13, Math.max(1.6, v / (0.34 * 2.6))) * dt; // cadencia real ligada a la velocidad
    else {
      const lvl = Math.floor((this.crank - Math.PI / 2) / Math.PI) * Math.PI + Math.PI / 2;
      this.crank = Math.max(lvl, this.crank - 5 * dt);
    }
    this.faceYaw = this.heading;
  }

  private startSlide(hs: number) {
    this.mode = "slide";
    this.slideT = 0;
    this.slideDir.set(this.vel.x / hs, this.vel.z / hs);
    this.slideSpeed = Math.min(Math.max(hs, 8) * 1.12, 13);
    this.h = H_LOW; this.crouching = false;
    this.onEvent("slide");
  }

  // ------------------------------------------------------------------ trepar / vault (solo con SALTAR pulsado o recién pulsado: nunca por sí solo)
  /** Busca un borde alcanzable entre los golpes del frame. Devuelve el índice del golpe o -1; `out` recibe (tx, top, tz). */
  private findLedge(wx: number, wz: number, out: THREE.Vector3): number {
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
      out.set(tx, top, tz);
      return k;
    }
    return -1;
  }

  private tryMantle(wx: number, wz: number, hasInput: boolean, intent: boolean) {
    if (this.mantleCd > 0 || this.hitIds.length === 0 || !hasInput || !intent) return;
    if (this.mode === "move" && this.stagger > 0) return;
    const k = this.findLedge(wx, wz, this.mTarget);
    if (k < 0) return;
    const rel = this.mTarget.y - this.pos.y;
    const entry = Math.max(this.speedBefore, 4);
    this.mode = "mantle";
    this.mStart.copy(this.pos);
    this.vault = rel <= 1.2 && entry >= 5.5; // obstáculo bajo a buena velocidad: salto limpio sin parar
    this.mantleHigh = !this.vault && rel > 1.15;
    this.mDur = this.vault ? 0.3 : this.mantleHigh ? 0.55 : 0.4;
    this.mantleP = 0;
    this.mEntry = entry;
    this.mDir.set(-this.hitNx[k], -this.hitNz[k]);
    this.wallN.set(this.hitNx[k], this.hitNz[k]);
    this.vel.set(0, 0, 0);
    this.h = H_STAND; this.crouching = false;
    this.onGround = false;
    this.jumpBuf = 0; this.intentT = 0;
    this.onEvent("mantle");
  }

  private updateMantle(dt: number) {
    this.mantleP = Math.min(1, this.mantleP + dt / this.mDur);
    const p = this.mantleP;
    const up = Math.min(1, p / (this.vault ? 0.55 : 0.62));
    const fw = Math.max(0, (p - (this.vault ? 0.12 : 0.45)) / (this.vault ? 0.88 : 0.55));
    const e = (t: number) => t * t * (3 - 2 * t);
    this.pos.x = this.mStart.x + (this.mTarget.x - this.mStart.x) * e(fw);
    this.pos.z = this.mStart.z + (this.mTarget.z - this.mStart.z) * e(fw);
    this.pos.y = this.mStart.y + (this.mTarget.y - this.mStart.y) * e(up) + (this.vault ? 0.18 * Math.sin(p * Math.PI) : 0);
    this.world.contain(this.pos, null, R);
    this.faceYaw = Math.atan2(this.mDir.x, this.mDir.y);
    this.speed = this.vault ? this.mEntry * 0.8 : 0;
    if (p >= 1) {
      this.mode = "move";
      this.pos.copy(this.mTarget);
      this.world.contain(this.pos, null, R);
      this.onGround = true;
      const s = this.vault ? Math.min(Math.max(this.mEntry * 0.95, 5.5), 9.4) : Math.min(this.mEntry * 0.85, 7.5);
      this.vel.set(this.mDir.x * s, -2, this.mDir.y * s);
      this.mantleCd = this.vault ? 0.1 : 0.2;
      this.landT = 0.2; this.landImpact = 0;
      this.vault = false;
    }
  }

  // ------------------------------------------------------------------ pared: carrera, trepa y salto
  private tallWall(k: number): boolean {
    const bx = this.world.bx, o = this.hitIds[k] * 6;
    if (bx[o + 4] < this.pos.y + 2.6) return false; // pared lo bastante alta
    return !(bx[o + 3] - bx[o] < 0.9 && bx[o + 5] - bx[o + 2] < 0.9); // columna fina no
  }

  /** Pared alta a ≤ 28 cm de los costados (aunque no se esté empujando contra ella): normal horizontal en `out`. */
  private probeWall(out: THREE.Vector2): boolean {
    const w = this.world, bx = w.bx, m = 0.28, x = this.pos.x, y = this.pos.y, z = this.pos.z;
    const n = w.query(x - R - m, y + 0.4, z - R - m, x + R + m, y + 1.4, z + R + m, this.q);
    let best = m + 1e-3, found = false;
    for (let k = 0; k < n; k++) {
      const o = this.q[k] * 6;
      if (bx[o + 4] < y + 2.6 || (bx[o + 3] - bx[o] < 0.9 && bx[o + 5] - bx[o + 2] < 0.9)) continue;
      const zOv = z + R > bx[o + 2] && z - R < bx[o + 5], xOv = x + R > bx[o] && x - R < bx[o + 3];
      if (zOv) {
        const gp = x - R - bx[o + 3], gn = bx[o] - (x + R);
        if (gp > -0.05 && gp < best) { best = gp; out.set(1, 0); found = true; }
        if (gn > -0.05 && gn < best) { best = gn; out.set(-1, 0); found = true; }
      }
      if (xOv) {
        const gp = z - R - bx[o + 5], gn = bx[o + 2] - (z + R);
        if (gp > -0.05 && gp < best) { best = gp; out.set(0, 1); found = true; }
        if (gn > -0.05 && gn < best) { best = gn; out.set(0, -1); found = true; }
      }
    }
    return found;
  }

  private tryWall(inp: Inp, fwdX: number, fwdZ: number) {
    // patada de pared: SALTAR recién pulsado junto a una pared alta en el aire (también al caer rápido o sin avanzar): el jugador elige hacia dónde
    if (this.jumpBuf > 0 && this.kickCd <= 0) {
      let found = false, nx = 0, nz = 0;
      for (let k = 0; k < this.hitIds.length && !found; k++) if (this.tallWall(k)) { found = true; nx = this.hitNx[k]; nz = this.hitNz[k]; }
      if (!found && this.probeWall(this.tmpN)) { found = true; nx = this.tmpN.x; nz = this.tmpN.y; }
      if (found) {
        const hl = Math.hypot(fwdX, fwdZ) || 1, away = Math.max(0, fwdX * nx + fwdZ * nz) / hl;
        const vn = this.vel.x * nx + this.vel.z * nz, kx = (this.vel.x - nx * vn) * 0.92, kz = (this.vel.z - nz * vn) * 0.92; // se conserva el impulso lateral
        this.vel.set(kx + nx * 5.4 + fwdX * 2.0 * away, Math.max(8.2, this.vel.y), kz + nz * 5.4 + fwdZ * 2.0 * away);
        this.jumpBuf = 0; this.jumped = true; this.kickCd = 0.35; this.wallCd = 0.3;
        this.onEvent("walljump");
        return;
      }
    }
    if (this.wallCd > 0 || inp.f < 0.1 || this.vel.y < -10) return;
    for (let k = 0; k < this.hitIds.length; k++) {
      if (!this.tallWall(k)) continue;
      const nx = this.hitNx[k], nz = this.hitNz[k];
      const facing = -(fwdX * nx + fwdZ * nz);
      if (facing < 0.55 && this.speedBefore < 3.8) continue;
      this.mode = "wallrun";
      this.wallN.set(nx, nz);
      this.wallT = 0; this.noHitT = 0;
      this.wallClimb = facing > 0.55;
      this.wallSpeed = Math.max(this.speedBefore, 7.0);
      // sentido a lo largo de la pared: el del impulso que traías (o hacia donde miras si venías casi de frente)
      const tx = -nz, tz = nx, vt = this.vel.x * tx + this.vel.z * tz, ft = fwdX * tx + fwdZ * tz;
      const sgn = Math.abs(vt) > 1.5 ? Math.sign(vt) : ft >= 0 ? 1 : -1;
      this.wallDir.set(tx * sgn, tz * sgn);
      this.wallSide = -(nx * -this.wallDir.y + nz * this.wallDir.x) > 0 ? 1 : -1;
      return;
    }
  }

  private updateWallrun(dt: number, inp: Inp, fwdX: number, fwdZ: number, wx: number, wz: number) {
    this.wallT += dt;
    // ¿seguimos tocando la pared? (los golpes del frame anterior ya no valen: usamos el empuje constante)
    const nx = this.wallN.x, nz = this.wallN.y;
    const touching = this.world.overlaps(this.pos.x - R - 0.12, this.pos.y + 0.5, this.pos.z - R - 0.12, this.pos.x + R + 0.12, this.pos.y + 1.6, this.pos.z + R + 0.12);
    if (touching) this.noHitT = 0; else this.noHitT += dt;
    const facing = -(fwdX * nx + fwdZ * nz);
    this.wallClimb = facing > 0.55;
    // mirar a lo largo de la pared en sentido contrario invierte la carrera (decisión del jugador)
    const along = fwdX * this.wallDir.x + fwdZ * this.wallDir.y;
    if (!this.wallClimb && along < -0.45) { this.wallDir.negate(); this.wallSpeed *= 0.85; }
    this.wallSide = -(nx * -this.wallDir.y + nz * this.wallDir.x) > 0 ? 1 : -1;

    const end = (cd = 0.25) => { this.mode = "move"; this.wallCd = cd; };
    if (this.onGround) { end(); return; }
    if (this.jumpBuf > 0) {
      // en lo alto de la pared con un borde a mano, SALTAR trepa en vez de saltar de la pared
      if (this.wallClimb && this.hitIds.length && this.findLedge(wx, wz, this.mTarget) >= 0) { return; }
      this.jumpBuf = 0;
      if (this.wallClimb) { this.vel.set(nx * 7.0 + wx * 2.0, 8.8, nz * 7.0 + wz * 2.0); }
      else {
        const sp = Math.max(this.wallSpeed, 7) * 0.92;
        const hl = Math.hypot(fwdX, fwdZ) || 1, away = Math.max(0, fwdX * nx + fwdZ * nz) / hl;
        this.vel.set(nx * 5.8 + this.wallDir.x * sp + fwdX * 1.6 * away, 8.6, nz * 5.8 + this.wallDir.y * sp + fwdZ * 1.6 * away);
      }
      this.jumped = true; this.kickCd = 0.3;
      this.onEvent("walljump");
      end(0.3);
      return;
    }
    if (this.noHitT > 0.16 || inp.f < 0.1) { end(); return; }

    if (this.wallClimb) {
      if (this.wallT > 0.9) { end(0.4); return; }
      this.vel.x = -nx * 1.6; this.vel.z = -nz * 1.6;
      this.vel.y = 6.4 * Math.max(0.05, 1 - this.wallT / 0.9);
    } else {
      if (this.wallT > 2.0) { end(0.4); return; }
      this.wallSpeed = Math.max(6, this.wallSpeed - 0.6 * dt);
      this.vel.x = this.wallDir.x * this.wallSpeed - nx * 1.6; this.vel.z = this.wallDir.y * this.wallSpeed - nz * 1.6;
      this.vel.y = this.wallT < 0.18 ? Math.max(this.vel.y, 2.6) : this.vel.y - 5.5 * dt;
    }
  }
}
