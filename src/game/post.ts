import * as THREE from "three";

/**
 * Pipeline de postproceso propia (sustituye EffectComposer + UnrealBloomPass + OutputPass).
 *
 *  scene → RT HDR (HalfFloat, MSAA, resolución interna = salida × escala dinámica)
 *        → prefiltro+downsample 1/4 (Karis) → cadena dual-filter 1/8, 1/16, 1/32 → upsample aditivo
 *        → exposición automática: UN solo píxel calculado en GPU (ping-pong 1×1), sin lecturas a CPU
 *        → composite ÚNICO a pantalla: reescalado bilineal + sharpen con límite local (tipo CAS),
 *          aberración cromática, desenfoque radial de velocidad, bloom, haces de luz, exposición,
 *          ACES, grading (saturación, split-toning, S-curve), viñeta, grano y dither.
 *
 * Frente a UnrealBloom (1 pasada full-res + 5 mips × 2 blur + composite + OutputPass) se pasa a:
 * 1 prefiltro a 1/4 + 3 down + 2 up (todas ≤ 1/8 del área salvo el prefiltro) + 1 composite.
 */

const VS = /* glsl */ `
varying vec2 vUv;
void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const PRE_FS = /* glsl */ `
varying vec2 vUv; uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uThresh; uniform float uKnee;
vec3 pf(vec3 c){
  float br = max(c.r, max(c.g, c.b));
  float soft = clamp(br - uThresh + uKnee, 0.0, 2.0*uKnee); soft = soft*soft/(4.0*uKnee + 1e-4);
  float k = max(soft, br - uThresh) / max(br, 1e-4);
  return c * k;
}
void main(){
  vec3 a = texture2D(tSrc, vUv + uTexel*vec2(-1.,-1.)).rgb;
  vec3 b = texture2D(tSrc, vUv + uTexel*vec2( 1.,-1.)).rgb;
  vec3 c = texture2D(tSrc, vUv + uTexel*vec2(-1., 1.)).rgb;
  vec3 d = texture2D(tSrc, vUv + uTexel*vec2( 1., 1.)).rgb;
  // media de Karis: evita luciérnagas con picos HDR (sol, neones)
  float wa = 1.0/(1.0+dot(a, vec3(0.333))), wb = 1.0/(1.0+dot(b, vec3(0.333))), wc = 1.0/(1.0+dot(c, vec3(0.333))), wd = 1.0/(1.0+dot(d, vec3(0.333)));
  vec3 m = (a*wa + b*wb + c*wc + d*wd) / (wa+wb+wc+wd);
  gl_FragColor = vec4(pf(m), 1.0);
}`;

const DOWN_FS = /* glsl */ `
varying vec2 vUv; uniform sampler2D tSrc; uniform vec2 uTexel;
void main(){
  vec3 c = texture2D(tSrc, vUv).rgb * 0.5;
  c += texture2D(tSrc, vUv + uTexel*vec2(-1.,-1.)).rgb * 0.125;
  c += texture2D(tSrc, vUv + uTexel*vec2( 1.,-1.)).rgb * 0.125;
  c += texture2D(tSrc, vUv + uTexel*vec2(-1., 1.)).rgb * 0.125;
  c += texture2D(tSrc, vUv + uTexel*vec2( 1., 1.)).rgb * 0.125;
  gl_FragColor = vec4(c, 1.0);
}`;

const UP_FS = /* glsl */ `
varying vec2 vUv; uniform sampler2D tBase; uniform sampler2D tUp; uniform vec2 uTexelUp; uniform float uMix;
void main(){
  vec3 u = texture2D(tUp, vUv + uTexelUp*vec2(-.75,-.75)).rgb + texture2D(tUp, vUv + uTexelUp*vec2( .75,-.75)).rgb
         + texture2D(tUp, vUv + uTexelUp*vec2(-.75, .75)).rgb + texture2D(tUp, vUv + uTexelUp*vec2( .75, .75)).rgb;
  gl_FragColor = vec4(texture2D(tBase, vUv).rgb + u*0.25*uMix, 1.0);
}`;

// exposición automática: media geométrica de luminancia con 100 taps en UN píxel + adaptación temporal
const EXP_FS = /* glsl */ `
varying vec2 vUv; uniform sampler2D tScene; uniform sampler2D tPrev; uniform float uDt; uniform float uAdapt; uniform float uBias;
void main(){
  float acc = 0.0;
  for (int j = 0; j < 10; j++) for (int i = 0; i < 10; i++) {
    vec2 p = (vec2(float(i), float(j)) + 0.5) / 10.0;
    p = 0.04 + 0.92*p;
    vec3 c = texture2D(tScene, p).rgb;
    acc += log(dot(c, vec3(0.2126, 0.7152, 0.0722)) + 0.002);
  }
  float A = exp(acc / 100.0);
  float target = clamp(pow(0.2 / (A + 1e-3), 0.5) * uBias, 0.72, 1.45);
  float prev = texture2D(tPrev, vec2(0.5)).r;
  float cur = prev + (target - prev) * (1.0 - exp(-uDt * uAdapt));
  gl_FragColor = vec4(cur, A, 0.0, 1.0);
}`;

const COMP_FS = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tScene; uniform sampler2D tBloom; uniform sampler2D tRays; uniform sampler2D tExp;
uniform vec2 uTexel; uniform float uAspect; uniform float uTime;
uniform float uBloomI; uniform float uRays; uniform vec3 uSun; // xy = uv del sol, z = visibilidad
uniform float uSharp; uniform float uCA; uniform float uBlur; uniform float uVig; uniform float uGrain;
uniform float uDefocus; uniform float uSat; uniform float uContrast; uniform vec3 uShadowTint; uniform vec3 uHighTint; uniform float uAuto;
float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
vec3 tap(vec2 uv){ return texture2D(tScene, uv).rgb; }
void main(){
  vec2 uv = vUv;
  vec2 cd = uv - 0.5;
  float e2 = dot(cd, cd);
  vec3 c0 = tap(uv);
  vec3 n = tap(uv + vec2(0., uTexel.y)), s = tap(uv - vec2(0., uTexel.y)), ee = tap(uv + vec2(uTexel.x, 0.)), w = tap(uv - vec2(uTexel.x, 0.));
  vec3 mn = min(c0, min(min(n, s), min(ee, w))), mx = max(c0, max(max(n, s), max(ee, w)));
  vec3 col = clamp(c0 + (c0*4. - (n + s + ee + w)) * uSharp * 0.25, mn, mx);
  if (uCA > 0.0) {
    vec2 o = cd * uCA * (0.25 + e2*4.0);
    col.r = tap(uv + o).r; col.b = tap(uv - o).b;
  }
  if (uBlur > 0.001) {
    vec2 st = cd * uBlur * (0.15 + e2*2.4) / 4.0;
    vec3 acc = col;
    acc += tap(uv - st); acc += tap(uv - st*2.); acc += tap(uv - st*3.); acc += tap(uv - st*4.);
    col = mix(col, acc / 5.0, clamp(uBlur*18.0*e2*4.0, 0., 1.));
  }
  if (uDefocus > 0.002) { // visión borrosa al abrir los ojos (solo en las cinemáticas): 12 muestras en espiral
    float r = uDefocus * 0.022;
    vec3 acc = col;
    for (int i = 0; i < 12; i++) {
      float a = float(i) * 2.39996, s = sqrt((float(i) + 0.5) / 12.0);
      acc += tap(uv + vec2(cos(a) / uAspect, sin(a)) * s * r);
    }
    col = acc / 13.0;
  }
  col += texture2D(tBloom, uv).rgb * uBloomI + texture2D(tRays, uv).rgb * (uBloomI * 0.18);
  if (uRays > 0.001 && uSun.z > 0.001) {
    vec2 dir = (uSun.xy - uv) / 14.0;
    float j = ign(gl_FragCoord.xy);
    vec2 p = uv + dir * j;
    vec3 acc = vec3(0.);
    float wgt = 1.0;
    for (int i = 0; i < 14; i++) {
      p += dir;
      acc += texture2D(tRays, p).rgb * wgt * step(0., p.x) * step(p.x, 1.) * step(0., p.y) * step(p.y, 1.);
      wgt *= 0.9;
    }
    col += acc * (uRays * uSun.z / 14.0);
  }
  float ex = mix(1.0, texture2D(tExp, vec2(0.5)).r, uAuto);
  gl_FragColor = vec4(col * ex, 1.0);
  #include <tonemapping_fragment>
  vec3 c = gl_FragColor.rgb;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, uSat);
  c *= 1.0 + uShadowTint * (1.0 - l) * (1.0 - l) + uHighTint * l * l;
  c = mix(c, c*c*(3.0 - 2.0*c), uContrast);
  vec2 vc = cd * vec2(uAspect, 1.0);
  c *= 1.0 - uVig * smoothstep(0.32, 1.05, length(vc) * 1.25);
  float g = ign(gl_FragCoord.xy + fract(uTime*7.31)*vec2(113., 71.)) - 0.5;
  c += g * uGrain * (1.15 - l);
  gl_FragColor = vec4(max(c, 0.0), 1.0);
  #include <colorspace_fragment>
  gl_FragColor.rgb += (ign(gl_FragCoord.xy + 17.0) - 0.5) / 255.0;
}`;

