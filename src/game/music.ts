// Música generativa, triste y contemplativa. Solo senos y triángulos suaves (nada de dientes de sierra, dron grave, tensión ni percusión).
//
// Estructura (nunca un bucle fijo):
//  · Armonía: un grafo modal de acordes (la menor / re menor / fa / do / sol / mi menor) que avanza cada 11–22 s con pesos que cambian según
//    el ambiente. Las cuatro voces del colchón son PERSISTENTES y se deslizan de un acorde al siguiente (sin crear nodos).
//  · Melodía: frases cortas de 3–5 notas, estilo caja de música/piano suave, que repiten un motivo transformado (inversión, notas omitidas,
//    ritmo alargado) o estrenan uno nuevo. Cada frase se posa en una nota del acorde y va seguida de silencio.
//  · Silencios: tras cada frase hay reposo (6–14 s); a menudo «silencio profundo» (el colchón se apaga por completo unos 10–20 s).
//  · Reacciones suaves: altura → registro más agudo, más aire y más eco; velocidad → frases algo más seguidas y una voz grave muy tenue;
//    miradores → resplandor tras descubrir uno (acordes más luminosos, más notas) y cercanía; ambiente/hora → modo, registro y densidad.
// Coste: ~25 osciladores persistentes y automatización de parámetros a baja frecuencia; una nota cada pocos segundos (sin nodos nuevos por nota).

const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const rnd = Math.random;
const rr = (a: number, b: number) => a + (b - a) * rnd();

interface Chord { name: string; pad: number[]; root: number; tones: number[] }
// cuatro voces del colchón, nota raíz grave y notas de reposo para cerrar las frases
const CH: Record<string, Chord> = {
  Am: { name: "Am", pad: [57, 60, 64, 71], root: 45, tones: [57, 60, 64, 69, 72, 76] },
  F: { name: "F", pad: [53, 57, 60, 64], root: 41, tones: [57, 60, 65, 69, 72, 77] },
  C: { name: "C", pad: [55, 60, 62, 64], root: 48, tones: [60, 64, 67, 72, 76, 79] },
  G: { name: "G", pad: [55, 59, 62, 64], root: 43, tones: [59, 62, 67, 71, 74, 79] },
  Dm: { name: "Dm", pad: [57, 62, 65, 69], root: 50, tones: [62, 65, 69, 74, 77, 81] },
  Em: { name: "Em", pad: [55, 59, 62, 64], root: 40, tones: [59, 62, 64, 67, 71, 76] },
};
/** Transiciones: [siguiente, peso]. */
const GRAPH: Record<string, [string, number][]> = {
  Am: [["F", 3], ["C", 2], ["Dm", 2], ["Em", 1.5], ["G", 1]],
  F: [["C", 2.5], ["Am", 2.5], ["G", 1.2], ["Dm", 1]],
  C: [["G", 2], ["Am", 2.5], ["F", 2.5]],
  G: [["Am", 2.5], ["C", 2], ["Em", 1.5], ["F", 1.2]],
  Dm: [["Am", 3], ["F", 2], ["C", 1.2]],
  Em: [["Am", 3], ["F", 2], ["C", 1.5]],
};
interface EnvMood { bias: Record<string, number>; shift: number; pace: number; bright: number; rest: number }
/** Ambiente (Atardecer, Mediodía brumoso, Noche, Amanecer): sesgo de acordes, registro (semitonos), ritmo, apertura del timbre y duración del reposo. */
const ENV: EnvMood[] = [
  { bias: { Am: 1.2, F: 1.2, Dm: 1 }, shift: 0, pace: 1, bright: 0.55, rest: 1 },
  { bias: { C: 1.5, F: 1.2, G: 1.2 }, shift: 5, pace: 0.95, bright: 0.8, rest: 0.9 },
  { bias: { Am: 1.6, Dm: 1.5, Em: 1.4 }, shift: -5, pace: 1.3, bright: 0.3, rest: 1.35 },
  { bias: { F: 1.6, C: 1.5, G: 1.2 }, shift: 2, pace: 1.05, bright: 0.65, rest: 1 },
];
/** Pentatónica menor de la (la, do, re, mi, sol) en tres octavas: reserva de notas de la melodía. */
const SCALE = [57, 60, 62, 64, 67, 69, 72, 74, 76, 79, 81, 84, 86, 88];

