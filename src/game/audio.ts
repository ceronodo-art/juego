// Motor de audio 100% procedural (WebAudio). Sin archivos: música generativa + efectos.
const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

const CHORDS = [
  [45, 52, 55, 59, 60], // Am9
  [41, 48, 52, 57, 59], // Fmaj7#11
  [48, 55, 59, 62, 64], // Cmaj9
  [43, 50, 57, 59, 64], // G6/9
];
const ROOTS = [33, 29, 36, 31];
const PENTA = [69, 72, 74, 76, 79, 81, 84, 86, 88];

export interface AudioState {
  speed: number;
  height: number; // altura sobre el suelo
  pitch: number; // mirada arriba/abajo
  onGround: boolean;
  sliding: boolean;
  wall: boolean;
  sprint: boolean;
  pos: [number, number, number];
  fwd: [number, number, number];
  target: [number, number, number] | null;
}

export class GameAudio {
  ctx: AudioContext;
  private master: GainNode;
  private musicBus: GainNode;
  private sfxBus: GainNode;
  private revSend: GainNode;
  private sfxRev: GainNode;
  private conv: ConvolverNode;
  private noiseBuf: AudioBuffer;
  private delayIn: GainNode;
  private padFilter: BiquadFilterNode;
  private droneFilter: BiquadFilterNode;
  private droneA: OscillatorNode;
  private droneB: OscillatorNode;
  private droneSub: OscillatorNode;
  private windGain: GainNode;
  private windFilter: BiquadFilterNode;
  private slideGain: GainNode;
  private wallGain: GainNode;
  private panner: PannerNode;
  private beat = 60 / 62;
  private stepDur = 60 / 62 / 4;
  private nextT = 0;
  private step = 0;
  private intensity = 0;
  private open = 0;
  private hasTarget = false;
  muted = false;
  ready = false;

  constructor() {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const c = (this.ctx = new AC());
    this.master = c.createGain();
    this.master.gain.value = 0.9;
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -16; comp.ratio.value = 3.5; comp.attack.value = 0.01; comp.release.value = 0.3;
    this.master.connect(comp); comp.connect(c.destination);

    this.musicBus = c.createGain(); this.musicBus.gain.value = 0.55; this.musicBus.connect(this.master);
    this.sfxBus = c.createGain(); this.sfxBus.gain.value = 0.95; this.sfxBus.connect(this.master);

    this.conv = c.createConvolver();
    this.conv.buffer = this.makeIR(4.2, 2.4);
    const revOut = c.createGain(); revOut.gain.value = 0.9;
    this.conv.connect(revOut); revOut.connect(this.master);
    this.revSend = c.createGain(); this.revSend.gain.value = 0.5;
    this.musicBus.connect(this.revSend); this.revSend.connect(this.conv);
    this.sfxRev = c.createGain(); this.sfxRev.gain.value = 0.16;
    this.sfxBus.connect(this.sfxRev); this.sfxRev.connect(this.conv);

    // ruido
    const nl = c.sampleRate * 3;
    this.noiseBuf = c.createBuffer(1, nl, c.sampleRate);
    const nd = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < nl; i++) nd[i] = Math.random() * 2 - 1;

    // eco de campanas (corchea con puntillo)
    const dl = c.createDelay(2); dl.delayTime.value = this.beat * 0.75;
    const fb = c.createGain(); fb.gain.value = 0.46;
    const dlf = c.createBiquadFilter(); dlf.type = "lowpass"; dlf.frequency.value = 2600;
    this.delayIn = c.createGain(); this.delayIn.gain.value = 1;
    this.delayIn.connect(dl); dl.connect(dlf); dlf.connect(fb); fb.connect(dl);
    const dOut = c.createGain(); dOut.gain.value = 0.6; dlf.connect(dOut); dOut.connect(this.musicBus);

