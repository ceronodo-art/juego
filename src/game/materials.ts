import * as THREE from "three";

// Uniformes compartidos por todos los materiales (se actualizan una vez por frame).
export const shared = {
  uNight: { value: 0 },
  uTime: { value: 0 },
  uSkyTint: { value: new THREE.Color(0.5, 0.5, 0.55) },
};

export const MAP_HALF = 1152; // la ciudad ocupa [-MAP_HALF, MAP_HALF]
export const PITCH = 96; // distancia entre ejes de calles
export const BLOCKS = 24; // 24 x 24 manzanas

const NOISE_GLSL = /* glsl */ `
float h21(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
float vn(vec2 p){
  vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
  float a=h21(i), b=h21(i+vec2(1.,0.)), c=h21(i+vec2(0.,1.)), d=h21(i+vec2(1.,1.));
  return mix(mix(a,b,f.x),mix(c,d,f.x),f.y);
}
float fbm(vec2 p){
  float v=0., a=.5;
  for(int i=0;i<OCT;i++){ v+=a*vn(p); p=p*2.03+vec2(17.1,9.2); a*=.5; }
  return v;
}
`;

const WALL_GLSL = /* glsl */ `
{
  vec3 N = normalize(vWNor);
  vec3 P = vWPos;
  float dist = length(vViewPosition);
  float fdist = smoothstep(50., 230., dist);
  bool side = abs(N.y) < 0.5;
  vec2 uv; float edgeH = 99.;
  if (abs(N.x) > 0.5) { uv = vec2(P.z, P.y); edgeH = (0.5 - abs(vLocal.z)) * vSize.z; }
  else if (abs(N.z) > 0.5) { uv = vec2(P.x, P.y); edgeH = (0.5 - abs(vLocal.x)) * vSize.x; }
  else { uv = P.xz; }
  float styleI = floor(vStyle + 0.5);

  float mott = fbm(uv*0.43 + 3.1);
  float grain = vn(uv*6.0)*0.6 + vn(uv*23.0)*0.4;
  float c = 0.64 * (0.70 + 0.62*mott) * (0.92 + 0.16*grain*(1.-fdist*0.7));
  gH = (grain-0.5)*0.025*(1.-fdist);
  vec3 tintShift = vec3(0.97, 1.0, 1.04);

  if (side) {
    float streak = fbm(vec2(uv.x*1.35, uv.y*0.07 + 4.));
    c *= 0.74 + 0.5*streak;
    c *= mix(0.58, 1., smoothstep(0., 10., P.y));
    if (styleI < 4.5) {
      float bi = floor(uv.y*3.3333);
      float bl = abs(fract(uv.y*3.3333) - 0.5);
      float board = smoothstep(0.43, 0.5, bl);
      c *= 0.95 + 0.1*h21(vec2(bi, floor(uv.x/2.4)));
      c *= 1. - 0.12*board*(1.-fdist);
      gH -= 0.012*board;
      vec2 cellJ = vec2(7.2, 3.6);
      vec2 pj = abs(fract(uv/cellJ + 0.5) - 0.5) * cellJ;
      float joint = 1. - smoothstep(0.03, 0.10, min(pj.x, pj.y));
      c *= 1. - 0.38*joint;
      gH -= 0.05*joint;
    }
  } else {
    // azoteas / losas: grava, juntas y manchas de agua
    float jt = 1. - smoothstep(0.02, 0.09, min(abs(fract(uv.x/5.+0.5)-0.5)*5., abs(fract(uv.y/5.+0.5)-0.5)*5.));
    c *= 0.82 + 0.3*vn(uv*1.7);
    c *= 1. - 0.35*jt;
    gH -= 0.03*jt;
  }

  vec3 albedo = vec3(c) * tintShift;
  float rough = 0.93 - 0.12*mott;
  vec3 emi = vec3(0.);

  if (styleI > 4.5) {
    // contenedor pintado y corrugado
    float cor = sin(uv.x*18.85)*0.5 + 0.5;
    albedo = vec3(0.55 + 0.35*cor) * (0.75 + 0.4*mott) * (side ? 1.0 : 0.9);
    albedo *= mix(0.65, 1., smoothstep(0., 3., P.y));
    gH = side ? cor*0.05 : gH;
    rough = 0.55;
  }

  if (side && styleI > 0.5 && styleI < 4.5) {
    float topD = (0.5 - vLocal.y) * vSize.y;
    float okY = step(1.2, topD) * step(3.0, P.y);
    float okE = step(1.4, edgeH);
    vec2 cell; vec2 win; float yo;
    if (styleI < 1.5)      { cell = vec2(2.2, 3.6); win = vec2(0.55, 2.4); yo = 0.2; }
    else if (styleI < 2.5) { cell = vec2(3.4, 3.6); win = vec2(2.0, 2.1);  yo = 0.1; }
    else if (styleI < 3.5) { cell = vec2(3.0, 3.6); win = vec2(2.84, 1.35); yo = 0.3; }
    else                   { cell = vec2(1.7, 3.6); win = vec2(1.5, 3.0);  yo = 0.0; }
    vec2 cc = uv / cell;
    vec2 id = floor(cc);
    vec2 m = (fract(cc) - 0.5) * cell; m.y -= yo;
    vec2 q = abs(m) - win*0.5;
    float d = max(q.x, q.y);
    float inside = (1. - step(0., d)) * okY * okE;
    float frame = smoothstep(0.55, 0.0, d) * (1. - inside) * okY * okE;
    albedo *= 1. - 0.42*frame;
    gH -= 0.02 * frame;
    if (inside > 0.5) {
      vec3 vd = normalize(cameraPosition - P);
      float fres = pow(1. - abs(dot(vd, N)), 2.5);
      float hh = h21(id + vec2(vSize.x*0.131 + vSize.y*0.071, vSize.z*0.17) + N.xz*7.3);
      float hh2 = h21(id*1.7 + vec2(vSize.z*0.3, vSize.x*0.11) + 3.3);
      vec3 glass = mix(vec3(0.012, 0.017, 0.024), uSkyTint*0.55, 0.25 + 0.75*fres);
      albedo = glass;
      rough = 0.07;
      float litP = 0.07 + uNight*0.30;
      if (hh < litP) {
        vec3 warm = mix(vec3(1.0, 0.62, 0.28), vec3(0.45, 0.78, 1.0), step(0.82, hh2));
        float fl = 0.75 + 0.25*sin(uTime*(2. + hh2*6.) + hh*100.);
        emi = warm * (0.3 + 1.3*uNight) * fl * (0.6 + 0.8*hh2);
        albedo *= 0.2;
      }
      gH = 0.;
    }
  }
  float ao = side ? mix(0.7, 1., smoothstep(0., 3.0, P.y)) : 1.0;
  diffuseColor.rgb *= albedo * ao;
  gRough = rough;
  gEmit = emi;
}
`;

