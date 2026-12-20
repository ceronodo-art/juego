import "./controls.css";
import { prefs, type BtnId, type BtnPos, type LayoutSet } from "../game/prefs";
import { CTX_FALL, CTX_RUN, CTX_WALL, type InputHub } from "../game/input";

/**
 * Controles táctiles para parkour rápido. 100 % imperativos (DOM + Pointer Events): ni un solo render de React por toque.
 *
 *  · multitouch real: cada dedo se sigue por pointerId (joystick / cámara / botón) y nunca roba ni cancela a otro
 *  · joystick flotante analógico (zona muerta + curva ajustables, base dinámica, sprint al empujar hasta el borde)
 *  · cámara por arrastre: se acumulan píxeles y el motor los consume UNA vez por frame (sin tirones por eventos irregulares)
 *  · botones con zona táctil ~30 % mayor que su dibujo; arrastrar desde SALTAR/DESLIZAR también gira la cámara
 *  · la UI solo RESALTA la acción disponible; nunca ejecuta parkour por el jugador
 */
interface Def { id: BtnId; label: string; icon: string; kind: "hold" | "toggle" | "tap" | "press"; size: number; small?: boolean; fixed?: boolean; alt?: boolean; name: string }
const I = {
  jump: "M6 14l6-6 6 6M6 20l6-6 6 6",
  slide: "M6 8l6 6 6-6M5 19h14",
  sprint: "M6 6l6 6-6 6M13 6l6 6-6 6",
  cam: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z",
  pause: "M8 5v14M16 5v14",
  env: "M12 8a4 4 0 100 8 4 4 0 000-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5",
  mute: "M4 9v6h4l5 4V5L8 9H4zM16.5 8.5a5 5 0 010 7",
  respawn: "M4 12a8 8 0 108-8M4 4v5h5",
};
const DEFS: Def[] = [
  { id: "jump", label: "SALTAR", icon: I.jump, kind: "hold", size: 1.38, name: "Saltar" },
  { id: "slide", label: "DESLIZAR", icon: I.slide, kind: "hold", size: 1.08, name: "Deslizar / agacharse" },
  { id: "sprint", label: "SPRINT", icon: I.sprint, kind: "toggle", size: 0.98, name: "Sprint" },
  { id: "jumpL", label: "SALTAR", icon: I.jump, kind: "hold", size: 1.05, alt: true, name: "Saltar (alternativo)" },
  { id: "slideL", label: "DESLIZAR", icon: I.slide, kind: "hold", size: 0.95, alt: true, name: "Deslizar (alternativo)" },
  { id: "pause", label: "PAUSA", icon: I.pause, kind: "press", size: 0.62, small: true, fixed: true, name: "Pausa" },
  { id: "cam", label: "CÁMARA", icon: I.cam, kind: "tap", size: 0.62, small: true, fixed: true, name: "Cámara 1ª/3ª persona" },
  { id: "env", label: "AMBIENTE", icon: I.env, kind: "tap", size: 0.62, small: true, fixed: true, name: "Cambiar hora del día" },
  { id: "mute", label: "SILENCIO", icon: I.mute, kind: "toggle", size: 0.62, small: true, fixed: true, name: "Silenciar" },
  { id: "respawn", label: "RESPAWN", icon: I.respawn, kind: "tap", size: 0.62, small: true, fixed: true, name: "Volver a punto seguro (mantén)" },
];
const SMALL_ORDER: BtnId[] = ["pause", "cam", "env", "mute", "respawn"];

export interface TouchHooks { onPause(): void; onEditDone(): void }

type Track =
  | { k: "stick"; lx: number; ly: number }
  | { k: "look"; lx: number; ly: number }
  | { k: "btn"; id: BtnId; sx: number; sy: number; lx: number; ly: number; looked: boolean }
  | { k: "edit"; id: BtnId; ox: number; oy: number };

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

