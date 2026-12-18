# Horizonte de Hormigón — informe de ingeniería (gráficos, CPU/GPU, streaming, audio)

> Todo lo que aparece como medido sale de `tools/bench.mjs` / `Engine.benchmark()` en Chromium headless con
> **SwiftShader (rasterizador por CPU)**, 640×360, ruta determinista de 6 s de simulación a paso fijo de 50 ms.
> No había GPU real ni WebGPU en el entorno de pruebas: los tiempos absolutos NO representan una GPU de verdad,
> pero draw calls, triángulos, subidas CPU→GPU, tiempo de hilo principal y la *relación* entre versiones sí son reales.

## 1. Benchmark antes / después (misma ruta, mismo harness, mismo navegador)

| Métrica (640×360, SwiftShader) | Antes (Alto) | Después (Alto) | Antes (Medio) | Después (Medio) | Antes (Bajo) | Después (Bajo) |
|---|---|---|---|---|---|---|
| FPS medio | 0.79 | **1.19** (+51 %) | 0.92 | **1.33** (+45 %) | 1.85 | **2.35** (+27 %) |
| Frame p50 (ms) | 1250 | **750** (−40 %) | 1067 | **700** (−34 %) | 483 | **417** (−14 %) |
| Frame p95 (ms) | 2433 | **1750** (−28 %) | 2150 | **1033** (−52 %) | 1217 | **617** (−49 %) |
| Frame p99 (ms) | 3000 | **2533** (−16 %) | 2450 | **1850** (−24 %) | 1967 | **1017** (−48 %) |
| Triángulos / frame | 293 k | **95 k** (−68 %) | 275 k | **88 k** (−68 %) | 139 k | **60 k** (−57 %) |
| Draw calls / frame | 250 | 222 (−11 %) | 210 | 214 (+2 %) | 125 | 156 (+25 %) |
| Hilo principal p50 (ms) | 2.1 | 2.8 | 1.7 | 3.1 | 1.2 | 2.1 |
| Hilo principal p95 (ms) | 4.2 | 8.3 | 3.8 | 7.6 | 2.0 | 3.4 |
| Tiempo GPU (timer query) | n/d | 929 ms | n/d | 807 ms | n/d | 452 ms |
| Heap JS (MB) | 29.8 | 45.2 | 29.8 | 42.6 | 28.0 | 42.6 |
| Tamaño HTML único (KB) | 811 | 861 (+6 %) | | | | |
| Errores de consola | 0 | 0 (solo aviso `KHR_parallel_shader_compile` no disponible en SwiftShader) | | | | |

Lectura honesta:

* **Menos trabajo de GPU**: −57…−68 % de triángulos (oclusión por mapa de alturas, anillos de detalle, sombras cacheadas
  en vez de re-dibujar la ciudad cada frame) y −14…−40 % de frame-time con un rasterizador por software, que es muy sensible
  al relleno de píxeles y a los triángulos.
* **El hilo principal NO baja**: sube ~1–5 ms (postproceso propio con ~8 pasadas pequeñas, culling por chunk, audio, métricas).
  Queda en 2–3 ms p50 en gameplay normal, pero p95 llegó a 8 ms en frames con redibujado de sombras / cambio de anillo.
  No se cumple "mejor que antes" en esta métrica; se cumple el objetivo orientativo de 2–3 ms.
* **Draw calls**: casi iguales; los chunks son 4× más finos (120 m) pero se descartan más. Medio/Bajo suben porque ahora
  hay props (postes, cables, detalle) y 6–8 pasadas de postproceso cuentan como draw calls.
* **Memoria**: +13–17 MB de heap por los datos de detalle/instancias (≈ 30 k instancias nuevas), la rejilla de alturas (0.7 MB)
  y los buffers de postproceso. La baseline no subía nada por frame que no fuese ~7 KB de partículas; ahora la subida es
  2.15 KB/frame **solo cuando hay polvo vivo** y 0 KB en reposo (polvo flotante 100 % en GPU).
* **Tiempo hasta el primer frame jugable**: la cifra "antes" (775–1148 ms) mide solo `init()`; el primer frame real de la
  versión antigua pagaba además la compilación de shaders (≈1.9 s observados como pico). La nueva (2.2–2.7 s) incluye
  compilación + 2 frames de calentamiento, por eso NO es comparable directamente: es más lenta en total de carga en este
  entorno, pero el primer frame visible ya es el definitivo y no hay tirón.
* GPU real, WebGPU y frame pacing a 60 Hz **no se pudieron medir** aquí. El panel F3 y `Engine.benchmark()` los miden en tu máquina.

## 2. Arquitectura nueva

