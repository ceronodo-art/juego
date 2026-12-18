# Informe de optimización v2 — Horizonte de Hormigón

> Entorno de medición: Chromium headless 161 con **SwiftShader (rasterizador por CPU)**, 640×360, ruta determinista de 3 s a paso fijo 1/60 s.
> **No hubo GPU real, ni móvil/tablet físico, ni Safari/iOS.** Los tiempos absolutos de GPU no representan hardware real; draw calls, triángulos,
> subidas, tiempo de hilo principal y las comparaciones relativas sí son medidas reales. La emulación táctil NO es una prueba definitiva.

## 1. Veredicto honesto

La versión de partida ya traía muchas optimizaciones de render (sombras cacheadas, oclusión por mapa de alturas, LOD de shaders, post propio de 1 pasada,
polvo en GPU, audio por pools). Por eso aquí **draw calls, triángulos y tiempo de GPU en SwiftShader no cambian** (la imagen es idéntica: no se tocó ningún pase).
Lo que se hizo:

1. **Eliminado el gobernador de calidad** de la versión anterior. Bajaba escala interna hasta 50 %, apagaba rayos, fx, bloom, sombras y distancia de vista (prohibido por el encargo). Los niveles conservan sus parámetros exactos.
2. **Hilo principal −0,5 ms/frame (~20 %)**: `scene.updateMatrixWorld()` recorría ~1 900 nodos estáticos cada frame (medido 0,525 ms de media). Ahora el grafo se congela tras el calentamiento y solo se actualizan matrices de lo dinámico (cielo, jugador, bufanda, sol, hemisferio, partículas, cámara). Tras el cambio esa sección desaparece del perfil.
3. **Ancho de banda de GPU** (no medible en SwiftShader; teóricamente relevante en GPUs tile-based): el canvas ya no reserva buffer de profundidad (solo recibe un quad de composite sin depth test) y el RT HDR MSAA ya no resuelve (`blit`) la profundidad que nunca se vuelve a leer (`resolveDepthBuffer:false`).
4. Menos trabajo de React: el HUD solo re-renderiza si cambia algo visible; la capa táctil es DOM imperativo (0 renders por toque).
5. Sin asignaciones nuevas en el bucle (arrays de sondeo de espacio hoisteados, objetivo de audio reutilizado); resize/rotación agrupados por frame y sin reasignar buffers si el tamaño no cambió.
6. Robustez: pérdida/restauración de contexto WebGL (partida intacta), pausa automática con pestaña oculta, liberación de contexto al destruir el motor.
7. Entrada: táctil multitouch, mando, háptica, editor, accesibilidad (ver README).

## 2. Benchmark antes / después (misma ruta, mismo harness, mismo navegador)

| Métrica | Antes Equilibrado | Después Equilibrado | Antes Cinemático | Después Cinemático |
|---|---|---|---|---|
| FPS medio (SwiftShader, 640×360) | 1.43 | 1.31 | 1.10 | 1.22 |
| Frame p50 (ms) | 683 | 700 | 800 | 817 |
| Frame p95 (ms) | 967 | 1433 | 1683 | 917 |
| Frame p99 (ms) | 1583 | 2716 | 2166 | 1716 |
| CPU hilo principal p50 (ms) | 2.20 | 2.30 | 2.60 | 2.30 |
| CPU hilo principal p95 (ms) | 4.00 | 4.00 | 5.10 | 4.20 |
| GPU (timer query, ms) | 677 | 789 | 876 | 821 |
| Draw calls / frame | 216 | 216 | 224 | 224 |
| Triángulos / frame | 89195 | 89443 | 97795 | 97791 |
| Subida CPU→GPU (KB/frame) | 2.15 | 2.15 | 2.15 | 2.15 |
| Heap JS (MB) | 45.2 | 45.2 | 42.6 | 45.2 |
| Primer frame jugable (ms) | 2632 | 2742 | 3115 | 2631 |

Tamaño de descarga (HTML único): antes 879,6 KB (247,9 KB gzip) → después ~925 KB (~261 KB gzip): **+45 KB (+13 KB gzip)** por la capa táctil, el panel de ajustes y el mando.
No hay code-splitting real porque el proyecto usa `vite-plugin-singlefile` (obligatorio); la capa táctil se carga con `import()` dinámico y quedaría en un chunk aparte si se retirase ese plugin.

Notas de lectura: con SwiftShader el frame-time lo domina el relleno de píxeles por CPU (p50 ≈ 0,7–0,9 s) y fluctúa ±10 % entre ejecuciones; las diferencias de frame-time/GPU de la tabla son ruido de medición, **no** mejoras.
El «primer frame jugable» también varía ±0,5 s entre ejecuciones en este entorno.

### Hilo principal por sección (después, Equilibrado, ms/frame de media)
* body.update (animación): 0.089 (p95 0.2)
* updateCamera: 0.02 (p95 0.1)
* applyEnv: 0.001 (p95 0)
* updateLights: 0.005 (p95 0)
* world.update (visibilidad/oclusión): 0.196 (p95 0.3)
* updateAudio: 0.001 (p95 0)
* updateHud: 0.009 (p95 0.1)
* renderer.render (todas las pasadas): 1.602 (p95 1.9)
* post.render (envío de comandos GL): 11.286 (p95 3.9)
* `scene.updateMatrixWorld`: ya no se ejecuta (antes 0,525 ms de media).

## 3. Equivalencia de gameplay (ruta determinista de 3 s, 180 frames)