export class TouchControls {
  private root = document.createElement("div");
  private probe = document.createElement("div");
  private stickEl = document.createElement("div");
  private knob = document.createElement("div");
  private tip = document.createElement("div");
  private bar = document.createElement("div");
  private btns = new Map<BtnId, HTMLElement>();
  private tracks = new Map<number, Track>();
  private held = new Map<BtnId, number>();
  private pos = new Map<BtnId, { x: number; y: number; d: number }>(); // px centro + diámetro
  private W = 1; private H = 1; private R = 64;
  private safe = { t: 0, r: 0, b: 0, l: 0 };
  private stickId = -1;
  private bx = 0; private by = 0;
  private edgeSprint = false; private sprintToggle = false;
  private ctxBits = 0; private muted = false;
  private active = false; private editing = false; private sel: BtnId = "jump";
  private raw = "onpointerrawupdate" in window;
  private timers: number[] = [];
  private armId: BtnId | null = null; private armRaf = 0; private armT0 = 0;
  private unsub: () => void;
  private tipT = 0; private tipStep = 0;
  private prompt = document.createElement("button");

  constructor(private hub: InputHub, private hooks: TouchHooks) {
    const r = this.root;
    r.className = "tc-root"; r.setAttribute("role", "group"); r.setAttribute("aria-label", "Controles táctiles");
    this.probe.className = "tc-probe";
    this.stickEl.className = "tc-stick"; this.stickEl.innerHTML = '<div class="tc-ring"></div>'; this.knob.className = "tc-knob"; this.stickEl.appendChild(this.knob);
    r.append(this.probe, this.stickEl);
    for (const d of DEFS) {
      const b = document.createElement("div");
      b.className = "tc-btn" + (d.small ? " sm" : ""); b.dataset.id = d.id; b.setAttribute("role", "button"); b.setAttribute("aria-label", d.name);
      b.innerHTML = `<div class="tc-face"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d.icon}"/></svg><b>${d.label}</b></div>`;
      r.appendChild(b); this.btns.set(d.id, b);
    }
    this.tip.className = "tc-tip"; r.appendChild(this.tip);
    this.prompt.className = "tc-prompt"; this.prompt.type = "button"; r.appendChild(this.prompt);
    this.prompt.addEventListener("pointerdown", this.onPrompt);
    this.bar.className = "tc-edit"; this.bar.style.display = "none"; r.appendChild(this.bar);
    this.buildBar();
    document.body.appendChild(r);

    // eventos: todos en el contenedor; cada puntero queda capturado → seguimiento independiente por pointerId
    r.addEventListener("pointerdown", this.onDown, { passive: false });
    r.addEventListener("pointermove", this.onMove, { passive: false });
    if (this.raw) r.addEventListener("pointerrawupdate", this.onMove as EventListener);
    r.addEventListener("pointerup", this.onUp);
    r.addEventListener("pointercancel", this.onUp);
    r.addEventListener("lostpointercapture", this.onLost);
    for (const t of ["touchstart", "touchmove"] as const) r.addEventListener(t, this.stop, { passive: false });
    r.addEventListener("contextmenu", this.stop);
    document.addEventListener("gesturestart", this.stop as EventListener, { passive: false } as AddEventListenerOptions);
    window.addEventListener("resize", this.onResize);
    window.visualViewport?.addEventListener("resize", this.onResize);
    window.addEventListener("orientationchange", this.onOrient);
    window.addEventListener("blur", this.releaseAll);
    document.addEventListener("visibilitychange", this.onVis);
    this.unsub = prefs.subscribe(() => this.apply());
    this.apply();
  }

