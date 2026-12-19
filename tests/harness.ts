// Stubs mínimos de DOM para generar el mundo en Node (genSigns usa canvas 2D). Importar ANTES que world.
const ctx2d = new Proxy({}, { get: (_t, k) => (k === "measureText" ? () => ({ width: 100 }) : () => undefined), set: () => true });
(globalThis as unknown as { document: unknown }).document = { createElement: () => ({ getContext: () => ctx2d, width: 0, height: 0 }) };
export {};
