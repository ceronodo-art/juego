# Horizonte de Hormigón

Juego web de exploración y parkour en una ciudad brutalista procedural, distópica y contemplativa (React + Vite + three.js).
Una historia de coma contada con letreros, una cinemática inicial, un recuerdo corto en cada uno de los 12 faros y una cinemática final en el hospital.

```bash
npm install
npm run dev        # desarrollo (expone window.__game para pruebas)
npm run build      # dist/index.html (un solo archivo)
npx tsc --noEmit   # comprobación de tipos
```

## Esta versión (cinemáticas, tubo del suero, bufanda; aspecto, música, parkour y calidad gráfica sin cambios)

1. **Cinemáticas.** `src/game/cine.ts` añade `Spring` (muelle amortiguado, subpasos ≤ 1/120 s, sin asignaciones) y `drift` (deriva orgánica lenta).
   - Inicial (`intro.ts`, ahora la clase `IntroDirector`, 36,5 s): los guiones son curvas con pausas reales, pero cada canal (yaw, cabeceo, alabeo, fase del cuerpo, brazos, FOV)
     pasa por un muelle con inercia: velocidad y aceleración continuas, giros de cabeza ≤ ~1 rad/s, sin tirones (aceleración angular máx. ~3 rad/s² frente a ~65 antes; posición del ojo ≤ 3 m/s² frente a 20).
     Parpadeos, mirada con deriva que crece en las pausas, visión de túnel que se abre sola (`post.p.vig`) y sonido de calle amortiguado que se despeja (`hush`; la música no se toca).
     Mismo relato: tumbado en la calle → abre los ojos → mira alrededor → su mano → se incorpora → su cuerpo → la calle → de pie → sus manos y el faro → se libera el juego sin corte
     (la cabeza y la bufanda del modelo solo aparecen cuando la cámara ya se ha alejado >2,5 m).
   - Final (`Engine.frameFinale`): misma secuencia (techo → máquina a la izquierda → ventana al atardecer a la derecha, sin frases), con mirada por muelles, deriva y respiración; cuello como pivote.
2. **Hospital sin superficies compitiendo (z-fighting).** El tubo del suero tenía el poste, el brazo y la bolsa transparente con las MISMAS caras en el mismo plano. Ahora el soporte es de cilindros,
   el brazo cruza el poste sin caras planas compartidas y la bolsa cuelga aparte (una sola malla transparente, `depthWrite:false`, con el líquido opaco dentro). En todo el cuarto se eliminaron
   las caras coplanares (zócalos que se solapaban en las esquinas, marco de ventana, cama, silla, puerta, patas…); pantalla y LED del monitor llevan además `polygonOffset`.
   Comprobado con un auditor automático sobre la escena real: 63 cajas, **0** pares de caras coplanares solapadas (antes 50+). Revisado también el cuerpo del jugador y los letreros de historia
   (una sola malla de caras únicas) y la ciudad (ya resuelto con huecos en las caras y `polygonOffset` en neones).
3. **Bufanda** (`body.ts`). Cuello de tela pegado al torso + nudo + **dos colas** (cadenas de Verlet de 8 y 7 puntos) que cuelgan por la espalda.
   Gravedad, viento con ráfagas, arrastre del aire relativo (corriendo se tienden hacia atrás, al saltar se arrastran, al caer suben), aleteo y torsión según la velocidad, rigidez de doblez mínima.
   Colisiones con ~18 esferas que siguen la pose real (cabeza, torso, brazos, cadera, piernas), la mochila (caja), el suelo bajo los pies y la pared (`Player.wallN` ahora es público).
   Coste: ~15 puntos × 4 iteraciones, sin asignaciones por frame; la malla son dos cintas de 14–16 vértices.

## Limitaciones
- Todo se verificó en Chromium sin GPU real (SwiftShader), no en un teléfono: no hay medidas de FPS de dispositivo.
- La bufanda no consulta los muros del mapa (solo el suelo bajo los pies y la pared en trepa/carrera por pared): en una esquina muy cerrada una cola podría asomar unos centímetros.
- No hay auditor automático para los chunks de la ciudad; ahí se confía en la solución anterior.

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
