import { useEffect, useReducer, useState } from "react";
import { prefs, type PadAction, type TouchPrefs } from "../game/prefs";
import type { InputHub } from "../game/input";

/** Panel de ajustes de control (táctil + mando). Solo se monta en pausa / pantalla de inicio: nunca durante el juego. */
const ACTIONS: [PadAction, string][] = [
  ["jump", "Saltar"], ["slide", "Deslizar / agacharse"], ["sprint", "Sprint (mantener)"], ["camera", "Cámara 1ª/3ª"],
  ["env", "Hora del día"], ["mute", "Silenciar"], ["respawn", "Punto seguro"], ["pause", "Pausa / continuar"], ["interact", "Subir / bajar de la bici"],
];
export const BTN_NAMES = ["A / ✕", "B / ○", "X / □", "Y / △", "LB / L1", "RB / R1", "LT / L2", "RT / R2", "Select", "Start", "L3", "R3", "↑", "↓", "←", "→", "Home"];

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-3 border-b border-white/10 py-1.5">
      <div className="min-w-0"><div className="text-[12px] uppercase tracking-wider">{label}</div>{hint && <div className="text-[10px] normal-case text-white/45">{hint}</div>}</div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}
function Slider({ v, min, max, step, onChange, fmt }: { v: number; min: number; max: number; step: number; onChange: (n: number) => void; fmt?: (n: number) => string }) {
  return (
    <div className="flex items-center gap-2">
      <input type="range" min={min} max={max} step={step} value={v} onChange={(e) => onChange(+e.target.value)} className="h-8 w-32 accent-[#ff6a2b] sm:w-44" />
      <span className="w-12 text-right text-[11px] tabular-nums text-[#ff9a3c]">{fmt ? fmt(v) : v.toFixed(2)}</span>
    </div>
  );
}
function Toggle({ v, onChange }: { v: boolean; onChange: (b: boolean) => void }) {
  return (
    <button role="switch" aria-checked={v} onClick={() => onChange(!v)} className={`h-8 w-14 border-2 p-0.5 transition ${v ? "border-[#ff6a2b] bg-[#ff6a2b]/25" : "border-white/30"}`}>
      <span className={`block h-full w-1/2 transition ${v ? "translate-x-full bg-[#ff6a2b]" : "bg-white/40"}`} />
    </button>
  );
}
function Seg<T extends string | number>({ v, opts, onChange }: { v: T; opts: [T, string][]; onChange: (n: T) => void }) {
  return (
    <div className="flex">
      {opts.map(([k, l]) => (
        <button key={String(k)} onClick={() => onChange(k)} className={`min-h-8 border px-3 text-[11px] uppercase tracking-wider ${v === k ? "border-[#ff6a2b] bg-[#ff6a2b] font-black text-black" : "border-white/30 text-white/70"}`}>{l}</button>
      ))}
    </div>
  );
}