  // ------------------------------------------------------------------ ciclo de vida
  setActive(on: boolean) {
    if (on === this.active) return;
    this.active = on;
    this.hub.touchActive = true;
    this.root.classList.toggle("show", on || this.editing);
    if (on) { this.layout(); this.syncState(); } else this.releaseAll();
  }
  setEditing(on: boolean) {
    this.editing = on;
    this.releaseAll();
    this.root.classList.toggle("edit", on);
    this.root.classList.toggle("show", on || this.active);
    this.bar.style.display = on ? "flex" : "none";
    if (on) { this.layout(); this.select(this.sel); }
  }
  setContext(bits: number) {
    if (bits === this.ctxBits) return;
    this.ctxBits = bits;
    this.btns.get("jump")?.classList.toggle("hint", (bits & CTX_WALL) !== 0);
    this.btns.get("jumpL")?.classList.toggle("hint", (bits & CTX_WALL) !== 0);
    const sl = (bits & (CTX_FALL | CTX_RUN)) !== 0;
    this.btns.get("slide")?.classList.toggle("hint", sl);
    this.btns.get("slideL")?.classList.toggle("hint", sl);
  }
  /** Aviso de la bici (1 = subir, 2 = bajar, 0 = oculto): un botón que solo existe junto a ella; tocarlo ejecuta la misma acción que E / RT. */
  setPrompt(kind: number) {
    this.prompt.classList.toggle("show", kind !== 0);
    this.prompt.classList.toggle("sm", kind === 2);
    if (kind !== 0) this.prompt.innerHTML = `<b>${kind === 1 ? "SUBIR" : "BAJAR"}</b><span>${kind === 1 ? "a la bicicleta" : "de la bicicleta"}</span>`;
  }
  private onPrompt = (e: PointerEvent) => { e.preventDefault(); e.stopPropagation(); this.hub.actions?.interact(); this.hub.haptic("tap"); };
  setMuted(m: boolean) { if (m !== this.muted) { this.muted = m; this.btns.get("mute")?.classList.toggle("act", m); } }
  destroy() {
    this.unsub(); this.releaseAll();
    this.prompt.removeEventListener("pointerdown", this.onPrompt);
    window.removeEventListener("resize", this.onResize);
    window.visualViewport?.removeEventListener("resize", this.onResize);
    window.removeEventListener("orientationchange", this.onOrient);
    window.removeEventListener("blur", this.releaseAll);
    document.removeEventListener("visibilitychange", this.onVis);
    document.removeEventListener("gesturestart", this.stop as EventListener);
    for (const t of this.timers) clearTimeout(t);
    clearTimeout(this.tipT); cancelAnimationFrame(this.armRaf);
    this.root.remove();
  }

  // ------------------------------------------------------------------ geometría / layout adaptativo
  private onResize = () => { if (this.rs) return; this.rs = requestAnimationFrame(() => { this.rs = 0; this.layout(); }); };
  private rs = 0;
  private onOrient = () => { this.timers.push(window.setTimeout(() => this.layout(), 120), window.setTimeout(() => this.layout(), 450)); };
  private onVis = () => { if (document.hidden) this.releaseAll(); };

  /** Perfil: móvil horizontal / vertical, tablet pequeña (≥600 px) y tablet grande (≥800 px). */
  private profile() {
    const W = this.W, H = this.H, mn = Math.min(W, H), land = W > H;
    const tab = mn >= 600, big = mn >= 800;
    let u = big ? clamp(mn * 0.088, 82, 108) : tab ? clamp(mn * 0.112, 72, 92) : clamp(mn * (land ? 0.165 : 0.19), 50, 72);
    const t = prefs.touch;
    u *= t.scale * (t.big ? 1.25 : 1);
    const m = big ? Math.max(26, mn * 0.03) : tab ? 22 : 12;
    return { land, tab, big, u, m, mx: big ? Math.max(m, W * 0.035) : m };
  }
  private layoutSet(): LayoutSet { return this.W > this.H ? prefs.touch.layoutL : prefs.touch.layoutP; }

