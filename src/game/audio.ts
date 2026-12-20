// Motor de audio 100% procedural (WebAudio). Sin archivos: música generativa por stems + ambiente + efectos.
// Rendimiento: voces en POOLS persistentes (osciladores/fuentes de ruido que nunca se destruyen; cada evento solo
// automatiza filtro y ganancia), parámetros continuos a 5–20 Hz con constantes de tiempo, limitador final.
import { Music, type MusicState } from "./music";

const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const rnd = Math.random;

const TOWERS: [number, number][] = [[-1750, 900], [1700, -1350], [300, 2050], [-1200, -1850]];

export interface AudioState {
  speed: number; height: number; pitch: number; onGround: boolean; sliding: boolean; wall: boolean; sprint: boolean;
  pos: [number, number, number]; fwd: [number, number, number]; target: [number, number, number] | null;
  vy: number; open: number; canyon: number; surface: number; night: number; vel: [number, number, number]; yaw: number;
  env: number; found: number; near: number; // ambiente (0–3), fracción de miradores hallados (0–1), cercanía al mirador pendiente (0–1)
  /** Historia: pitido espaciado automático (true) · retumbar del derrumbe (0–1) · silencio de ambiente y efectos (0–1, final). */
  beepAuto: boolean; rumble: number; hush: number;
  /** Bicicleta: montado, velocidad (m/s), pedaleando y frenando. */
  bikeOn: boolean; bikeV: number; bikePedal: boolean; bikeBrake: boolean;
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
  private fbG: GainNode;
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
  private music: Music;
  private side = 0;
  private mstate: MusicState = { intensity: 0, alt: 0, open: 0.6, calm: 0, glow: 0, found: 0, night: 0, env: 0 };
  private pingAt = 0;
  private intensity = 0;
  private open = 0.6;
  private canyon = 0.2;
  private night = 0;
  private calm = 0;
  private glow = 0;     // resplandor tras descubrir un mirador (decae en ~40 s)
  private found = 0;
  private near = 0;
  private alt = 0;       // altura suavizada (0 calle … 1 muy alto)
  private pingEvery = 32;
  private slow = 0;
  private beepBus: GainNode;
  private beepRev: GainNode;
  private beepAt = 0;
  private rumbleG: GainNode;
  private rumbleF: BiquadFilterNode;
  private hushApplied = 0;
  /** Voces de la bici: se crean al subir por primera vez (quien nunca la usa no paga nada). */
  private bikeN: { tireF: BiquadFilterNode; tireG: GainNode; chainG: GainNode; tickO: OscillatorNode; tickD: GainNode; brakeG: GainNode } | null = null;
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
    const fb = this.fbG = c.createGain(); fb.gain.value = 0.4;
    const dlf = c.createBiquadFilter(); dlf.type = "lowpass"; dlf.frequency.value = 2600;
    this.delayIn = c.createGain(); this.delayIn.gain.value = 1;
    this.delayIn.connect(dl); dl.connect(dlf); dlf.connect(fb); fb.connect(dl);
    const dOut = c.createGain(); dOut.gain.value = 0.6; dlf.connect(dOut); dOut.connect(this.musicBus);

    // música generativa (colchón, melodía, aire y voz grave): ver music.ts
    this.music = new Music(c, this.musicBus, this.delayIn);

    // viento espacial (HRTF): su posición se coloca contra la dirección de avance → "viento de cara". Es un fondo: va mucho por debajo de la música (ver update)
    this.windFilter = c.createBiquadFilter(); this.windFilter.type = "bandpass"; this.windFilter.frequency.value = 300; this.windFilter.Q.value = 0.6;
    this.windGain = c.createGain(); this.windGain.gain.value = 0.0;
    this.windPan = c.createPanner(); this.windPan.panningModel = "HRTF"; this.windPan.distanceModel = "linear"; this.windPan.refDistance = 1; this.windPan.maxDistance = 20; this.windPan.rolloffFactor = 0.2;
    this.loopNoise(this.windFilter);
    this.windFilter.connect(this.windGain); this.windGain.connect(this.windPan); this.windPan.connect(this.sfxBus);
    const wlfo = c.createOscillator(); wlfo.frequency.value = 0.13;
    const wlg = c.createGain(); wlg.gain.value = 60;
    wlfo.connect(wlg); wlg.connect(this.windFilter.frequency); wlfo.start();
    // silbido del viento entre torres
    this.whistleF = c.createBiquadFilter(); this.whistleF.type = "bandpass"; this.whistleF.frequency.value = 900; this.whistleF.Q.value = 22;
    this.whistleG = c.createGain(); this.whistleG.gain.value = 0;
    this.loopNoise(this.whistleF); this.whistleF.connect(this.whistleG); this.whistleG.connect(this.windPan);
    const wl2 = c.createOscillator(); wl2.frequency.value = 0.21;
    const wl2g = c.createGain(); wl2g.gain.value = 120;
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

