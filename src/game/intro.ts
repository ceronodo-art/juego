import type { Pose } from "./body";
import { curve as ks, Spring, drift } from "./cine";

/**
 * Cinemática inicial dentro del juego (sin vídeo): primera persona, tumbado en mitad de la calle → abre los ojos borrosos → mira a su alrededor
 * → ve su mano → se incorpora → mira su cuerpo → mira la calle → se pone de pie → mira sus manos y el faro → se libera el juego.
 *
 * Cómo está hecha para que se sienta «con peso»:
 *  · Los guiones (yaw, cabeceo, fase del cuerpo…) son curvas monótonas con pausas reales (dos claves seguidas con el mismo valor).
 *  · Esas curvas NO se aplican directamente: cada canal pasa por un muelle amortiguado (cine.ts → Spring) que da inercia a la cabeza y al cuerpo;
 *    así la velocidad y la aceleración son continuas siempre (nada de arranques ni paradas secas) y las velocidades máximas son humanas (< 1,1 rad/s).
 *  · Sobre la mirada hay una deriva orgánica lenta que crece en las pausas (la gente no mira fija) y se calma al despejarse; respiración en el torso.
 */
export const INTRO_DUR = 36.5;

const P = (o: Partial<Pose>): Pose => ({
  hipL: 0.04, hipR: 0.04, knL: 0.08, knR: 0.08, shL: 0.05, shR: 0.05, elL: 0.2, elR: 0.2, abL: 0.1, abR: 0.1,
  lean: 0.03, twist: 0, hipsY: 1.0, pitch: 0, roll: 0, planted: 1, ...o,
});
const LYING = P({ hipL: 0.02, hipR: 0.05, knL: 0.05, knR: 0.1, shL: -0.28, shR: -0.28, elL: 0.25, elR: 0.25, abL: 0.16, abR: 0.16, lean: 0, hipsY: 0.27, pitch: -Math.PI / 2, planted: 0 });
const SIT = P({ hipL: 1.45, hipR: 1.4, knL: 0.14, knR: 0.2, shL: 0.35, shR: 0.35, elL: 0.12, elR: 0.12, abL: 0.32, abR: 0.32, lean: 0.12, hipsY: 0.14, planted: 0 });
const CROUCH = P({ hipL: 1.25, hipR: 1.15, knL: 2.2, knR: 2.1, shL: 0.8, shR: 0.8, elL: 0.5, elR: 0.5, abL: 0.2, abR: 0.2, lean: 0.8, planted: 1 });
const STAND = P({});
const KEYS = Object.keys(STAND) as (keyof Pose)[];
const STEPS = [LYING, SIT, CROUCH, STAND];

// Cada articulación es una curva monótona sobre la fase 0 (tumbado) · 1 (sentado) · 2 (en cuclillas) · 3 (de pie).
const NODES = Object.fromEntries(KEYS.map((k) => [k, STEPS.map((s, i) => [i, s[k]])])) as Record<keyof Pose, number[][]>;
NODES.planted = [[0, 0], [1, 0], [1.5, 0], [2, 1], [3, 1]]; // la planta del pie se «apoya» solo en la segunda mitad de la transición sentado→cuclillas

export interface IntroFrame {
  yaw: number; pitch: number; roll: number; fov: number; eyes: number; defocus: number;
  rise: number; pose: Pose;
  /** 0…1: cuánto «amortigua» el mundo (oídos tapados al despertar) y viñeta de visión de túnel. */
  hush: number; vig: number;
}

