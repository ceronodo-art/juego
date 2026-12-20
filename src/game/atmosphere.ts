import * as THREE from "three";

/**
 * Atmósfera semi-física compartida por TODOS los materiales con niebla.
 *  - Niebla exponencial² por distancia (el look original) +
 *  - niebla por altura integrada analíticamente a lo largo del rayo (capas de bruma entre torres) +
 *  - dispersión hacia el sol (halo cálido de la niebla en la dirección solar).
 * Coste: ~20 ALU por píxel y 1 varying vec3; cero texturas. Sustituye el chunk estándar de niebla de three.
 */
export const ATMOS = {
  // x: caída por altura (1/m), y: densidad base a nivel de suelo (1/m), z: fuerza de dispersión solar
  uFogH: { value: new THREE.Vector4(0.02, 0.0009, 0.6, 0) },
  uFogSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uFogSunCol: { value: new THREE.Color(1, 0.8, 0.6) },
  uFogCol: { value: new THREE.Color(0.7, 0.7, 0.75) },
  uFogDen: { value: 0.001 }, // densidad exp² base (para materiales propios sin chunk de niebla)
};

/**
 * Desmoronamiento final (historia). x = activo (0/1), y = radio del frente (m), z = irregularidad del borde (m), w = ancho del borde incandescente (m).
 * Se evalúa en el fragmento de niebla: cuando x = 0 es un solo salto uniforme (coste ≈ 0).
 */
export const COLLAPSE = {
  uColl: { value: new THREE.Vector4(0, 0, 0, 0) },
  uCollO: { value: new THREE.Vector3() },
};
export function collapseHook(sh: { uniforms: Record<string, THREE.IUniform> }) {
  sh.uniforms.uColl = COLLAPSE.uColl;
  sh.uniforms.uCollO = COLLAPSE.uCollO;
}

THREE.ShaderChunk.fog_pars_vertex = /* glsl */ `
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogRay;
#endif`;

THREE.ShaderChunk.fog_vertex = /* glsl */ `
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  vFogRay = mvPosition.xyz;
#endif`;

THREE.ShaderChunk.fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
  uniform vec3 fogColor;
  varying float vFogDepth;
  varying vec3 vFogRay;
  uniform vec4 uFogH;
  uniform vec4 uColl;
  uniform vec3 uCollO;
  uniform vec3 uFogSunDir;
  uniform vec3 uFogSunCol;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
#endif`;

THREE.ShaderChunk.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fgT = length(vFogRay);
    vec3 fgRd = (vFogRay * mat3(viewMatrix)) / max(fgT, 1e-4);
    float fgTau = fogDensity * fogDensity * fgT * fgT;
    float fgK = uFogH.x;
    if (fgK > 1e-6) {
      float yy = fgRd.y * fgK * fgT;
      float integ = abs(yy) < 1e-3 ? fgT : (1.0 - exp(clamp(-yy, -30.0, 30.0))) / (fgK * fgRd.y);
      fgTau += uFogH.y * exp(-fgK * max(cameraPosition.y, 0.0)) * integ;
    }
    float fogFactor = 1.0 - exp(-fgTau);
    vec3 fgCol = fogColor + uFogSunCol * (pow(max(dot(fgRd, uFogSunDir), 0.0), 6.0) * uFogH.z);
    if (uColl.x > 0.5) {
      // el mundo se deshace en cubos de 3 m desde el horizonte hacia dentro (y por arriba antes que por abajo) con un borde incandescente
      vec3 cw = cameraPosition + fgRd * fgT;
      vec3 cell = floor((cw + vec3(0.0, 1.5, 0.0)) / 3.0);
      float ch = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
      float dm = length(cw.xz - uCollO.xz) + max(cw.y, 0.0) * 0.35 - (uColl.y + (ch - 0.5) * uColl.z);
      if (dm > 0.0) discard;
      float bd = 1.0 - smoothstep(0.0, uColl.w, -dm);
      gl_FragColor.rgb += vec3(2.6, 1.9, 1.2) * bd * bd;
    }
  #else
    float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
    vec3 fgCol = fogColor;
  #endif
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fgCol, fogFactor);
#endif`;

