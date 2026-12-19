/**
 * Flags de optimización (A/B). Cada optimización se puede apagar sin recompilar:
 *
 *   ?opt=none            → todo apagado (comportamiento idéntico a la versión anterior)
 *   ?off=order,prune     → apaga solo esas
 *   ?on=prune            → (junto a opt=none) enciende solo esas
 *   ?debug=1             → panel de depuración (AABB, overdraw, puntos de medida, informe de ocultos)
 *
 * Flags:
 *   order      Orden de dibujo: edificios (cerca→lejos) → gigantes lejanos → suelo → cielo (early-Z de verdad).
 *   prune      Lista de RENDER sin cajas demostrablemente invisibles (la de colisión NO se toca).
 *   fogCull    Corte de chunks por transmitancia real de la niebla (1 % ⇒ d = 2.15/densidad) y chunk "far" dependiente.
 *   farCheap   Gigantes lejanos con material barato (sin ruido/bump/rejilla) y sin proyectar sombra; en sectores con frustum culling.
 *   shaderAA   LOD por huella de píxel (fwidth) de ruido, juntas, marcas viales y rejilla de ventanas.
 *   skylineFix Skyline falso: niebla de altura coherente con el resto (se ancla al suelo) + ventanas promediadas (sin puntitos).
 *   emisOffset polygonOffset en emisivos (tiras de neón pegadas a la pared): menos z-fighting a distancia.
 *   shadowTrim Quita castShadow de los gigantes lejanos (fuera del extent del shadow map).
 */
export type OptName = "order" | "prune" | "fogCull" | "farCheap" | "shaderAA" | "skylineFix" | "emisOffset" | "shadowTrim";
export const OPT_NAMES: OptName[] = ["order", "prune", "fogCull", "farCheap", "shaderAA", "skylineFix", "emisOffset", "shadowTrim"];

export const OPT: Record<OptName, boolean> = {
  order: true, prune: true, fogCull: true, farCheap: true, shaderAA: true, skylineFix: true, emisOffset: true, shadowTrim: true,
};

export let DEBUG = false;

function parse(search: string) {
  const q = new URLSearchParams(search);
  const list = (k: string) => (q.get(k) ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (q.get("opt") === "none") for (const k of OPT_NAMES) OPT[k] = false;
  for (const k of list("on")) if (k in OPT) OPT[k as OptName] = true;
  for (const k of list("off")) if (k in OPT) OPT[k as OptName] = false;
  DEBUG = q.get("debug") === "1";
}

if (typeof location !== "undefined") parse(location.search);

/** Para tests en Node / cambio programático antes de construir el mundo. */
export function setOpts(o: Partial<Record<OptName, boolean>>) { for (const k of OPT_NAMES) if (k in o) OPT[k] = !!o[k]; }
export function optKey(): string { return OPT_NAMES.map((k) => (OPT[k] ? "1" : "0")).join(""); }
