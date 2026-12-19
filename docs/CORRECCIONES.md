# Correcciones v4

## 1. Suelo y caras bajo/dentro de edificios
* `World.buildGround`: unión de huellas (cajas con y0 ≈ 0) restada del plano; barrido por franjas dentro de losetas de 48 m; trozos agrandados 2 cm (sin grietas); sin suelo fuera de la cara interior del muro.
* `faces.ts`: máscara por cara (cubierta por cajas del mismo chunk, base apoyada en y = 0, coplanar contenida en otra). Resultado: 204 204 caras → 166 356 dibujadas (-18 %), 15 820 bases y 21 884 caras tapadas eliminadas.
* Malla por chunk con 4 vértices por cara (`solidGeometry`); el shader de hormigón y las ventanas con interior falso no cambian (mismos varyings).
* `World.clearCamera`: la cámara no puede penetrar un sólido (radio = esquina del near plane según FOV/aspecto + 4 cm).

## 2. Transparencias
Causa: `isOccluded` (mapa de alturas de 6 m) ocultaba chunks por sus celdas «altas», ignorando coronas, antenas, viaductos, puentes y cajas que sobresalen del cuadrado del chunk. Eliminado. Visibilidad = niebla + frustum de la malla. Orden de dibujo por anillos de distancia (renderOrder) para que el early-Z recupere el rendimiento. Bump con normal degenerada → NaN (puntos negros) corregido.

## 3. Fuera del muro
Sin skyline, gigantes, balizas lejanas ni suelo exterior. Cámara/niebla/cielo/horizonte vacío.

## 4. Sombras
* Pase de sombras envuelto en `shadowMap.render`: todos los chunks emisores se dibujan en el pase, independientemente de la cámara.
* near/far de la luz calculados para cubrir el volumen del mapa en el rayo del sol; sesgo en metros constante.
* Cascada cercana (±extent) + lejana (±5·extent), ambas cacheadas; mezcla en el borde; la luz 2 no aporta luz (RE_Direct omitido).
* Interiores/bajo edificios: sin suelo, sin caras encerradas ⇒ sin trabajo de sombras allí.

## Limitaciones
* Sin GPU real no se midió el tiempo de frame; las cifras (llamadas ≈ 420-510, ≈ 320-385 k triángulos) vienen de SwiftShader.
* La cascada lejana tiene texel ≈ 0,5 m (más suave que la cercana, 0,09 m) y se desvanece al final de su ventana (±460 m en «Cinemático»).
* Los props de «detalle» (aires acondicionados, antenas pequeñas) siguen apareciendo por distancia (no son sólidos de edificio).
