/**
 * Preferencias de entrada (táctil + mando). Persisten en localStorage; los cambios se notifican a quien se suscriba
 * (el controlador táctil y el panel de ajustes) SIN pasar por el bucle de React durante el juego.
 */
export type BtnId = "jump" | "slide" | "sprint" | "cam" | "pause" | "env" | "mute" | "respawn" | "jumpL" | "slideL";
export interface BtnPos { x: number; y: number; s: number; o?: number }   // centro en fracción del viewport + escala y opacidad propias
export type LayoutSet = Partial<Record<BtnId, BtnPos>>;

export interface TouchPrefs {
  mode: "auto" | "on" | "off";   // auto = solo con puntero grueso (pantalla táctil)
  hand: "right" | "left";
  deadzone: number;              // 0.04 … 0.4 (fracción del radio del joystick)
  curve: number;                 // exponente de respuesta del joystick (1 = lineal)
  edgeSprint: boolean;           // empujar hasta el borde del joystick = sprint
  autoSprint: boolean;           // AYUDA de accesibilidad: sprint siempre que haya movimiento (desactivada por defecto)
  sensX: number; sensY: number;  // multiplicadores de sensibilidad de la cámara táctil
  accel: number;                 // aceleración según velocidad del dedo (0 = ninguna)
  smooth: number;                // suavizado mínimo en milisegundos (0 = ninguno)
  invertY: boolean;
  haptics: boolean;
  scale: number;                 // tamaño global de botones
  opacity: number;               // opacidad de reposo
  big: boolean;                  // botones grandes (accesibilidad)
  contrast: boolean;             // alto contraste
  alt: boolean;                  // botones alternativos (salto/deslizar en el lado del joystick)
  dragFromButtons: boolean;      // arrastrar desde SALTAR/DESLIZAR también mira (sprint + salto + giro con un pulgar)
  fullscreen: boolean;           // intentar pantalla completa + horizontal al jugar
  fpsCap: 0 | 60;                // 0 = sin límite (igual que antes); 60 = ahorra batería en pantallas de 90/120 Hz
  tutorialDone: boolean;
  layoutL: LayoutSet;            // posiciones personalizadas en horizontal
  layoutP: LayoutSet;            // … y en vertical
}
export type PadAction = "jump" | "slide" | "sprint" | "camera" | "env" | "mute" | "respawn" | "pause" | "interact";
export interface PadPrefs {
  deadzone: number; curve: number; sensX: number; sensY: number; invertY: boolean; rumble: boolean;
  edgeSprint: boolean;
  map: Record<PadAction, number>;
}

export const DEFAULT_TOUCH: TouchPrefs = {
  mode: "auto", hand: "right", deadzone: 0.12, curve: 1.35, edgeSprint: true, autoSprint: false,
  sensX: 1, sensY: 0.85, accel: 0.25, smooth: 12, invertY: false, haptics: true,
  scale: 1, opacity: 0.8, big: false, contrast: false, alt: false, dragFromButtons: true, fullscreen: true, fpsCap: 0,
  tutorialDone: false, layoutL: {}, layoutP: {},
};
export const DEFAULT_PAD: PadPrefs = {
  deadzone: 0.16, curve: 1.5, sensX: 1, sensY: 0.85, invertY: false, rumble: true, edgeSprint: false,
  map: { jump: 0, slide: 1, sprint: 6, camera: 2, env: 3, mute: 4, respawn: 5, pause: 9, interact: 7 }, // interact (RT/R2): subir / bajar de la bici
};

const KEY = "hh-input-v1";
type Listener = () => void;

class Prefs {
  touch: TouchPrefs = { ...DEFAULT_TOUCH, layoutL: {}, layoutP: {} };
  pad: PadPrefs = { ...DEFAULT_PAD, map: { ...DEFAULT_PAD.map } };
  private ls = new Set<Listener>();
  private t = 0;

  constructor() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const j = JSON.parse(raw);
        Object.assign(this.touch, j.touch ?? {});
        Object.assign(this.pad, j.pad ?? {});
        this.pad.map = { ...DEFAULT_PAD.map, ...(j.pad?.map ?? {}) };
        this.touch.layoutL = this.touch.layoutL ?? {}; this.touch.layoutP = this.touch.layoutP ?? {};
      }
    } catch { /* almacenamiento no disponible: se usan los valores por defecto */ }
  }
  subscribe(l: Listener) { this.ls.add(l); return () => { this.ls.delete(l); }; }
  /** Notifica a los suscriptores y guarda (con retardo, para no escribir en cada tick de un slider). */
  commit() {
    for (const l of this.ls) l();
    window.clearTimeout(this.t);
    this.t = window.setTimeout(() => {
      try { localStorage.setItem(KEY, JSON.stringify({ touch: this.touch, pad: this.pad })); } catch { /* sin almacenamiento */ }
    }, 250);
  }
  resetLayout() { this.touch.layoutL = {}; this.touch.layoutP = {}; this.commit(); }
  resetAll() {
    const done = this.touch.tutorialDone;
    this.touch = { ...DEFAULT_TOUCH, layoutL: {}, layoutP: {}, tutorialDone: done };
    this.pad = { ...DEFAULT_PAD, map: { ...DEFAULT_PAD.map } };
    this.commit();
  }
}
export const prefs = new Prefs();

/** ¿Hay que mostrar los controles táctiles? (nunca en PC con ratón, salvo que el usuario lo fuerce) */
export function touchWanted(): boolean {
  const m = prefs.touch.mode;
  if (m === "on") return true;
  if (m === "off") return false;
  try { return window.matchMedia("(pointer: coarse)").matches || (navigator.maxTouchPoints > 0 && !window.matchMedia("(hover: hover)").matches); } catch { return false; }
}
