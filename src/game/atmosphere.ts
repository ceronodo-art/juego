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
}

/** Material estándar con atmósfera (blimps, cuerpo, utilería lejana…). */
export function withAtmos<T extends THREE.Material>(m: T): T {
  m.onBeforeCompile = (sh) => atmos(sh);
  m.customProgramCacheKey = () => "atmos-std";
  return m;
}
