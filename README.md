# Horizonte de Hormigón — versión optimizada + controles táctiles / mando

Mismo juego, misma calidad gráfica, mismo audio y mismo gameplay que la versión anterior. Cambios **solo internos**
(rendimiento, robustez, carga) y una **capa de entrada nueva** (táctil + mando) que no existe en PC con ratón.

## Ejecutar y compilar

```bash
npm install
npm run dev            # desarrollo
npm run build          # produce dist/index.html (un único archivo, vite-plugin-singlefile)
npx tsc --noEmit       # comprobación de tipos
```

* PC: exactamente igual que antes (clic → pointer lock, WASD, ratón, Shift, Espacio, C, V, T, M, R, F3, H).
* Móvil / tablet: abre `dist/index.html` servido por HTTPS (o `npm run preview`) y toca «Toca para jugar».
  iPhone: Safari no ofrece pantalla completa; usa «Compartir → Añadir a pantalla de inicio» para quitar las barras.

## Calidad gráfica (sin degradación automática)

* Los cuatro niveles (`low / medium / high / ultra`) conservan **exactamente** los parámetros de antes (`src/game/quality.ts`).
* Se **eliminó el gobernador adaptativo** de la versión anterior (bajaba resolución interna al 50 %, apagaba rayos, bloom,
  sombras y distancia de vista según el frame-time). Ahora ningún sistema reduce nada por su cuenta.
* «Automático» solo elige **una vez** el nivel de partida con la misma heurística de siempre (móvil / ≤4 núcleos → Equilibrado,
  ≥12 núcleos → Ultra, resto → Cinemático) y se queda ahí. El usuario puede elegir otro nivel manualmente.
* Comprobado: capturas del mismo ambiente/cámara antes y después → **idénticas bit a bit** (ver `docs/optimizacion-v2/`).

## Controles táctiles (aparecen solo con pantalla táctil; Ajustes → «Controles táctiles: Auto / Sí / No»)

| Zona | Acción |
|---|---|
| Mitad izquierda (diestro) | **Joystick flotante**: aparece donde apoyas el pulgar. Magnitud analógica real (la física ya admite entrada parcial), zona muerta y curva ajustables, base dinámica. Empujar hasta el borde = **sprint** (con histéresis). |
| Resto de la pantalla | **Mirar** arrastrando. Se acumulan píxeles y el motor los consume una vez por frame (aceleración configurable, suavizado mínimo de 12 ms que conserva el recorrido total, sensibilidad X/Y separadas, invertir Y). |
| SALTAR | Salto (mantén = más altura), trepar/vault junto a un borde, salto de pared. **Arrastrar desde el botón también gira la cámara** (sprint + salto + giro con un pulgar). |
| DESLIZAR | Mantener = agacharse; en sprint = slide; justo antes de aterrizar = voltereta (roll). |
| SPRINT | Interruptor (toggle). |
| Fila superior | Pausa · cámara 1ª/3ª · hora del día · silencio · respawn (**mantener ~0,3 s**, evita toques accidentales). |

* **Multitouch real**: cada dedo se sigue por `pointerId` (joystick, cámara y cada botón son independientes; un dedo nunca roba ni cancela a otro).
  Zonas táctiles ~30 % mayores que el dibujo. Toques de palma (contacto enorme) ignorados. `pointercancel`, pérdida de foco,
  pestaña oculta o pausa sueltan todo (no quedan botones «pegados»). Rotar/redimensionar re-posiciona sin soltar dedos.
* **Layouts** específicos: móvil horizontal, móvil vertical, tablet pequeña (≥600 px) y tablet grande (≥800 px), con *safe areas*.
* **Zurdo/diestro**, **editor de controles** (arrastrar, tamaño, opacidad por botón, restablecer), preferencias en `localStorage`.
* **Contexto**: SALTAR se resalta en carrera de pared; DESLIZAR al caer o correr rápido. Solo resalta; nunca ejecuta parkour.
* **Háptica** opcional (`navigator.vibrate`: salto, aterrizaje, pared, mirador). iOS Safari no la expone.
* **Tutorial** táctil breve, una sola vez, sin bloquear el juego.
* **Accesibilidad**: tamaño, botones grandes, alto contraste, opacidad, botones alternativos (en el lado del joystick),
  zona muerta, sensibilidad. **Sprint automático = ayuda opcional, desactivada por defecto** (solo entrada; la física no cambia).