const GROUND_GLSL = /* glsl */ `
{
  vec2 P2 = vWPos.xz;
  float dist = length(vViewPosition);
  float fdist = smoothstep(70., 260., dist);
  float far2 = smoothstep(120., 420., dist);
  const float HALFM = ${MAP_HALF.toFixed(1)};
  const float PITCH_ = ${PITCH.toFixed(1)};
  vec2 q = P2 + HALFM;
  vec2 li = floor(q/PITCH_ + 0.5);
  vec2 lc = li*PITCH_ - HALFM;
  vec2 hw = vec2(mod(li.x,4.) < 0.5 ? 17. : 9., mod(li.y,4.) < 0.5 ? 17. : 9.);
  vec2 dd = abs(P2 - lc);
  bool roadA = dd.x < hw.x;
  bool roadB = dd.y < hw.y;
  bool road = roadA || roadB;
  bool walk = (dd.x < hw.x + 3.) || (dd.y < hw.y + 3.);

  float mott = fbm(P2*0.35);
  float grain = vn(P2*5.)*0.6 + vn(P2*21.)*0.4;
  float pud = smoothstep(0.60, 0.68, fbm(P2*0.05 + 31.));
  vec3 col; float rough = 0.9;
  gH = (grain - 0.5)*0.02*(1.-fdist);

  if (road) {
    float cr = abs(fbm(P2*0.8 + 7.) - 0.5);
    float crack = 1. - smoothstep(0.0, 0.014, cr);
    col = vec3(0.085) * (0.65 + 0.7*mott) * (0.9 + 0.2*grain);
    float pat = smoothstep(0.7, 0.72, fbm(P2*0.09 + 12.));
    col *= 1. + 0.5*pat;
    col *= 1. - 0.5*crack*(1.-fdist);
    gH -= 0.03*crack*(1.-fdist);
    rough = 0.85;
    // marcas viales
    float mk = 0.;
    vec3 mcol = vec3(0.8);
    if (roadA && !roadB) {
      float lat = dd.x;
      bool ave = hw.x > 10.;
      if (ave) {
        mk += step(0.22, lat) * step(lat, 0.42) + step(0.62, lat) * step(lat, 0.82);
        mcol = vec3(0.85, 0.62, 0.1);
        float dash = step(abs(lat - 8.5), 0.11) * step(fract(P2.y/9.), 0.5);
        float edge = step(abs(lat - 16.2), 0.13);
        float m2 = dash + edge;
        mk = max(mk, 0.);
        col = mix(col, vec3(0.7), clamp(m2, 0., 1.) * (0.4 + 0.6*grain) * (1.-far2));
      } else {
        mk += step(lat, 0.11) * step(fract(P2.y/8.), 0.55);
        mcol = vec3(0.85, 0.62, 0.1);
        float edge = step(abs(lat - 8.3), 0.11);
        col = mix(col, vec3(0.7), edge * (0.4 + 0.6*grain) * (1.-far2));
      }
      float cw = step(hw.y + 1.5, dd.y) * step(dd.y, hw.y + 5.0) * step(fract(P2.x/1.2), 0.55);
      col = mix(col, vec3(0.75), cw * (0.35 + 0.5*grain) * (1.-far2));
    } else if (roadB && !roadA) {
      float lat = dd.y;
      bool ave = hw.y > 10.;
      if (ave) {
        mk += step(0.22, lat) * step(lat, 0.42) + step(0.62, lat) * step(lat, 0.82);
        mcol = vec3(0.85, 0.62, 0.1);
        float dash = step(abs(lat - 8.5), 0.11) * step(fract(P2.x/9.), 0.5);
        float edge = step(abs(lat - 16.2), 0.13);
        col = mix(col, vec3(0.7), clamp(dash + edge, 0., 1.) * (0.4 + 0.6*grain) * (1.-far2));
      } else {
        mk += step(lat, 0.11) * step(fract(P2.x/8.), 0.55);
        mcol = vec3(0.85, 0.62, 0.1);
        float edge = step(abs(lat - 8.3), 0.11);
        col = mix(col, vec3(0.7), edge * (0.4 + 0.6*grain) * (1.-far2));
      }
      float cw = step(hw.x + 1.5, dd.x) * step(dd.x, hw.x + 5.0) * step(fract(P2.y/1.2), 0.55);
      col = mix(col, vec3(0.75), cw * (0.35 + 0.5*grain) * (1.-far2));
    }
    col = mix(col, mcol * (0.45 + 0.4*grain), clamp(mk, 0., 1.) * (1.-far2));
    col *= 1. - 0.45*pud;
    rough = mix(rough, 0.04, pud);
  } else if (walk) {
    float joint = 1. - smoothstep(0.015, 0.06, min(abs(fract(P2.x/2.+0.5)-0.5), abs(fract(P2.y/2.+0.5)-0.5)));
    col = vec3(0.30) * (0.7 + 0.6*mott) * (0.9 + 0.2*grain);
    float edgeD = min(abs(dd.x - hw.x), abs(dd.y - hw.y));
    float curbL = 1. - smoothstep(0.0, 0.4, edgeD);
    col *= 1. + 0.5*curbL;
    col *= 1. - 0.4*joint*(1.-fdist);
    gH -= 0.03*joint*(1.-fdist);
    col *= 1. - 0.3*pud;
    rough = mix(0.88, 0.08, pud);
  } else {
    // suelo de manzana: grandes losas, musgo y charcos
    float joint = 1. - smoothstep(0.02, 0.07, min(abs(fract(P2.x/6.+0.5)-0.5)*6., abs(fract(P2.y/6.+0.5)-0.5)*6.));
    col = vec3(0.26) * (0.65 + 0.7*mott) * (0.9 + 0.2*grain);
    float moss = smoothstep(0.52, 0.78, fbm(P2*0.06 + 50.));
    col = mix(col, vec3(0.07, 0.10, 0.045) * (0.6 + grain), moss*0.8);
    col *= 1. - 0.45*joint*(1.-fdist);
    gH -= 0.04*joint*(1.-fdist);
    col *= 1. - 0.45*pud;
    rough = mix(0.92, 0.06, pud*(1.-moss));
    float outer = smoothstep(${(MAP_HALF + 18).toFixed(1)}, ${(MAP_HALF + 40).toFixed(1)}, max(abs(P2.x), abs(P2.y)));
    col = mix(col, vec3(0.2, 0.165, 0.13)*(0.6+0.8*mott), outer);
  }
  diffuseColor.rgb *= col;
  gRough = rough;
  gEmit = vec3(0.);
}
`;