    // el pitido (historia): bus propio, sin pasar por los efectos (el final lo deja solo con la música) + un poco de sala
    this.beepBus = c.createGain(); this.beepBus.gain.value = 1; this.beepBus.connect(this.mix);
    this.beepRev = c.createGain(); this.beepRev.gain.value = 0.3; this.beepBus.connect(this.beepRev); this.beepRev.connect(this.revIn);
    this.beepAt = c.currentTime + 1.7; // el primero suena con los ojos aún cerrados, durante la cinemática inicial
    // retumbar del derrumbe: un solo ruido en bucle filtrado (ganancia 0 salvo en el final del mundo)
    this.rumbleF = c.createBiquadFilter(); this.rumbleF.type = "lowpass"; this.rumbleF.frequency.value = 90; this.rumbleF.Q.value = 0.9;
    this.rumbleG = c.createGain(); this.rumbleG.gain.value = 0;
    this.loopNoise(this.rumbleF); this.rumbleF.connect(this.rumbleG); this.rumbleG.connect(this.sfxBus);

    // sonido posicional de los miradores (HRTF)
    this.panner = c.createPanner();
    this.panner.panningModel = "HRTF"; this.panner.distanceModel = "inverse";
    this.panner.refDistance = 70; this.panner.rolloffFactor = 0.9; this.panner.maxDistance = 4000;
    this.panner.connect(this.sfxBus);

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
      this.tone(tt, "sine", mtof(n), mtof(n), 3.8, 0.09, 0.03, true);
      this.tone(tt, "triangle", mtof(n + 12), mtof(n + 12), 2.6, 0.02, 0.03, true);
    });
    this.tone(t, "sine", 55, 41, 2.5, 0.2);
    this.noise(t, 2.2, "bandpass", 500, 3500, 0.6, 0.04, 0.9);
    this.duck(0.35, 1.2);
  }
  /** Pitido de monitor médico (senoidal ~1 kHz, corto). Nunca se explica: en la ciudad suena de vez en cuando; en el hospital es la máquina. */
  beep(level = 0.14, wet = 0.3) {
    if (!this.ready) return;
    const c = this.ctx, t = c.currentTime + 0.01;
    this.beepRev.gain.setTargetAtTime(wet, t, 0.05);
    for (const [f, k] of [[1000, 1], [2000, 0.1]] as [number, number][]) {
      const o = c.createOscillator(), g = c.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(level * k, t + 0.004);
      g.gain.setValueAtTime(level * k, t + 0.13); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
      o.connect(g); g.connect(this.beepBus); o.start(t); o.stop(t + 0.22);
    }
  }
  /** Cue suave al abrirse un recuerdo: la música se aparta y entra un aire cálido. */
  memory() {
    const t = this.ctx.currentTime + 0.05;
    this.duck(0.32, 2.2);
    this.noise(t, 4.5, "bandpass", 260, 1100, 0.5, 0.05, 1.8);
    this.tone(t, "sine", mtof(60), mtof(60), 5, 0.07, 1.2, true);
    this.tone(t + 0.4, "sine", mtof(67), mtof(67), 5, 0.05, 1.2, true);
    this.tone(t + 0.8, "triangle", mtof(76), mtof(76), 4.5, 0.025, 1.2, true);
  }
  private crack() {
    const t = this.ctx.currentTime + 0.01, pan = (rnd() - 0.5) * 1.4;
    this.tone(t, "sine", 70 + rnd() * 30, 26, 0.7, 0.55, 0.01, false, pan);
    this.noise(t, 0.6, "lowpass", 900, 120, 0.7, 0.4, 0.01, false, pan);
    this.noise(t, 0.12, "highpass", 2500, 1200, 0.8, 0.1, 0.002, false, pan);
  }
  /** Fin del juego: la música y el pitido se apagan despacio. */
  fadeOut(sec: number) {
    const t = this.ctx.currentTime;
    this.musicBus.gain.setTargetAtTime(0, t, sec / 3); this.beepBus.gain.setTargetAtTime(0, t, sec / 3);
  }
  click() {
    const t = this.ctx.currentTime;
    this.tone(t, "square", 300, 120, 0.06, 0.08);
  }
  /** Subir / bajar de la bici: el clic seco del pie de apoyo y un golpecito de cadena, muy suaves. */
  bikeLatch(mount: boolean) {
    const t = this.ctx.currentTime + 0.01;
    this.noise(t, 0.05, "bandpass", mount ? 1500 : 1100, 700, 1.2, 0.05, 0.002);
    this.tone(t, "sine", mount ? 150 : 120, 70, 0.09, 0.1);
    this.noise(t + 0.09, 0.07, "bandpass", 3200, 2200, 3, 0.02, 0.002);
  }
  /** Voces continuas de la bici (roce del neumático, cadena / rueda libre y freno): un solo ruido en bucle repartido en tres filtros. */
  private makeBike() {
    const c = this.ctx, src = c.createBufferSource();
    src.buffer = this.noiseBuf; src.loop = true; src.playbackRate.value = 0.97;
    const band = (f: number, q: number) => { const b = c.createBiquadFilter(); b.type = "bandpass"; b.frequency.value = f; b.Q.value = q; src.connect(b); return b; };
    const gain = () => { const g = c.createGain(); g.gain.value = 0; g.connect(this.sfxBus); return g; };
    const tireF = band(520, 0.6), tireG = gain(); tireF.connect(tireG);
    const chainF = band(2800, 2.5), chainG = gain(); chainF.connect(chainG);
    const brakeF = band(4300, 6), brakeG = gain(); brakeF.connect(brakeG);
    // carraca de la rueda libre: un oscilador cuadrado que modula la ganancia de la cadena (base y profundidad iguales = pulsos 0…A)
    const tickO = c.createOscillator(); tickO.type = "square"; tickO.frequency.value = 20;
    const tickD = c.createGain(); tickD.gain.value = 0; tickO.connect(tickD); tickD.connect(chainG.gain); tickO.start();
    src.start(0, rnd() * 2);
    return (this.bikeN = { tireF, tireG, chainG, tickO, tickD, brakeG });
  }
  private updateBike(dt: number, s: AudioState) {
    const b = this.bikeN ?? (s.bikeOn ? this.makeBike() : null);
    if (!b) return;
    const now = this.ctx.currentTime, v = s.bikeOn ? s.bikeV : 0, k = clamp(v / 10, 0, 1), tc = 0.15;
    // todo MUY por debajo de la música: techo ≈ 0,025 (el viento llega a 0,05 y las pisadas a 0,085)
    b.tireG.gain.setTargetAtTime(v > 0.2 ? 0.003 + 0.016 * k * k : 0, now, tc);
    b.tireF.frequency.setTargetAtTime(380 + v * 70, now, tc);
    const coast = s.bikeOn && !s.bikePedal && v > 0.8, whirr = s.bikeOn && s.bikePedal ? 0.0016 + 0.0024 * k : 0;
    const A = coast ? 0.006 + 0.008 * clamp(v / 8, 0, 1) : 0;
    b.chainG.gain.setTargetAtTime(coast ? A / 2 : whirr, now, 0.08);
    b.tickD.gain.setTargetAtTime(A / 2, now, 0.08);
    b.tickO.frequency.setTargetAtTime(9 + v * 3.4, now, 0.1);
    b.brakeG.gain.setTargetAtTime(s.bikeOn && s.bikeBrake && v > 2 ? 0.003 + 0.004 * clamp(v / 8, 0, 1) : 0, now, 0.05);
    void dt;
  }

  // ------------------------------------------------------------------ eventos ambientales raros
  private chirp() {
    const t = this.ctx.currentTime + 0.02, base = 2600 + rnd() * 1800, pan = (rnd() - 0.5) * 1.6, n = 2 + ((rnd() * 4) | 0);
    for (let i = 0; i < n; i++) this.tone(t + i * 0.11, "sine", base * (1 + rnd() * 0.25), base * (0.7 + rnd() * 0.5), 0.07, 0.018, 0.005, false, pan);
  }
  private crackle() {
    const t = this.ctx.currentTime + 0.01, pan = (rnd() - 0.5) * 1.2;
    for (let i = 0; i < 4; i++) this.noise(t + i * (0.012 + rnd() * 0.02), 0.012, "highpass", 3800, 3800, 0.8, 0.03 + rnd() * 0.03, 0.001, false, pan);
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
    this.canyon += (s.canyon - this.canyon) * k(0.6);
    this.night = s.night;
    this.found = s.found;
    this.near += (s.near - this.near) * k(3);
    this.alt += (clamp((s.height - 12) / 110, 0, 1) - this.alt) * k(2.5);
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
    // viento: MUY por debajo de la música (techo ≈ 0,05 de ganancia, antes 0,42). Casi inaudible al caminar o correr; solo se insinúa al ir a tope,
    // en caída libre o muy arriba. Sigue la presencia de la música (se retira un poco en sus silencios) y viene "de cara" (opuesto al movimiento).
    const sp = Math.hypot(s.vel[0], s.vel[2]);
    const fast = smooth(0.5, 1, s.speed / 14), high = smooth(0.35, 1, s.height / 120), fall = smooth(0.15, 1, -s.vy / 24);
    const bed = 0.55 + 0.45 * this.music.presence;
    const wind = clamp(0.003 + fast * 0.014 + high * 0.012 + fall * 0.022, 0, 0.05) * bed;
    this.windGain.gain.setTargetAtTime(wind, now, 0.6);
    this.windFilter.frequency.setTargetAtTime(260 + s.speed * 28 + s.height * 2.5 + fall * 420, now, 0.5);
    this.whistleG.gain.setTargetAtTime(clamp(0.0005 + fast * 0.0025 * (0.4 + this.canyon) + fall * 0.006, 0, 0.012) * bed, now, 0.6);
    this.whistleF.frequency.setTargetAtTime(700 + s.speed * 40 + fall * 700, now, 0.4);
    if (this.windPan.positionX) {
      const inv = sp > 0.5 ? 6 / sp : 0;
      this.windPan.positionX.setTargetAtTime(s.pos[0] - s.vel[0] * inv + (sp < 0.5 ? 2 : 0), now, 0.1);
      this.windPan.positionY.setTargetAtTime(s.pos[1] + 0.6 - (s.vy * 6) / Math.max(sp, 6) * 0.2, now, 0.1);
      this.windPan.positionZ.setTargetAtTime(s.pos[2] - s.vel[2] * inv, now, 0.1);
    }
    this.slideGain.gain.setTargetAtTime(s.sliding ? clamp(0.03 + s.speed / 10 * 0.08, 0, 0.13) : 0, now, 0.06);
    this.slideF.frequency.setTargetAtTime(s.surface === 2 ? 2400 : s.surface === 0 ? 1500 : 1000, now, 0.1);
    this.wallGain.gain.setTargetAtTime(s.wall ? 0.05 : 0, now, 0.06);
    this.updateBike(dt, s);

    // historia: silencio del final (ambiente y efectos fuera; queda la música y el pitido), retumbar y pitido espaciado
    if (s.hush > 0 || this.hushApplied > 0) {
      this.hushApplied = s.hush;
      this.sfxBus.gain.setTargetAtTime(0.95 * (1 - s.hush), now, 0.4);
      this.ambBus.gain.setTargetAtTime(0.9 * (1 - s.hush), now, 0.4);
    }
    this.rumbleG.gain.setTargetAtTime(s.rumble * 0.7, now, 0.25);
    this.rumbleF.frequency.setTargetAtTime(70 + s.rumble * 110, now, 0.3);
    if (s.beepAuto && now >= this.beepAt) {
      this.beep(0.12 + 0.05 * s.found, 0.4);
      this.beepAt = now + (24 - 10 * s.found) * (0.75 + 0.5 * rnd()); // cada cierto tiempo, cada vez algo más seguido
    }
    if (s.rumble > 0.15 && rnd() < 0.05 * s.rumble) this.crack();

    // parámetros lentos (5 Hz): música, reverberación, oclusión del ambiente
    this.slow += dt;
    if (this.slow > 0.2) {
      this.slow = 0;
      this.fbG.gain.setTargetAtTime(0.3 + 0.12 * this.alt + 0.06 * this.night, now, 2.0); // más eco con la altura y de noche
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
      const day = 1 - this.night;
      if (rnd() < 0.2 * 0.18 * day * openSp && s.height > 4) this.chirp();
      if (rnd() < 0.2 * 0.1 * (0.3 + this.canyon)) this.crackle();
    }

    if (s.target) {
      this.panner.positionX.value = s.target[0]; this.panner.positionY.value = s.target[1]; this.panner.positionZ.value = s.target[2];
    }

    // música generativa (programa sus propias frases con anticipación) + llamada suave al mirador pendiente
    const m = this.mstate;
    m.intensity = this.intensity; m.alt = this.alt; m.open = this.open; m.calm = this.calm; m.glow = this.glow; m.found = this.found; m.night = s.night; m.env = s.env;
    this.music.update(dt, m);
    if (s.target && now >= this.pingAt) {
      this.pingAt = now + (this.pingEvery > 16 ? rnd() * 8 + 26 : rnd() * 4 + 14);
      const c = this.ctx;
      for (const [mi, d] of [[81, 0], [88, 0.2]] as [number, number][]) {
        const t = now + 0.05 + d, o = c.createOscillator(), g = c.createGain();
        o.type = "sine"; o.frequency.value = mtof(mi);
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.14, t + 0.04); g.gain.exponentialRampToValueAtTime(0.0001, t + 2.4);
        o.connect(g); g.connect(this.panner); o.start(t); o.stop(t + 2.5);
      }
    }
  }
}
