/**
 * Niveles de calidad.
 *
 * IMPORTANTE: los niveles conservan EXACTAMENTE sus parámetros (no se recorta resolución, sombras, bloom, distancia de vista,
 * detalle, MSAA ni efectos). NO existe ningún gobernador ni degradación automática: ningún sistema puede apagar ni reducir
 * nada para ganar FPS. «Automático» solo elige UNA VEZ el nivel de partida según el hardware (la misma heurística de siempre)
 * y se queda en él; el usuario puede elegir otro manualmente.
 */
export type TierId = "low" | "medium" | "high" | "ultra";
export type QualityId = TierId | "auto";

export interface Tier {
  dpr: number;       // tope del pixel ratio del canvas de salida
  view: number;      // distancia de vista (m)
  shadow: number;    // tamaño del shadow map (0 = sin sombras reales)
  extent: number;    // semi-extensión (m) del shadow map cacheado
  samples: number;   // MSAA del render target HDR
  bloom: number;     // niveles de la cadena de bloom (0 = off)
  rays: boolean;     // haces de luz en espacio de pantalla
  fx: boolean;       // aberración cromática + desenfoque radial de velocidad
  motes: number;     // partículas de polvo flotante (GPU)
  detail: number;    // distancia (m) a la que se dibuja el detalle cercano (AC, tuberías, antenas…)
  mid: number;       // distancia (m) donde empieza el anillo de materiales simplificados
  traffic: number;   // fracción de coches lejanos
  cables: boolean;
}

export const TIERS: Record<TierId, Tier> = {
  low:    { dpr: 1,    view: 480,  shadow: 0,    extent: 0,   samples: 0, bloom: 0, rays: false, fx: false, motes: 0,   detail: 80,  mid: 130, traffic: 0.35, cables: false },
  medium: { dpr: 1.25, view: 800,  shadow: 1024, extent: 64,  samples: 2, bloom: 3, rays: false, fx: false, motes: 140, detail: 160, mid: 210, traffic: 0.6,  cables: true },
  high:   { dpr: 1.75, view: 1250, shadow: 2048, extent: 92,  samples: 4, bloom: 4, rays: true,  fx: true,  motes: 260, detail: 260, mid: 280, traffic: 1,    cables: true },
  ultra:  { dpr: 2,    view: 1500, shadow: 2048, extent: 120, samples: 4, bloom: 4, rays: true,  fx: true,  motes: 380, detail: 360, mid: 340, traffic: 1,    cables: true },
};

/** Nivel de partida del modo automático (heurística de hardware idéntica a la versión anterior, sin gobernador posterior). */
export function guessTier(): TierId {
  const c = navigator.hardwareConcurrency || 4;
  const dpr = window.devicePixelRatio || 1;
  const mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  if (mobile || c <= 4) return "medium";
  if (c >= 12 && dpr <= 2) return "ultra";
  return "high";
}
