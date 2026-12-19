/**
 * Valida TODOS los shaders del juego sin GPU: three.js genera el GLSL final contra un contexto GL simulado, se capturan las fuentes
 * y se pasan por glslangValidator (GLSL ES 3.00 = WebGL2). Detecta errores de sintaxis/tipos de mis cambios (fwidth, vnw, band…).
 * Uso:  GLSLANG=/ruta/glslangValidator npx tsx tests/shaders.ts [base]
 */
import "./harness";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import * as THREE from "three";

const base = process.argv[2] === "base";
const GL = process.env.GLSLANG || "/tmp/glv/node_modules/glslang-validator-prebuilt-predownloaded/bin/glslangValidator.linux";
const srcs: { type: string; src: string; tag: string }[] = [];
let curTag = "";
const mkShader = (t: string) => ({ t });
const gl: Record<string, unknown> = new Proxy({} as Record<string, unknown>, {
  get(_t, k: string) {
    if (k in _t) return _t[k];
    if (/^[A-Z0-9_]+$/.test(k)) return k;
    switch (k) {
      case "createShader": return (t: string) => mkShader(t);
      case "shaderSource": return (s: { t: string }, src: string) => { srcs.push({ type: s.t, src, tag: curTag }); };
      case "getShaderParameter": case "getProgramParameter": return (_o: unknown, p: string) => (/ACTIVE_/.test(p) ? 0 : true);
      case "getShaderInfoLog": case "getProgramInfoLog": return () => "";
      case "getShaderPrecisionFormat": return () => ({ precision: 23, rangeMin: 127, rangeMax: 127 });
      case "getParameter": return (p: string) => (p === "VERSION" ? "WebGL 2.0" : p === "SHADING_LANGUAGE_VERSION" ? "WebGL GLSL ES 3.00" : p === "VENDOR" || p === "RENDERER" ? "mock" : /^MAX_/.test(p) ? 1024 : 16);
      case "getContextAttributes": return () => ({ alpha: true, antialias: false, depth: true, stencil: false, premultipliedAlpha: true });
      case "getExtension": return () => null;
      case "getSupportedExtensions": return () => [];
      case "isContextLost": return () => false;
      case "canvas": return fakeCanvas;
      case "drawingBufferWidth": case "drawingBufferHeight": return 64;
      default: return () => ({});
    }
  },
});
const fakeCanvas = { width: 64, height: 64, style: {}, addEventListener() {}, removeEventListener() {}, getContext: () => gl, clientWidth: 64, clientHeight: 64 };

(async () => {
  const dir = base ? "./baseline/game/" : "../src/game/";
  const M = await import(dir + "materials");
  const C = await import(dir + "cityfx");
  const A = await import(dir + "atmosphere");
  const opt = base ? null : await import("../src/game/opt");
  const configs = base ? [{}] : [{ aa: true, fix: true }, { aa: false, fix: false }];
  for (const cfg of configs as { aa?: boolean; fix?: boolean }[]) {
    if (opt) opt.setOpts({ shaderAA: !!cfg.aa, skylineFix: !!cfg.fix, emisOffset: !!cfg.aa, farCheap: true });
    const renderer = new THREE.WebGLRenderer({ canvas: fakeCanvas as unknown as HTMLCanvasElement, context: gl as unknown as WebGL2RenderingContext });
    renderer.shadowMap.enabled = true;
    const scene = new THREE.Scene(); scene.fog = new THREE.FogExp2(0xaaaaaa, 0.001);
    const sun = new THREE.DirectionalLight(0xffffff, 3); sun.castShadow = true; scene.add(sun, sun.target, new THREE.HemisphereLight());
    const cam = new THREE.PerspectiveCamera(); scene.add(cam);
    const box = new THREE.BoxGeometry(1, 1, 1); box.setAttribute("aStyle", new THREE.InstancedBufferAttribute(new Float32Array(1), 1));
    const add = (name: string, mat: THREE.Material, shadow = true) => {
      const m = new THREE.InstancedMesh(box, mat, 1); m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(3), 3); m.receiveShadow = shadow; m.castShadow = shadow; m.name = name + `[aa=${cfg.aa}]`; scene.add(m);
    };
    add("wall-lod0", M.makeConcrete(false, false, 0)); add("wall-lod0-low", M.makeConcrete(true, false, 0)); add("wall-lod1", M.makeConcrete(false, false, 1));
    if (!base) { add("wall-lod2-far", M.makeConcrete(false, false, 2), false); }
    add("emissive", M.makeEmissive(), false); add("foliage", M.makeFoliage());
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), M.makeConcrete(false, true)); ground.receiveShadow = true; ground.name = "ground"; scene.add(ground);
    const groundLow = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), M.makeConcrete(true, true)); groundLow.receiveShadow = true; groundLow.name = "ground-low"; scene.add(groundLow);
    const sky = new THREE.Mesh(new THREE.SphereGeometry(1), M.makeSkyMaterial()); sky.name = "sky"; scene.add(sky);
    scene.add(C.makeSkyline(4)); scene.add(C.makeTraffic(4)); scene.add(C.makeLampGlow(new Float32Array(3)));
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1), M.makeBeamMaterial(new THREE.Color(1, 1, 1))); scene.add(beam);
    scene.add(new THREE.Mesh(box, A.withAtmos(new THREE.MeshStandardMaterial())));
    scene.traverse((o) => { (o as THREE.Mesh).frustumCulled = false; });
    curTag = `cfg${JSON.stringify(cfg)}`;
    // etiqueta por objeto: se asigna justo antes de compilar cada material
    const before = srcs.length;
    renderer.compile(scene, cam);
    void before;
  }
  fs.rmSync("/tmp/shaders", { recursive: true, force: true }); fs.mkdirSync("/tmp/shaders", { recursive: true });
  let bad = 0, n = 0; const errs: string[] = [];
  const seen = new Set<string>();
  srcs.forEach((s, i) => {
    if (seen.has(s.src)) return; seen.add(s.src);
    const ext = s.type === "VERTEX_SHADER" ? "vert" : "frag"; const f = `/tmp/shaders/${base ? "b" : "n"}${i}.${ext}`;
    fs.writeFileSync(f, s.src.replace(/\baverage\b/g, "average_")); n++; // glslang reserva "average"; three lo declara y los navegadores lo aceptan
    try { execFileSync(GL, ["-S", ext === "vert" ? "vert" : "frag", f], { stdio: "pipe" }); }
    catch (e) { bad++; const out = (e as { stdout?: Buffer }).stdout?.toString() ?? String(e); errs.push(`${f} (${s.tag}):\n${out.split("\n").filter((l) => /ERROR/.test(l)).slice(0, 6).join("\n")}`); }
  });
  console.log(`${base ? "BASE" : "NUEVO"}: ${n} shaders únicos validados, ${bad} con errores`);
  if (errs.length) console.log(errs.slice(0, 8).join("\n\n"));
  process.exit(bad ? 1 : 0);
})();
