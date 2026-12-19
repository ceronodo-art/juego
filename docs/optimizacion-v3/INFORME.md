# Optimización v3 — orden de dibujo, geometría invisible, niebla y anti-alias de shader

**Qué se pudo y qué no.** No tengo GPU ni navegador en este entorno ni recibí tus 6 capturas (no están en mi contexto), así que **no hay FPS medidos en GPU ni capturas A/B**.
Lo que sí hay, todo reproducible con los scripts de abajo: (1) tests de equivalencia de gameplay, (2) prueba por rayos de que lo eliminado es invisible,
(3) validación de los 55 shaders con `glslangValidator` (GLSL ES 3.00), (4) una simulación con rasterizador por software sobre la geometría real
(**no es medición en GPU**; el coste por fragmento es un supuesto), y (5) herramientas para que midas tú (`?debug=1`, `tools/measure5.mjs`).

## 0. Tu descripción vs. el código que me llegó (zip `main`)
| Afirmación | En el código real |
|---|---|
| Chunks de 240 m, ~270 meshes | `CH = 120`, **426 chunks** (1 743 meshes entre sólido/emisivo/follaje/detalle/cables, de los que ~250–300 son visibles por frame). Tampoco partí chunks. |
| Los chunks no se pueden ordenar cerca→lejos porque el mesh está en el origen | **three r170 ordena los `InstancedMesh` por el centro de su `boundingSphere`** (no por `matrixWorld`). Los chunks ya salían cerca→lejos. No hizo falta re-basar instancias. Lo que rompía el early-Z era `renderOrder = -1000` del cielo y que el suelo tenga `material.id` menor (el orden de `painterSortStable` es `renderOrder → material.id → z`). |
| El cielo debe forzar `z = w` y `depthWrite=false` | Ya lo hacía (`makeSkyMaterial`). Solo faltaba dibujarlo al final. |
| `antialias:true` duplicado en el canvas | Ya era `antialias:false`. El MSAA va en el RT HDR (`samples` = 4 en MÁX); no hay `EffectComposer`, es una `PostFX` propia. |
| `ch.far \|\|` dibuja siempre los gigantes | Cierto: `update()` hacía `continue` y el mesh `far` quedaba visible siempre (con el material completo, `castShadow=true`, una esfera de 2 700 m que nunca se descarta). |
| Hay ~34k sólidas, ~5k emisivas, ~6k follaje | 34 148 sólidas, **7 385** emisivas, 5 796 follaje y **36 866 de "detalle"** (AC, antenas, tuberías; sin colisión). 29 756 AABB. |
| Colisión 29.7k AABB / hash 24 m | Confirmado. |
Ya existían (y no toco): oclusión por mapa de alturas, materiales LOD (`mid`), sombras **cacheadas** (`shadowMap.autoUpdate=false`: se redibujan solo si te mueves >0.3·extent o cambia el sol).

## 1. Qué se hizo (todo detrás de flags: `?opt=none`, `?off=a,b`, `?on=a,b`; panel `?debug=1`)
| Flag | Cambio |
|---|---|
| `order` | Orden opaco: ciudad (0) → gigantes lejanos (1) → **suelo (2)** → **cielo (3)**. Suelo y cielo ya no se sombrean enteros para que los edificios los tapen. |
| `prune` | `src/game/prune.ts`: quita de la lista de **render** (nunca de colisión ni del RNG) cajas cuyas 6 caras están cubiertas por otras del mismo chunk (o la inferior sobre y=0). |
| `fogCull` | Corte por transmitancia real: `d = √ln(200)/ρ` (T = 0.5 %) en vez de `view·1.55+130` fijo, y el chunk `far` (ahora 8 sectores con su propia esfera) solo se dibuja si su gigante más cercano aún es visible. |
| `farCheap` | Gigantes: material `lod 2` (sin bump por derivadas, sin capsule-shadow, `receiveShadow=false`), 8 sectores con frustum culling real. |
| `shadowTrim` | Gigantes ya no proyectan sombra (el shadow map cubre ±92 m). |
| `shaderAA` | `fwidth`: ruido/fbm por octava (`vnw/fbmw`, ahorra ALU), juntas, marcas viales (`band/sqw/edgeStep`), grietas, tablas de encofrado, corrugado y **rejilla de ventanas** con cobertura analítica y promedio cuando la celda <3 px; el bump se apaga cuando el píxel supera el relieve. Con el flag apagado el GLSL equivale al original (`fwidth→0`). |
| `skylineFix` | Skyline falso: bruma de altura con la misma integral analítica que el resto (la base se funde con el suelo → ya no "flota") y ventanas promediadas (adiós puntitos). |
| `emisOffset` | `polygonOffset` (−2 unidades) en emisivos: neones a 4–25 cm de la pared hacían z-fighting desde ~320–500 m. |