  private defaults(): Map<BtnId, BtnPos> {
    const { land, u, m, mx } = this.profile(), W = this.W, H = this.H, s = this.safe, out = new Map<BtnId, BtnPos>();
    const dj = u * 1.38, ds = u * 1.08, dp = u * 0.98, sm = u * 0.62, gap = u * 0.16;
    const rx = W - s.r - mx, bb = H - s.b - m, lx0 = s.l + mx;
    const jx = rx - dj / 2, jy = bb - dj / 2 - (land ? 0 : u * 0.9);
    const sx = jx - dj / 2 - ds / 2 - gap, sy = jy + dj / 2 - ds / 2 + (land ? 0 : u * 0.3);
    const px = jx - dj * 0.62, py = jy - dj * 0.95 - dp * 0.1;
    const f = (x: number, y: number, k = 1): BtnPos => ({ x: x / W, y: y / H, s: k });
    out.set("jump", f(jx, jy)); out.set("slide", f(sx, sy)); out.set("sprint", f(px, py));
    // botones alternativos (accesibilidad) en el lado del joystick, fuera de la zona natural del pulgar
    const ax = lx0 + dj * 0.6, ay = land ? H * 0.5 : H * 0.42;
    out.set("jumpL", f(ax, ay)); out.set("slideL", f(ax, ay + dj * 0.95));
    // fila superior izquierda (pausa, cámara, ambiente, silencio, respawn)
    const ty = land ? s.t + m + sm / 2 + 4 : Math.max(H * 0.15, s.t + sm + 70);
    SMALL_ORDER.forEach((id, i) => out.set(id, f(lx0 + sm / 2 + i * (sm * 1.28), ty)));
    return out;
  }

  private layout() {
    const r = this.root;
    this.W = r.clientWidth || window.innerWidth; this.H = r.clientHeight || window.innerHeight;
    const cs = getComputedStyle(this.probe);
    this.safe = { t: parseFloat(cs.paddingTop) || 0, r: parseFloat(cs.paddingRight) || 0, b: parseFloat(cs.paddingBottom) || 0, l: parseFloat(cs.paddingLeft) || 0 };
    const p = this.profile(); this.R = p.u * 1.0;
    r.style.setProperty("--R", this.R.toFixed(1) + "px");
    const def = this.defaults(), lay = this.layoutSet(), left = prefs.touch.hand === "left", t = prefs.touch;
    for (const d of DEFS) {
      const el = this.btns.get(d.id)!;
      const show = !d.alt || t.alt;
      el.style.display = show ? "flex" : "none";
      const c = lay[d.id];
      const bp = c ?? def.get(d.id)!;
      let x = bp.x * this.W;
      if (!c && left && !d.fixed) x = this.W - x; // modo zurdo: espejo del diseño por defecto
      const y = bp.y * this.H, dia = p.u * d.size * (bp.s || 1);
      x = clamp(x, dia * 0.5, this.W - dia * 0.5); const yy = clamp(y, dia * 0.5, this.H - dia * 0.5); // la cara dibujada siempre queda entera en pantalla
      const hit = dia * 1.3;
      el.style.left = x.toFixed(1) + "px"; el.style.top = yy.toFixed(1) + "px"; el.style.width = el.style.height = hit.toFixed(1) + "px";
      el.style.setProperty("--bo", String(bp.o ?? t.opacity));
      this.pos.set(d.id, { x, y: yy, d: hit });
    }
  }

  private apply() {
    const t = prefs.touch;
    this.root.style.setProperty("--op", String(t.opacity));
    this.root.classList.toggle("hc", t.contrast);
    if (this.root.isConnected) this.layout();
  }
  private syncState() { this.btns.get("sprint")?.classList.toggle("act", this.sprintToggle); this.btns.get("mute")?.classList.toggle("act", this.muted); }

  // ------------------------------------------------------------------ zonas de joystick / cámara
  private inMoveZone(x: number, y: number) {
    const left = prefs.touch.hand === "left", land = this.W > this.H;
    const side = left ? x > this.W * (land ? 0.5 : 0.42) : x < this.W * (land ? 0.5 : 0.58);
    return side && y > this.H * (land ? 0.14 : 0.42);
  }
  private stop = (e: Event) => { if ((e.target as HTMLElement | null)?.closest?.(".tc-edit,.tc-tip,.tc-prompt")) return; if (e.cancelable) e.preventDefault(); };