export interface PostParams {
  bloomI: number; rays: number; sharp: number; ca: number; blur: number; vig: number; grain: number;
  sat: number; contrast: number; auto: number; bias: number; defocus: number;
  shadowTint: THREE.Color; highTint: THREE.Color; sun: THREE.Vector3; time: number;
}

export class PostFX {
  readonly p: PostParams = {
    bloomI: 0.5, rays: 0, sharp: 0.55, ca: 0, blur: 0, vig: 0.32, grain: 0.018, sat: 1.04, contrast: 0.12, auto: 1, bias: 1, defocus: 0,
    shadowTint: new THREE.Color(0, 0.012, 0.03), highTint: new THREE.Color(0.03, 0.012, -0.015), sun: new THREE.Vector3(0.5, 0.5, 0), time: 0,
  };
  sceneRT: THREE.WebGLRenderTarget | null = null;
  iw = 0; ih = 0;
  private r: THREE.WebGLRenderer;
  private quadScene = new THREE.Scene();
  private quad: THREE.Mesh;
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private D: THREE.WebGLRenderTarget[] = [];
  private U: (THREE.WebGLRenderTarget | null)[] = [];
  private expRT: THREE.WebGLRenderTarget[] = [];
  private expI = 0;
  private samples = -1;
  private nBloom = 0;
  private mPre: THREE.ShaderMaterial; private mDown: THREE.ShaderMaterial; private mUp: THREE.ShaderMaterial;
  private mExp: THREE.ShaderMaterial; private mComp: THREE.ShaderMaterial;
  private expInit = false;