## 2. Resultados verificados (Node, sin GPU) — `npx tsx tests/ab.test.ts`
* `bx` **idéntico bit a bit** (base original = nuevo todo apagado = nuevo todo encendido, 29 756 AABB).
* `query()` idéntica (ids y orden) en **10 000** AABB (4 815 con solape, 11 764 ids).
* Trayectoria del jugador **idéntica con `===`**: 8 escenarios × 4 000 pasos; cubre jump 425, land 176, roll 213, slide 36, walljump 118, mantle 5; modos move/roll/slide/**wallrun**/mantle.
* Poda: **32 569 rayos** desde posiciones libres (hasta 150 m, incluso por encima/debajo) hacia las 229 cajas eliminadas: **0** alcanzan la caja antes que otra sólida.
* Shaders: 23 originales y 32 nuevos (AA/lod 0-1-2/suelo/cielo/skyline, con y sin flag): **0 errores** (`npx tsx tests/shaders.ts [base]`).
* RNG: no se toca; la poda ocurre tras generar.

### Poda de render por categoría (datos reales)
| total sólidas | y1≤0 | duplicadas | contenidas en 1 | cubiertas por unión | **eliminadas** | caras tapadas (% superficie) | cajas con y=0 |
|---|---|---|---|---|---|---|---|
| 34 148 | 0 | 0 | 146 | 83 | **229 (0.67 %)** | 20 686 caras = **2.16 %** del área | 15 736 |
**Conclusión honesta: la geometría oculta como caja entera es muy poca.** Torre-sobre-podio, `parkourStairs`, `flight`, `terrace` desde y=0, etc. tienen siempre alguna cara a la vista, así que no se pueden quitar enteras;
la máscara de 6 caras recortaría ≤2 % de la superficie (y las caras traseras ya las descarta el rasterizador). **No la implementé** (candidato descartado por medición).
Recortar la torre por encima del podio tampoco es gratis: `bH = h21(floor(size.xz)+size.y·0.37)` depende de `sy`, cambiaría el tinte → candidato que exige un atributo con la altura original.
Coste: ~90 ms en Node (≈0.3–0.5 s en móvil, una vez, en la pantalla de carga). Si no te compensa: `?off=prune`.

### Simulación de fragmentos (software, 480×270, geometría real, `tests/overdraw-sim.ts`) — NO es GPU
Fragmentos que pasan el test de profundidad (≈ sombreados con early-Z). Coste relativo con pesos supuestos (cielo 260, suelo 300, muro LOD0 320, LOD1 130, gigantes 70, emisivo 20, follaje 90 ALU).
| Punto (fogMul 1.0) | frag/píxel antes → después | cielo (k px) | suelo (k px) | coste rel. (antes=100) | … sin contar el cielo | draws |
|---|---|---|---|---|---|---|
| P1 0 m fachada | 2.07 → 1.02 | 130 → 4 | 62 → 53 | **53** | 93 | 252 → 256 |
| P2 31 m | 2.15 → 1.06 | 130 → 36 | 58 → 18 | **49** | 65 | 242 → 246 |
| P3 14 m | 2.14 → 1.08 | 130 → 22 | 59 → 32 | **52** | 79 | 287 → 293 |
| P4 17 m calle elevada | 2.59 → 1.28 | 130 → 23 | 61 → 0 | **51** | 68 | 228 → 233 |
| P5 85 m | 2.19 → 1.08 | 130 → 41 | 72 → 24 | **46** | 57 | 276 → 280 |
* **Casi todo lo aporta `order`** (solo orden: 53/50/53/52/48). `fogCull/farCheap/prune` suman 1–2 puntos.
* La cifra depende mucho del peso del cielo: sin contarlo el ahorro es 7–43 %. Es coherente con tu observación (a pie de calle casi no hay cielo y el FPS es máximo) y con tu simulación (−31 % / −40 %).
* No hay "orden de chunks" que ganar (ya era cerca→lejos). Los draw calls suben +4–6 por los 8 sectores de gigantes (frustum culling): coste CPU despreciable.
* Instancias dibujadas ≈ 1 800–2 600 muros LOD0 + 7 200–9 000 LOD1 + 1 700–2 250 emisivas + 1 100–1 900 follaje; ≈ 145–172 k triángulos por frame (datos en `datos/overdraw-sim.json`). La geometría no es el cuello de botella: lo es el relleno de píxeles.
* Calidad "sin cambiar nada más": el suelo bajo huellas macizas ya queda tapado por early-Z con `order`; **no troceé el suelo en tiles** (paso 3) — candidato solo si mides que aún pesa.

### Niebla (paso 4)
`T(d)=exp(−(ρd)²)`, `ρ = 1.35/view·fogMul·0.82`. A MÁX: corte al 0.5 % en **2 600 m con fogMul 1.0** y **2 260 m con 1.15** (ambos por encima del corte antiguo de 2 067 m → `min()` deja el antiguo: **sin cambio**) y **1 530 m con 1.7** (Amanecer: baja un 26 %). Como la ciudad mide 2.3 km, desde el centro casi todos los chunks siguen dentro; el ahorro real aparece en los bordes del mapa y con niebla densa.
Los gigantes empiezan a 1 357 m (radial): los fragmentos de gigantes en P2 pasan de 3.3 k (fogMul 1.0) a 0.6 k (1.7), y varios sectores dejan de dibujarse.
La niebla de altura solo añade opacidad, así que ignorarla es conservador.