export function makeConcrete(low: boolean, ground = false): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0.0 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = shared.uNight;
    sh.uniforms.uTime = shared.uTime;
    sh.uniforms.uSkyTint = shared.uSkyTint;
    sh.vertexShader = sh.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vWPos; varying vec3 vWNor; varying vec3 vLocal; varying vec3 vSize; varying float vStyle;
        ${ground ? "" : "attribute float aStyle;"}`
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vec4 wp4 = vec4(transformed, 1.0);
        vSize = vec3(1.0);
        #ifdef USE_INSTANCING
          wp4 = instanceMatrix * wp4;
          vSize = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        #endif
        wp4 = modelMatrix * wp4;
        vWPos = wp4.xyz;
        vWNor = normalize(mat3(modelMatrix) * normal);
        vLocal = position;
        vStyle = ${ground ? "0.0" : "aStyle"};`
      );
    sh.fragmentShader = sh.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        #define OCT ${low ? 2 : 4}
        uniform float uNight; uniform float uTime; uniform vec3 uSkyTint;
        varying vec3 vWPos; varying vec3 vWNor; varying vec3 vLocal; varying vec3 vSize; varying float vStyle;
        float gH = 0.0; vec3 gEmit = vec3(0.0); float gRough = 0.9;
        ${NOISE_GLSL}`
      )
      .replace("#include <map_fragment>", `#include <map_fragment>\n${ground ? GROUND_GLSL : WALL_GLSL}`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>\nroughnessFactor = gRough;`)
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        {
          vec2 dh = vec2(dFdx(gH), dFdy(gH));
          vec3 sX = dFdx(-vViewPosition); vec3 sY = dFdy(-vViewPosition);
          vec3 R1 = cross(sY, normal); vec3 R2 = cross(normal, sX);
          float fDet = dot(sX, R1) * faceDirection;
          vec3 grad = sign(fDet) * (dh.x*R1 + dh.y*R2);
          normal = normalize(abs(fDet)*normal - grad);
        }`
      )
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\ntotalEmissiveRadiance += gEmit;`);
  };
  m.customProgramCacheKey = () => `concrete-${low}-${ground}`;
  return m;
}

