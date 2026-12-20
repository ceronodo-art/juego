import { useCallback, useEffect, useRef, useState } from "react";
import type { Engine, HudData, Quality, StoryMode } from "./game/engine";
import type { PerfStats } from "./game/perf";
import type { TouchControls } from "./touch/controls";
import ControlsPanel, { BTN_NAMES } from "./components/ControlsPanel";
import { prefs, touchWanted } from "./game/prefs";

type Phase = "select" | "loading" | "ready" | "playing" | "paused" | "error";

const QUALITIES: { id: Quality; name: string; desc: string }[] = [
  { id: "auto", name: "AUTOMÁTICO", desc: "Elige el nivel según tu equipo y lo mantiene · nunca baja la calidad por su cuenta" },
  { id: "low", name: "BÁSICO", desc: "Sin sombras de mapa · 480 m · sin bloom" },
  { id: "medium", name: "EQUILIBRADO", desc: "Sombras 1K cacheadas · MSAA×2 · bloom ligero · 800 m" },
  { id: "high", name: "CINEMÁTICO", desc: "Sombras 2K · MSAA×4 · bloom · haces de luz · 1250 m" },
  { id: "ultra", name: "ULTRA", desc: "Sombras ampliadas · máximo detalle cercano · 1500 m" },
];

const CONTROLS: [string, string][] = [
  ["W A S D", "Moverte"],
  ["Ratón", "Mirar"],
  ["Shift", "Sprint"],
  ["Espacio", "Saltar · mantén para más altura"],
  ["Espacio junto a un borde", "Trepar / vault automático"],
  ["Hacia un muro en el aire", "Correr por pared · Espacio = salto de pared"],
  ["C (en sprint)", "Deslizarte"],
  ["C al caer", "Voltereta (evita el golpe)"],
  ["V", "Cámara 1ª / 3ª persona"],
  ["T", "Cambiar hora del día"],
  ["M", "Silenciar · − / + volumen"],
  ["F3", "Panel de rendimiento"],
  ["R", "Volver a un punto seguro (2 veces = inicio)"],
  ["E (junto a la bici)", "Subir / bajar · W pedalear · S frenar · A D girar"],
];

const TOUCH_CONTROLS: [string, string][] = [
  ["Pulgar izquierdo", "Arrastra: moverte (analógico) · hasta el borde = sprint"],
  ["Pulgar derecho", "Arrastra: mirar (también desde SALTAR / DESLIZAR)"],
  ["SALTAR", "Mantén para más altura · junto a un borde: trepar / vault"],
  ["SALTAR en el aire", "Contra un muro: correr por pared · salto de pared"],
  ["DESLIZAR (en sprint)", "Deslizarte · al caer: voltereta"],
  ["SPRINT", "Activa / desactiva la carrera"],
  ["Botones superiores", "Pausa · cámara · hora del día · silencio · respawn (mantén)"],
  ["Aviso SUBIR / BAJAR", "Junto a la bicicleta: tócalo · joystick: arriba pedalea, abajo frena"],
  ["Mando", "Stick izq. mover · der. mirar · A saltar · B deslizar · LT sprint · RT subir / bajar de la bici · Start pausa"],
];

function goFullscreen() {
  try {
    const el = document.documentElement;
    if (document.fullscreenElement || !el.requestFullscreen) return;
    el.requestFullscreen({ navigationUI: "hide" }).then(() => {
      const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
      if (Math.min(screen.width, screen.height) < 600) o.lock?.("landscape")?.catch(() => {}); // solo móviles; si el navegador no deja, no se bloquea al usuario
    }).catch(() => {});
  } catch { /* iOS Safari (iPhone) no ofrece pantalla completa: se recomienda «Añadir a pantalla de inicio» */ }
}

const DIRS: [string, number][] = [["N", 0], ["NE", 45], ["E", 90], ["SE", 135], ["S", 180], ["SO", 225], ["O", 270], ["NO", 315]];

function wrap180(a: number) {
  while (a > 180) a -= 360;
  while (a < -180) a += 360;
  return a;
}