export interface MusicState {
  intensity: number; // 0–1 velocidad suavizada
  alt: number;       // 0–1 altura suavizada
  open: number;      // 0–1 apertura del espacio
  calm: number;      // 0–1 contemplación (quieto)
  glow: number;      // 0–1 resplandor tras un mirador
  found: number;     // 0–1 miradores hallados
  night: number;
  env: number;
}

interface Voice { o1: OscillatorNode; o2: OscillatorNode; g: GainNode; p: StereoPannerNode; free: number }

export class Music {
  private c: AudioContext;
  private padVoices: { a: OscillatorNode; b: OscillatorNode }[] = [];
  private padF: BiquadFilterNode;
  private padG: GainNode;
  private lowO: OscillatorNode;
  private lowO2: OscillatorNode;
  private lowG: GainNode;
  private airG: GainNode;
  private airO: OscillatorNode[] = [];
  private melF: BiquadFilterNode;
  private voices: Voice[] = [];
  private chord: Chord = CH.Am;
  private chordUntil = 0;
  private phraseAt = 0;   // instante de la próxima frase
  private phraseEnd = 0;  // fin de la frase en curso
  private deepUntil = 0;  // silencio profundo hasta…
  private motif: { idx: number[]; gaps: number[] } | null = null;
  private anchor = 5;
  private level = 0;      // nivel del colchón (0 = silencio)
  /** Presencia musical suavizada (0 silencio profundo … 1 frase sonando): el ambiente la usa para quedarse siempre por debajo. */
  get presence() { return this.level; }
  private started = false;

  constructor(ctx: AudioContext, out: AudioNode, echo: AudioNode) {
    const c = (this.c = ctx);
    // colchón: cuatro voces (seno + triángulo muy suave) → paso bajo móvil → nivel
    this.padF = c.createBiquadFilter(); this.padF.type = "lowpass"; this.padF.frequency.value = 900; this.padF.Q.value = 0.3;
    this.padG = c.createGain(); this.padG.gain.value = 0;
    this.padF.connect(this.padG); this.padG.connect(out);
    for (let i = 0; i < 4; i++) {
      const a = c.createOscillator(); a.type = "sine";
      const b = c.createOscillator(); b.type = "triangle"; b.detune.value = i % 2 ? 6 : -6;
      const ga = c.createGain(); ga.gain.value = 0.054;
      const gb = c.createGain(); gb.gain.value = 0.021;
      a.connect(ga); b.connect(gb); ga.connect(this.padF); gb.connect(this.padF);
      a.frequency.value = b.frequency.value = mtof(CH.Am.pad[i]);
      a.start(); b.start();
      this.padVoices.push({ a, b });
    }
    const lfo = c.createOscillator(); lfo.frequency.value = 0.045;
    const lfoG = c.createGain(); lfoG.gain.value = 180;
    lfo.connect(lfoG); lfoG.connect(this.padF.frequency); lfo.start();
    // voz grave muy tenue (aparece solo al avanzar): la raíz del acorde una octava abajo
    this.lowO = c.createOscillator(); this.lowO.type = "sine";
    this.lowO2 = c.createOscillator(); this.lowO2.type = "triangle";
    this.lowG = c.createGain(); this.lowG.gain.value = 0;
    const lf = c.createBiquadFilter(); lf.type = "lowpass"; lf.frequency.value = 260;
    const l2 = c.createGain(); l2.gain.value = 0.25;
    this.lowO.connect(lf); this.lowO2.connect(l2); l2.connect(lf);
    lf.connect(this.lowG); this.lowG.connect(out);
    this.lowO.frequency.value = this.lowO2.frequency.value = mtof(45 - 12);
    this.lowO.start(); this.lowO2.start();
    // aire: dos senos agudos del acorde que crecen con la altura
    const af = c.createBiquadFilter(); af.type = "highpass"; af.frequency.value = 700;
    this.airG = c.createGain(); this.airG.gain.value = 0;
    af.connect(this.airG); this.airG.connect(out); this.airG.connect(echo);
    for (const m of [81, 88]) {
      const o = c.createOscillator(); o.type = "sine"; o.frequency.value = mtof(m);
      const g = c.createGain(); g.gain.value = m === 88 ? 0.5 : 1;
      o.connect(g); g.connect(af); o.start(); this.airO.push(o);
    }
    // melodía: 8 voces persistentes (fundamental + segundo armónico tenue) → paso bajo → salida + eco
    this.melF = c.createBiquadFilter(); this.melF.type = "lowpass"; this.melF.frequency.value = 2200; this.melF.Q.value = 0.2;
    this.melF.connect(out); this.melF.connect(echo);
    for (let i = 0; i < 8; i++) {
      const o1 = c.createOscillator(); o1.type = "sine";
      const o2 = c.createOscillator(); o2.type = "sine";
      const g = c.createGain(); g.gain.value = 0;
      const h = c.createGain(); h.gain.value = 0.16;
      const p = c.createStereoPanner();
      o1.connect(g); o2.connect(h); h.connect(g); g.connect(p); p.connect(this.melF);
      o1.start(); o2.start();
      this.voices.push({ o1, o2, g, p, free: 0 });
    }
  }

