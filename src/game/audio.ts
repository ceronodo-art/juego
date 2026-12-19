// Motor de audio 100% procedural (WebAudio). Sin archivos: música generativa por stems + ambiente + efectos.
// Rendimiento: voces en POOLS persistentes (osciladores/fuentes de ruido que nunca se destruyen; cada evento solo
// automatiza filtro y ganancia), parámetros continuos a 5–20 Hz con constantes de tiempo, limitador final.
const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const rnd = Math.random;

const CHORDS = [
  [45, 52, 55, 59, 60], // 0 Am9
  [41, 48, 52, 57, 59], // 1 Fmaj7#11
  [48, 55, 59, 62, 64], // 2 Cmaj9
  [43, 50, 57, 59, 64], // 3 G6/9
  [50, 57, 60, 64, 65], // 4 Dm9
  [40, 47, 50, 55, 59], // 5 Em7
];
const ROOTS = [33, 29, 36, 31, 26, 28];
/** Progresión por ambiente (Atardecer, Mediodía brumoso, Noche, Amanecer): la misma paleta triste, con distinta luz. Cambia solo al terminar cada compás de 4. */
const SETS: number[][] = [[0, 1, 2, 3], [2, 0, 1, 3], [0, 4, 1, 5], [1, 3, 0, 2]];
/** Brillo, densidad de campanas y eco por ambiente. */
const MOOD = [
  { bright: 0.6, bells: 1.0, echo: 0.46, sub: 1.0 },
  { bright: 0.85, bells: 0.8, echo: 0.4, sub: 0.8 },
  { bright: 0.25, bells: 0.7, echo: 0.58, sub: 1.25 },
  { bright: 0.5, bells: 0.9, echo: 0.5, sub: 0.9 },
];
const PENTA = [69, 72, 74, 76, 79, 81, 84, 86, 88];
const TOWERS: [number, number][] = [[-1750, 900], [1700, -1350], [300, 2050], [-1200, -1850]];

export interface AudioState {
  speed: number; height: number; pitch: number; onGround: boolean; sliding: boolean; wall: boolean; sprint: boolean;
  pos: [number, number, number]; fwd: [number, number, number]; target: [number, number, number] | null;
  vy: number; open: number; canyon: number; surface: number; night: number; danger: number; vel: [number, number, number]; yaw: number;
  env: number; found: number; near: number; // ambiente (0–3), fracción de miradores hallados (0–1), cercanía al mirador pendiente (0–1)
}

interface NVoice { src: AudioBufferSourceNode; f: BiquadFilterNode; g: GainNode; p: StereoPannerNode; free: number }
interface TVoice { o: OscillatorNode; g: GainNode; p: StereoPannerNode; free: number }

export class GameAudio {
  ctx: AudioContext;
  private master: GainNode;
  private mix: GainNode;
  private musicBus: GainNode;
  private musicDuck: GainNode;
  private sfxBus: GainNode;
  private ambBus: GainNode;
  private ambLP: BiquadFilterNode;
  private revIn: GainNode;
  private revOpen: GainNode;
  private revCanyon: GainNode;
  private revSendMusic: GainNode;
  private revSendSfx: GainNode;
  private noiseBuf: AudioBuffer;
  private delayIn: GainNode;
  private padFilter: BiquadFilterNode;
  private droneFilter: BiquadFilterNode;
  private droneA: OscillatorNode;
  private droneB: OscillatorNode;
  private droneSub: OscillatorNode;
  private tensionG: GainNode;
  private airG: GainNode;
  private airF: BiquadFilterNode;
  private hiOsc: OscillatorNode[] = [];
  private fbG: GainNode;
  private subG: GainNode;
  private tensionF: BiquadFilterNode;
  private windGain: GainNode;
  private windFilter: BiquadFilterNode;
  private windPan: PannerNode;
  private whistleG: GainNode;
  private whistleF: BiquadFilterNode;
  private slideGain: GainNode;
  private slideF: BiquadFilterNode;
  private wallGain: GainNode;
  private trafficG: GainNode;
  private humG: GainNode;
  private panner: PannerNode;
  private nPoolS: NVoice[] = [];
  private nPoolM: NVoice[] = [];
  private tPoolS: TVoice[] = [];
  private tPoolM: TVoice[] = [];
  private beat = 60 / 62;
  private stepDur = 60 / 62 / 4;
  private nextT = 0;
  private step = 0;
  private intensity = 0;
  private open = 0.6;
  private canyon = 0.2;
  private danger = 0;
  private night = 0;
  private envIdx = 0;
  private bright = 0.6;
  private bellK = 1;
  private calm = 0;
  private glow = 0;     // resplandor tras descubrir un mirador (decae en ~40 s)
  private found = 0;
  private near = 0;
  private alt = 0;       // altura suavizada (0 calle … 1 muy alto)
  private arpI = 0;
  private hasTarget = false;
  private pingEvery = 32;
  private side = 0;
  private slow = 0;
  private evT = 0;
  private vol = 0.9;
  muted = false;
  ready = false;

