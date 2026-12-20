/**
 * Curvas de tiempo de las cinemáticas: interpolación cúbica MONÓTONA (PCHIP) por puntos clave [t, valor].
 * A diferencia de un suavizado por tramos (que frena a velocidad 0 en CADA punto clave y da un movimiento a tirones), la velocidad es continua
 * al pasar por los puntos: la cámara y el cuerpo se mueven con naturalidad. Sin sobreoscilaciones (nunca pasa de los valores clave) y las pausas
 * (dos puntos seguidos con el mismo valor) frenan suavemente. Sin asignaciones por llamada.
 */
export function curve(t: number, p: number[][]): number {
  const n = p.length;
  if (t <= p[0][0]) return p[0][1];
  if (t >= p[n - 1][0]) return p[n - 1][1];
  let i = 1;
  while (t > p[i][0]) i++;
  const x0 = p[i - 1][0], x1 = p[i][0], y0 = p[i - 1][1], y1 = p[i][1], h = x1 - x0;
  const m0 = tan(p, i - 1), m1 = tan(p, i);
  const u = (t - x0) / h, u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * y0 + (u3 - 2 * u2 + u) * h * m0 + (-2 * u3 + 3 * u2) * y1 + (u3 - u2) * h * m1;
}
function tan(p: number[][], k: number): number {
  const n = p.length;
  if (k === 0 || k === n - 1) return 0;
  const hl = p[k][0] - p[k - 1][0], hr = p[k + 1][0] - p[k][0];
  const sl = (p[k][1] - p[k - 1][1]) / hl, sr = (p[k + 1][1] - p[k][1]) / hr;
  if (sl * sr <= 0) return 0;
  const w1 = 2 * hr + hl, w2 = hr + 2 * hl;
  return (w1 + w2) / (w1 / sl + w2 / sr);
}
/** Suavizado 0…1 (para fundidos). */
export const sm01 = (x: number) => { x = x < 0 ? 0 : x > 1 ? 1 : x; return x * x * (3 - 2 * x); };

/**
 * Muelle amortiguado (segundo orden, integración semi-implícita en subpasos de ≤ 1/120 s: estable a cualquier frame rate).
 * Sigue un objetivo (curva de tiempo) con INERCIA: posición Y velocidad continuas, sin tirones aunque el objetivo cambie de golpe.
 * `zeta` = 1 → crítico (llega sin rebotar); algo menos (~0.85) → la cabeza «se asienta» con un rebote casi imperceptible. Sin asignaciones.
 */
export class Spring {
  x = 0; v = 0;
  constructor(public omega: number, public zeta = 1) {}
  reset(x: number) { this.x = x; this.v = 0; return this; }
  step(target: number, dt: number): number {
    const n = Math.max(1, Math.ceil(dt * 120)), h = dt / n, w = this.omega, k = w * w, c = 2 * this.zeta * w;
    for (let i = 0; i < n; i++) { this.v += (k * (target - this.x) - c * this.v) * h; this.x += this.v * h; }
    return this.x;
  }
}
/** Deriva orgánica lenta (suma de senos inconmensurables) en −1…1 aprox.: la cabeza nunca está del todo quieta. */
export const drift = (t: number, s: number) => (Math.sin(t * 0.61 + s) * 0.5 + Math.sin(t * 0.97 + s * 2.3) * 0.3 + Math.sin(t * 0.23 + s * 4.1) * 0.2);