  // ------------------------------------------------------------------ punteros
  private onDown = (e: PointerEvent) => {
    const tg = e.target as HTMLElement;
    if (tg.closest(".tc-edit,.tc-tip,.tc-prompt")) return;
    if (e.cancelable) e.preventDefault();
    if (this.tracks.has(e.pointerId)) this.end(e.pointerId); // pointerdown con un id ya activo: el anterior murió sin pointerup → se libera, no se ignora
    if (this.tracks.size >= 8) return;
    if (e.pointerType === "touch" && Math.max(e.width, e.height) > 120) return; // palma / toque fantasma
    const bEl = tg.closest(".tc-btn") as HTMLElement | null;
    const id = (bEl?.dataset.id ?? "") as BtnId | "";
    try { this.root.setPointerCapture(e.pointerId); } catch { /* puntero ya liberado */ }
    if (this.editing) {
      if (id) { this.select(id); const p = this.pos.get(id)!; this.tracks.set(e.pointerId, { k: "edit", id, ox: e.clientX - p.x, oy: e.clientY - p.y }); }
      return;
    }
    if (id) {
      this.tracks.set(e.pointerId, { k: "btn", id, sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY, looked: false });
      this.press(id);
    } else if (this.stickId < 0 && this.inMoveZone(e.clientX, e.clientY)) {
      this.stickId = e.pointerId;
      const m = this.R * 1.05; // la base nunca queda parcialmente fuera de pantalla
      this.bx = clamp(e.clientX, m, this.W - m); this.by = clamp(e.clientY, m, this.H - m);
      this.stickEl.style.transform = `translate3d(${this.bx}px,${this.by}px,0)`; this.knob.style.transform = "translate3d(0,0,0)";
      this.stickEl.classList.add("show");
      this.tracks.set(e.pointerId, { k: "stick", lx: e.clientX, ly: e.clientY });
      this.stickMove(e.clientX, e.clientY);
    } else {
      this.tracks.set(e.pointerId, { k: "look", lx: e.clientX, ly: e.clientY });
    }
  };

  private onMove = (e: PointerEvent) => {
    const tr = this.tracks.get(e.pointerId);
    if (!tr) return;
    if (e.cancelable) e.preventDefault();
    const x = e.clientX, y = e.clientY;
    switch (tr.k) {
      case "stick": this.stickMove(x, y); break;
      case "look": this.hub.lookX += x - tr.lx; this.hub.lookY += y - tr.ly; tr.lx = x; tr.ly = y; break;
      case "btn":
        if (prefs.touch.dragFromButtons && (tr.id === "jump" || tr.id === "slide" || tr.id === "jumpL" || tr.id === "slideL")) {
          if (!tr.looked && Math.hypot(x - tr.sx, y - tr.sy) > 10) tr.looked = true; // por debajo de 10 px es un toque (no gira)
          if (tr.looked) { this.hub.lookX += x - tr.lx; this.hub.lookY += y - tr.ly; tr.lx = x; tr.ly = y; }
        }
        break;
      case "edit": this.moveBtn(tr.id, x - tr.ox, y - tr.oy); break;
    }
  };

  private onUp = (e: PointerEvent) => { this.end(e.pointerId); };
  private onLost = (e: PointerEvent) => { this.end(e.pointerId); };
  private end(pid: number) {
    const tr = this.tracks.get(pid);
    if (!tr) return;
    this.tracks.delete(pid);
    if (tr.k === "stick") this.stickEnd();
    else if (tr.k === "btn") this.release(tr.id);
    else if (tr.k === "edit") prefs.commit();
  }

  /** Suelta todo (pausa, pérdida de foco, pestaña oculta): nada queda «pegado». */
  private releaseAll = () => {
    for (const [pid, tr] of this.tracks) { if (tr.k === "btn") this.held.set(tr.id, 0); try { this.root.releasePointerCapture(pid); } catch { /* ok */ } }
    this.tracks.clear(); this.held.clear();
    for (const el of this.btns.values()) el.classList.remove("on", "arming");
    this.cancelArm();
    this.stickEnd(); this.sprintToggle = false;
    this.hub.touchJumpDown = this.hub.touchCrouchDown = false; this.hub.touchSprint = false; this.hub.lookX = this.hub.lookY = 0;
    this.syncState();
  };