  constructor() {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const c = (this.ctx = new AC({ latencyHint: "interactive" }));
    // cadena final: mezcla → compresor suave → limitador → volumen maestro
    this.master = c.createGain(); this.master.gain.value = this.vol;
    const limiter = c.createDynamicsCompressor();
    limiter.threshold.value = -3; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.1;
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -20; comp.knee.value = 18; comp.ratio.value = 3.2; comp.attack.value = 0.012; comp.release.value = 0.28;
    this.mix = c.createGain(); this.mix.gain.value = 1;
    this.mix.connect(comp); comp.connect(limiter); limiter.connect(this.master); this.master.connect(c.destination);

    this.musicDuck = c.createGain(); this.musicDuck.gain.value = 1; this.musicDuck.connect(this.mix);
    this.musicBus = c.createGain(); this.musicBus.gain.value = 0.55; this.musicBus.connect(this.musicDuck);
    this.sfxBus = c.createGain(); this.sfxBus.gain.value = 0.95; this.sfxBus.connect(this.mix);
    this.ambLP = c.createBiquadFilter(); this.ambLP.type = "lowpass"; this.ambLP.frequency.value = 9000;
    this.ambBus = c.createGain(); this.ambBus.gain.value = 0.9; this.ambBus.connect(this.ambLP); this.ambLP.connect(this.mix);

    // reverberación dual: sala abierta (cola larga y oscura) / cañón de calle (corta, brillante, con flutter)
    this.revIn = c.createGain();
    const convA = c.createConvolver(); convA.buffer = this.makeIR(4.2, 2.4, 0.12, 0.88);
    const convB = c.createConvolver(); convB.buffer = this.makeIR(1.5, 1.6, 0.55, 0.5, true);
    this.revOpen = c.createGain(); this.revOpen.gain.value = 0.9;
    this.revCanyon = c.createGain(); this.revCanyon.gain.value = 0.1;
    this.revIn.connect(convA); this.revIn.connect(convB);
    convA.connect(this.revOpen); convB.connect(this.revCanyon);
    this.revOpen.connect(this.mix); this.revCanyon.connect(this.mix);
    this.revSendMusic = c.createGain(); this.revSendMusic.gain.value = 0.5; this.musicBus.connect(this.revSendMusic); this.revSendMusic.connect(this.revIn);
    this.revSendSfx = c.createGain(); this.revSendSfx.gain.value = 0.16; this.sfxBus.connect(this.revSendSfx); this.revSendSfx.connect(this.revIn);

    // ruido base
    const nl = c.sampleRate * 3;
    this.noiseBuf = c.createBuffer(1, nl, c.sampleRate);
    const nd = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < nl; i++) nd[i] = rnd() * 2 - 1;

    // pools de voces persistentes
    for (let i = 0; i < 14; i++) this.nPoolS.push(this.makeN(this.sfxBus));
    for (let i = 0; i < 5; i++) this.nPoolM.push(this.makeN(this.musicBus));
    for (let i = 0; i < 8; i++) this.tPoolS.push(this.makeT(this.sfxBus));
    for (let i = 0; i < 6; i++) this.tPoolM.push(this.makeT(this.musicBus));

    // eco de campanas
    const dl = c.createDelay(2); dl.delayTime.value = this.beat * 0.75;
    const fb = this.fbG = c.createGain(); fb.gain.value = 0.46;
    const dlf = c.createBiquadFilter(); dlf.type = "lowpass"; dlf.frequency.value = 2600;
    this.delayIn = c.createGain(); this.delayIn.gain.value = 1;
    this.delayIn.connect(dl); dl.connect(dlf); dlf.connect(fb); fb.connect(dl);
    const dOut = c.createGain(); dOut.gain.value = 0.6; dlf.connect(dOut); dOut.connect(this.musicBus);

    // stem: dron
    this.droneFilter = c.createBiquadFilter(); this.droneFilter.type = "lowpass"; this.droneFilter.frequency.value = 180; this.droneFilter.Q.value = 2;
    const dg = c.createGain(); dg.gain.value = 0.2;
    this.droneA = c.createOscillator(); this.droneA.type = "sawtooth"; this.droneA.frequency.value = 55;
    this.droneB = c.createOscillator(); this.droneB.type = "sawtooth"; this.droneB.frequency.value = 55.25;
    this.droneSub = c.createOscillator(); this.droneSub.type = "sine"; this.droneSub.frequency.value = 27.5;
    const subG = this.subG = c.createGain(); subG.gain.value = 1.6;
    this.droneA.connect(this.droneFilter); this.droneB.connect(this.droneFilter);
    this.droneFilter.connect(dg); this.droneSub.connect(subG); subG.connect(dg);
    dg.connect(this.musicBus);
    const lfo = c.createOscillator(); lfo.frequency.value = 0.045;
    const lfoG = c.createGain(); lfoG.gain.value = 70;
    lfo.connect(lfoG); lfoG.connect(this.droneFilter.frequency);
    this.droneA.start(); this.droneB.start(); this.droneSub.start(); lfo.start();

    // stem: tensión (segunda menor disonante) — solo suena en caídas/peligro
    this.tensionF = c.createBiquadFilter(); this.tensionF.type = "lowpass"; this.tensionF.frequency.value = 500;
    this.tensionG = c.createGain(); this.tensionG.gain.value = 0;
    for (const [f, d] of [[110, 0], [116.5, 7]] as [number, number][]) {
      const o = c.createOscillator(); o.type = "sawtooth"; o.frequency.value = f; o.detune.value = d;
      o.connect(this.tensionF); o.start();
    }
    this.tensionF.connect(this.tensionG); this.tensionG.connect(this.musicBus);

    // stem: pad
    this.padFilter = c.createBiquadFilter(); this.padFilter.type = "lowpass"; this.padFilter.frequency.value = 900; this.padFilter.Q.value = 0.6;
    const padG = c.createGain(); padG.gain.value = 0.9;
    this.padFilter.connect(padG); padG.connect(this.musicBus);
    const lfo2 = c.createOscillator(); lfo2.frequency.value = 0.07;
    const lfo2G = c.createGain(); lfo2G.gain.value = 260;
    lfo2.connect(lfo2G); lfo2G.connect(this.padFilter.frequency); lfo2.start();