export function makeFoliage(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, flatShading: true });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = shared.uTime;
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uTime;")
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec3 ip = instanceMatrix[3].xyz;
        #else
          vec3 ip = vec3(0.0);
        #endif
        float sw = sin(uTime*1.5 + ip.x*0.31 + ip.z*0.23) * 0.1 * max(position.y, 0.0);
        transformed.x += sw; transformed.z += sw*0.6;`
      );
  };
  m.customProgramCacheKey = () => "foliage";
  return m;
}

export const SKY_UNIFORMS = {
  uSunDir: { value: new THREE.Vector3(0, 0.2, -1) },
  uZenith: { value: new THREE.Color("#1b2a4a") },
  uHorizon: { value: new THREE.Color("#ff9a5a") },
  uSunColor: { value: new THREE.Color("#ffb066") },
  uSunSize: { value: 0.045 },
  uNight: shared.uNight,
  uTime: shared.uTime,
};

export function makeSkyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: SKY_UNIFORMS,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main(){
        vDir = position;
        vec4 p = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * p;
        gl_Position.z = gl_Position.w;
      }`,
    fragmentShader: /* glsl */ `
      #define OCT 4
      varying vec3 vDir;
      uniform vec3 uSunDir, uZenith, uHorizon, uSunColor;
      uniform float uSunSize, uNight, uTime;
      ${NOISE_GLSL}
      float h31(vec3 p){ p = fract(p*0.3183099 + .1); p *= 17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
      void main(){
        vec3 d = normalize(vDir);
        float y = d.y;
        float up = clamp(y, 0., 1.);
        vec3 col = mix(uHorizon, uZenith, pow(up, 0.42));
        float ang = acos(clamp(dot(d, normalize(uSunDir)), -1., 1.));
        float haze = exp(-abs(y)*5.5);
        col = mix(col, uHorizon*1.08, haze*0.55);
        // nubes
        float cloud = 0.0;
        if (y > 0.0) {
          vec2 cp = d.xz / (y + 0.18) * 1.6 + vec2(uTime*0.012, uTime*0.004);
          float n = fbm(cp);
          cloud = smoothstep(0.48, 0.78, n) * smoothstep(0.0, 0.22, y);
          vec3 lit = mix(uHorizon*0.9 + uZenith*0.25, uSunColor*1.25, exp(-ang*1.7));
          vec3 shade = mix(uZenith*0.8, uHorizon*0.5, 0.4);
          vec3 ccol = mix(shade, lit, smoothstep(0.45, 0.8, fbm(cp*1.9 + 4.)));
          col = mix(col, ccol, cloud*0.78);
        }
        float disc = 1. - smoothstep(uSunSize*0.88, uSunSize, ang);
        col += uSunColor * (disc*7.0*(1.-cloud*0.85) + exp(-ang*10.)*0.75 + exp(-ang*2.6)*0.28);
        if (uNight > 0.01 && y > 0.0) {
          vec3 g = floor(d*640.);
          float r = h31(g);
          float s = step(0.9984, r) * (0.4 + 0.6*h31(g+7.3));
          col += vec3(0.8,0.9,1.0) * s * uNight * smoothstep(0.02, 0.3, y) * (1.-cloud);
        }
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

export function makeBeamMaterial(color: THREE.Color): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: color }, uTime: shared.uTime },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main(){
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uTime;
      varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main(){
        float f = abs(dot(normalize(vN), normalize(vV)));
        float a = pow(f, 1.6) * (0.25 + 0.75*(1.0 - vUv.y)) * (0.8 + 0.2*sin(uTime*2.0 + vUv.y*30.0));
        gl_FragColor = vec4(uColor * a * 1.6, a * 0.9);
      }`,
  });
}