  constructor(r: THREE.WebGLRenderer) {
    this.r = r;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
    this.quad = new THREE.Mesh(g, undefined);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
    const base = { vertexShader: VS, depthTest: false, depthWrite: false, toneMapped: false } as const;
    const v2 = () => ({ value: new THREE.Vector2() });
    this.mPre = new THREE.ShaderMaterial({ ...base, fragmentShader: PRE_FS, uniforms: { tSrc: { value: null }, uTexel: v2(), uThresh: { value: 1.0 }, uKnee: { value: 0.5 } } });
    this.mDown = new THREE.ShaderMaterial({ ...base, fragmentShader: DOWN_FS, uniforms: { tSrc: { value: null }, uTexel: v2() } });
    this.mUp = new THREE.ShaderMaterial({ ...base, fragmentShader: UP_FS, uniforms: { tBase: { value: null }, tUp: { value: null }, uTexelUp: v2(), uMix: { value: 1 } } });
    this.mExp = new THREE.ShaderMaterial({ ...base, fragmentShader: EXP_FS, uniforms: { tScene: { value: null }, tPrev: { value: null }, uDt: { value: 0.016 }, uAdapt: { value: 1.1 }, uBias: { value: 1 } } });
    const p = this.p;
    this.mComp = new THREE.ShaderMaterial({
      vertexShader: VS, fragmentShader: COMP_FS, depthTest: false, depthWrite: false,
      uniforms: {
        tScene: { value: null }, tBloom: { value: null }, tRays: { value: null }, tExp: { value: null },
        uTexel: v2(), uAspect: { value: 1.78 }, uTime: { value: 0 },
        uBloomI: { value: 0 }, uRays: { value: 0 }, uSun: { value: p.sun },
        uSharp: { value: p.sharp }, uCA: { value: 0 }, uBlur: { value: 0 }, uVig: { value: p.vig }, uGrain: { value: p.grain },
        uDefocus: { value: 0 }, uSat: { value: p.sat }, uContrast: { value: p.contrast }, uShadowTint: { value: p.shadowTint }, uHighTint: { value: p.highTint }, uAuto: { value: 1 },
      },
    });
    const mk = () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false });
    this.expRT = [mk(), mk()];
    for (const t of this.expRT) { t.texture.minFilter = THREE.NearestFilter; t.texture.magFilter = THREE.NearestFilter; }
  }

  /** Reconfigura tamaños. Solo reasigna memoria cuando algo cambia realmente. */
  configure(dispW: number, dispH: number, samples: number, bloomLevels: number) {
    const iw = Math.max(2, dispW), ih = Math.max(2, dispH);
    if (!this.sceneRT || samples !== this.samples) {
      this.sceneRT?.dispose();
      this.sceneRT = new THREE.WebGLRenderTarget(iw, ih, { type: THREE.HalfFloatType, samples, depthBuffer: true, generateMipmaps: false, resolveDepthBuffer: false }); // el depth no se vuelve a leer: se evita el blit/resolve de profundidad MSAA (ancho de banda, sobre todo en GPUs tile-based)
      this.sceneRT.texture.minFilter = THREE.LinearFilter; this.sceneRT.texture.magFilter = THREE.LinearFilter;
      this.samples = samples;
    } else if (iw !== this.iw || ih !== this.ih) this.sceneRT.setSize(iw, ih);
    const sizeChanged = iw !== this.iw || ih !== this.ih;
    this.iw = iw; this.ih = ih;
    const n = bloomLevels >= 2 ? Math.min(4, bloomLevels) : 0;
    if (sizeChanged || n !== this.nBloom) {
      for (const t of this.D) t.dispose();
      for (const t of this.U) t?.dispose();
      this.D = []; this.U = [];
      this.nBloom = n;
      for (let k = 0; k < n; k++) {
        const w = Math.max(2, Math.ceil(iw / (4 << k))), h = Math.max(2, Math.ceil(ih / (4 << k)));
        const mk = () => { const t = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false }); t.texture.minFilter = THREE.LinearFilter; t.texture.magFilter = THREE.LinearFilter; return t; };
        this.D.push(mk());
        this.U.push(k >= 1 && k <= n - 2 ? mk() : null);
      }
    }
    (this.mComp.uniforms.uTexel.value as THREE.Vector2).set(1 / iw, 1 / ih);
    this.mComp.uniforms.uAspect.value = dispW / dispH;
  }

  /** Tras perder/restaurar el contexto WebGL: el RT 1×1 de exposición se reinicia (adaptación instantánea, sin parpadeo). */
  resetExposure() { this.expInit = false; }

  private run(mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) {
    this.quad.material = mat;
    this.r.setRenderTarget(target);
    this.r.render(this.quadScene, this.cam);
  }

  render(scene: THREE.Scene, camera: THREE.Camera, dt: number, thresh: number) {
    const r = this.r, p = this.p, rt = this.sceneRT!;
    r.setRenderTarget(rt);
    r.render(scene, camera);
    const n = this.nBloom;
    let bloomTex: THREE.Texture | null = null, raysTex: THREE.Texture | null = null;
    if (n >= 2) {
      const pre = this.mPre.uniforms;
      pre.tSrc.value = rt.texture; (pre.uTexel.value as THREE.Vector2).set(1 / this.iw, 1 / this.ih); pre.uThresh.value = thresh;
      this.run(this.mPre, this.D[0]);
      const dn = this.mDown.uniforms;
      for (let k = 1; k < n; k++) {
        const s = this.D[k - 1];
        dn.tSrc.value = s.texture; (dn.uTexel.value as THREE.Vector2).set(1 / s.width, 1 / s.height);
        this.run(this.mDown, this.D[k]);
      }
      const up = this.mUp.uniforms;
      let prev: THREE.WebGLRenderTarget = this.D[n - 1];
      for (let k = n - 2; k >= 1; k--) {
        up.tBase.value = this.D[k].texture; up.tUp.value = prev.texture;
        (up.uTexelUp.value as THREE.Vector2).set(1 / prev.width, 1 / prev.height);
        const out = this.U[k]!;
        this.run(this.mUp, out);
        prev = out;
      }
      bloomTex = prev.texture; raysTex = this.D[0].texture;
    }
    if (p.auto > 0) {
      const ex = this.mExp.uniforms;
      const cur = this.expRT[this.expI], prv = this.expRT[1 - this.expI];
      ex.tScene.value = rt.texture; ex.tPrev.value = prv.texture; ex.uDt.value = this.expInit ? Math.min(dt, 0.1) : 5.0; ex.uBias.value = p.bias;
      this.expInit = true;
      this.run(this.mExp, cur);
      this.expI = 1 - this.expI;
    }
    const cu = this.mComp.uniforms;
    cu.tScene.value = rt.texture;
    cu.tBloom.value = bloomTex ?? rt.texture; cu.tRays.value = raysTex ?? rt.texture;
    cu.tExp.value = this.expRT[1 - this.expI].texture;
    cu.uBloomI.value = bloomTex ? p.bloomI : 0;
    cu.uRays.value = raysTex ? p.rays : 0;
    cu.uSharp.value = p.sharp; cu.uCA.value = p.ca; cu.uBlur.value = p.blur; cu.uVig.value = p.vig; cu.uGrain.value = p.grain;
    cu.uDefocus.value = p.defocus; cu.uSat.value = p.sat; cu.uContrast.value = p.contrast; cu.uAuto.value = p.auto > 0 ? 1 : 0; cu.uTime.value = p.time;
    this.run(this.mComp, null);
  }

  dispose() {
    this.sceneRT?.dispose();
    for (const t of this.D) t.dispose();
    for (const t of this.U) t?.dispose();
    for (const t of this.expRT) t.dispose();
    [this.mPre, this.mDown, this.mUp, this.mExp, this.mComp].forEach((m) => m.dispose());
    this.quad.geometry.dispose();
  }
}