/** Inyecta los uniformes atmosféricos en un shader de three (usar dentro de onBeforeCompile). */
export function atmos(sh: { uniforms: Record<string, THREE.IUniform> }) {
  sh.uniforms.uFogH = ATMOS.uFogH;
  sh.uniforms.uFogSunDir = ATMOS.uFogSunDir;
  sh.uniforms.uFogSunCol = ATMOS.uFogSunCol;
  collapseHook(sh);
}

/** Material estándar con atmósfera (blimps, cuerpo, utilería lejana…). */
export function withAtmos<T extends THREE.Material>(m: T): T {
  m.onBeforeCompile = (sh) => atmos(sh);
  m.customProgramCacheKey = () => "atmos-std";
  return m;
}

/**
 * Sombras en DOS cascadas con el mismo sol (ambas cacheadas):
 *   luz 0 = cascada cercana (nítida, alrededor del jugador) · luz 1 = cascada lejana (ancha, solo aporta sombra; su color es negro).
 * El shader mezcla suavemente de la cercana a la lejana en el borde de la primera y desvanece la lejana al llegar al suyo,
 * así que NUNCA hay un corte seco de sombras al moverse. La luz 1 no se evalúa como luz (se salta RE_Direct): solo cuesta el muestreo.
 * Con una sola luz con sombra (calidad «Básico» sin sombras / sombras apagadas) el código de three queda intacto.
 */
function patchDirectional(chunk: string): string {
  const a = chunk.indexOf("DirectionalLight directionalLight;");
  const b = chunk.indexOf("#pragma unroll_loop_end", a);
  if (a < 0 || b < 0) return chunk;
  let blk = chunk.slice(a, b);
  const re = /directLight\.color \*= \( directLight\.visible && receiveShadow \) \? getShadow\( directionalShadowMap\[ i \][^;]*;/;
  if (!re.test(blk)) return chunk;
  blk = blk.replace(re, (orig) => `
		#if NUM_DIR_LIGHT_SHADOWS > 1
		#if UNROLLED_LOOP_INDEX == 0
		directLight.color *= ( directLight.visible && receiveShadow ) ? cascadeShadow() : 1.0;
		#endif
		#else
		${orig}
		#endif`);
  blk = blk.replace(/RE_Direct\( directLight[^;]*;/, (orig) => `
		#if NUM_DIR_LIGHT_SHADOWS > 1 && UNROLLED_LOOP_INDEX > 0
		// luz 1 = cascada lejana de sombra: no aporta luz
		#else
		${orig}
		#endif`);
  return chunk.slice(0, a) + blk + chunk.slice(b);
}
THREE.ShaderChunk.lights_fragment_begin = patchDirectional(THREE.ShaderChunk.lights_fragment_begin);

THREE.ShaderChunk.shadowmap_pars_fragment += /* glsl */ `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1
float cascadeShadow() {
  vec2 q0 = vDirectionalShadowCoord[ 0 ].xy / vDirectionalShadowCoord[ 0 ].w;
  float e0 = max( abs( q0.x - 0.5 ), abs( q0.y - 0.5 ) ) * 2.0;
  float s = 1.0;
  if ( e0 < 1.0 ) s = getShadow( directionalShadowMap[ 0 ], directionalLightShadows[ 0 ].shadowMapSize, directionalLightShadows[ 0 ].shadowIntensity, directionalLightShadows[ 0 ].shadowBias, directionalLightShadows[ 0 ].shadowRadius, vDirectionalShadowCoord[ 0 ] );
  float w = smoothstep( 0.80, 0.97, e0 );
  if ( w > 0.0 ) {
    vec2 q1 = vDirectionalShadowCoord[ 1 ].xy / vDirectionalShadowCoord[ 1 ].w;
    float e1 = max( abs( q1.x - 0.5 ), abs( q1.y - 0.5 ) ) * 2.0;
    float s1 = 1.0;
    if ( e1 < 1.0 ) s1 = getShadow( directionalShadowMap[ 1 ], directionalLightShadows[ 1 ].shadowMapSize, directionalLightShadows[ 1 ].shadowIntensity, directionalLightShadows[ 1 ].shadowBias, directionalLightShadows[ 1 ].shadowRadius, vDirectionalShadowCoord[ 1 ] );
    s1 = mix( s1, 1.0, smoothstep( 0.86, 0.99, e1 ) );
    s = mix( s, s1, w );
  }
  return s;
}
#endif
`;