// ---- guion (tiempos en segundos)
const RISE = [[15.8, 0], [21.0, 1], [25.6, 1], [28.2, 2], [31.4, 3]]; // 0 tumbado · 1 sentado · 2 cuclillas · 3 de pie
const ARM_R = [[11.8, 0], [13.8, 1], [16.4, 1], [17.8, 0]];           // mano derecha ante los ojos
const ARM_B = [[31.6, 0], [32.8, 1], [34.0, 1], [35.2, 0]];           // ambas manos al ponerse de pie
const YAW = [[0, 0], [6.5, 0], [9.2, 0.04], [11.0, 0.4], [12.4, 0.4], [14.6, -0.2], [18.4, -0.15], [21.5, -0.02], [24.0, 0], [26.4, 0.8], [27.6, 0.8], [30.0, -0.85], [31.2, -0.85], [34.0, 0.05], [36.5, 0]];
const PITCH = [[3, 0.95], [8.6, 1.0], [9.8, 0.85], [11.2, 0.4], [12.4, 0.4], [14.0, 1.05], [16.4, 0.95], [19.6, -0.35], [21.6, -0.9], [23.6, -0.9], [25.2, -0.12], [26.4, -0.06], [27.8, -0.3], [29.6, -0.45], [31.4, -0.7], [32.8, -0.95], [33.8, -0.92], [36.0, 0.2], [36.5, 0.22]];
const ROLL = [[6, 0], [9, 0.05], [11, -0.05], [14, 0], [26, 0.04], [28, 0.05], [30.5, 0], [36.5, 0]];
const FOV = [[0, 57], [9, 60], [20, 63], [30, 65], [36.5, 66]];
// párpados: abre a medias, se cierra otra vez, abre del todo y parpadea dos veces con naturalidad
const EYES = [[3.2, 0], [4.6, 0.42], [5.4, 0.42], [5.9, 0.06], [6.5, 0.06], [8.8, 1], [10.1, 1], [10.3, 0.4], [10.55, 1], [18.2, 1], [18.38, 0.45], [18.6, 1]];
const DEFOCUS = [[3, 1], [5.4, 0.9], [8.6, 0.55], [12, 0.2], [15, 0.05], [17.5, 0]];
const HUSH = [[0, 0.85], [6, 0.8], [12, 0.45], [20, 0.12], [27, 0]];
const DIZZY = [[3, 0.2], [9, 1], [14, 0.6], [20, 0.35], [26, 0.2], [36.5, 0.05]];

/** Director de la cinemática: guarda el estado de los muelles (cabeza, cuerpo, brazos). `frame(t, dt)` devuelve cámara, párpados y pose. */
export class IntroDirector {
  private yaw = new Spring(5.2, 0.95); private pitch = new Spring(5.2, 0.95); private roll = new Spring(4, 1);
  private rise = new Spring(6.5, 1); private armR = new Spring(7, 1); private armB = new Spring(7, 1);
  private fov = new Spring(2.5, 1);
  private pose: Pose = { ...STAND };
  private out: IntroFrame = { yaw: 0, pitch: 0, roll: 0, fov: 57, eyes: 0, defocus: 0, rise: 0, pose: this.pose, hush: 0, vig: 0 };
  private first = true;

  reset() { this.first = true; }

  frame(t: number, dt: number): IntroFrame {
    const o = this.out, pose = this.pose;
    if (this.first) {
      this.first = false;
      this.yaw.reset(ks(0, YAW)); this.pitch.reset(ks(0, PITCH)); this.roll.reset(0);
      this.rise.reset(0); this.armR.reset(0); this.armB.reset(0); this.fov.reset(ks(0, FOV));
    }
    // cuerpo: fase y brazos con inercia
    const rise = this.rise.step(ks(t, RISE), dt);
    o.rise = rise;
    for (const k of KEYS) pose[k] = ks(rise < 0 ? 0 : rise > 3 ? 3 : rise, NODES[k]);
    const aR = this.armR.step(ks(t, ARM_R), dt), aB = this.armB.step(ks(t, ARM_B), dt);
    pose.shR += aR * 1.75; pose.elR += aR * 1.1; pose.abR -= aR * 0.12;
    if (aR > 0.01) pose.elR += Math.sin(t * 1.3) * 0.18 * aR; // la mano gira despacio ante los ojos
    pose.shL += aB * 1.2; pose.shR += aB * 1.2; pose.elL += aB * 1.2; pose.elR += aB * 1.2;
    pose.lean += Math.sin(t * 1.7) * 0.01; // respiración

    o.eyes = ks(t, EYES);
    o.defocus = ks(t, DEFOCUS);
    o.hush = ks(t, HUSH);
    o.vig = 0.32 + 0.42 * ks(t, [[3, 1], [14, 0.5], [30, 0]]);

    // mirada: guion → muelle (inercia) + deriva orgánica (más en las pausas y al principio, mareado)
    const dz = ks(t, DIZZY);
    const ty = ks(t, YAW), tp = ks(t, PITCH);
    const calm = 1 - Math.min(1, Math.abs(this.yaw.v) * 2.2 + Math.abs(this.pitch.v) * 2.2); // 1 = en pausa
    const k = (0.012 + 0.016 * calm) * (0.5 + dz);
    o.yaw = this.yaw.step(ty, dt) + drift(t, 1.3) * k * 1.6 + Math.sin(t * 0.9) * 0.006 * dz;
    o.pitch = this.pitch.step(tp, dt) + drift(t, 4.7) * k + Math.sin(t * 1.7) * 0.004; // la respiración mece apenas el cabeceo
    o.roll = this.roll.step(ks(t, ROLL), dt) + drift(t, 9.1) * 0.012 * dz;
    o.fov = this.fov.step(ks(t, FOV), dt);
    return o;
  }
}