* Sin scroll/zoom/selección/menú contextual; `touch-action`, `viewport-fit=cover`, `100dvh`; pantalla completa + horizontal
  (móviles) cuando el navegador lo permite; pantalla encendida mientras juegas (Wake Lock).
* Opción «Limitar a 60 fps» para ahorrar batería en pantallas de 90/120 Hz (no cambia nada gráfico; desactivada por defecto).

## Mando (Gamepad API)

Stick izquierdo mover (analógico, zona muerta + curva), derecho mirar, **A** saltar, **B** deslizar, **LT** sprint, **X** cámara,
**Y** hora del día, **LB** silencio, **RB** respawn, **Start** pausa/continuar. Zonas muertas, curva, sensibilidad, invertir Y,
vibración y **remapeo de botones** en Ajustes de control.

## Robustez

* Pérdida / restauración del contexto WebGL: el juego se pausa, la partida (estado JS) se conserva y se recrean PMREM,
  sombras, exposición y temporizadores GPU.
* Pestaña oculta → pausa automática + audio en pausa; al volver, `dt` acotado (sin saltos).
* `resize`/rotación agrupados en un solo cambio por frame; no se reasignan buffers si el tamaño real no cambió.
* `dispose()` libera RT de entorno, PMREM y fuerza `loseContext` (sin fugas de contextos al reiniciar o cambiar calidad).

## Herramientas (`tools/`)

Requieren `playwright` y `pngjs` instalados **fuera** del proyecto (`NODE_PATH`), Chromium con SwiftShader o GPU real.

* `bench.mjs <index.html> <tier> <prefijo> [w h seg] [--cap-only|--no-cap|--gpu]` — benchmark determinista + traza de gameplay + capturas deterministas.
* `compare.mjs <antes> <después>` — diferencia píxel a píxel, traza (posición/velocidad/eventos) y métricas.
* `profile.mjs <index.html> <tier>` — tiempo por sección del hilo principal.
* `touch-test.mjs <index.html> <prefijo> [w h]` — multitouch real (CDP), rotación, tablets, editor, mando simulado, pérdida de contexto, visibilidad.

Detalle de cambios, mediciones y límites: `docs/optimizacion-v2/INFORME.md`. El informe de la versión anterior sigue en `docs/RENDIMIENTO.md`.


## Correcciones v4 (suelo, solidez, límite del mapa, sombras)

Detalle completo en `docs/CORRECCIONES.md`. Resumen:

1. **Bajo los edificios**: el suelo es ahora una malla recortada por las huellas de todo lo apoyado en y = 0 (≈53 000 trozos, losetas de 48 m); no existe suelo bajo edificios ni fuera del muro. Los sólidos son mallas por chunk con **solo las caras visibles** (se descartan caras cubiertas, bases sobre el suelo y caras coplanares duplicadas). La cámara se aparta de cualquier sólido (esfera = esquina del near plane + margen), así que nunca se ve el interior hueco.
2. **Transparencias/desapariciones**: causa real = oclusión por mapa de alturas (ocultaba chunks enteros con coronas, antenas, viaductos y cajas que sobresalen del chunk aún visibles) → eliminada; ahora la visibilidad es solo rango de niebla (0,1 %) + frustum real por malla, con orden cerca→lejos por anillos para conservar early-Z. Se corrigió además un NaN en el bump (`normalize(0)`) y el z-fighting entre caras coplanares.
3. **Nada fuera del muro**: eliminados skyline falso, 46 gigantes, torres/balizas lejanas y suelo exterior; dirigibles confinados al interior.
4. **Sombras**: pase de sombras propio con todos los emisores, profundidad que abarca todo el mapa (sol bajo → sombras largas ya no se recortan), **dos cascadas cacheadas** (cercana nítida ±extent + lejana ±5·extent) con mezcla suave, sesgo constante en metros.

`?off=order,fogCull,shaderAA,emisOffset` desactiva cada optimización para comparar. `npx tsc --noEmit` y `npm run build` limpios.