function Compass({ heading }: { heading: number }) {
  const ticks: { a: number; rel: number; label?: string }[] = [];
  for (let a = 0; a < 360; a += 15) {
    const rel = wrap180(a - heading);
    if (Math.abs(rel) < 75) ticks.push({ a, rel, label: DIRS.find((d) => d[1] === a)?.[0] });
  }
  return (
    <div className="relative h-9 w-[420px] max-w-[70vw] max-[900px]:max-w-[34vw] overflow-hidden border-y border-white/30 bg-black/30"
      style={{ maskImage: "linear-gradient(90deg, transparent, #000 20%, #000 80%, transparent)", WebkitMaskImage: "linear-gradient(90deg, transparent, #000 20%, #000 80%, transparent)" }}>
      {ticks.map((t) => (
        <div key={t.a} className="absolute top-0 flex -translate-x-1/2 flex-col items-center" style={{ left: `calc(50% + ${t.rel * 2.8}px)` }}>
          {t.label ? <span className={`text-[13px] font-black leading-none ${t.label === "N" ? "text-[#ff6a2b]" : "text-white"}`}>{t.label}</span> : <span className="h-[7px]" />}
          <span className={`mt-1 w-px bg-white/70 ${t.label ? "h-3" : "h-2"}`} />
        </div>
      ))}
      <div className="absolute left-1/2 top-0 h-full w-[2px] -translate-x-1/2 bg-[#ff6a2b]" />
    </div>
  );
}