  // ------------------------------------------------------------------ joystick
  private stickMove(x: number, y: number) {
    const t = prefs.touch, R = this.R;
    let dx = x - this.bx, dy = y - this.by, d = Math.hypot(dx, dy);
    const far = R * 1.25;
    if (d > far) { // base dinámica: sigue al pulgar para que el borde siempre sea alcanzable
      const k = (d - far) / d; this.bx += dx * k; this.by += dy * k; dx = x - this.bx; dy = y - this.by; d = far;
      this.stickEl.style.transform = `translate3d(${this.bx}px,${this.by}px,0)`;
    }
    const norm = d / R, kd = norm > 1 ? 1 / norm : 1;
    this.knob.style.transform = `translate3d(${dx * kd}px,${dy * kd}px,0)`;
    const m = Math.min(1, norm);
    if (m <= t.deadzone || d < 1) { this.hub.touchF = 0; this.hub.touchR = 0; }
    else {
      const n = Math.pow((m - t.deadzone) / (1 - t.deadzone), t.curve);
      this.hub.touchF = (-dy / d) * n; this.hub.touchR = (dx / d) * n;
    }
    if (t.edgeSprint) { if (!this.edgeSprint && norm >= 0.97) this.edgeSprint = true; else if (this.edgeSprint && norm < 0.8) this.edgeSprint = false; } else this.edgeSprint = false;
    this.stickEl.classList.toggle("sprint", this.edgeSprint);
    this.updSprint();
  }
  private stickEnd() {
    this.stickId = -1; this.edgeSprint = false;
    this.hub.touchF = 0; this.hub.touchR = 0;
    this.stickEl.classList.remove("show", "sprint");
    this.updSprint();
  }
  private updSprint() {
    const t = prefs.touch, moving = Math.abs(this.hub.touchF) + Math.abs(this.hub.touchR) > 0.01;
    this.hub.touchSprint = this.sprintToggle || this.edgeSprint || (t.autoSprint && moving);
  }

  // ------------------------------------------------------------------ botones
  private press(id: BtnId) {
    const el = this.btns.get(id)!, n = (this.held.get(id) ?? 0) + 1;
    this.held.set(id, n);
    el.classList.add("on");
    const a = this.hub.actions, h = this.hub;
    if (n > 1) return;
    switch (id) {
      case "jump": case "jumpL": h.touchJumpDown = true; h.jumpLatch = true; a?.jump(); break;
      case "slide": case "slideL": h.touchCrouchDown = true; h.crouchLatch = true; a?.slide(); break;
      case "sprint": this.sprintToggle = !this.sprintToggle; el.classList.toggle("act", this.sprintToggle); this.updSprint(); h.haptic("tap"); break;
      case "cam": a?.camera(); h.haptic("tap"); break;
      case "env": a?.env(); h.haptic("tap"); break;
      case "mute": a?.mute(); h.haptic("tap"); break;
      case "respawn": this.arm(id); break;
      case "pause": break; // se ejecuta al soltar
    }
  }
  private release(id: BtnId) {
    const n = Math.max(0, (this.held.get(id) ?? 1) - 1);
    this.held.set(id, n);
    if (n > 0) return;
    this.btns.get(id)?.classList.remove("on");
    switch (id) {
      case "jump": case "jumpL": if (!(this.held.get("jump") || this.held.get("jumpL"))) this.hub.touchJumpDown = false; break;
      case "slide": case "slideL": if (!(this.held.get("slide") || this.held.get("slideL"))) this.hub.touchCrouchDown = false; break;
      case "respawn": this.cancelArm(); break;
      case "pause": this.hooks.onPause(); break;
    }
  }
  /** Respawn con pulsación mantenida (~0,3 s) para evitar toques accidentales. */
  private arm(id: BtnId) {
    this.armId = id; this.armT0 = performance.now();
    const el = this.btns.get(id)!; el.classList.add("arming");
    const tick = () => {
      const f = (performance.now() - this.armT0) / 300;
      el.style.setProperty("--p", Math.min(360, f * 360) + "deg");
      if (f >= 1) { this.hub.actions?.respawn(); this.hub.haptic("tap"); this.cancelArm(); return; }
      this.armRaf = requestAnimationFrame(tick);
    };
    this.armRaf = requestAnimationFrame(tick);
  }
  private cancelArm() { cancelAnimationFrame(this.armRaf); if (this.armId) this.btns.get(this.armId)?.classList.remove("arming"); this.armId = null; }