    // dron
    this.droneFilter = c.createBiquadFilter(); this.droneFilter.type = "lowpass"; this.droneFilter.frequency.value = 180; this.droneFilter.Q.value = 2;
    const dg = c.createGain(); dg.gain.value = 0.2;
    this.droneA = c.createOscillator(); this.droneA.type = "sawtooth"; this.droneA.frequency.value = 55;
    this.droneB = c.createOscillator(); this.droneB.type = "sawtooth"; this.droneB.frequency.value = 55.25;
    this.droneSub = c.createOscillator(); this.droneSub.type = "sine"; this.droneSub.frequency.value = 27.5;
    const subG = c.createGain(); subG.gain.value = 1.6;
    this.droneA.connect(this.droneFilter); this.droneB.connect(this.droneFilter);
    this.droneFilter.connect(dg); this.droneSub.connect(subG); subG.connect(dg);
    dg.connect(this.musicBus);
    const lfo = c.createOscillator(); lfo.frequency.value = 0.045;
    const lfoG = c.createGain(); lfoG.gain.value = 70;
    lfo.connect(lfoG); lfoG.connect(this.droneFilter.frequency);
    this.droneA.start(); this.droneB.start(); this.droneSub.start(); lfo.start();

    // pad
    this.padFilter = c.createBiquadFilter(); this.padFilter.type = "lowpass"; this.padFilter.frequency.value = 900; this.padFilter.Q.value = 0.6;
    const padG = c.createGain(); padG.gain.value = 0.9;
    this.padFilter.connect(padG); padG.connect(this.musicBus);
    const lfo2 = c.createOscillator(); lfo2.frequency.value = 0.07;
    const lfo2G = c.createGain(); lfo2G.gain.value = 260;
    lfo2.connect(lfo2G); lfo2G.connect(this.padFilter.frequency); lfo2.start();

    // viento
    this.windFilter = c.createBiquadFilter(); this.windFilter.type = "bandpass"; this.windFilter.frequency.value = 500; this.windFilter.Q.value = 0.5;
    this.windGain = c.createGain(); this.windGain.gain.value = 0.0;
    this.loopNoise(this.windFilter);
    this.windFilter.connect(this.windGain); this.windGain.connect(this.sfxBus);
    const wlfo = c.createOscillator(); wlfo.frequency.value = 0.13;
    const wlg = c.createGain(); wlg.gain.value = 150;
    wlfo.connect(wlg); wlg.connect(this.windFilter.frequency); wlfo.start();

    // deslizamiento y rozamiento en pared
    const sf = c.createBiquadFilter(); sf.type = "bandpass"; sf.frequency.value = 1300; sf.Q.value = 0.9;
    this.slideGain = c.createGain(); this.slideGain.gain.value = 0;
    this.loopNoise(sf); sf.connect(this.slideGain); this.slideGain.connect(this.sfxBus);
    const wf = c.createBiquadFilter(); wf.type = "bandpass"; wf.frequency.value = 2600; wf.Q.value = 4;
    this.wallGain = c.createGain(); this.wallGain.gain.value = 0;
    this.loopNoise(wf); wf.connect(this.wallGain); this.wallGain.connect(this.sfxBus);

    // sonido posicional de los miradores
    this.panner = c.createPanner();
    this.panner.panningModel = "HRTF"; this.panner.distanceModel = "inverse";
    this.panner.refDistance = 70; this.panner.rolloffFactor = 0.9; this.panner.maxDistance = 4000;
    this.panner.connect(this.sfxBus);