  // ------------------------------------------------------------------ voces
  private note(t: number, midi: number, vel: number, dur: number, pan: number) {
    let v = this.voices[0];
    for (const q of this.voices) { if (q.free <= t) { v = q; break; } if (q.free < v.free) v = q; }
    v.free = t + dur;
    const f = mtof(midi);
    v.o1.frequency.setValueAtTime(f, t); v.o2.frequency.setValueAtTime(f * 2, t);
    v.p.pan.setValueAtTime(pan, t);
    const g = v.g.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(0.0001, t);
    g.exponentialRampToValueAtTime(Math.max(0.0002, 0.16 * vel), t + 0.04);
    g.exponentialRampToValueAtTime(0.0001, t + dur);
    g.setValueAtTime(0, t + dur + 0.01);
  }

  private setChord(ch: Chord, t: number, shift: number) {
    this.chord = ch;
    this.padVoices.forEach((v, i) => {
      const f = mtof(ch.pad[i] + shift);
      v.a.frequency.setTargetAtTime(f, t, 2.2); v.b.frequency.setTargetAtTime(f, t, 2.2);
    });
    const r = mtof(ch.root + shift - 12);
    this.lowO.frequency.setTargetAtTime(r, t, 2.0); this.lowO2.frequency.setTargetAtTime(r, t, 2.0);
    this.airO[0].frequency.setTargetAtTime(mtof(ch.tones[2] + 24 + shift), t, 3);
    this.airO[1].frequency.setTargetAtTime(mtof(ch.tones[3] + 24 + shift), t, 3);
  }

  private nextChord(env: number, glow: number): Chord {
    const opts = GRAPH[this.chord.name];
    const bias = ENV[env]?.bias ?? {};
    let sum = 0;
    const w = opts.map(([n, p]) => {
      const bright = glow > 0.2 && (n === "C" || n === "F" || n === "G") ? 1 + glow : 1;
      const x = p * (bias[n] ?? 1) * bright; sum += x; return x;
    });
    let r = rnd() * sum;
    for (let i = 0; i < opts.length; i++) { r -= w[i]; if (r <= 0) return CH[opts[i][0]]; }
    return CH[opts[0][0]];
  }

