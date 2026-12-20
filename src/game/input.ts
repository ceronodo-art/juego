import { prefs, type PadAction } from "./prefs";

/**
 * Estado de entrada unificado (táctil + mando). El teclado y el ratón siguen entrando por el motor exactamente igual que antes;
 * este objeto SOLO añade entradas nuevas y las fusiona sin tocar la física ni las mecánicas.
 *
 * Todo es imperativo y sin asignaciones por evento: los controladores escriben campos numéricos/booleanos y el motor los lee
 * una vez por frame (sin React, sin colas, sin closures).
 */
export interface InputActions {
  camera(): void; env(): void; mute(): void; respawn(): void; pause(): void; resume(): void; jump(): void; slide(): void; interact(): void;
}
export type HapticKind = "jump" | "land" | "wall" | "discover" | "tap";

/** Bits del contexto que el motor publica para resaltar (nunca ejecutar) la acción disponible. */
export const CTX_WALL = 1, CTX_FALL = 2, CTX_RUN = 4;

const TOUCH_BASE = 0.0055; // rad por píxel con sensibilidad 1 (el ratón de PC usa 0.0022 y no se toca)

export class InputHub {
  // ---- movimiento analógico (−1…1)
  touchF = 0; touchR = 0; padF = 0; padR = 0;
  touchSprint = false; padSprint = false;
  // ---- botones: «held» + «pressed» con latch (un toque más corto que un frame no se pierde)
  touchJumpDown = false; touchCrouchDown = false; padJumpDown = false; padCrouchDown = false;
  jumpLatch = false; crouchLatch = false;
  // ---- cámara: píxeles acumulados desde el último frame
  lookX = 0; lookY = 0;
  private padLookX = 0; private padLookY = 0;
  private bufX = 0; private bufY = 0;
  dYaw = 0; dPitch = 0; // salida de consumeLook()
  // ---- contexto para la UI
  ctx = 0;
  touchActive = false;
  padConnected = false;
  padName = "";
  padCapture: ((btn: number) => void) | null = null;
  actions: InputActions | null = null;
  onFrame: (() => void) | null = null;

  get jumpHeld() { return this.touchJumpDown || this.padJumpDown || this.jumpLatch; }
  get crouchHeld() { return this.touchCrouchDown || this.padCrouchDown || this.crouchLatch; }

  /** Convierte los píxeles acumulados en incrementos de yaw/pitch (rad) con aceleración y suavizado conservando el recorrido total. */
  consumeLook(dt: number) {
    const t = prefs.touch;
    let rx = this.lookX, ry = this.lookY;
    this.lookX = 0; this.lookY = 0;
    if (rx !== 0 || ry !== 0 || this.bufX !== 0 || this.bufY !== 0) {
      let gain = 1;
      if (t.accel > 0 && dt > 0) gain += t.accel * Math.min(1.6, Math.hypot(rx, ry) / dt / 1800);
      rx *= TOUCH_BASE * t.sensX * gain; ry *= TOUCH_BASE * t.sensY * gain * (t.invertY ? -1 : 1);
      this.bufX += rx; this.bufY += ry;
      const k = t.smooth > 0 ? 1 - Math.exp(-dt / (t.smooth / 1000)) : 1;
      const ax = this.bufX * k, ay = this.bufY * k;
      this.bufX -= ax; this.bufY -= ay;
      if (Math.abs(this.bufX) < 1e-6) this.bufX = 0;
      if (Math.abs(this.bufY) < 1e-6) this.bufY = 0;
      this.dYaw = -ax; this.dPitch = -ay;
    } else { this.dYaw = 0; this.dPitch = 0; }
    // mando: velocidad angular × dt
    if (this.padLookX !== 0 || this.padLookY !== 0) { this.dYaw -= this.padLookX * dt; this.dPitch -= this.padLookY * dt; }
  }

  clearTransient() {
    this.touchF = this.touchR = this.padF = this.padR = 0;
    this.touchSprint = this.padSprint = false;
    this.touchJumpDown = this.touchCrouchDown = this.padJumpDown = this.padCrouchDown = false;
    this.jumpLatch = this.crouchLatch = false;
    this.lookX = this.lookY = this.bufX = this.bufY = 0; this.padLookX = this.padLookY = 0;
  }

  /** Vibración háptica sutil y opcional (táctil: navigator.vibrate; mando: doble motor). */
  haptic(kind: HapticKind, v = 0) {
    if (this.touchActive && prefs.touch.haptics && typeof navigator.vibrate === "function") {
      try {
        switch (kind) {
          case "jump": navigator.vibrate(7); break;
          case "land": if (v > 4) navigator.vibrate(Math.min(40, 8 + v * 1.6)); break;
          case "wall": navigator.vibrate(10); break;
          case "discover": navigator.vibrate([18, 40, 26]); break;
          case "tap": navigator.vibrate(4); break;
        }
      } catch { /* algunos navegadores lo bloquean sin interacción previa */ }
    }
    if (this.padConnected && prefs.pad.rumble) {
      switch (kind) {
        case "jump": this.rumble(0, 0.25, 70); break;
        case "land": if (v > 4) this.rumble(Math.min(1, v / 18), Math.min(1, v / 25), 40 + Math.min(120, v * 6)); break;
        case "wall": this.rumble(0, 0.3, 80); break;
        case "discover": this.rumble(0.5, 0.8, 260); break;
      }
    }
  }