## 3. Estructuras invisibles (`tests/invisibles.ts`, botón «informe» en `?debug=1`)
* **(a) AABB sin instancia de render = 0** → no hay paredes invisibles (cada `box()` crea render+AABB). 103 AABB tienen su malla podada porque están **dentro** de otra geometría (legítimo, siguen colisionando).
* **(b) 4 278 sólidas sin AABB** (`col:false`): 4 168 postes/antenas <0.4 m y 110 mástiles/troncos; todas >8 m. Son **atravesables a propósito** (farolas, antenas). Además 7 385 emisivas, 36 866 detalles, 5 796 follaje y 114 de gigantes, sin colisión. Si quieres que las farolas bloqueen, es una decisión de gameplay (no la toqué).
* **(c) Ocultas por categoría**: arriba. Caras coplanares solapadas en el mismo chunk: **3 814 pares** (z-fighting potencial, no tocados; lista en `?debug=1`).
* **(d) Chunks dibujados con T<0.5 %**: `stats.fogInvisible` (HUD debug). Con `fogCull` apagado salen >0 con niebla densa; encendido = 0.
* **Pop-in**: `three` calcula bien la `boundingSphere` de cada `InstancedMesh`; los cambios de `visible` por chunk solo ocurren con T<0.5 % (fogCull) o por la oclusión con histéresis. `__dbg.popScan()` recorre una trayectoria y cuenta parpadeos.
* **Precisión de profundidad (24 bit, near 0.15)**: 0.4 cm a 100 m · **3.6 cm a 300 m** · **40 cm a 1 km** · 1.6 m a 2 km. 4 207 pares neón/pared a <25 cm (mediana 10 cm) empiezan a hacer z-fighting a 317–500 m → `emisOffset`. **Candidato no aplicado**: reverse-Z / near dinámico (toca cámara y el `z=w` del cielo).
* **"Descampado" y cajas oscuras lejanas (no vi tus capturas)**: por el generador, el descampado es contenido legítimo (manzanas `plaza` ≈10–14 % y `garden` ≈8–20 % según el anillo, con objetos bajos) y las cajas oscuras son los **46 gigantes (1 357–2 700 m) y el skyline falso (380 cajas, 1 750–4 350 m)**. Lo que fallaba: el skyline tenía niebla sin bruma de altura (parecía flotar sobre un suelo ya velado) y ventanas de 5 m a 2–4 km (<1 px) que parpadeaban como puntos blancos. Ambos corregidos (`skylineFix`).

## 4. Candidatos NO implementados (por dudar o por no medirse ganancia)
Troceado del suelo en tiles · máscara de 6 caras (≤2 % de superficie) · recorte de torre sobre podio (cambia `bH`) · quitar AABB enterradas (103) de la colisión (opcional, tocaría `query`) · SMAA/FXAA (el sharpen post está acotado por min/max local; evalúalo si aún ves dientes geométricos) ·
filtrado de los bordes calzada/acera/bloque del suelo (máscaras procedurales por `dd`: requiere evaluar 2 ramas en el borde) · reverse-Z · recorte por instancia de `castShadow` (el shadow map está cacheado, su coste por frame es ~0).
`shadowSide`: los materiales son `FrontSide` y three 0.170 rasteriza las **caras traseras** en el shadow map (`shadowSide[FrontSide]=BackSide`), lo habitual; no se tocó.
MSAA: `__dbg.msaa()` informa muestras reales del framebuffer activo (`gl.SAMPLES`), `maxSamples`, `getInternalformatParameter(RGBA16F)` y extensiones `EXT_color_buffer_*`; si en tu móvil sale 0/1, el MSAA no se está aplicando.

## 5. Reproducir
```bash
npm install && npm run build
npx tsx tests/ab.test.ts          # bx, query, trayectoria, rayos (→ datos/ab-test.json)
npx tsx tests/shaders.ts base && npx tsx tests/shaders.ts   # GLSL (GLSLANG=ruta a glslangValidator; npm i glslang-validator-prebuilt-predownloaded)
npx tsx tests/overdraw-sim.ts     # simulación software (→ datos/overdraw-sim.*)
npx tsx tests/invisibles.ts       # diagnóstico estructuras invisibles
# mediciones REALES en tu GPU (Playwright fuera del proyecto, NODE_PATH):
node tools/measure5.mjs dist/index.html high "opt=none" A.json 5 --gpu   # versión anterior
node tools/measure5.mjs dist/index.html high ""         B.json 5 --gpu   # optimizado
QUERY="opt=none" node tools/bench.mjs dist/index.html high A  # capturas deterministas A/B (QUERY="" para B) + compare.mjs
```
En el **móvil**: abre `…/index.html?debug=1` (HTTPS o `npm run preview`), calidad MÁX, pulsa `P1…P5` (o «medir5»), «overdraw» (mapa de capas), «ovMedida» (capas/píxel con y sin early-Z), «AABB», «informe», «pop-in», «MSAA», «z-prec»; las casillas recargan con `?off=flag`.
`tests/baseline/` es un snapshot del `src/game` original para los tests A/B.