    // stem: aire (altura y contemplación): acorde agudo en triángulos muy suaves + quinta pura; persistente, solo se automatiza su ganancia
    this.airF = c.createBiquadFilter(); this.airF.type = "highpass"; this.airF.frequency.value = 700;
    this.airG = c.createGain(); this.airG.gain.value = 0;
    this.airF.connect(this.airG); this.airG.connect(this.musicBus); this.airG.connect(this.delayIn);
    for (const [m, det] of [[81, -4], [88, 5], [93, -2]] as [number, number][]) {
      const o = c.createOscillator(); o.type = m === 88 ? "sine" : "triangle"; o.frequency.value = mtof(m); o.detune.value = det;
      const g = c.createGain(); g.gain.value = m === 93 ? 0.35 : 0.7;
      o.connect(g); g.connect(this.airF); o.start(); this.hiOsc.push(o);
    }
    const alfo = c.createOscillator(); alfo.frequency.value = 0.09;
    const alg = c.createGain(); alg.gain.value = 0.35; alfo.connect(alg); alg.connect(this.airG.gain); alfo.start();

    // viento espacial (HRTF): su posición se coloca contra la dirección de avance → "viento de cara"
    this.windFilter = c.createBiquadFilter(); this.windFilter.type = "bandpass"; this.windFilter.frequency.value = 500; this.windFilter.Q.value = 0.5;
    this.windGain = c.createGain(); this.windGain.gain.value = 0.0;
    this.windPan = c.createPanner(); this.windPan.panningModel = "HRTF"; this.windPan.distanceModel = "linear"; this.windPan.refDistance = 1; this.windPan.maxDistance = 20; this.windPan.rolloffFactor = 0.2;
    this.loopNoise(this.windFilter);
    this.windFilter.connect(this.windGain); this.windGain.connect(this.windPan); this.windPan.connect(this.sfxBus);
    const wlfo = c.createOscillator(); wlfo.frequency.value = 0.13;
    const wlg = c.createGain(); wlg.gain.value = 150;
    wlfo.connect(wlg); wlg.connect(this.windFilter.frequency); wlfo.start();
    // silbido del viento entre torres
    this.whistleF = c.createBiquadFilter(); this.whistleF.type = "bandpass"; this.whistleF.frequency.value = 900; this.whistleF.Q.value = 22;
    this.whistleG = c.createGain(); this.whistleG.gain.value = 0;
    this.loopNoise(this.whistleF); this.whistleF.connect(this.whistleG); this.whistleG.connect(this.windPan);
    const wl2 = c.createOscillator(); wl2.frequency.value = 0.21;
    const wl2g = c.createGain(); wl2g.gain.value = 180;
    wl2.connect(wl2g); wl2g.connect(this.whistleF.frequency); wl2.start();

    // deslizamiento y rozamiento en pared
    this.slideF = c.createBiquadFilter(); this.slideF.type = "bandpass"; this.slideF.frequency.value = 1300; this.slideF.Q.value = 0.9;
    this.slideGain = c.createGain(); this.slideGain.gain.value = 0;
    this.loopNoise(this.slideF); this.slideF.connect(this.slideGain); this.slideGain.connect(this.sfxBus);
    const wf = c.createBiquadFilter(); wf.type = "bandpass"; wf.frequency.value = 2600; wf.Q.value = 4;
    this.wallGain = c.createGain(); this.wallGain.gain.value = 0;
    this.loopNoise(wf); wf.connect(this.wallGain); this.wallGain.connect(this.sfxBus);

    // ambiente: tráfico lejano (grave, modulado lentamente) + zumbido eléctrico 50/100/150 Hz
    const tf = c.createBiquadFilter(); tf.type = "lowpass"; tf.frequency.value = 170; tf.Q.value = 0.7;
    this.trafficG = c.createGain(); this.trafficG.gain.value = 0.05;
    this.loopNoise(tf); tf.connect(this.trafficG); this.trafficG.connect(this.ambBus);
    const tl = c.createOscillator(); tl.frequency.value = 0.07; const tlg = c.createGain(); tlg.gain.value = 0.02;
    tl.connect(tlg); tlg.connect(this.trafficG.gain); tl.start();
    this.humG = c.createGain(); this.humG.gain.value = 0.006;
    const hf = c.createBiquadFilter(); hf.type = "bandpass"; hf.frequency.value = 220; hf.Q.value = 0.8;
    for (const [f, g, t] of [[50, 0.6, "sawtooth"], [100, 1, "sine"], [150, 0.35, "sine"]] as [number, number, OscillatorType][]) {
      const o = c.createOscillator(); o.type = t; o.frequency.value = f; const gg = c.createGain(); gg.gain.value = g;
      o.connect(gg); gg.connect(hf); o.start();
    }
    hf.connect(this.humG); this.humG.connect(this.ambBus);
    // maquinaria distante: 4 emisores HRTF fijos en las torres de refrigeración del horizonte
    TOWERS.forEach(([x, z], i) => {
      const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 160 + i * 20; lp.Q.value = 1.2;
      const pg = c.createGain(); pg.gain.value = 0.5;
      const pl = c.createOscillator(); pl.frequency.value = 1.1 + i * 0.37; const plg = c.createGain(); plg.gain.value = 0.3;
      pl.connect(plg); plg.connect(pg.gain); pl.start();
      const pn = c.createPanner(); pn.panningModel = "equalpower"; pn.distanceModel = "inverse"; pn.refDistance = 120; pn.rolloffFactor = 1.1; pn.maxDistance = 6000;
      if (pn.positionX) { pn.positionX.value = x; pn.positionY.value = 120; pn.positionZ.value = z; }
      this.loopNoise(lp); lp.connect(pg); pg.connect(pn); pn.connect(this.ambBus);
    });

    // sonido posicional de los miradores (HRTF)
    this.panner = c.createPanner();
    this.panner.panningModel = "HRTF"; this.panner.distanceModel = "inverse";
    this.panner.refDistance = 70; this.panner.rolloffFactor = 0.9; this.panner.maxDistance = 4000;
    this.panner.connect(this.sfxBus);

