# Horizonte de Hormigón

Juego web de exploración y parkour en una ciudad brutalista procedural, distópica y contemplativa (React + Vite + three.js).
Una historia de coma contada con letreros, una cinemática inicial, un recuerdo corto en cada uno de los 12 faros y una cinemática final en el hospital.

```bash
npm install
npm run dev        # desarrollo (expone window.__game para pruebas)
npm run build      # dist/index.html (un solo archivo)
npx tsc --noEmit   # comprobación de tipos
```

## Esta versión (cuerpo en 1ª persona + estructuras sin geometría oculta; aspecto, música, parkour y calidad gráfica sin cambios)

1. **Cuerpo en primera persona** (`body.ts`, `engine.ts`). Causas encontradas midiendo cada pieza frente a la cámara: el «ojo» estaba 9 cm DETRÁS del centro de la cabeza (a 2 cm del cuello y ~10 cm del pecho, dentro del plano cercano de 0,15 m) y,
   en la cinemática, al pasar de sentado a en cuclillas los pies llegaban a −0,26 m bajo el suelo.
   - El ojo ahora está donde está la visera (`Body.headWorld`: a la altura de los ojos y por delante del cuello). La altura de cámara apenas cambia (−3 cm de pie).
   - `Body.fpClear` (cada frame, con la posición FINAL de la cámara): lo que quede a menos de la distancia a la que el plano cercano cortaría una esquina de la pantalla (`Engine.fpHide`, depende de FOV y aspecto) no se dibuja; con histéresis, sin parpadeo.
     La franja naranja del pecho, ancha y llamativa, solo se ve a más de 0,5 m. En 1ª persona el pecho es algo más bajo y estrecho (la parte alta, que el ojo nunca ve, no existe), así que al mirar hacia abajo se ve con tamaño normal sin tapar la pantalla. En 3ª persona vuelve a su forma de siempre.
   - `Body.groundClamp`: ningún punto del cuerpo (suelas, rodillas, manos, espalda…) queda por debajo del suelo en la cinemática inicial ni al deslizarse (sube las caderas lo justo). Los pies se apoyan en el suelo en todas las fases.
2. **Sin geometría que no se ve** (`faces.ts`, `world.ts`). Antes una cara tapada solo en parte se dibujaba ENTERA. Ahora `maskFaces` calcula, por cara, los rectángulos que la tapan (cajas apoyadas encima o pegadas del mismo chunk, o una cara coplanar de menor índice)
   y `faceCells` devuelve solo los trozos visibles, fusionados en pocos rectángulos: losas apiladas (bases de los faros), casetas sobre azoteas, bloques pegados, bases y techos tapados. Los trozos visibles se solapan 1 mm entre sí y se meten 0,5 mm bajo lo que los tapa: ni rendijas ni transparencias.
   Superficie dibujada de la ciudad: 7,66 M m² → 6,72 M m² (−12 %); las ventanas con interiores siguen siendo el mismo material sobre las mismas caras.
3. **Anuncios.** Causa: el rótulo medía 26 × 13 m y torres de 18–25 m de ancho eran más estrechas: asomaba al vacío y, cuando cubría toda la cara, la fachada completa se dibujaba detrás en el mismo plano; además podía cruzarlo el voladizo de 0,58·H.
   Ahora el rótulo cabe siempre dentro de la fachada (misma proporción 2:1), queda bajo el voladizo y la fachada tiene un agujero exacto detrás (mismos vértices que el rótulo).
4. **Limpieza.** `holeCells`, `Hole.cells` y `faceCover` exportada eliminados; `src/utils/cn.ts` (no existe en el proyecto) fuera.

