/**
 * Flags internos (A/B). Todos activos de serie; se pueden apagar con ?off=nombre,nombre para comparar:
 *   order      Orden de dibujo: ciudad (anillos cerca→lejos) → suelo → cielo (early-Z de verdad).
 *   fogCull    Corte de chunks por transmitancia real de la niebla (0.1 %).
 *   shaderAA   LOD por huella de píxel (fwidth) de ruido, juntas, marcas viales y rejilla de ventanas.
 *   emisOffset polygonOffset en emisivos (tiras de neón pegadas a la pared): menos z-fighting a distancia.
 */
export type OptName = "order" | "fogCull" | "shaderAA" | "emisOffset";
export const OPT_NAMES: OptName[] = ["order", "fogCull", "shaderAA", "emisOffset"];

export const OPT: Record<OptName, boolean> = { order: true, fogCull: true, shaderAA: true, emisOffset: true };

if (typeof location !== "undefined") {
  const q = new URLSearchParams(location.search);
  for (const k of (q.get("off") ?? "").split(",").map((s) => s.trim())) if (k in OPT) OPT[k as OptName] = false;
}