    this.nextT = c.currentTime + 0.2;
    c.resume();
    this.ready = true;
  }

  // ------------------------------------------------------------------ construcción
  private makeIR(sec: number, decay: number, lpA: number, lpB: number, flutter = false) {
    const rate = this.ctx.sampleRate;
    const len = Math.floor(rate * sec);
    const buf = this.ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        lp += ((rnd() * 2 - 1) - lp) * (lpA + lpB * (1 - t) * (1 - t));
        let v = lp * Math.pow(1 - t, decay) * Math.min(1, i / (rate * 0.012)) * 1.8;
        if (flutter) v *= 1 + 0.6 * Math.sin(i / rate * 2 * Math.PI * 23 + ch); // rebotes entre fachadas paralelas
        d[i] = v;
      }
    }
    return buf;
  }
  private loopNoise(dest: AudioNode) {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noiseBuf; s.loop = true; s.playbackRate.value = 0.93 + rnd() * 0.14;
    s.connect(dest); s.start(0, rnd() * 2);
  }
  private makeN(bus: AudioNode): NVoice {
    const c = this.ctx;
    const src = c.createBufferSource(); src.buffer = this.noiseBuf; src.loop = true; src.playbackRate.value = 0.9 + rnd() * 0.2;
    const f = c.createBiquadFilter(); const g = c.createGain(); g.gain.value = 0;
    const p = c.createStereoPanner();
    src.connect(f); f.connect(g); g.connect(p); p.connect(bus); src.start(0, rnd() * 2);
    return { src, f, g, p, free: 0 };
  }
  private makeT(bus: AudioNode): TVoice {
    const c = this.ctx;
    const o = c.createOscillator(); const g = c.createGain(); g.gain.value = 0; const p = c.createStereoPanner();
    o.connect(g); g.connect(p); p.connect(bus); o.start();
    return { o, g, p, free: 0 };
  }
  private take<T extends { free: number }>(pool: T[], t: number, dur: number): T {
    let best = pool[0];
    for (const v of pool) { if (v.free <= t) { best = v; break; } if (v.free < best.free) best = v; }
    best.free = t + dur + 0.03;
    return best;
  }

  setMuted(m: boolean) {
    this.muted = m;
    this.master.gain.setTargetAtTime(m ? 0 : this.vol, this.ctx.currentTime, 0.1);
  }
  setVolume(v: number) {
    this.vol = clamp(v, 0, 1);
    if (!this.muted) this.master.gain.setTargetAtTime(this.vol, this.ctx.currentTime, 0.08);
  }
  setPaused(p: boolean) {
    this.musicBus.gain.setTargetAtTime(p ? 0.22 : 0.55, this.ctx.currentTime, 0.3);
    this.sfxBus.gain.setTargetAtTime(p ? 0.2 : 0.95, this.ctx.currentTime, 0.2);
    this.ambBus.gain.setTargetAtTime(p ? 0.3 : 0.9, this.ctx.currentTime, 0.3);
  }
  /** Ducking de la música (y algo de ambiente) bajo impactos y descubrimientos. */
  private duck(amount: number, release: number) {
    const t = this.ctx.currentTime, g = this.musicDuck.gain;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(1 - clamp(amount, 0, 0.7), t + 0.03);
    g.setTargetAtTime(1, t + 0.06, release);
  }

  // ------------------------------------------------------------------ voces
  private noise(t: number, dur: number, type: BiquadFilterType, f0: number, f1: number, q: number, gain: number, attack = 0.004, music = false, pan = 0) {
    const v = this.take(music ? this.nPoolM : this.nPoolS, t, dur);
    v.f.type = type; v.f.Q.setValueAtTime(q, t);
    v.f.frequency.cancelScheduledValues(t); v.f.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) v.f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    v.g.gain.cancelScheduledValues(t);
    v.g.gain.setValueAtTime(0.0001, t);
    v.g.gain.exponentialRampToValueAtTime(Math.max(gain, 0.0002), t + attack);
    v.g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    v.g.gain.setValueAtTime(0, t + dur + 0.005);
    v.p.pan.setValueAtTime(pan, t);
  }
  private tone(t: number, type: OscillatorType, f0: number, f1: number, dur: number, gain: number, attack = 0.003, music = false, pan = 0) {
    const v = this.take(music ? this.tPoolM : this.tPoolS, t, dur);
    v.o.type = type;
    v.o.frequency.cancelScheduledValues(t); v.o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) v.o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    v.g.gain.cancelScheduledValues(t);
    v.g.gain.setValueAtTime(0.0001, t);
    v.g.gain.exponentialRampToValueAtTime(Math.max(gain, 0.0002), t + attack);
    v.g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    v.g.gain.setValueAtTime(0, t + dur + 0.005);
    v.p.pan.setValueAtTime(pan, t);
  }
  // esfuerzo vocal (formantes): gruñido / exhalación — evento raro, nodos dinámicos aceptables
  private voice(t: number, pitch: number, dur: number, gain: number) {
    const c = this.ctx;
    const o = c.createOscillator(); o.type = "sawtooth";
    o.frequency.setValueAtTime(pitch * 1.15, t); o.frequency.exponentialRampToValueAtTime(pitch * 0.8, t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    for (const [ff, q, k] of [[650, 5, 1], [1100, 6, 0.6], [2500, 8, 0.25]] as [number, number, number][]) {
      const f = c.createBiquadFilter(); f.type = "bandpass"; f.frequency.value = ff; f.Q.value = q;
      const gg = c.createGain(); gg.gain.value = k;
      o.connect(f); f.connect(gg); gg.connect(g);
    }
    g.connect(this.sfxBus);
    o.start(t); o.stop(t + dur + 0.05);
    this.noise(t, dur, "bandpass", 1500, 900, 0.8, gain * 0.5, 0.03);
  }

  // ------------------------------------------------------------------ efectos (por superficie: 0 asfalto, 1 acera, 2 grava de azotea, 3 tierra/musgo)
  footstep(speed: number, surface = 1, sprint = false) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const v = clamp(0.3 + speed / 11, 0, 1) * (0.85 + rnd() * 0.3);
    this.side ^= 1;
    const pan = this.side ? 0.1 : -0.1;
    const j = rnd();
    // talón
    switch (surface) {
      case 0: this.tone(t, "sine", 140 + j * 25, 55, 0.06, 0.32 * v, 0.003, false, pan); this.noise(t, 0.07, "bandpass", 900 + j * 500, 420, 0.8, 0.3 * v, 0.003, false, pan); this.noise(t, 0.02, "highpass", 4200, 4200, 0.7, 0.1 * v, 0.001, false, pan); break;
      case 1: this.tone(t, "sine", 115 + j * 25, 46, 0.08, 0.4 * v, 0.003, false, pan); this.noise(t, 0.1, "bandpass", 520 + j * 500, 300, 0.7, 0.32 * v, 0.004, false, pan); this.noise(t, 0.035, "highpass", 3000, 3000, 0.7, 0.07 * v, 0.001, false, pan); break;
      case 2: this.tone(t, "sine", 95, 50, 0.06, 0.22 * v, 0.003, false, pan);
        for (let k = 0; k < 3; k++) this.noise(t + k * 0.017, 0.035, "highpass", 1900 + rnd() * 1800, 1500, 0.8, 0.15 * v, 0.002, false, pan + (rnd() - 0.5) * 0.2);
        this.noise(t, 0.13, "bandpass", 3400, 2400, 0.9, 0.06 * v, 0.004, false, pan); break;
      default: this.tone(t, "sine", 85 + j * 15, 40, 0.1, 0.3 * v, 0.004, false, pan); this.noise(t, 0.12, "lowpass", 520, 220, 0.7, 0.28 * v, 0.005, false, pan); this.noise(t + 0.02, 0.09, "highpass", 1600, 1200, 0.6, 0.04 * v, 0.01, false, pan);
    }
    // punta + roce de ropa
    this.noise(t + 0.045, 0.035, "bandpass", surface === 2 ? 2600 : 1300, 900, 1.1, 0.085 * v, 0.002, false, pan);
    this.noise(t + 0.01, 0.1, "bandpass", 1900, 800, 0.5, 0.022 * v * (sprint ? 1.6 : 1), 0.03, false, -pan);
  }
  jump(surface = 1) {
    const t = this.ctx.currentTime;
    this.noise(t, 0.25, "bandpass", 400, 1500, 1.0, 0.07, 0.05);
    this.tone(t, "sine", 85, 50, 0.1, 0.25);
    if (surface === 2) this.noise(t, 0.07, "highpass", 2400, 1800, 0.8, 0.08, 0.002);
    this.noise(t, 0.12, "bandpass", 1600, 800, 0.5, 0.03, 0.02); // ropa al impulsarse
    this.voice(t + 0.01, 120, 0.12, 0.05);
  }
  land(impact: number, surface = 1) {
    const t = this.ctx.currentTime;
    const k = clamp(impact / 20, 0.12, 1);
    this.tone(t, "sine", 95, 34, 0.35, 0.8 * k);
    this.noise(t, 0.3, "lowpass", 650, 150, 0.7, 0.55 * k);
    if (k > 0.3) this.noise(t, 0.22, "highpass", 1800, 900, 0.7, 0.12 * k);
    if (surface === 2) for (let i = 0; i < 4; i++) this.noise(t + i * 0.02, 0.05, "highpass", 2200, 1600, 0.8, 0.14 * k, 0.002, false, (rnd() - 0.5) * 0.5);
    if (surface === 0) this.noise(t, 0.05, "highpass", 4500, 4500, 0.8, 0.12 * k, 0.001);
    this.noise(t + 0.02, 0.2, "highpass", 5200, 3500, 0.9, 0.04 * k, 0.003); // equipo/mochila
    if (impact > 13) this.voice(t, 105, 0.22, 0.09 * k);
    if (k > 0.35) this.duck(0.4 * k, 0.5);
  }
  mantle() {
    const t = this.ctx.currentTime;
    this.noise(t, 0.3, "bandpass", 700, 1900, 1.2, 0.1, 0.1);
    this.noise(t + 0.08, 0.1, "bandpass", 3200, 2000, 1.4, 0.05, 0.005); // manos en el borde
    this.tone(t + 0.12, "sine", 150, 70, 0.1, 0.35);
    this.noise(t + 0.12, 0.08, "lowpass", 700, 300, 0.8, 0.3);
    this.voice(t + 0.2, 130, 0.25, 0.08);
    this.tone(t + 0.45, "sine", 100, 45, 0.12, 0.35);
  }
  roll() {
    const t = this.ctx.currentTime;
    this.noise(t, 0.55, "bandpass", 500, 1400, 0.8, 0.14, 0.12);
    this.tone(t, "sine", 80, 38, 0.2, 0.45);
    this.tone(t + 0.3, "sine", 70, 36, 0.18, 0.3);
    this.voice(t + 0.05, 140, 0.18, 0.06);
    this.duck(0.2, 0.4);
  }
  wallJump() {
    const t = this.ctx.currentTime;
    this.noise(t, 0.3, "bandpass", 900, 2400, 1.2, 0.12, 0.03);
    this.tone(t, "sine", 110, 55, 0.1, 0.4);
    this.voice(t, 125, 0.2, 0.08);
  }
  slideStart(surface = 1) {
    const t = this.ctx.currentTime;
    this.noise(t, 0.25, "bandpass", surface === 2 ? 1400 : 500, surface === 2 ? 3200 : 1600, 1.0, 0.18, 0.04);
  }
  breath(level: number) {
    const t = this.ctx.currentTime;
    this.noise(t, 0.42, "bandpass", 900, 1600, 0.7, 0.05 * level, 0.18);
  }
  discover() {
    this.glow = 1;
    const t = this.ctx.currentTime + 0.02;
    const notes = [57, 64, 69, 72, 76, 81, 84, 88];
    notes.forEach((n, i) => {
      const tt = t + i * 0.13;
      this.tone(tt, "sine", mtof(n), mtof(n), 3.8, 0.16, 0.02, true);
      this.tone(tt, "triangle", mtof(n + 12), mtof(n + 12), 2.6, 0.04, 0.02, true);
    });
    this.tone(t, "sine", 55, 41, 2.5, 0.5);
    this.noise(t, 2.2, "bandpass", 500, 3500, 0.6, 0.1, 0.9);
    this.duck(0.35, 1.2);
  }
  click() {
    const t = this.ctx.currentTime;
    this.tone(t, "square", 300, 120, 0.06, 0.08);
  }

  // ------------------------------------------------------------------ eventos ambientales raros
  private creak() {
    const t = this.ctx.currentTime + 0.02, f = 180 + rnd() * 420, pan = (rnd() - 0.5) * 1.4;
    this.tone(t, "sawtooth", f, f * (0.7 + rnd() * 0.6), 0.5 + rnd() * 0.6, 0.012 + rnd() * 0.01, 0.12, false, pan);
    this.noise(t, 0.6, "bandpass", f * 3, f * 2.2, 9, 0.02, 0.1, false, pan);
  }
  private chirp() {
    const t = this.ctx.currentTime + 0.02, base = 2600 + rnd() * 1800, pan = (rnd() - 0.5) * 1.6, n = 2 + ((rnd() * 4) | 0);
    for (let i = 0; i < n; i++) this.tone(t + i * 0.11, "sine", base * (1 + rnd() * 0.25), base * (0.7 + rnd() * 0.5), 0.07, 0.018, 0.005, false, pan);
  }
  private crackle() {
    const t = this.ctx.currentTime + 0.01, pan = (rnd() - 0.5) * 1.2;
    for (let i = 0; i < 4; i++) this.noise(t + i * (0.012 + rnd() * 0.02), 0.012, "highpass", 3800, 3800, 0.8, 0.03 + rnd() * 0.03, 0.001, false, pan);
  }
  private horn() {
    const c = this.ctx, t = c.currentTime + 0.05;
    const o = c.createOscillator(); o.type = "sawtooth"; o.frequency.value = 330 + rnd() * 60;
    const o2 = c.createOscillator(); o2.type = "sawtooth"; o2.frequency.value = o.frequency.value * 1.26;
    const f = c.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = 520;
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.05, t + 0.06); g.gain.setValueAtTime(0.05, t + 0.5 + rnd() * 0.4); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.1);
    const p = c.createPanner(); p.panningModel = "HRTF"; p.distanceModel = "inverse"; p.refDistance = 90; p.rolloffFactor = 1.4;
    const a = rnd() * 6.28, d = 350 + rnd() * 500, L = c.listener;
    p.positionX.value = (L.positionX?.value ?? 0) + Math.cos(a) * d; p.positionY.value = 4; p.positionZ.value = (L.positionZ?.value ?? 0) + Math.sin(a) * d;
    o.connect(f); o2.connect(f); f.connect(g); g.connect(p); p.connect(this.ambBus);
    o.start(t); o2.start(t); o.stop(t + 1.2); o2.stop(t + 1.2);
  }

  // ------------------------------------------------------------------ música
  private playChord(idx: number, t: number) {
    const c = this.ctx;
    const len = 64 * this.stepDur;
    for (const m of CHORDS[idx]) {
      for (const [type, det, gv] of [["sawtooth", -7, 0.016], ["triangle", 6, 0.05], ["sawtooth", 8, 0.014]] as [OscillatorType, number, number][]) {
        const o = c.createOscillator(); o.type = type; o.frequency.value = mtof(m); o.detune.value = det;
        const g = c.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(gv, t + 4.5);
        g.gain.setValueAtTime(gv, t + len - 0.2);
        g.gain.linearRampToValueAtTime(0.0001, t + len + 5.5);
        o.connect(g); g.connect(this.padFilter);
        o.start(t); o.stop(t + len + 5.6);
      }
    }
    const ch = CHORDS[idx];
    [ch[2] + 24, ch[3] + 24, ch[4] + 24].forEach((m, i) => this.hiOsc[i].frequency.setTargetAtTime(mtof(m), t, 2.0));
    const r = mtof(ROOTS[idx]);
    this.droneA.frequency.setTargetAtTime(r, t, 1.6);
    this.droneB.frequency.setTargetAtTime(r * 1.0045, t, 1.6);
    this.droneSub.frequency.setTargetAtTime(r / 2, t, 1.6);
  }

  private bell(t: number, chordIdx: number, vel: number) {
    const c = this.ctx;
    const chord = CHORDS[chordIdx];
    const hi = Math.min(4, Math.floor((this.alt * 0.55 + this.found * 0.3 + this.glow * 0.4) * 5)); // más agudo con la altura y los miradores hallados
    const m = rnd() < 0.55 ? chord[Math.floor(rnd() * chord.length)] + 12 * (1 + Math.floor(rnd() * 2)) : PENTA[Math.min(PENTA.length - 1, Math.floor(rnd() * (PENTA.length - 4)) + hi)];
    const f = mtof(m);
    const o = c.createOscillator(); o.type = "sine"; o.frequency.value = f;
    const o2 = c.createOscillator(); o2.type = "sine"; o2.frequency.value = f * 2.76;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.1 * vel, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 3.2 + 1.5 * this.night + 1.2 * this.glow);
    const g2 = c.createGain(); g2.gain.value = 0.18;
    o.connect(g); o2.connect(g2); g2.connect(g);
    g.connect(this.musicBus); g.connect(this.delayIn);
    o.start(t); o2.start(t); o.stop(t + 5.2); o2.stop(t + 5.2);
  }

  /** Latido suave (sinusoidal, sin ataque seco): da pulso al movimiento sin volverse percusión. */
  private pulse(t: number, vel: number) {
    this.tone(t, "sine", 78, 44, 0.42, 0.3 * vel, 0.012, true);
  }
  private bassPulse(t: number, idx: number, vel: number) {
    const f = mtof(ROOTS[idx]);
    this.tone(t, "triangle", f * 2, f * 2, 0.5, 0.15 * vel, 0.03, true);
  }
  /** Nota pulsada muy suave de la armonía vigente; con la velocidad aparecen más, nunca un patrón fijo. */
  private pluck(t: number, idx: number, vel: number) {
    const ch = CHORDS[idx], m = ch[this.arpI++ % ch.length] + 12 * (1 + (this.arpI % 3 === 0 ? 1 : 0));
    const f = mtof(m), v = this.tPoolM.length ? vel : 0;
    this.tone(t, "triangle", f, f, 1.3, 0.05 * v, 0.012, true, (rnd() - 0.5) * 0.5);
    this.tone(t, "sine", f * 2, f * 2, 0.7, 0.012 * v, 0.008, true);
  }
  private clank(t: number) {
    const f = 700 + rnd() * 1800;
    this.noise(t, 1.2, "bandpass", f, f * 0.9, 14, 0.28, 0.002, true);
    this.tone(t, "sine", f * 0.5, f * 0.5, 0.9, 0.025, 0.002, true);
  }

  private scheduleStep(step: number, t: number) {
    const inBar = step % 16;
    const bar = Math.floor(step / 16);
    const ci = SETS[this.envIdx][Math.floor(bar / 4) % 4];
    if (step % 64 === 0) this.playChord(ci, t);
    const I = this.intensity, O = this.open, calm = this.calm;
    // velocidad → pulso suave, bajo y notas pulsadas (todo muy por debajo de una música de acción; en reposo desaparece)
    if (I > 0.25 && (inBar === 0 || inBar === 8)) this.pulse(t, 0.35 + I * 0.5);
    if (I > 0.62 && inBar === 12) this.pulse(t, 0.3 * I);
    if (I > 0.4 && inBar % 4 === 2) this.bassPulse(t, ci, I);
    if (I > 0.45 && inBar % 2 === 0 && rnd() < 0.35 + 0.5 * I) this.pluck(t, ci, 0.5 + 0.5 * I);
    if (this.danger > 0.3 && inBar % 4 === 0) { this.pulse(t, 0.9 * this.danger); this.pulse(t + this.stepDur * 0.8, 0.5 * this.danger); } // latido de peligro
    // campanas: más con altura, calma, mirador cercano/hallado y de noche más espaciadas pero largas
    const dens = (0.05 + 0.26 * O + 0.1 * I + 0.12 * calm * O + 0.1 * this.glow + 0.05 * this.near) * this.bellK;
    if (inBar % 2 === 0 && rnd() < dens) this.bell(t, ci, 0.55 + 0.45 * O);
    if (inBar === 12 && rnd() < 0.07) this.clank(t);
    if (this.hasTarget && inBar === 0 && step % this.pingEvery === 0) {
      const c = this.ctx;
      for (const [m, dt] of [[81, 0], [88, 0.18]] as [number, number][]) {
        const o = c.createOscillator(); o.type = "sine"; o.frequency.value = mtof(m);
        const g = c.createGain();
        g.gain.setValueAtTime(0.0001, t + dt);
        g.gain.exponentialRampToValueAtTime(0.55, t + dt + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dt + 1.8);
        o.connect(g); g.connect(this.panner);
        o.start(t + dt); o.stop(t + dt + 1.9);
      }
    }
  }

  // ------------------------------------------------------------------ actualización (llamada a ~20 Hz por el motor)
  update(dt: number, s: AudioState) {
    if (!this.ready) return;
    const c = this.ctx;
    const now = c.currentTime;
    const k = (tc: number) => 1 - Math.exp(-dt / tc);
    this.intensity += (clamp(s.speed / 10.5, 0, 1) * (s.onGround ? 0.85 : 1) + (s.wall ? 0.2 : 0) - this.intensity) * k(1.6);
    const oT = clamp(s.height / 70, 0, 1) * 0.65 + clamp(s.pitch * 1.4 + 0.15, 0, 1) * 0.35 + 0.12 * this.near + 0.1 * this.calm * this.alt;
    this.open += (oT - this.open) * k(2.2);
    this.danger += (s.danger - this.danger) * k(0.5);
    this.canyon += (s.canyon - this.canyon) * k(0.6);
    this.night = s.night;
    const md = MOOD[s.env] ?? MOOD[0];
    this.envIdx = s.env; this.found = s.found;
    this.near += (s.near - this.near) * k(3);
    this.alt += (clamp((s.height - 12) / 110, 0, 1) - this.alt) * k(2.5);
    this.bright += (md.bright - this.bright) * k(4); this.bellK += (md.bells - this.bellK) * k(4);
    const still = s.onGround && s.speed < 0.7 ? 1 : 0;
    this.calm += (still - this.calm) * k(still ? 4 : 1.2); // contemplación: crece despacio en reposo y se rompe rápido al moverte
    this.glow = Math.max(0, this.glow - dt / 40);
    const openSp = s.open; // apertura del espacio medida con consultas de colisión

    // listener espacial (HRTF): posición y orientación cada tick
    const L = c.listener;
    if (L.positionX) {
      L.positionX.value = s.pos[0]; L.positionY.value = s.pos[1]; L.positionZ.value = s.pos[2];
      L.forwardX.value = s.fwd[0]; L.forwardY.value = s.fwd[1]; L.forwardZ.value = s.fwd[2];
      L.upX.value = 0; L.upY.value = 1; L.upZ.value = 0;
    }
    // viento: gana con velocidad, caída libre y altura; viene "de cara" (opuesto al movimiento)
    const sp = Math.hypot(s.vel[0], s.vel[2]);
    const fall = clamp(-s.vy / 22, 0, 1);
    const wind = clamp(0.03 + (s.speed / 14) * 0.12 + clamp(s.height / 90, 0, 1) * 0.09 + fall * 0.18, 0, 0.42);
    this.windGain.gain.setTargetAtTime(wind, now, 0.25);
    this.windFilter.frequency.setTargetAtTime(380 + s.speed * 55 + s.height * 6 + fall * 900, now, 0.3);
    this.whistleG.gain.setTargetAtTime(clamp(0.004 + (s.speed / 12) * 0.012 * (0.4 + this.canyon) + fall * 0.025, 0, 0.05), now, 0.3);
    this.whistleF.frequency.setTargetAtTime(700 + s.speed * 40 + fall * 700, now, 0.4);
    if (this.windPan.positionX) {
      const inv = sp > 0.5 ? 6 / sp : 0;
      this.windPan.positionX.setTargetAtTime(s.pos[0] - s.vel[0] * inv + (sp < 0.5 ? 2 : 0), now, 0.1);
      this.windPan.positionY.setTargetAtTime(s.pos[1] + 0.6 - (s.vy * 6) / Math.max(sp, 6) * 0.2, now, 0.1);
      this.windPan.positionZ.setTargetAtTime(s.pos[2] - s.vel[2] * inv, now, 0.1);
    }
    this.slideGain.gain.setTargetAtTime(s.sliding ? clamp(0.06 + s.speed / 10 * 0.18, 0, 0.3) : 0, now, 0.06);
    this.slideF.frequency.setTargetAtTime(s.surface === 2 ? 2400 : s.surface === 0 ? 1500 : 1000, now, 0.1);
    this.wallGain.gain.setTargetAtTime(s.wall ? 0.05 : 0, now, 0.06);

    // parámetros lentos (5 Hz): música, reverberación, oclusión del ambiente
    this.slow += dt;
    if (this.slow > 0.2) {
      this.slow = 0;
      const br = 0.55 + 0.9 * this.bright;
      this.padFilter.frequency.setTargetAtTime((500 + 3800 * clamp(this.open, 0, 1) + 500 * this.intensity) * br, now, 0.8);
      this.droneFilter.frequency.setTargetAtTime((120 + 300 * this.intensity + 300 * this.danger) * (0.8 + 0.4 * this.bright) * (1 - 0.35 * this.alt), now, 0.6);
      this.airG.gain.setTargetAtTime(clamp(0.012 * (this.alt * 1.1 + 0.6 * this.calm * this.alt + 0.5 * this.glow + 0.4 * this.found * this.alt) * (0.6 + this.bright), 0, 0.03), now, 1.5);
      this.fbG.gain.setTargetAtTime(MOOD[this.envIdx]?.echo ?? 0.46, now, 2.0);
      this.subG.gain.setTargetAtTime(1.6 * (MOOD[this.envIdx]?.sub ?? 1) * (1 - 0.4 * this.alt), now, 2.0);
      this.tensionG.gain.setTargetAtTime(this.danger * 0.05, now, 0.3);
      this.tensionF.frequency.setTargetAtTime(300 + 900 * this.danger, now, 0.3);
      this.revSendMusic.gain.setTargetAtTime(0.4 + 0.5 * this.open + 0.12 * this.night + 0.15 * this.calm, now, 1.0);
      this.revSendSfx.gain.setTargetAtTime(0.08 + 0.16 * openSp + 0.14 * this.canyon, now, 0.5);
      this.revOpen.gain.setTargetAtTime(0.25 + 0.7 * openSp, now, 0.6);
      this.revCanyon.gain.setTargetAtTime(0.05 + 0.75 * this.canyon, now, 0.6);
      // oclusión: en cañones estrechos el ambiente lejano se apaga; en azoteas se abre
      this.ambLP.frequency.setTargetAtTime(1800 + 12000 * clamp(openSp * 0.7 + this.open * 0.5, 0, 1), now, 0.5);
      this.trafficG.gain.setTargetAtTime(0.03 + 0.06 * clamp(s.height / 60, 0, 1) * 1 + 0.04 * openSp, now, 0.6);
      this.humG.gain.setTargetAtTime(0.004 + 0.016 * this.canyon + 0.004 * (1 - this.night), now, 0.5);
      this.pingEvery = s.target && Math.hypot(s.target[0] - s.pos[0], s.target[2] - s.pos[2]) < 220 ? 16 : 32;
      // eventos ambientales aleatorios con tasa controlada (nunca por frame)
      this.evT += 0.2;
      const day = 1 - this.night;
      if (rnd() < 0.2 * (0.2 + this.canyon) * 0.35) this.creak();
      if (rnd() < 0.2 * 0.18 * day * openSp && s.height > 4) this.chirp();
      if (rnd() < 0.2 * 0.1 * (0.3 + this.canyon)) this.crackle();
      if (rnd() < 0.2 * 0.02) this.horn();
    }

    this.hasTarget = !!s.target;
    if (s.target) {
      this.panner.positionX.value = s.target[0]; this.panner.positionY.value = s.target[1]; this.panner.positionZ.value = s.target[2];
    }

    // planificador musical con anticipación
    if (this.nextT < now - 1) this.nextT = now + 0.1;
    while (this.nextT < now + 0.3) {
      this.scheduleStep(this.step, this.nextT);
      this.step++;
      this.nextT += this.stepDur;
    }
  }
}
