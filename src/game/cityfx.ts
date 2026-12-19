import * as THREE from "three";
import { mulberry32 } from "./rng";
import { shared, MAP_HALF, PITCH, BLOCKS } from "./materials";
import { ATMOS } from "./atmosphere";
import { OPT } from "./opt";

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
    const lane = dir * hw * (0.35 + 0.35 * rng());
    const phase = rng();
    const speed = (hw > 10 ? 9 + rng() * 7 : 5 + rng() * 5) * dir;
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

// ---------------------------------------------------------------- skyline falso
export function makeSkyline(count = 380): THREE.InstancedMesh {
  const rng = mulberry32(8080);
  const geo = new THREE.BoxGeometry(1, 1, 1);
  geo.translate(0, 0.5, 0);
  const seed = new Float32Array(count);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: shared.uTime, uNight: shared.uNight, uFogDen: ATMOS.uFogDen, uFogCol: ATMOS.uFogCol, uSunDir: ATMOS.uFogSunDir, uSunCol: ATMOS.uFogSunCol, uSkyTint: shared.uSkyTint, uFogH: ATMOS.uFogH },
    defines: OPT.skylineFix ? { SKYFIX: 1 } : {},
    vertexShader: /* glsl */ `
      attribute float aSeed;
      varying vec3 vW; varying vec3 vN; varying vec3 vSz; varying float vSeed; varying float vH;
      void main(){
        vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vW = w.xyz; vN = normalize(mat3(instanceMatrix) * normal);
        vSz = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        vSeed = aSeed; vH = position.y;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uNight, uTime, uFogDen; uniform vec3 uFogCol, uSunDir, uSunCol, uSkyTint; uniform vec4 uFogH;
      varying vec3 vW; varying vec3 vN; varying vec3 vSz; varying float vSeed; varying float vH;
      float h21(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
      void main(){
        vec3 N = normalize(vN);
        vec2 uv = abs(N.x) > 0.5 ? vec2(vW.z, vW.y) : vec2(vW.x, vW.y);
        vec3 base = vec3(0.09, 0.1, 0.12) * (0.75 + 0.5*h21(vec2(vSeed, 3.1)));
        float lit = 0.35 + 0.65*max(dot(N, normalize(uSunDir)), 0.0);
        vec3 col = base * lit * (0.5 + uSkyTint) ;
        vec2 cell = vec2(5.0, 4.2);
        vec2 id = floor(uv / cell); vec2 f = fract(uv / cell);
        float win = step(0.2, f.x) * step(f.x, 0.8) * step(0.25, f.y) * step(f.y, 0.75) * step(0.0, N.y + 0.5) * step(abs(N.y), 0.5) * step(25.0, vW.y);
        float on = step(h21(id + vSeed*17.0), 0.10 + 0.32*uNight);
        vec3 wc = mix(vec3(1.0, 0.7, 0.4), vec3(0.6, 0.85, 1.0), step(0.85, h21(id*2.1 + vSeed)));
        float lum = (0.25 + 2.2*uNight) * (0.6 + 0.4*sin(uTime*0.5 + h21(id)*50.));
        #ifdef SKYFIX
          // Las ventanas (5 m) a 2-4 km miden <1 px: cada celda encendida era un punto blanco parpadeante. Se sustituyen por su media
          // cuando la celda ya no es resoluble (huella de píxel > ~1/3 de celda); el brillo medio de la fachada se conserva.
          vec2 fw = fwidth(uv) / cell;
          float res = 1.0 - smoothstep(0.2, 0.6, max(fw.x, fw.y));
          float vis = step(0.0, N.y + 0.5) * step(abs(N.y), 0.5) * step(25.0, vW.y);
          float onMean = 0.10 + 0.32*uNight;
          vec3 wcMean = mix(vec3(1.0, 0.7, 0.4), vec3(0.6, 0.85, 1.0), 0.15);
          col += res * win * on * wc * lum + (1.0 - res) * vis * 0.3 * onMean * wcMean * (0.25 + 2.2*uNight) * 0.8;
        #else
          col += win * on * wc * lum;
        #endif
        col += vec3(1.0, 0.1, 0.05) * smoothstep(0.985, 1.0, vH) * step(0.6, vSeed) * 2.0 * step(0.9, abs(N.y)); // baliza
        float d = length(vW - cameraPosition);
        float tau = pow(d * uFogDen * 0.3, 2.0);
        #ifdef SKYFIX
          // Bruma de altura (la misma integral analítica que el resto de materiales): la base de cada torre se funde con el suelo
          // (que a esa distancia ya es solo niebla) y deja de verse "flotando"; las cimas siguen oscuras sobre la bruma.
          vec3 rdv = (vW - cameraPosition) / max(d, 1e-3);
          float kH = uFogH.x;
          float yy = rdv.y * kH * d;
          float integ = abs(yy) < 1e-3 ? d : (1.0 - exp(clamp(-yy, -30.0, 30.0))) / (kH * rdv.y);
          tau += uFogH.y * exp(-kH * max(cameraPosition.y, 0.0)) * integ;
        #endif
        float fogF = 1.0 - exp(-tau);
        col = mix(col, uFogCol + uSunCol * 0.0, clamp(fogF, 0., 1.));
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), e = new THREE.Euler();
  for (let i = 0; i < count; i++) {
    const a = rng() * Math.PI * 2, r = 1750 + Math.pow(rng(), 0.7) * 2600;
    const h = 70 + Math.pow(rng(), 2.2) * 360;
    const w = 28 + rng() * 70, dpt = 28 + rng() * 70;
    e.set(0, rng() * Math.PI, 0); q.setFromEuler(e);
    p.set(Math.cos(a) * r, 0, Math.sin(a) * r); s.set(w, h, dpt);
    m4.compose(p, q, s); mesh.setMatrixAt(i, m4);
    seed[i] = rng();
  }
  geo.setAttribute("aSeed", new THREE.InstancedBufferAttribute(seed, 1));
  mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  mesh.frustumCulled = false;
  return mesh;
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