| Sistema | Antes | Ahora |
|---|---|---|
| Sombras | shadow map redibujado cada frame | **cacheado** (`shadowMap.autoUpdate=false`): se redibuja solo si cambia el sol o el jugador sale del 30 % del área; jugador con **sombra analítica de cápsula** en el shader (siempre dinámica, 0 draw calls) |
| Visibilidad | radio por chunk de 240 m | chunks de 120 m + frustum + **oclusión por mapa de alturas** (rejilla 6 m, ray-march en CPU, histéresis de 3 evaluaciones, evaluación inmediata al entrar en pantalla, sin lecturas GPU) + anillos |
| LOD | un único material | anillo cercano (interiores con parallax, grietas, desgaste, FBM 4 oct.), anillo medio (shader simple, FBM 2 oct., sin interiores), detalle cercano solo `< detail` m, suelo con ruido barato a >330 m |
| Postproceso | EffectComposer + UnrealBloom (≈12 pasadas, la primera a resolución completa) + OutputPass | pipeline propia: RT HDR a escala interna dinámica → prefiltro 1/4 → down/up dual-filter → **exposición automática en un píxel (GPU, sin readback)** → **1 pasada final** (reescalado + sharpen con límite local, aberración, blur radial, bloom, haces de luz, ACES, grading, viñeta, grano, dither) |
| Resolución | `setPixelRatio` (reasigna canvas, parpadeo) | escala del RT interno (50–100 %), el canvas no se toca |
| Calidad | 3 niveles + resolución | Automático / Básico / Equilibrado / Cinemático / Ultra + **gobernador** de 9 escalones (rayos → fx → resolución → bloom → detalle → LOD → sombras → vista) con histéresis y memoria de escalones fallidos |
| Partículas | 3 buffers completos por frame | polvo flotante en GPU (0 subidas), polvo de impacto solo con partículas vivas |
| Niebla | exp² | exp² + **niebla por altura integrada analíticamente** + dispersión hacia el sol (chunk de niebla de three sustituido) |
| Ciudad lejana | — | tráfico (1 400 coches, 100 % vertex shader), skyline falso (380 torres, 1 draw call, ventanas shader), resplandor de farolas |
| Materiales | hormigón/suelo | + parallax de habitaciones interiores, persianas, humedad global por ambiente, charcos en azoteas, roderas pulidas, alcantarillas, sumideros, alféizares y escorrentías, desgaste de bordes |
| Generación | síncrona (bloquea) | progresiva en porciones de 9 ms con progreso real; compilación asíncrona de shaders antes del primer frame |
| Audio | nodos nuevos por evento, parámetros a 60 Hz | **pools de voces persistentes**, parámetros a 20/5 Hz, reverb dual (abierto/cañón) según consultas de colisión, ambiente por capas, viento HRTF reactivo, pasos por superficie (talón/punta/ropa), música por stems con ducking, limitador |

## 3. Qué NO se hizo (límites reales)

* **WebGPU / compute / Hi-Z / indirect draw**: no implementado. Three r170 + ~1000 líneas de GLSL propio exigirían reescribir
  todos los materiales en TSL/WGSL y no hay forma de probarlo aquí (`navigator.gpu` no existe en el entorno). Escribir código
  WebGPU sin poder ejecutarlo sería peor que no hacerlo. La alternativa real implementada es oclusión por mapa de alturas en CPU
  (sin readbacks) + culling por chunk + shaders con LOD. `Ultra` = WebGL2 al máximo, no WebGPU.
* **TAAU/FSR temporal**: no. Se implementó reescalado espacial + sharpen con límite local; un TAA correcto necesita velocidad/profundidad
  con MSAA resuelto y no se pudo validar visualmente sin GPU real.
* **Web Workers / OffscreenCanvas / WASM**: no. La generación ya se trocea en 9 ms sin congelar la UI y el profiling muestra que el
  hilo principal está a 2–3 ms; un worker añadiría copias sin ganancia medible. Streaming/reciclado de chunks no aplica: la ciudad entera
  (≈ 2 400 m) cabe en ~30 MB y se genera de forma determinista al inicio.
* **Code-splitting real**: `vite-plugin-singlefile` (obligatorio en este proyecto) inlinea todo en un único `index.html`; el motor se
  importa con `import()` dinámico y quedará en chunk separado si se retira ese plugin.
* **KTX2/meshopt/OPFS/Cache API**: no hay assets externos (todo procedural), así que no aplica.
* **GI con probes**: no; el entorno usa PMREM del cielo + niebla de dispersión + AO por altura en el shader.
* La sombra de contacto del jugador es una cápsula analítica (suave), no PCF sobre su malla.

## 4. Cómo medir en tu máquina

* Juego: pulsa **F3** para el panel (fps, p50/p95/p99, CPU, GPU si el navegador expone `EXT_disjoint_timer_query_webgl2`, draw calls,
  triángulos, KB/frame subidos, chunks visibles/ocultos, sombras redibujadas, heap).
* En la pantalla "Ciudad lista": botón **Benchmark determinista 20 s** (paso fijo 1/60 s, ruta idéntica en cualquier máquina, cicla ambientes).
* Consola: `await __game.benchmark(20, true)` → JSON con todas las métricas.
* `node tools/bench.mjs dist/index.html high out.json` (requiere `playwright` instalado fuera del proyecto).