  // ------------------------------------------------------------------ editor de controles
  private buildBar() {
    const b = this.bar;
    b.innerHTML = `<span id="tc-sel">—</span>
      <button data-a="s-">Tam −</button><button data-a="s+">Tam +</button>
      <button data-a="o-">Opac −</button><button data-a="o+">Opac +</button>
      <button data-a="reset">Restablecer</button><button class="pri" data-a="done">Listo</button>`;
    b.addEventListener("click", (e) => {
      const a = (e.target as HTMLElement).closest("button")?.dataset.a;
      if (!a) return;
      const lay = this.layoutSet(), cur = this.curPos(this.sel);
      if (a === "s-" || a === "s+") { lay[this.sel] = { ...cur, s: clamp(+(cur.s + (a === "s+" ? 0.1 : -0.1)).toFixed(2), 0.6, 1.9) }; prefs.commit(); }
      else if (a === "o-" || a === "o+") { const o = cur.o ?? prefs.touch.opacity; lay[this.sel] = { ...cur, o: clamp(+(o + (a === "o+" ? 0.1 : -0.1)).toFixed(2), 0.25, 1) }; prefs.commit(); }
      else if (a === "reset") { prefs.resetLayout(); }
      else if (a === "done") { prefs.commit(); this.hooks.onEditDone(); }
    });
  }
  private curPos(id: BtnId): BtnPos {
    const lay = this.layoutSet(); if (lay[id]) return lay[id]!;
    const p = this.pos.get(id)!;
    return { x: p.x / this.W, y: p.y / this.H, s: 1 };
  }
  private select(id: BtnId) {
    this.sel = id;
    for (const [k, el] of this.btns) el.classList.toggle("sel", k === id);
    const n = this.bar.querySelector("#tc-sel"); if (n) n.textContent = DEFS.find((d) => d.id === id)?.name ?? id;
  }
  private moveBtn(id: BtnId, px: number, py: number) {
    const cur = this.curPos(id), lay = this.layoutSet();
    lay[id] = { ...cur, x: clamp(px / this.W, 0.03, 0.97), y: clamp(py / this.H, 0.05, 0.95) };
    // en modo zurdo las posiciones guardadas son finales (no se vuelven a espejar)
    this.layout();
  }

  // ------------------------------------------------------------------ tutorial táctil (una vez, sin bloquear el juego)
  showTutorial() {
    if (prefs.touch.tutorialDone) return;
    const portrait = this.H > this.W;
    const tips = [
      portrait ? "Gira el dispositivo a horizontal para jugar con más comodidad" : "Pulgar izquierdo: arrastra para moverte. Empuja hasta el borde para correr",
      "Pulgar derecho: arrastra para mirar",
      "SALTAR junto a un borde: trepar. En una pared: salto de pared",
      "DESLIZAR mientras corres: slide. Al caer: voltereta",
      "Pausa ⏸ para ajustes, sensibilidad y editar controles",
    ];
    this.tipStep = 0;
    const next = () => {
      if (this.tipStep >= tips.length || !this.active) { this.tip.classList.remove("show"); if (this.tipStep >= tips.length) { prefs.touch.tutorialDone = true; prefs.commit(); } return; }
      this.tip.innerHTML = "";
      this.tip.append(document.createTextNode(tips[this.tipStep]));
      const sk = document.createElement("button"); sk.textContent = "Omitir";
      sk.onclick = () => { this.tipStep = tips.length; next(); };
      this.tip.appendChild(sk);
      this.tip.classList.add("show");
      this.tipStep++;
      this.tipT = window.setTimeout(() => { this.tip.classList.remove("show"); this.tipT = window.setTimeout(next, 350); }, 4200);
    };
    this.tipT = window.setTimeout(next, 900);
  }
}