  /** Programa una frase (3–5 notas) desde `t`; devuelve su duración. */
  private phrase(t: number, st: MusicState, e: EnvMood): number {
    const lo = 3 + Math.round(st.alt * 4), hi = SCALE.length - 1;
    let m = this.motif;
    if (!m || rnd() < 0.4) { // motivo nuevo
      const n = 3 + Math.floor(rnd() * 3);
      const idx = [0];
      for (let i = 1; i < n; i++) idx.push(idx[i - 1] + (rnd() < 0.7 ? (rnd() < 0.5 ? 1 : -1) : (rnd() < 0.5 ? 2 : -2)));
      m = { idx, gaps: idx.map(() => rr(1.3, 3.0)) };
    } else { // el mismo motivo, transformado
      const k = rnd();
      m = { idx: m.idx.slice(), gaps: m.gaps.slice() };
      if (k < 0.25) m.idx = m.idx.map((x) => -x);
      else if (k < 0.5) m.idx.reverse();
      else if (k < 0.7 && m.idx.length > 3) { m.idx.pop(); m.gaps.pop(); }
      else m.gaps = m.gaps.map((g) => g * rr(1.1, 1.5));
    }
    this.motif = m;
    this.anchor = clamp(this.anchor + (rnd() < 0.5 ? -1 : 1) * Math.floor(rnd() * 3), lo + 1, hi - 4);
    const stretch = e.pace * (1 - 0.22 * st.intensity) * (1 - 0.1 * st.glow);
    let tt = t, vel = rr(0.7, 0.95);
    for (let i = 0; i < m.idx.length; i++) {
      const last = i === m.idx.length - 1;
      let midi = SCALE[clamp(this.anchor + m.idx[i], lo, hi)] + e.shift;
      if (last) { // la frase se posa en una nota del acorde, larga y más suave
        const tones = this.chord.tones.filter((x) => Math.abs(x + e.shift - midi) <= 5);
        if (tones.length) midi = tones[Math.floor(rnd() * tones.length)] + e.shift;
      }
      this.note(tt, midi, vel * (last ? 0.9 : 1), last ? rr(5, 7) : rr(3, 4.5), (rnd() - 0.5) * 0.7);
      if (st.glow > 0.3 && rnd() < 0.4) this.note(tt + 0.35, midi + 12, vel * 0.3, 3, (rnd() - 0.5) * 0.9); // tras un mirador: eco de octava muy tenue
      vel *= 0.9;
      tt += m.gaps[i] * stretch;
    }
    return tt - t;
  }

  // ------------------------------------------------------------------ por tick (~20 Hz desde el motor)
  update(dt: number, st: MusicState) {
    const now = this.c.currentTime;
    const e = ENV[st.env] ?? ENV[0];
    const k = (tc: number) => 1 - Math.exp(-dt / tc);
    if (!this.started) { // la partida empieza casi en silencio y el colchón entra despacio
      this.started = true;
      this.setChord(CH.Am, now, e.shift);
      this.chordUntil = now + rr(9, 13);
      this.phraseAt = now + rr(5, 9);
      this.phraseEnd = now;
    }
    if (now >= this.chordUntil) {
      this.setChord(this.nextChord(st.env, st.glow), now, e.shift);
      this.chordUntil = now + rr(11, 22) * (st.env === 2 ? 1.3 : 1);
    }
    if (now + 0.5 >= this.phraseAt) {
      const t0 = Math.max(now + 0.1, this.phraseAt);
      const dur = this.phrase(t0, st, e);
      this.phraseEnd = t0 + dur + 4;
      const deep = rnd() < 0.33 + 0.15 * st.calm - 0.2 * st.intensity - 0.2 * st.glow;
      const rest = rr(6, 14) * e.rest * (1 - 0.35 * st.intensity) * (1 - 0.2 * st.glow) * (1 + 0.15 * st.calm);
      const extra = deep ? rr(8, 15) : 0;
      this.deepUntil = deep ? t0 + dur + rr(2, 4) + extra : 0;
      this.phraseAt = t0 + dur + rest + extra;
    }
    // el colchón suena durante la frase, se retira en el reposo y desaparece en el silencio profundo
    const deepNow = now < this.deepUntil;
    const lvl = deepNow ? 0 : now < this.phraseEnd ? 1 : 0.45;
    this.level += (lvl - this.level) * k(deepNow ? 3.5 : 5);
    const br = 0.55 + 0.9 * (e.bright + 0.25 * st.alt);
    this.padG.gain.setTargetAtTime(0.9 * this.level * (0.85 + 0.15 * st.open), now, 1.5);
    this.padF.frequency.setTargetAtTime((380 + 1800 * clamp(st.open, 0, 1) + 300 * st.intensity) * br, now, 1.0);
    this.melF.frequency.setTargetAtTime((1300 + 2600 * (e.bright + 0.3 * st.alt)) * (1 + 0.2 * st.glow), now, 1.0);
    this.lowG.gain.setTargetAtTime(deepNow ? 0 : 0.045 * clamp((st.intensity - 0.35) / 0.65, 0, 1), now, 1.5);
    this.airG.gain.setTargetAtTime(deepNow ? 0 : (0.85 + 0.15 * Math.sin(now * 0.44)) * clamp(0.011 * (st.alt * 1.1 + 0.5 * st.glow + 0.4 * st.found * st.alt + 0.3 * st.calm * st.alt) * (0.6 + e.bright), 0, 0.024), now, 1.8);
  }
}