export default function App() {
  const hostRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const [phase, setPhase] = useState<Phase>("select");
  const [quality, setQuality] = useState<Quality>("auto");
  const [prog, setProg] = useState({ f: 0, label: "" });
  const [perfOn, setPerfOn] = useState(false);
  const [perf, setPerf] = useState<PerfStats | null>(null);
  const [hud, setHud] = useState<HudData | null>(null);
  const [toast, setToast] = useState<{ title: string; sub?: string; id: number } | null>(null);
  const [help, setHelp] = useState(true);
  const [err, setErr] = useState("");
  const [touchOn, setTouchOn] = useState(touchWanted);
  const [panel, setPanel] = useState(false);
  const [editing, setEditing] = useState(false);
  const [engineOn, setEngineOn] = useState(false);
  const [fly, setFly] = useState(false); // SOLO PRUEBAS (temporal): volar sin colisión
  const [story, setStory] = useState<StoryMode>("intro");
  const touchRef = useRef<TouchControls | null>(null);
  const hudKey = useRef("");
  const phaseRef = useRef<Phase>(phase);
  phaseRef.current = phase;
  const storyRef = useRef<StoryMode>(story);
  storyRef.current = story;
  const perfOnRef = useRef(false);
  perfOnRef.current = perfOn;
  const started = useRef(false);

  const load = useCallback(async () => {
    if (!hostRef.current) return;
    setPhase("loading");
    try {
      const { Engine } = await import("./game/engine"); // el motor (three.js + sistemas pesados) se carga solo al pulsar "Generar ciudad"
      const eng = new Engine(hostRef.current, quality, {
        onToast: (title, sub) => setToast({ title, sub, id: performance.now() }),
        onLock: (locked) => {
          if (locked) { started.current = true; setPhase("playing"); }
          else if (started.current) setPhase("paused");
        },
        onStory: (m) => setStory(m),
      });
      let lastP = 0;
      await eng.init((f, label) => { const n = performance.now(); if (n - lastP > 60 || f >= 1) { lastP = n; setProg({ f, label }); } });
      if (import.meta.env.DEV) (window as unknown as { __game?: Engine }).__game = eng; // solo desarrollo: depuración desde la consola
      engineRef.current = eng;
      eng.start();
      setEngineOn(true);
      setPhase("ready");
    } catch (e) {
      console.error(e);
      setErr(e instanceof Error ? e.message : String(e));
      setPhase("error");
    }
  }, [quality]);

  const enter = useCallback(() => {
    const eng = engineRef.current;
    if (!eng) return;
    if (touchOn && prefs.touch.fullscreen) goFullscreen();
    eng.enter(touchOn); // gesto del usuario: desbloquea el audio (iOS/Android) y entra en juego
  }, [touchOn]);

  // ¿táctil? (pantalla de puntero grueso, o primer toque real en equipos híbridos en modo Auto)
  useEffect(() => {
    const f = () => setTouchOn(touchWanted());
    const un = prefs.subscribe(f);
    let mq: MediaQueryList | null = null;
    try { mq = window.matchMedia("(pointer: coarse)"); mq.addEventListener("change", f); } catch { /* sin matchMedia */ }
    const pd = (e: PointerEvent) => { if (e.pointerType === "touch" && prefs.touch.mode === "auto") setTouchOn(true); };
    window.addEventListener("pointerdown", pd, { passive: true });
    return () => { un(); mq?.removeEventListener("change", f); window.removeEventListener("pointerdown", pd); };
  }, []);

  // la capa táctil se carga (import dinámico) solo cuando hay motor + pantalla táctil; es DOM imperativo, sin renders de React
  useEffect(() => {
    if (!engineOn || !touchOn) return;
    let dead = false, tc: TouchControls | null = null;
    (async () => {
      const { TouchControls } = await import("./touch/controls");
      const eng = engineRef.current;
      if (dead || !eng) return;
      tc = new TouchControls(eng.input, { onPause: () => eng.pause(), onEditDone: () => setEditing(false) });
      touchRef.current = tc; eng.attachTouchUI(tc);
      tc.setMuted(eng.hud.muted);
      tc.setActive(phaseRef.current === "playing" && storyRef.current === "play");
      if (phaseRef.current === "playing" && storyRef.current === "play") tc.showTutorial();
    })();
    return () => { dead = true; tc?.destroy(); touchRef.current = null; engineRef.current?.attachTouchUI(null); };
  }, [engineOn, touchOn]);
  useEffect(() => {
    const tc = touchRef.current;
    if (!tc) return;
    tc.setActive(phase === "playing" && story === "play");
    if (phase === "playing" && story === "play") tc.showTutorial();
  }, [phase, story]);
  useEffect(() => { touchRef.current?.setEditing(editing); }, [editing]);
  useEffect(() => { engineRef.current?.setFly(fly); }, [fly, engineOn]);
  useEffect(() => { // la pantalla no se apaga mientras juegas (móvil)
    if (phase !== "playing" || !touchOn) return;
    let dead = false, lock: { release?: () => Promise<void> } | null = null;
    (navigator as unknown as { wakeLock?: { request: (t: string) => Promise<{ release: () => Promise<void> }> } }).wakeLock?.request("screen")
      .then((l) => { if (dead) l.release().catch(() => {}); else lock = l; }).catch(() => {});
    return () => { dead = true; lock?.release?.()?.catch(() => {}); };
  }, [phase, touchOn]);

  useEffect(() => {
    const id = window.setInterval(() => {
      const e = engineRef.current;
      if (e && (phaseRef.current === "playing" || phaseRef.current === "paused")) {
        // solo se re-renderiza React cuando cambia algo que se ve en pantalla
        const h = e.hud;
        const key = `${Math.round(h.speed * 3.6)}|${Math.round(h.height)}|${Math.round(h.heading * 2)}|${h.found}|${Math.round(h.targetDist)}|${Math.round(h.targetArrow * 20)}|${h.mode}|${h.envName}|${h.fp}|${Math.round(h.fps)}|${Math.round(h.volume * 100)}|${h.muted}|${h.prompt}`;
        if (key !== hudKey.current) { hudKey.current = key; setHud({ ...h }); }
        if (perfOnRef.current) setPerf({ ...e.stats });
      }
    }, 90);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4600);
    return () => window.clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.code === "KeyH" && phaseRef.current === "playing" && storyRef.current === "play") setHelp((h) => !h);
      if (e.code === "F3") { e.preventDefault(); setPerfOn((v) => !v); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  useEffect(() => () => { engineRef.current?.dispose(); engineRef.current = null; }, []);

  const showHud = (phase === "playing" || phase === "paused") && story === "play";
  const speedKmh = hud ? Math.round(hud.speed * 3.6) : 0;
  const padOn = !!engineRef.current?.input.padConnected;

  return (
    <div className="fixed inset-0 select-none overflow-hidden bg-[#0b0c0e] font-mono text-white">
      <div ref={hostRef} className="absolute inset-0" />

      {/* ---------------- HUD ---------------- */}
      {showHud && hud && (
        <>
          <div className="pointer-events-none absolute left-1/2 top-4 flex -translate-x-1/2 flex-col items-center gap-2">
            <Compass heading={hud.heading} />
            {hud.targetDist >= 0 && (
              <div className="flex items-center gap-3 border border-white/20 bg-black/35 px-3 py-1 text-xs">
                <span className="inline-block text-lg leading-none text-[#ff9a3c]" style={{ transform: `rotate(${(hud.targetArrow * 180) / Math.PI}deg)` }}>▲</span>
                <span className="uppercase tracking-widest text-white/60">Faro</span>
                <span className="font-bold">{hud.targetName}</span>
                <span className="text-[#ff9a3c]">{Math.round(hud.targetDist)} m</span>
              </div>
            )}
          </div>

          <div className="pointer-events-none absolute right-[max(1.25rem,env(safe-area-inset-right))] top-[max(1rem,env(safe-area-inset-top))] text-right text-xs uppercase tracking-widest">
            <div className="text-white/50">Faros</div>
            <div className="text-3xl font-black leading-none text-[#ff6a2b]">{hud.found}<span className="text-white/40">/{hud.total}</span></div>
            <div className="mt-2 text-white/60">{hud.envName}</div>
            <div className="mt-1 text-[10px] text-white/35">{Math.round(hud.fps)} fps · vol {Math.round(hud.volume * 100)}%</div>
          </div>

          <div className="pointer-events-none absolute bottom-[max(1.5rem,env(safe-area-inset-bottom))] left-[max(1.5rem,env(safe-area-inset-left))]">
            <div className="flex items-end gap-6">
              <div>
                <div className="text-[10px] uppercase tracking-[0.3em] text-white/50">Velocidad</div>
                <div className="text-4xl font-black leading-none tabular-nums sm:text-6xl">{speedKmh}<span className="ml-1 text-sm font-normal text-white/50">km/h</span></div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-[0.3em] text-white/50">Altura</div>
                <div className="text-3xl font-black leading-none tabular-nums">{Math.round(hud.height)}<span className="ml-1 text-sm font-normal text-white/50">m</span></div>
              </div>
            </div>
            <div className="mt-2 inline-block border-l-4 border-[#ff6a2b] bg-black/40 px-2 py-0.5 text-xs uppercase tracking-[0.25em]">{hud.mode}</div>
          </div>

          {hud.prompt !== 0 && !touchOn && (
            <div className={`pointer-events-none absolute left-1/2 z-10 -translate-x-1/2 text-center ${hud.prompt === 1 ? "bottom-40" : "bottom-4 opacity-80"}`}>
              <div className={`flex items-center whitespace-nowrap border-y-2 border-[#ff6a2b] bg-black/60 ${hud.prompt === 1 ? "gap-4 px-6 py-3" : "gap-3 px-4 py-1.5"}`}>
                <span className="flex items-center gap-1">
                  <kbd className={`border border-white/60 bg-white/10 px-2 py-0.5 font-black leading-none ${hud.prompt === 1 ? "text-lg" : "text-xs"}`}>E</kbd>
                  {padOn && <kbd className="border border-white/60 bg-white/10 px-2 py-0.5 text-sm font-black leading-none">{BTN_NAMES[prefs.pad.map.interact] ?? "RT / R2"}</kbd>}
                </span>
                <span className={`font-black uppercase tracking-[0.25em] ${hud.prompt === 1 ? "text-sm sm:text-lg" : "text-[11px]"}`}>{hud.prompt === 1 ? "Subir a la bicicleta" : "Bajar de la bicicleta"}</span>
              </div>
            </div>
          )}

          {hud.fp && <div className="pointer-events-none absolute left-1/2 top-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/70" />}

          {toast && (
            <div key={toast.id} className="toast pointer-events-none absolute bottom-24 left-1/2 -translate-x-1/2 text-center">
              <div className="border-y-2 border-[#ff6a2b] bg-black/55 px-4 py-3 sm:px-10">
                <div className="text-lg font-black sm:text-2xl uppercase tracking-[0.25em]">{toast.title}</div>
                {toast.sub && <div className="mt-1 text-sm uppercase tracking-widest text-white/70">{toast.sub}</div>}
              </div>
            </div>
          )}

          {help && phase === "playing" && !touchOn && (
            <div className="pointer-events-none absolute bottom-6 right-6 w-[290px] border border-white/20 bg-black/45 p-3 text-[11px] leading-relaxed">
              <div className="mb-1 flex justify-between uppercase tracking-widest text-white/50"><span>Controles</span><span>H ocultar</span></div>
              {CONTROLS.slice(0, 9).map(([k, v]) => (
                <div key={k} className="flex gap-2"><span className="w-24 shrink-0 font-bold text-[#ff9a3c]">{k}</span><span className="text-white/75">{v}</span></div>
              ))}
            </div>
          )}
        </>
      )}

      {/* ---------------- Pantallas ---------------- */}
      {(phase === "select" || phase === "loading" || phase === "error") && (
        <div className="absolute inset-0 overflow-y-auto bg-[#0e0f11]" style={{ backgroundImage: "linear-gradient(180deg,#14161a 0%,#0b0c0e 100%)", touchAction: "pan-y", paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}>
          <div className="flex min-h-full items-center justify-center py-5">
          <div className="w-[min(920px,92vw)]">
            <div className="mb-1 text-xs uppercase tracking-[0.5em] text-[#ff6a2b]">Exploración · Parkour · Distopía</div>
            <h1 className="text-[clamp(40px,min(11vw,17vh),140px)] font-black uppercase leading-[0.85] tracking-tighter" style={{ fontFamily: "Impact, 'Arial Black', sans-serif" }}>
              Horizonte<br /><span className="text-[#ff6a2b]">de Hormigón</span>
            </h1>
            <p className="mt-5 max-w-xl text-sm leading-relaxed text-white/65">
              Una ciudad brutalista de 2,3 km, vacía y silenciosa. Corre, trepa y salta por sus azoteas, viaductos y torres mientras una música
              generativa reacciona a tu velocidad, a tu altura y a hacia dónde miras. Encuentra los doce faros y quédate a contemplar.
            </p>

            {phase === "select" && (
              <>
                <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                  {QUALITIES.map((q) => (
                    <button key={q.id} onClick={() => setQuality(q.id)}
                      className={`border-2 p-4 text-left transition ${quality === q.id ? "border-[#ff6a2b] bg-[#ff6a2b]/10" : "border-white/20 hover:border-white/50"}`}>
                      <div className="text-lg font-black tracking-widest">{q.name}</div>
                      <div className="mt-1 text-[11px] leading-snug text-white/55">{q.desc}</div>
                    </button>
                  ))}
                </div>
                <button onClick={load} className="mt-6 w-full bg-[#ff6a2b] py-4 text-lg font-black uppercase tracking-[0.4em] text-black transition hover:bg-[#ff8247] sm:w-auto sm:px-14">
                  Generar ciudad
                </button>
                <button onClick={() => setPanel(true)} className="mt-3 block min-h-11 border border-white/40 px-5 text-xs uppercase tracking-[0.3em] text-white/80 sm:ml-4 sm:mt-6 sm:inline-block">Ajustes de control</button>
                <div className="mt-3 text-[11px] text-white/35">La calidad nunca baja sola: cada nivel conserva exactamente su resolución, sombras, bloom, distancia de vista y detalle. Controles táctiles y mando incluidos.</div>
              </>
            )}
            {phase === "loading" && (
              <div className="mt-10">
                <div className="flex items-baseline justify-between text-sm uppercase tracking-[0.4em] text-white/70"><span>{prog.label || "Preparando"}…</span><span className="tabular-nums text-[#ff6a2b]">{Math.round(prog.f * 100)}%</span></div>
                <div className="mt-3 h-1 w-full overflow-hidden bg-white/10"><div className="h-full bg-[#ff6a2b] transition-[width] duration-100" style={{ width: `${Math.max(2, prog.f * 100)}%` }} /></div>
                <div className="mt-2 text-[11px] text-white/35">Generación procedural determinista en porciones de ~9 ms · progreso real, sin descargar geometría.</div>
              </div>
            )}
            {phase === "error" && (
              <div className="mt-8 border border-red-500/60 bg-red-950/30 p-4 text-sm">
                <div className="font-bold text-red-300">No se pudo iniciar WebGL</div>
                <div className="mt-1 text-white/60">{err}</div>
                <button onClick={() => { setErr(""); setPhase("select"); }} className="mt-3 border border-white/40 px-4 py-1 text-xs uppercase tracking-widest">Reintentar</button>
              </div>
            )}
          </div>
          </div>
        </div>
      )}

      {(phase === "ready" || phase === "paused") && !editing && (
        <div onClick={enter} className="absolute inset-0 flex cursor-pointer items-end justify-start overflow-y-auto bg-gradient-to-t from-black/85 via-black/30 to-black/20 p-[5vw] pb-[max(5vw,env(safe-area-inset-bottom))] pl-[max(5vw,env(safe-area-inset-left))]" style={{ touchAction: "pan-y" }}>
          <div className="max-w-4xl">
            <div className="text-xs uppercase tracking-[0.5em] text-[#ff6a2b]">{phase === "paused" ? "En pausa" : "Ciudad lista"}</div>
            <h2 className="mt-1 text-[clamp(36px,7vw,88px)] font-black uppercase leading-[0.9] tracking-tighter" style={{ fontFamily: "Impact, 'Arial Black', sans-serif" }}>
              {phase === "paused" ? "Continuar" : "Entrar en la ciudad"}
            </h2>
            <div className="mt-5 grid grid-cols-1 gap-x-8 gap-y-1 text-[12px] sm:grid-cols-2">
              {(touchOn ? TOUCH_CONTROLS : CONTROLS).map(([k, v]) => (
                <div key={k} className="flex gap-3"><span className="w-40 shrink-0 font-bold text-[#ff9a3c]">{k}</span><span className="text-white/70">{v}</span></div>
              ))}
            </div>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <div className="inline-block bg-[#ff6a2b] px-10 py-3 text-base font-black uppercase tracking-[0.4em] text-black">{touchOn ? "Toca para jugar" : "Clic para jugar"}</div>
              <button onClick={(e) => { e.stopPropagation(); setPanel(true); }} className="min-h-11 border border-white/40 bg-black/40 px-5 text-xs uppercase tracking-[0.3em] text-white/85">Ajustes de control</button>
              {/* SOLO PRUEBAS (temporal, se quitará): vuelo sin colisión para revisar el mapa y los faros */}
              <button role="switch" aria-checked={fly} onClick={(e) => { e.stopPropagation(); setFly((v) => !v); }}
                className={`min-h-11 border px-5 text-xs uppercase tracking-[0.3em] ${fly ? "border-[#ff6a2b] bg-[#ff6a2b]/20 text-[#ffb08a]" : "border-white/40 bg-black/40 text-white/85"}`}>
                Volar (pruebas): {fly ? "sí" : "no"}
              </button>
            </div>
            {fly && <div className="mt-2 text-[11px] text-[#ffb08a]">Vuelo sin colisión: mueve hacia donde miras · Saltar sube · Agacharse baja · Sprint acelera. Al apagarlo vuelves de pie al suelo más cercano.</div>}
            <div className="mt-3 text-[11px] text-white/45">Usa auriculares: el sonido es espacial. Un haz de luz naranja marca el faro más cercano.</div>
          </div>
        </div>
      )}
      {/* ---------------- Panel de rendimiento (F3) ---------------- */}
      {perfOn && perf && (
        <div className="pointer-events-none absolute left-3 top-3 w-[290px] border border-white/20 bg-black/65 p-2 text-[10.5px] leading-[1.45] tabular-nums text-white/85">
          <div className="mb-1 text-[#ff9a3c]">RENDIMIENTO</div>
          <div>fps {perf.fps.toFixed(0)} · frame p95 {perf.ft95.toFixed(1)} ms</div>
          <div>CPU hilo principal media {perf.cpuMean.toFixed(2)} · p95 {perf.cpu95.toFixed(2)} ms</div>
          <div>draw calls {perf.calls.toFixed(0)} · tris {(perf.tris / 1000).toFixed(0)}k</div>
          <div>chunks {perf.chunksVisible}/{perf.chunksTotal} · sombras redibujadas {perf.shadowUpdates}</div>
          {perf.heapMB > 0 && <div>heap JS {perf.heapMB.toFixed(0)} MB</div>}
        </div>
      )}
      {panel && <ControlsPanel input={engineRef.current?.input ?? null} touchOn={touchOn} onClose={() => setPanel(false)} onEdit={() => { setPanel(false); setEditing(true); }} />}
    </div>
  );
}
