# Horizonte de Hormigón

Juego web de exploración y parkour en una ciudad brutalista procedural (React + Vite + three.js).

```bash
npm install
npm run dev        # desarrollo
npm run build      # dist/index.html (un solo archivo)
npx tsc --noEmit   # comprobación de tipos
```

## Cambios de esta versión
1. **Objetos ordenados**: la estructura se genera completa y el equipamiento (coches, farolas, postes, azoteas, fachadas, árboles, puentes)
   solo se coloca si su volumen está libre (`Builder.free` en `src/game/world.ts`). Azoteas con composición fija (fila de equipos con colector
   apoyado y terminado en los equipos, casetón, depósito sobre patas, mástil con base), contenedores en patio ordenado, racks de tuberías con
   travesaños, muros en escalera, jardín en retícula, coches aparcados junto al bordillo con bajos. Auditoría: 0 objetos flotando, 0 props atravesados.
2. **Música** (`src/game/music.ts`): generativa, triste y suave (senos/triángulos), con silencios, motivos que se transforman y reacción suave a
   altura, velocidad, miradores y ambiente. Sin dron grave, tensión, percusión ni sierras.
3. **Rendimiento**: sin `backdrop-filter` sobre el canvas (coste de compositor en móvil), shader de suelo con ruido calculado solo donde se usa,
   menos objetos de detalle superpuestos y código/archivos de prueba eliminados. Calidad gráfica y sombras sin cambios.
