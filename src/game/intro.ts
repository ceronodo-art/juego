import type { Pose } from "./body";
import { curve as ks } from "./cine";

/**
 * Cinemática inicial dentro del juego (sin vídeo): primera persona, tumbado en mitad de la calle → abre los ojos borrosos → mira a su alrededor
 * → ve su mano → se incorpora → se pone de pie → mira su cuerpo y hacia el faro → se libera el juego.
 * Todo son curvas de tiempo (sin estado): `introFrame(t)` devuelve cámara, párpados y pose.
 */
export const INTRO_DUR = 31.5;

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

// Cada articulación es una curva monótona sobre la fase 0 (tumbado) · 1 (sentado) · 2 (en cuclillas) · 3 (de pie): sin paradas en las fases intermedias.
const NODES = Object.fromEntries(KEYS.map((k) => [k, STEPS.map((s, i) => [i, s[k]])])) as Record<keyof Pose, number[][]>;
NODES.planted = [[0, 0], [1, 0], [1.5, 0], [2, 1], [3, 1]]; // la planta del pie se «apoya» solo en la segunda mitad de la transición sentado→cuclillas

export interface IntroFrame {
  yaw: number; pitch: number; roll: number; fov: number; eyes: number; defocus: number;
  rise: number; pose: Pose;
}
const pose: Pose = { ...STAND };
const out: IntroFrame = { yaw: 0, pitch: 0, roll: 0, fov: 60, eyes: 0, defocus: 0, rise: 0, pose };

/** `t` en segundos desde el inicio. El yaw es relativo al rumbo de aparición (hacia el faro central). */
export function introFrame(t: number): IntroFrame {
  // 0 tumbado · 1 sentado · 2 en cuclillas · 3 de pie
  const rise = ks(t, [[14.2, 0], [19.4, 1], [23.2, 1], [25.6, 2], [28.4, 3]]);
  out.rise = rise;
  for (const k of KEYS) pose[k] = ks(rise, NODES[k]);
  // mano derecha: la levanta ante los ojos y la gira (tumbado) ; ambas manos al ponerse de pie
  const armR = ks(t, [[11.4, 0], [13.2, 1], [15.6, 1], [16.8, 0]]);
  pose.shR += armR * 1.75; pose.elR += armR * 1.1; pose.abR -= armR * 0.12;
  if (armR > 0.01) { pose.elR += Math.sin(t * 1.3) * 0.18 * armR; }
  const armB = ks(t, [[26.6, 0], [27.8, 1], [29.2, 1], [30.4, 0]]);
  pose.shL += armB * 1.2; pose.shR += armB * 1.2; pose.elL += armB * 1.2; pose.elR += armB * 1.2;
  // respiración
  pose.lean += Math.sin(t * 1.7) * 0.01;

  // párpados y visión
  out.eyes = ks(t, [[3.0, 0], [4.8, 0.5], [5.5, 0.5], [5.9, 0.06], [6.4, 0.06], [8.6, 1]]);
  out.defocus = ks(t, [[3.0, 1], [5.4, 0.9], [8.6, 0.55], [12, 0.1], [14, 0]]);

  // cámara (el yaw se suma al rumbo de aparición). Cabeceo de mareo al principio que se calma al ponerse de pie + respiración.
  const dizzy = ks(t, [[3, 0.2], [9, 1], [14, 0.6], [20, 0.35], [26, 0.2], [31.5, 0.05]]);
  out.yaw = ks(t, [[6, 0], [9, 0.05], [10.6, 0.3], [14, -0.15], [19.4, -0.25], [21.2, -0.1], [22.6, 0.8], [24.2, -1.2], [25.8, 0.3], [27, 0.1], [29, 0], [31.5, 0]])
    + (Math.sin(t * 0.9) * 0.014 + Math.sin(t * 0.37 + 1.3) * 0.022) * dizzy;
  out.pitch = ks(t, [[3, 0.95], [8.6, 1.0], [9.6, 0.9], [10.8, 0.35], [11.6, 0.35], [13.2, 1.05], [16.8, 0.9], [19.4, -0.55], [20.3, -0.95], [21.2, -0.95], [22, -0.15], [23.2, -0.05], [25.6, -0.4], [27.6, -0.7], [29, -1.05], [30.4, 0.2], [31.5, 0.22]])
    + (Math.sin(t * 1.3) * 0.007 + Math.sin(t * 0.53 + 0.4) * 0.016) * dizzy + Math.sin(t * 1.7) * 0.004;
  out.roll = ks(t, [[6, 0], [9, 0.06], [11, -0.05], [14, 0], [25.6, 0.06], [28, 0]]) + Math.sin(t * 0.61 + 2) * 0.012 * dizzy;
  out.fov = ks(t, [[0, 58], [9, 61], [20, 64], [29, 66], [31.5, 66]]);
  return out;
}
