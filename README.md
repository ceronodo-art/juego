# Horizonte de Hormigón

Juego web de exploración y parkour en una ciudad brutalista procedural (React + Vite + three.js).

```bash
npm install
npm run dev        # desarrollo
npm run build      # dist/index.html (un solo archivo)
npx tsc --noEmit   # comprobación de tipos
```

## Etapa «La historia» (esta versión)
Solo se añade la historia; ciudad, aspecto, música, parkour, calidades y controles (PC, móvil, tablet, mando) no se tocan.

- **Argumento**: el protagonista nunca ha salido de la ciudad (salir cuesta demasiado: un gobierno los divide en clases). Un accidente lo deja en coma y despierta en el centro sin recordar nada.
- **Letreros** (`src/game/story.ts`): 32 monolitos de hormigón con texto corto sobre el eje de las calles (4 junto al inicio, 1 junto a cada faro, 16 repartidos). Una sola malla y un solo atlas (1 llamada de dibujo), con colisión y sombras, siempre en huecos libres.
- **Cinemática inicial** (`src/game/intro.ts`, ~31 s, dentro del juego): primera persona, tumbado en la calle, abre los ojos (párpados + visión borrosa), mira alrededor, ve su mano, se incorpora, se pone de pie y se libera el juego. Usa la misma malla del cuerpo en 1ª persona.
- **12 faros** (antes «miradores»): cada uno dispara un recuerdo corto (foto vieja dibujada en 2D + una línea). El 12.º, el **faro del recuerdo** (el último que se descubre), hace que el mundo se deshaga en cubos desde el horizonte hasta el blanco.
- **El pitido**: de vez en cuando suena un pitido sin explicación (`audio.beep`); es la máquina del hospital.
- **Cinemática final** (`src/game/finale.ts`): escena aparte (cuarto de hospital sencillo): abre los ojos, techo, máquina (izquierda, con ECG animado) y luego la ventana (derecha) con el atardecer. Solo la máquina, el atardecer y la música; sin ninguna frase. Al terminar, negro y un único botón-icono ↺ para volver a empezar.

Coste: el desmoronamiento es un salto uniforme en el shader de niebla (≈0 cuando está apagado); el desenfoque de ojos solo corre durante las cinemáticas; el hospital es otra escena (sus luces no encarecen la ciudad) y se precompila/prepara durante la carga.

---
## Cambios de esta versión
1. **Objetos ordenados**: la estructura se genera completa y el equipamiento (coches, farolas, postes, azoteas, fachadas, árboles, puentes)
   solo se coloca si su volumen está libre (`Builder.free` en `src/game/world.ts`). Azoteas con composición fija (fila de equipos con colector
   apoyado y terminado en los equipos, casetón, depósito sobre patas, mástil con base), contenedores en patio ordenado, racks de tuberías con
   travesaños, muros en escalera, jardín en retícula, coches aparcados junto al bordillo con bajos. Auditoría: 0 objetos flotando, 0 props atravesados.
2. **Música** (`src/game/music.ts`): generativa, triste y suave (senos/triángulos), con silencios, motivos que se transforman y reacción suave a
   altura, velocidad, miradores y ambiente. Sin dron grave, tensión, percusión ni sierras.
3. **Rendimiento**: sin `backdrop-filter` sobre el canvas (coste de compositor en móvil), shader de suelo con ruido calculado solo donde se usa,
   menos objetos de detalle superpuestos y código/archivos de prueba eliminados. Calidad gráfica y sombras sin cambios.

## Cambios de esta versión (optimización + mezcla de audio)
- **Sin tirones por shaders**: el calentamiento compila ahora con el render target HDR real y con todo lo condicional visible (polvo, brillo de farolas
  nocturnas, caras superiores del muro). Programas compilados 40 → 26 y ninguno a mitad de partida (antes: al primer salto/aterrizaje y al pasar a la noche).
- **Menos llamadas de dibujo**: las cajas emisivas pasan de una malla por chunk (~120 por vista) a una por 2×2 chunks, y cada dirigible de 12 mallas a 3.
- **Sin trabajo oculto**: en pausa el juego deja de simular y dibujar (la imagen está congelada bajo el menú); `World.update` ya no construye cadenas por frame.
- **Viento**: ahora es un fondo. Techo de ganancia 0,42 → 0,05, filtro más oscuro, silbido ~4× más bajo y presencia ligada a la música; solo se insinúa a
  gran velocidad, en caída o muy arriba. Medido (RMS): de +4 dB sobre la música en una torre a −25 dB; en caída de +0,6 a −12 dB.
- Calidad gráfica, sombras, distancia de vista, música y gameplay sin cambios (comparación píxel a píxel con la versión anterior).