* Equilibrado: máx. diferencia de posición **0 m**, de velocidad **0 m/s**, desajustes de modo **0**, eventos idénticos: **True** (step,step,step,step,step,step,step,jump,land,step,step,step,step,step,step).
* Cinemático: posición **0 m**, velocidad **0 m/s**, modos **0**, eventos idénticos: **True**.
* La física no se tocó; con teclado solo, las entradas nuevas valen 0/false y el resultado es el mismo.

## 4. Equivalencia visual (mismo ambiente, cámara, resolución, nivel y semilla)

Capturas en `capturas/` (`ANTES-*`, `DESPUES-*`, `DIFF-x8-*` = diferencia ×8). Estado de suavizados reiniciado (tiempo, exposición, cámara, FOV) para que sean comparables.

| Vista | antes↔después: máx. diff por canal | media | % píxeles >8 |
|---|---|---|---|
| atardecer-calle | 0 | 0 | 0 % |
| mediodia | 0 | 0 | 0 % |
| noche | 0 | 0 | 0 % |
| amanecer-azotea | 0 | 0 | 0 % |

Control de ruido (la versión ANTERIOR comparada consigo misma en dos ejecuciones): atardecer-calle máx 225 / 0.1793 %; mediodia máx 104 / 0.0234 %; noche máx 153 / 0.0117 %; amanecer-azotea máx 12 / 0.0026 %.
Resultado: antes y después son **idénticos píxel a píxel** (diferencia 0) en las 4 vistas de Equilibrado (atardecer en calle, mediodía, noche, amanecer en azotea). Solo se compararon con ese nivel; Cinemático/Ultra/Básico no se capturaron por tiempo (el código de render no cambió para ningún nivel).

## 5. Pruebas de entrada (emulación Chromium móvil, 844×390, multitouch real por CDP)

**33/34 comprobaciones superadas** (`datos/tt-results.json`, capturas `tt-*.png`). Cubren: entrar con un toque sin pointer lock, joystick analógico parcial/borde (sprint),
cámara con segundo dedo sin soltar el joystick, SALTAR con 3 dedos, arrastrar desde SALTAR para girar, slide en sprint, cambio de cámara con joystick activo,
toggle de sprint, rechazo de palma, `touchcancel`, rotación con dedo apoyado (no se pierde el botón), layouts vertical/tablet pequeña/tablet grande, pausa, editor (mover/tamaño/restablecer),
persistencia en `localStorage`, mando simulado (Start, stick analógico, cámara, salto), pérdida/restauración de contexto WebGL y pausa por pestaña oculta.

No superadas en la última ejecución:
* botón PAUSA pausa el juego y oculta los controles — locked=true btn=tc-btn sm | top=tc-btn sm | vp=844x390 rect={"x":66.6875,"y":55.390625,"w":66.09375}

Correcciones surgidas de las pruebas: el umbral de arrastre desde SALTAR descartaba el recorrido inicial; el toque que pausaba generaba un clic sintético que reanudaba al instante (ahora se ignora 450 ms);
pointerdown con un pointerId ya activo libera el anterior; la extensión de timer GPU se vuelve a pedir tras restaurar el contexto.

## 6. Limitaciones y riesgos reales

* **No probado en dispositivos físicos** (Android, iPhone, iPad) ni en GPUs reales; FPS reales en móviles de gama media NO medidos. Con la calidad completa (MSAA×2/×4, bloom, sombras) un móvil de gama baja puede no sostener 60 fps; se reporta, no se oculta recortando gráficos. Si pasa, el usuario puede elegir manualmente «Básico».
* «Automático» ya no adapta nada: en móvil arranca en Equilibrado (igual que antes) y se queda ahí.
* Safari iOS: sin Fullscreen API en iPhone, sin `navigator.vibrate` (háptica no disponible), sin bloqueo de orientación. Audio: se desbloquea con el primer toque («Toca para jugar»). iPadOS en modo escritorio se detecta por `pointer: coarse`.
* Mando: en Chrome, el audio no se desbloquea solo con un botón de mando; la primera entrada con mando puede quedar sin audio hasta un toque/clic. Vibración de mando solo donde exista `vibrationActuator` (Chrome/Edge).
* Pérdida de contexto probada con `WEBGL_lose_context` en SwiftShader; en GPUs móviles reales el comportamiento depende del navegador.
* No se implementó WebGPU, workers/OffscreenCanvas ni WASM: no había hardware para probarlos y el hilo principal ya está en ~2–3 ms; escribir código sin poder ejecutarlo sería peor.
* La física sigue usando paso variable con sub-pasos si el frame supera 18,5 ms (sin cambios, por requisito). En pantallas de 120 Hz el paso es más corto que a 60 Hz, como antes.
* Los toques fantasma se filtran por tamaño de contacto; algunos Android antiguos no informan `width/height`.

## 7. Archivos
Nuevos: `src/game/prefs.ts`, `src/game/input.ts`, `src/touch/controls.ts`, `src/touch/controls.css`, `src/components/ControlsPanel.tsx`, `tools/*.mjs`, `README.md`, `docs/optimizacion-v2/**`.
Modificados: `src/game/engine.ts`, `src/game/quality.ts` (sin gobernador), `src/game/post.ts`, `src/game/perf.ts`, `src/App.tsx`, `src/index.css`, `index.html`, `package.json`/`package-lock.json` (solo dependencias `three`, `@types/three` ya usadas).
Intactos: `world.ts`, `materials.ts`, `atmosphere.ts`, `cityfx.ts`, `body.ts`, `player.ts`, `audio.ts`, `rng.ts`, `docs/RENDIMIENTO.md`, `docs/capturas/*`.
