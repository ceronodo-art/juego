import { useCallback, useEffect, useRef, useState } from "react";
import { Engine, type HudData, type Quality } from "./game/engine";

type Phase = "select" | "loading" | "ready" | "playing" | "paused" | "error";

const QUALITIES: { id: Quality; name: string; desc: string }[] = [
  { id: "low", name: "BÁSICO", desc: "Para equipos modestos · sin sombras · 480 m de vista" },
  { id: "medium", name: "EQUILIBRADO", desc: "Sombras suaves · 800 m de vista" },
  { id: "high", name: "CINEMÁTICO", desc: "Sombras 2K · bloom · antialias · 1250 m de vista" },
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
  ["M", "Silenciar música"],
  ["R", "Volver a un punto seguro (2 veces = inicio)"],
];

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
    <div className="relative h-9 w-[420px] max-w-[70vw] overflow-hidden border-y border-white/30 bg-black/30 backdrop-blur-[2px]"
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
  const [quality, setQuality] = useState<Quality>(() => {
    const c = navigator.hardwareConcurrency || 4;
    return c <= 4 ? "low" : c >= 10 ? "high" : "medium";
  });
  const [hud, setHud] = useState<HudData | null>(null);
  const [toast, setToast] = useState<{ title: string; sub?: string; id: number } | null>(null);
  const [help, setHelp] = useState(true);
  const [err, setErr] = useState("");
  const phaseRef = useRef<Phase>(phase);
  phaseRef.current = phase;
  const started = useRef(false);

  const load = useCallback(async () => {
    if (!hostRef.current) return;
    setPhase("loading");
    try {
      const eng = new Engine(hostRef.current, quality, {
        onToast: (title, sub) => setToast({ title, sub, id: performance.now() }),
        onLock: (locked) => {
          if (locked) { started.current = true; setPhase("playing"); }
          else if (started.current) setPhase("paused");
        },
      });
      await eng.init();
      engineRef.current = eng;
      eng.start();
      setPhase("ready");
    } catch (e) {
      console.error(e);
      setErr(e instanceof Error ? e.message : String(e));
      setPhase("error");
    }
  }, [quality]);

  const enter = useCallback(() => {
    engineRef.current?.lock();
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => {
      const e = engineRef.current;
      if (e && (phaseRef.current === "playing" || phaseRef.current === "paused")) setHud({ ...e.hud });
    }, 90);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4600);
    return () => window.clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.code === "KeyH" && phaseRef.current === "playing") setHelp((h) => !h); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  useEffect(() => () => { engineRef.current?.dispose(); engineRef.current = null; }, []);

  const showHud = phase === "playing" || phase === "paused";
  const speedKmh = hud ? Math.round(hud.speed * 3.6) : 0;

  return (
    <div className="fixed inset-0 select-none overflow-hidden bg-[#0b0c0e] font-mono text-white">
      <div ref={hostRef} className="absolute inset-0" />

      {/* viñeta y grano */}
      <div className="pointer-events-none absolute inset-0" style={{ background: "radial-gradient(ellipse at center, transparent 55%, rgba(0,0,0,0.55) 100%)" }} />
      <div className="grain pointer-events-none absolute inset-0 opacity-[0.07] mix-blend-overlay" />

      {/* ---------------- HUD ---------------- */}
      {showHud && hud && (
        <>
          <div className="pointer-events-none absolute left-1/2 top-4 flex -translate-x-1/2 flex-col items-center gap-2">
            <Compass heading={hud.heading} />
            {hud.targetDist >= 0 && (
              <div className="flex items-center gap-3 border border-white/20 bg-black/35 px-3 py-1 text-xs backdrop-blur-[2px]">
                <span className="inline-block text-lg leading-none text-[#ff9a3c]" style={{ transform: `rotate(${(hud.targetArrow * 180) / Math.PI}deg)` }}>▲</span>
                <span className="uppercase tracking-widest text-white/60">Mirador</span>
                <span className="font-bold">{hud.targetName}</span>
                <span className="text-[#ff9a3c]">{Math.round(hud.targetDist)} m</span>
              </div>
            )}
          </div>

          <div className="pointer-events-none absolute right-5 top-4 text-right text-xs uppercase tracking-widest">
            <div className="text-white/50">Miradores</div>
            <div className="text-3xl font-black leading-none text-[#ff6a2b]">{hud.found}<span className="text-white/40">/{hud.total}</span></div>
            <div className="mt-2 text-white/60">{hud.envName}</div>
            <div className="mt-1 text-[10px] text-white/35">{Math.round(hud.fps)} fps · res {Math.round(hud.res * 100)}%</div>
          </div>

          <div className="pointer-events-none absolute bottom-6 left-6">
            <div className="flex items-end gap-6">
              <div>
                <div className="text-[10px] uppercase tracking-[0.3em] text-white/50">Velocidad</div>
                <div className="text-6xl font-black leading-none tabular-nums">{speedKmh}<span className="ml-1 text-sm font-normal text-white/50">km/h</span></div>
              </div>
              <div>
                <div className="text-[10px] uppercase tracking-[0.3em] text-white/50">Altura</div>
                <div className="text-3xl font-black leading-none tabular-nums">{Math.round(hud.height)}<span className="ml-1 text-sm font-normal text-white/50">m</span></div>
              </div>
            </div>
            <div className="mt-2 inline-block border-l-4 border-[#ff6a2b] bg-black/40 px-2 py-0.5 text-xs uppercase tracking-[0.25em]">{hud.mode}</div>
          </div>

          {hud.fp && <div className="pointer-events-none absolute left-1/2 top-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/70" />}

          {toast && (
            <div key={toast.id} className="toast pointer-events-none absolute bottom-24 left-1/2 -translate-x-1/2 text-center">
              <div className="border-y-2 border-[#ff6a2b] bg-black/55 px-10 py-3 backdrop-blur-sm">
                <div className="text-2xl font-black uppercase tracking-[0.25em]">{toast.title}</div>
                {toast.sub && <div className="mt-1 text-sm uppercase tracking-widest text-white/70">{toast.sub}</div>}
              </div>
            </div>
          )}

          {help && phase === "playing" && (
            <div className="pointer-events-none absolute bottom-6 right-6 w-[290px] border border-white/20 bg-black/45 p-3 text-[11px] leading-relaxed backdrop-blur-[2px]">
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
        <div className="absolute inset-0 flex items-center justify-center bg-[#0e0f11]" style={{ backgroundImage: "linear-gradient(180deg,#14161a 0%,#0b0c0e 100%)" }}>
          <div className="w-[min(920px,92vw)]">
            <div className="mb-1 text-xs uppercase tracking-[0.5em] text-[#ff6a2b]">Exploración · Parkour · Distopía</div>
            <h1 className="text-[clamp(48px,11vw,140px)] font-black uppercase leading-[0.85] tracking-tighter" style={{ fontFamily: "Impact, 'Arial Black', sans-serif" }}>
              Horizonte<br /><span className="text-[#ff6a2b]">de Hormigón</span>
            </h1>
            <p className="mt-5 max-w-xl text-sm leading-relaxed text-white/65">
              Una ciudad brutalista de 2,3 km, vacía y silenciosa. Corre, trepa y salta por sus azoteas, viaductos y torres mientras una música
              generativa reacciona a tu velocidad, a tu altura y a hacia dónde miras. Encuentra los miradores y quédate a contemplar.
            </p>

            {phase === "select" && (
              <>
                <div className="mt-8 grid gap-3 sm:grid-cols-3">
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
                <div className="mt-3 text-[11px] text-white/35">Resolución adaptable automática: si tu equipo va justo, el juego baja la resolución solo para mantener la fluidez.</div>
              </>
            )}
            {phase === "loading" && (
              <div className="mt-10">
                <div className="text-sm uppercase tracking-[0.4em] text-white/70">Vertiendo hormigón…</div>
                <div className="mt-3 h-1 w-full overflow-hidden bg-white/10"><div className="loadbar h-full w-1/3 bg-[#ff6a2b]" /></div>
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
      )}

      {(phase === "ready" || phase === "paused") && (
        <div onClick={enter} className="absolute inset-0 flex cursor-pointer items-end justify-start bg-gradient-to-t from-black/85 via-black/30 to-black/20 p-[5vw]">
          <div className="max-w-4xl">
            <div className="text-xs uppercase tracking-[0.5em] text-[#ff6a2b]">{phase === "paused" ? "En pausa" : "Ciudad lista"}</div>
            <h2 className="mt-1 text-[clamp(36px,7vw,88px)] font-black uppercase leading-[0.9] tracking-tighter" style={{ fontFamily: "Impact, 'Arial Black', sans-serif" }}>
              {phase === "paused" ? "Continuar" : "Entrar en la ciudad"}
            </h2>
            <div className="mt-5 grid grid-cols-1 gap-x-8 gap-y-1 text-[12px] sm:grid-cols-2">
              {CONTROLS.map(([k, v]) => (
                <div key={k} className="flex gap-3"><span className="w-40 shrink-0 font-bold text-[#ff9a3c]">{k}</span><span className="text-white/70">{v}</span></div>
              ))}
            </div>
            <div className="mt-6 inline-block bg-[#ff6a2b] px-10 py-3 text-base font-black uppercase tracking-[0.4em] text-black">Clic para jugar</div>
            <div className="mt-3 text-[11px] text-white/45">Usa auriculares: el sonido es espacial. Un haz de luz naranja marca el mirador más cercano.</div>
          </div>
        </div>
      )}
    </div>
  );
}