## Limitaciones
- Solo se recortan caras tapadas por cajas del MISMO chunk (120 m): si una losa y la caja que la tapa tienen su centro en chunks distintos, esa cara se sigue dibujando entera (unirlos podría dejar un agujero si un chunk se oculta y el otro no).
- Con la poda por trozos hay ~50 % más de caras (225 k frente a 148 k) pero menos superficie dibujada; es memoria de vértices, no relleno.
- Todo se verificó en Chromium sin GPU real (SwiftShader), no en un teléfono.
- En 1ª persona las piezas a menos de ~0,3 m del ojo se ocultan enteras (una manga muy pegada a la cara desaparece en vez de cortarse).

---

## Versión anterior (correcciones y optimización)

1. **Recuerdos en orden, sin repetirse.** El contador de faros es único (`Engine.foundCount`): el faro n-ésimo que se descubre, sea cual sea, da el recuerdo n
   (12 escenas y 12 frases distintas en `src/game/story.ts`); el 12.º es el del accidente y desencadena el derrumbe y el final. Volver a un faro ya descubierto no da nada.
2. **Contadores verdaderos.** Marcador, letrero grande («FARO n/12» + nombre), etiqueta de la pantalla de recuerdo y audio leen el mismo valor.
3. **Calles.** El shader del suelo (`GROUND_GLSL`) mide todo desde el eje del cruce más cercano:
   cebra en `[hw+1.5, hw+5]` con barras centradas y sin tocar los bordes; líneas centrales y separadores de carril empiezan después de la cebra, con rayas repartidas para
   acabar justo a mitad de manzana; líneas de borde continuas; sin marcas dentro del cruce ni en las calles cortadas por el muro; alcantarillas, roderas y sumideros en el centro
   de un carril, fuera de cebras y rayas. Las escaleras de acceso a los viaductos estaban sobre cruces: ahora quedan centradas en la manzana.
   Los letreros de la historia van en la **banqueta**, paralelos a la calzada y de cara a ella, lejos de cruces y cebras (nunca sobre el asfalto).
4. **Rendimiento / carga / memoria** (sin tocar resolución, sombras, efectos, distancia ni detalle):
   - La habitación del hospital (22 → 35 shaders, textura de cielo, mapa de sombras) ya no se crea ni compila al cargar: se prepara durante el 12.º recuerdo.
   - Las capas DOM de la historia (párpados, recuerdo, fundidos) usan `display:none` cuando no se ven: antes `visibility:hidden` + `will-change` mantenían ~4 capas
     casi a pantalla completa que el compositor del móvil mezclaba sobre el canvas en cada frame.
   - Código muerto eliminado (`handWorld`, `WALL_LIMITS`, `IntroFrame.black`, dependencias `clsx`/`tailwind-merge`, utilidades sin uso).
5. **Volar (solo pruebas, temporal).** Menú de pausa / «Ciudad lista» → «Volar (pruebas)». Sin colisión: mueve hacia donde mira la cámara, Saltar sube, Agacharse baja,
   Sprint acelera (mismos controles en teclado, táctil y mando). Al apagarlo, `World.safeSpot` coloca al jugador de pie en el punto libre más cercano
   (suelo o azotea justo debajo), sin caída y sin quedar dentro de un edificio. Para quitarlo: `Engine.setFly/flyStep/landFromFly`, `World.safeSpot` y el botón de `App.tsx`.
6. **Cinemáticas.** `src/game/cine.ts`: curvas cúbicas monótonas (PCHIP) con velocidad continua en lugar de «frenar en cada punto clave».
   Inicial: pose del cuerpo por fases sin paradas, balanceo de mareo que se calma, FOV que se abre y **traspaso sin corte** del ojo a la cámara de juego.
   Final: la cabeza gira alrededor del cuello (paralaje natural), respiración y mismas pausas en la máquina y la ventana. Siguen siendo escenas en tiempo real, sin vídeo y sin frases.

## Limitaciones
- No se pudo medir en un teléfono real: la optimización se basó en análisis del pipeline y en mediciones de programas de shader / capas, no en FPS de dispositivo.
- «Volar» está pensado solo para pruebas y no tiene ajustes.