export default function ControlsPanel({ input, touchOn, onClose, onEdit }: { input: InputHub | null; touchOn: boolean; onClose: () => void; onEdit: () => void }) {
  const [, force] = useReducer((x: number) => x + 1, 0);
  const [cap, setCap] = useState<PadAction | null>(null);
  useEffect(() => prefs.subscribe(force), []);
  useEffect(() => () => { if (input) input.padCapture = null; }, [input]);
  const t = prefs.touch, p = prefs.pad;
  const setT = <K extends keyof TouchPrefs>(k: K, v: TouchPrefs[K]) => { t[k] = v; prefs.commit(); };
  const hand = (h: "right" | "left") => {
    if (h === t.hand) return;
    for (const set of [t.layoutL, t.layoutP]) for (const id of Object.keys(set) as (keyof typeof set)[]) {
      if (["pause", "cam", "env", "mute", "respawn"].includes(id)) continue; // la fila superior no se espeja
      const b = set[id]; if (b) b.x = 1 - b.x;
    }
    setT("hand", h);
  };
  const remap = (a: PadAction) => {
    if (!input) return;
    setCap(a);
    input.padCapture = (i) => { prefs.pad.map[a] = i; prefs.commit(); setCap(null); };
  };
  const pct = (n: number) => Math.round(n * 100) + "%";

  return (
    <div className="absolute inset-0 z-20 flex items-stretch justify-center bg-black/80 p-2 sm:p-6" onClick={(e) => e.stopPropagation()}>
      <div className="flex max-h-full w-full max-w-3xl flex-col border border-white/25 bg-[#0e0f11] font-mono text-white" role="dialog" aria-label="Ajustes de control">
        <div className="flex items-center justify-between border-b border-white/20 px-4 py-2">
          <div className="text-sm font-black uppercase tracking-[0.3em] text-[#ff6a2b]">Ajustes de control</div>
          <button onClick={onClose} className="min-h-10 min-w-10 border border-white/40 px-3 text-xs uppercase tracking-widest">Cerrar</button>
        </div>
        <div className="overflow-y-auto overscroll-contain px-4 pb-6 pt-2" style={{ touchAction: "pan-y", WebkitOverflowScrolling: "touch" }}>
          <h3 className="mt-3 text-[11px] uppercase tracking-[0.35em] text-white/50">Táctil</h3>
          <Row label="Controles táctiles" hint="Auto: solo en pantallas táctiles"><Seg v={t.mode} opts={[["auto", "Auto"], ["on", "Sí"], ["off", "No"]]} onChange={(v) => setT("mode", v)} /></Row>
          <Row label="Mano dominante" hint="Zurdo: joystick a la derecha, botones a la izquierda"><Seg v={t.hand} opts={[["right", "Diestro"], ["left", "Zurdo"]]} onChange={hand} /></Row>
          <Row label="Sensibilidad horizontal"><Slider v={t.sensX} min={0.3} max={3} step={0.05} onChange={(n) => setT("sensX", n)} fmt={(n) => n.toFixed(2) + "×"} /></Row>
          <Row label="Sensibilidad vertical"><Slider v={t.sensY} min={0.3} max={3} step={0.05} onChange={(n) => setT("sensY", n)} fmt={(n) => n.toFixed(2) + "×"} /></Row>
          <Row label="Aceleración de cámara" hint="Más velocidad del dedo = más giro"><Slider v={t.accel} min={0} max={1} step={0.05} onChange={(n) => setT("accel", n)} fmt={pct} /></Row>
          <Row label="Suavizado" hint="Mínimo por defecto; 0 = cámara cruda"><Slider v={t.smooth} min={0} max={40} step={1} onChange={(n) => setT("smooth", n)} fmt={(n) => n + " ms"} /></Row>
          <Row label="Invertir eje vertical"><Toggle v={t.invertY} onChange={(b) => setT("invertY", b)} /></Row>
          <Row label="Zona muerta del joystick"><Slider v={t.deadzone} min={0.04} max={0.4} step={0.01} onChange={(n) => setT("deadzone", n)} fmt={pct} /></Row>
          <Row label="Curva de respuesta" hint="1 = lineal · más alto = más fino cerca del centro"><Slider v={t.curve} min={1} max={2.5} step={0.05} onChange={(n) => setT("curve", n)} fmt={(n) => n.toFixed(2)} /></Row>
          <Row label="Sprint al empujar hasta el borde"><Toggle v={t.edgeSprint} onChange={(b) => setT("edgeSprint", b)} /></Row>
          <Row label="Arrastrar desde SALTAR/DESLIZAR mira" hint="Sprint + salto + giro con un solo pulgar"><Toggle v={t.dragFromButtons} onChange={(b) => setT("dragFromButtons", b)} /></Row>
          <Row label="Vibración háptica" hint="Salto, aterrizaje, pared, mirador (si el navegador lo permite)"><Toggle v={t.haptics} onChange={(b) => setT("haptics", b)} /></Row>
          <Row label="Pantalla completa al jugar"><Toggle v={t.fullscreen} onChange={(b) => setT("fullscreen", b)} /></Row>
          <Row label="Limitar a 60 fps" hint="Ahorra batería en pantallas de 90/120 Hz. No cambia la calidad gráfica"><Toggle v={t.fpsCap === 60} onChange={(b) => setT("fpsCap", b ? 60 : 0)} /></Row>

          <h3 className="mt-6 text-[11px] uppercase tracking-[0.35em] text-white/50">Accesibilidad</h3>
          <Row label="Tamaño de botones"><Slider v={t.scale} min={0.7} max={1.6} step={0.05} onChange={(n) => setT("scale", n)} fmt={pct} /></Row>
          <Row label="Botones grandes"><Toggle v={t.big} onChange={(b) => setT("big", b)} /></Row>
          <Row label="Opacidad de botones"><Slider v={t.opacity} min={0.25} max={1} step={0.05} onChange={(n) => setT("opacity", n)} fmt={pct} /></Row>
          <Row label="Alto contraste"><Toggle v={t.contrast} onChange={(b) => setT("contrast", b)} /></Row>
          <Row label="Botones alternativos" hint="Saltar y deslizar también en el lado del joystick"><Toggle v={t.alt} onChange={(b) => setT("alt", b)} /></Row>
          <Row label="Sprint automático" hint="AYUDA de entrada: corre siempre que te muevas. No altera la física"><Toggle v={t.autoSprint} onChange={(b) => setT("autoSprint", b)} /></Row>
          <div className="mt-3 flex flex-wrap gap-2">
            {touchOn && <button onClick={onEdit} className="min-h-11 bg-[#ff6a2b] px-4 text-xs font-black uppercase tracking-widest text-black">Editar disposición de botones</button>}
            <button onClick={() => prefs.resetLayout()} className="min-h-11 border border-white/40 px-4 text-xs uppercase tracking-widest">Restablecer disposición</button>
            <button onClick={() => prefs.resetAll()} className="min-h-11 border border-white/40 px-4 text-xs uppercase tracking-widest">Restablecer todo</button>
          </div>

          <h3 className="mt-6 text-[11px] uppercase tracking-[0.35em] text-white/50">Mando</h3>
          <div className="py-1 text-[11px] text-white/60">{input?.padConnected ? <>Conectado: <span className="text-[#ff9a3c]">{input.padName.slice(0, 60)}</span></> : "Sin mando detectado — conecta uno y pulsa cualquier botón."}</div>
          <Row label="Zona muerta"><Slider v={p.deadzone} min={0.04} max={0.4} step={0.01} onChange={(n) => { p.deadzone = n; prefs.commit(); }} fmt={pct} /></Row>
          <Row label="Curva de respuesta"><Slider v={p.curve} min={1} max={2.5} step={0.05} onChange={(n) => { p.curve = n; prefs.commit(); }} fmt={(n) => n.toFixed(2)} /></Row>
          <Row label="Sensibilidad horizontal"><Slider v={p.sensX} min={0.3} max={2.5} step={0.05} onChange={(n) => { p.sensX = n; prefs.commit(); }} fmt={(n) => n.toFixed(2) + "×"} /></Row>
          <Row label="Sensibilidad vertical"><Slider v={p.sensY} min={0.3} max={2.5} step={0.05} onChange={(n) => { p.sensY = n; prefs.commit(); }} fmt={(n) => n.toFixed(2) + "×"} /></Row>
          <Row label="Invertir eje vertical"><Toggle v={p.invertY} onChange={(b) => { p.invertY = b; prefs.commit(); }} /></Row>
          <Row label="Vibración"><Toggle v={p.rumble} onChange={(b) => { p.rumble = b; prefs.commit(); }} /></Row>
          <Row label="Sprint al empujar el stick al máximo"><Toggle v={p.edgeSprint} onChange={(b) => { p.edgeSprint = b; prefs.commit(); }} /></Row>
          <div className="mt-2 text-[10px] uppercase tracking-widest text-white/45">Reasignar botones</div>
          {ACTIONS.map(([a, label]) => (
            <Row key={a} label={label}>
              <button onClick={() => remap(a)} className={`min-h-9 min-w-32 border px-3 text-[11px] uppercase tracking-wider ${cap === a ? "border-[#ff6a2b] bg-[#ff6a2b]/20 text-[#ff9a3c]" : "border-white/30"}`}>
                {cap === a ? "Pulsa un botón…" : BTN_NAMES[p.map[a]] ?? `Botón ${p.map[a]}`}
              </button>
            </Row>
          ))}
        </div>
      </div>
    </div>
  );
}