  // ------------------------------------------------------------------ mando
  private prev = new Uint8Array(24);
  private padIdx = -1;
  private rumbleOk = true;
  attachPad() {
    window.addEventListener("gamepadconnected", this.onPadConn);
    window.addEventListener("gamepaddisconnected", this.onPadDisc);
    this.scanPads();
  }
  detachPad() {
    window.removeEventListener("gamepadconnected", this.onPadConn);
    window.removeEventListener("gamepaddisconnected", this.onPadDisc);
  }
  private onPadConn = (e: GamepadEvent) => { this.padIdx = e.gamepad.index; this.padConnected = true; this.padName = e.gamepad.id; this.prev.fill(0); };
  private onPadDisc = (e: GamepadEvent) => {
    if (e.gamepad.index === this.padIdx) { this.padIdx = -1; this.padConnected = false; this.padName = ""; this.padF = this.padR = 0; this.padJumpDown = this.padCrouchDown = this.padSprint = false; this.padLookX = this.padLookY = 0; this.scanPads(); }
  };
  private scanPads() {
    const g = navigator.getGamepads?.();
    if (!g) return;
    for (const p of g) if (p && p.connected) { this.padIdx = p.index; this.padConnected = true; this.padName = p.id; return; }
  }
  private rumble(strong: number, weak: number, ms: number) {
    if (!this.rumbleOk || this.padIdx < 0) return;
    const p = navigator.getGamepads?.()[this.padIdx] as (Gamepad & { vibrationActuator?: { playEffect?: (t: string, o: object) => Promise<unknown> } }) | null | undefined;
    const a = p?.vibrationActuator;
    if (!a?.playEffect) { this.rumbleOk = false; return; }
    a.playEffect("dual-rumble", { startDelay: 0, duration: ms, strongMagnitude: strong, weakMagnitude: weak }).catch(() => { this.rumbleOk = false; });
  }
  private static dz(x: number, y: number, dz: number, curve: number, out: number[]) {
    const m = Math.hypot(x, y);
    if (m <= dz) { out[0] = 0; out[1] = 0; return; }
    const n = Math.min(1, (m - dz) / (1 - dz)), s = Math.pow(n, curve) / m;
    out[0] = x * s; out[1] = y * s;
  }
  private o = [0, 0];
  /** Sondea el mando (solo si hay uno conectado). Devuelve true si hay alguno. */
  pollPad(dt: number, playing: boolean): boolean {
    if (!this.padConnected) return false;
    const pads = navigator.getGamepads?.();
    const gp = pads && this.padIdx >= 0 ? pads[this.padIdx] : null;
    if (!gp) return false;
    const pp = prefs.pad, o = this.o;
    // stick izquierdo: movimiento analógico real (la física ya admite magnitud < 1)
    InputHub.dz(gp.axes[0] ?? 0, gp.axes[1] ?? 0, pp.deadzone, pp.curve, o);
    this.padR = o[0]; this.padF = -o[1];
    // stick derecho: cámara (velocidad angular)
    InputHub.dz(gp.axes[2] ?? 0, gp.axes[3] ?? 0, pp.deadzone, 1.8, o);
    this.padLookX = o[0] * 3.4 * pp.sensX; this.padLookY = o[1] * 2.6 * pp.sensY * (pp.invertY ? -1 : 1);
    void dt;
    const b = gp.buttons, prev = this.prev, map = pp.map;
    const down = (a: PadAction) => { const i = map[a]; return !!b[i] && (b[i].pressed || b[i].value > 0.5); };
    // captura para remapeo
    const cap = this.padCapture;
    if (cap) {
      for (let i = 0; i < b.length && i < 24; i++) {
        const d = b[i].pressed ? 1 : 0;
        if (d && !prev[i]) { this.padCapture = null; prev[i] = 1; cap(i); break; }
        prev[i] = d;
      }
      return true;
    }
    const edge = (a: PadAction) => { const i = map[a]; const d = down(a) ? 1 : 0; const e = d === 1 && prev[i] === 0; return e; };
    const act = this.actions;
    if (act) {
      if (edge("pause")) { if (playing) act.pause(); else act.resume(); }
      if (playing) {
        if (edge("jump")) act.jump();
        if (edge("slide")) act.slide();
        if (edge("camera")) act.camera();
        if (edge("env")) act.env();
        if (edge("mute")) act.mute();
        if (edge("respawn")) act.respawn();
        if (edge("interact")) act.interact();
      } else if (edge("jump")) act.resume();
    }
    this.padJumpDown = playing && down("jump");
    this.padCrouchDown = playing && down("slide");
    this.padSprint = playing && (down("sprint") || (pp.edgeSprint && Math.hypot(this.padF, this.padR) > 0.97));
    for (let i = 0; i < b.length && i < 24; i++) prev[i] = b[i].pressed ? 1 : 0;
    return true;
  }
}
