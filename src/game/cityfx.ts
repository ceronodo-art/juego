import * as THREE from "three";
import { mulberry32 } from "./rng";
import { shared, MAP_HALF, WALL_IN, PITCH, BLOCKS } from "./materials";
import { ATMOS } from "./atmosphere";

/**
 * Anillo LEJANO ("engaño visual"): todo se anima en GPU a partir de buffers estáticos.
 * La CPU solo actualiza 3 uniformes por frame (tiempo, noche, escala) → 0 bytes de subida por frame.
 */

const hwOf = (i: number) => (i % 4 === 0 ? 17 : 9);
const lineC = (i: number) => (i - BLOCKS / 2) * PITCH;

// ---------------------------------------------------------------- tráfico lejano
export const TRAFFIC_UNIFORMS = { uScale: { value: 600 } };

export function makeTraffic(maxCars = 1400): THREE.Points {
  const rng = mulberry32(555);
  const n = maxCars * 2;
  const road = new Float32Array(n * 4); // axis, línea, lateral, fase
  const info = new Float32Array(n * 3); // velocidad, jitter lateral, tipo
  let k = 0;
  for (let c = 0; c < maxCars; c++) {
    const axis = rng() < 0.5 ? 0 : 1;
    const li = Math.floor(rng() * (BLOCKS + 1));
    const hw = hwOf(li);
    const dir = rng() < 0.5 ? 1 : -1;
    let lane = dir * hw * (0.35 + 0.35 * rng());
    const phase = rng();
    let speed = (hw > 10 ? 9 + rng() * 7 : 5 + rng() * 5) * dir;
    // las calles de las líneas 0 y 24 corren pegadas al muro: un carril que cayera detrás de su cara interior (luces rojas visibles tras el muro desde una torre)
    // se refleja al otro lado de la calzada (con su sentido de marcha) para que ningún coche nazca fuera del límite
    if (Math.abs(lineC(li) + lane) + 0.72 + 1.5 > WALL_IN) { lane = -lane; speed = -speed; }
    for (let s = -1; s <= 1; s += 2) {
      road[k * 4] = axis; road[k * 4 + 1] = lineC(li); road[k * 4 + 2] = lane; road[k * 4 + 3] = phase;
      info[k * 3] = speed; info[k * 3 + 1] = s * 0.72; info[k * 3 + 2] = rng();
      k++;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  g.setAttribute("aRoad", new THREE.BufferAttribute(road, 4));
  g.setAttribute("aInfo", new THREE.BufferAttribute(info, 3));
  const m = new THREE.ShaderMaterial({
    uniforms: { uTime: shared.uTime, uNight: shared.uNight, uScale: TRAFFIC_UNIFORMS.uScale, uFogDen: ATMOS.uFogDen },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    vertexShader: /* glsl */ `
      attribute vec4 aRoad; attribute vec3 aInfo;
      uniform float uTime, uNight, uScale, uFogDen;
      varying vec3 vCol; varying float vA;
      void main(){
        float L = ${(MAP_HALF * 2).toFixed(1)};
        float s = fract(aRoad.w + uTime * aInfo.x / L) * L - ${MAP_HALF.toFixed(1)};
        float lat = aRoad.z + aInfo.y;
        vec3 p = aRoad.x < 0.5 ? vec3(aRoad.y + lat, 0.7, s) : vec3(s, 0.7, aRoad.y + lat);
        vec3 dirv = aRoad.x < 0.5 ? vec3(0., 0., sign(aInfo.x)) : vec3(sign(aInfo.x), 0., 0.);
        vec3 toCam = cameraPosition - p;
        float d = length(toCam);
        float facing = dot(dirv, toCam) / max(d, 1.);
        vec3 head = vec3(1.0, 0.93, 0.75) * 1.6, tail = vec3(1.0, 0.1, 0.05) * 1.2;
        vCol = mix(tail, head, smoothstep(-0.15, 0.15, facing));
        float fog = exp(-pow(d * uFogDen * 0.45, 2.0));
        float vis = smoothstep(70., 150., d) * fog;
        vA = vis * (0.22 + 0.78 * uNight) * (0.7 + 0.3 * aInfo.z);
        vec4 mv = viewMatrix * vec4(p, 1.0);
        gl_PointSize = clamp(uScale * 0.5 / max(-mv.z, 1.0), 1.5, 9.0);
        gl_Position = projectionMatrix * mv;
        if (vA < 0.002) gl_Position = vec4(2., 2., 2., 1.);
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vCol; varying float vA;
      void main(){
        float r = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.0, r);
        gl_FragColor = vec4(vCol * a * a * vA * 2.0, a * vA);
      }`,
  });
  const pts = new THREE.Points(g, m);
  pts.frustumCulled = false;
  pts.renderOrder = 4;
  return pts;
}

// ---------------------------------------------------------------- resplandor de farolas (solo de noche)
export function makeLampGlow(pos: Float32Array): THREE.InstancedMesh {
  const n = pos.length / 3;
  const geo = new THREE.PlaneGeometry(1, 1);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uNight: shared.uNight, uFogDen: ATMOS.uFogDen },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv; varying float vD;
      void main(){
        vUv = uv;
        vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vD = length(w.xyz - cameraPosition);
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uNight, uFogDen; varying vec2 vUv; varying float vD;
      void main(){
        float r = length(vUv - 0.5) * 2.0;
        float a = pow(max(1.0 - r, 0.0), 2.2);
        float fog = exp(-pow(vD * uFogDen, 2.0));
        gl_FragColor = vec4(vec3(1.0, 0.68, 0.34) * a * 0.55 * uNight * fog, a);
      }`,
  });
  const mesh = new THREE.InstancedMesh(geo, mat, n);
  const m4 = new THREE.Matrix4();
  for (let i = 0; i < n; i++) { m4.makeScale(15, 1, 15); m4.setPosition(pos[i * 3], 0.06, pos[i * 3 + 2]); mesh.setMatrixAt(i, m4); }
  mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  return mesh;
}