    this.nextT = c.currentTime + 0.2;
    c.resume();
    this.ready = true;
  }

  private makeIR(sec: number, decay: number) {
    const rate = this.ctx.sampleRate;
    const len = Math.floor(rate * sec);
    const buf = this.ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        lp += ((Math.random() * 2 - 1) - lp) * (0.12 + 0.88 * (1 - t) * (1 - t));
        d[i] = lp * Math.pow(1 - t, decay) * Math.min(1, i / (rate * 0.012)) * 1.8;
      }
    }
    return buf;
  }

  private loopNoise(dest: AudioNode) {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noiseBuf; s.loop = true;
    s.connect(dest); s.start();
  }

  setMuted(m: boolean) {
    this.muted = m;
    this.master.gain.setTargetAtTime(m ? 0 : 0.9, this.ctx.currentTime, 0.1);
  }
  setPaused(p: boolean) {
    this.musicBus.gain.setTargetAtTime(p ? 0.22 : 0.55, this.ctx.currentTime, 0.3);
    this.sfxBus.gain.setTargetAtTime(p ? 0.2 : 0.95, this.ctx.currentTime, 0.2);
  }

  // ------------------------------------------------------------------ helpers
  private noise(t: number, dur: number, type: BiquadFilterType, f0: number, f1: number, q: number, gain: number, attack = 0.004, bus: AudioNode = this.sfxBus) {
    const c = this.ctx;
    const s = c.createBufferSource(); s.buffer = this.noiseBuf;
    const f = c.createBiquadFilter(); f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(f0, t); if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(gain, 0.0002), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(bus);
    s.start(t, Math.random() * 2, dur + 0.05);
  }
  private tone(t: number, type: OscillatorType, f0: number, f1: number, dur: number, gain: number, attack = 0.003, bus: AudioNode = this.sfxBus) {
    const c = this.ctx;
    const o = c.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f0, t); if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(gain, 0.0002), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(bus);
    o.start(t); o.stop(t + dur + 0.05);
  }
  // esfuerzo vocal (formantes): gruñido / exhalación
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

  // ------------------------------------------------------------------ efectos
  footstep(speed: number) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const v = clamp(0.3 + speed / 11, 0, 1);
    this.tone(t, "sine", 120 + Math.random() * 25, 48, 0.07, 0.42 * v);
    this.noise(t, 0.1, "bandpass", 520 + Math.random() * 500, 300, 0.7, 0.34 * v);
    this.noise(t, 0.03, "highpass", 3200, 3200, 0.7, 0.07 * v);
  }
  jump() {
    const t = this.ctx.currentTime;
    this.noise(t, 0.25, "bandpass", 400, 1500, 1.0, 0.07, 0.05);
    this.tone(t, "sine", 85, 50, 0.1, 0.25);
    this.voice(t + 0.01, 120, 0.12, 0.05);
  }
  land(impact: number) {
    const t = this.ctx.currentTime;
    const k = clamp(impact / 20, 0.12, 1);
    this.tone(t, "sine", 95, 34, 0.35, 0.8 * k);
    this.noise(t, 0.3, "lowpass", 650, 150, 0.7, 0.55 * k);
    if (k > 0.3) this.noise(t, 0.22, "highpass", 1800, 900, 0.7, 0.12 * k);
    if (impact > 13) this.voice(t, 105, 0.22, 0.09 * k);
  }
  mantle() {
    const t = this.ctx.currentTime;
    this.noise(t, 0.3, "bandpass", 700, 1900, 1.2, 0.1, 0.1);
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
  }
  wallJump() {
    const t = this.ctx.currentTime;
    this.noise(t, 0.3, "bandpass", 900, 2400, 1.2, 0.12, 0.03);
    this.tone(t, "sine", 110, 55, 0.1, 0.4);
    this.voice(t, 125, 0.2, 0.08);
  }
  slideStart() {
    const t = this.ctx.currentTime;
    this.noise(t, 0.25, "bandpass", 500, 1600, 1.0, 0.18, 0.04);
  }
  breath(level: number) {
    const t = this.ctx.currentTime;
    this.noise(t, 0.42, "bandpass", 900, 1600, 0.7, 0.05 * level, 0.18);
  }
  discover() {
    const t = this.ctx.currentTime + 0.02;
    const notes = [57, 64, 69, 72, 76, 81, 84, 88];
    notes.forEach((n, i) => {
      const tt = t + i * 0.13;
      this.tone(tt, "sine", mtof(n), mtof(n), 3.8, 0.16, 0.02, this.musicBus);
      this.tone(tt, "triangle", mtof(n * 1 + 12), mtof(n + 12), 2.6, 0.04, 0.02, this.musicBus);
    });
    this.tone(t, "sine", 55, 41, 2.5, 0.5);
    this.noise(t, 2.2, "bandpass", 500, 3500, 0.6, 0.1, 0.9);
  }
  click() {
    const t = this.ctx.currentTime;
    this.tone(t, "square", 300, 120, 0.06, 0.08);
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
    const r = mtof(ROOTS[idx]);
    this.droneA.frequency.setTargetAtTime(r, t, 1.6);
    this.droneB.frequency.setTargetAtTime(r * 1.0045, t, 1.6);
    this.droneSub.frequency.setTargetAtTime(r / 2, t, 1.6);
  }

  private bell(t: number, chordIdx: number, vel: number) {
    const c = this.ctx;
    const chord = CHORDS[chordIdx];
    const m = Math.random() < 0.55 ? chord[Math.floor(Math.random() * chord.length)] + 12 * (1 + Math.floor(Math.random() * 2)) : PENTA[Math.floor(Math.random() * PENTA.length)];
    const f = mtof(m);
    const o = c.createOscillator(); o.type = "sine"; o.frequency.value = f;
    const o2 = c.createOscillator(); o2.type = "sine"; o2.frequency.value = f * 2.76;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.1 * vel, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 3.2);
    const g2 = c.createGain(); g2.gain.value = 0.18;
    o.connect(g); o2.connect(g2); g2.connect(g);
    g.connect(this.musicBus); g.connect(this.delayIn);
    o.start(t); o2.start(t); o.stop(t + 3.3); o2.stop(t + 3.3);
  }

  private kick(t: number, vel: number) {
    this.tone(t, "sine", 130, 40, 0.28, 0.55 * vel, 0.002, this.musicBus);
    this.noise(t, 0.02, "highpass", 2500, 2500, 0.7, 0.05 * vel, 0.001, this.musicBus);
  }
  private bassPulse(t: number, idx: number, vel: number) {
    const f = mtof(ROOTS[idx]);
    this.tone(t, "triangle", f * 2, f * 2, 0.35, 0.22 * vel, 0.01, this.musicBus);
  }
  private hat(t: number, vel: number) {
    this.noise(t, 0.05, "highpass", 7500, 7500, 0.7, 0.045 * vel, 0.001, this.musicBus);
  }
  private clank(t: number) {
    const f = 700 + Math.random() * 1800;
    this.noise(t, 1.2, "bandpass", f, f * 0.9, 14, 0.28, 0.002, this.musicBus);
    this.tone(t, "sine", f * 0.5, f * 0.5, 0.9, 0.025, 0.002, this.musicBus);
  }

  private scheduleStep(step: number, t: number) {
    const inBar = step % 16;
    const bar = Math.floor(step / 16);
    const ci = Math.floor(bar / 4) % CHORDS.length;
    if (step % 64 === 0) this.playChord(ci, t);
    const I = this.intensity, O = this.open;
    if (I > 0.18 && (inBar === 0 || inBar === 8)) this.kick(t, 0.35 + I * 0.65);
    if (I > 0.55 && (inBar === 4 || inBar === 12)) this.kick(t, 0.5 * I);
    if (I > 0.4 && inBar % 4 === 2) this.bassPulse(t, ci, I);
    if (I > 0.6 && inBar % 2 === 1) this.hat(t, I);
    if (inBar % 2 === 0 && Math.random() < 0.05 + 0.26 * O + 0.1 * I) this.bell(t, ci, 0.55 + 0.45 * O);
    if (inBar === 12 && Math.random() < 0.07) this.clank(t);
    if (this.hasTarget && inBar === 0 && step % 32 === 0) {
      // ping espacial del mirador más cercano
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

  update(dt: number, s: AudioState) {
    if (!this.ready) return;
    const c = this.ctx;
    const now = c.currentTime;
    // parámetros reactivos
    const iT = clamp(s.speed / 10.5, 0, 1) * (s.onGround ? 0.85 : 1) + (s.wall ? 0.2 : 0);
    const oT = clamp(s.height / 70, 0, 1) * 0.65 + clamp(s.pitch * 1.4 + 0.15, 0, 1) * 0.35;
    this.intensity += (iT - this.intensity) * (1 - Math.exp(-dt / 1.6));
    this.open += (oT - this.open) * (1 - Math.exp(-dt / 2.2));
    this.padFilter.frequency.setTargetAtTime(500 + 3800 * this.open + 600 * this.intensity, now, 0.8);
    this.droneFilter.frequency.setTargetAtTime(120 + 420 * this.intensity, now, 0.6);
    this.revSend.gain.setTargetAtTime(0.4 + 0.5 * this.open, now, 1.0);
    const wind = clamp(0.03 + s.speed / 14 * 0.12 + clamp(s.height / 90, 0, 1) * 0.09, 0, 0.3);
    this.windGain.gain.setTargetAtTime(wind, now, 0.25);
    this.windFilter.frequency.setTargetAtTime(380 + s.speed * 55 + s.height * 6, now, 0.3);
    this.slideGain.gain.setTargetAtTime(s.sliding ? clamp(0.06 + s.speed / 10 * 0.18, 0, 0.3) : 0, now, 0.06);
    this.wallGain.gain.setTargetAtTime(s.wall ? 0.05 : 0, now, 0.06);

    // listener espacial
    const L = c.listener;
    if (L.positionX) {
      L.positionX.value = s.pos[0]; L.positionY.value = s.pos[1]; L.positionZ.value = s.pos[2];
      L.forwardX.value = s.fwd[0]; L.forwardY.value = s.fwd[1]; L.forwardZ.value = s.fwd[2];
      L.upX.value = 0; L.upY.value = 1; L.upZ.value = 0;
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
