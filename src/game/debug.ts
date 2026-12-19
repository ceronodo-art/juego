import * as THREE from "three";
import type { Engine } from "./engine";
import { OPT, OPT_NAMES, type OptName } from "./opt";
import { matchBoxes } from "./prune";

/**
 * Modo debug (?debug=1). Todo vive en `window.__dbg` y en un panel DOM pequeño (se maneja con el dedo en móvil):
 *   - 5 puntos de medida fijos (≈ tus capturas: 0 m pegado a fachada · 31 m · 14 m · 17 m calle elevada · 85 m), misma hora y semilla
 *   - mapa de overdraw (capas pintadas por píxel, respetando el orden de dibujo real) + medida numérica
 *   - AABB de colisión en wireframe (verde = con render, naranja = colisión enterrada sin render por poda)
 *   - informe de "estructuras invisibles": colisión sin malla, mallas sin colisión, ocultas por categoría, chunks con niebla > 99.5 %
 *   - análisis de pop-in (visible por chunk, esferas), precisión de profundidad y z-fighting emisivo/sólido
 *   - A/B de flags (recarga con ?off=…)
 */
export interface PointDef { name: string; x: number; y: number; z: number; yaw: number; pitch: number }

export class DebugTools {
  overdraw = false;
  private I: Engine["internals"];
  private head: HTMLPreElement;
  private ov: THREE.ShaderMaterial;
  private panel: HTMLDivElement;
  private pre: HTMLPreElement;
  private aabb: THREE.LineSegments | null = null;
  private acc = 0;
  private saved = { auto: 1, bloom: 0, rays: 0 };
  results: unknown = null;

  /** Puntos equivalentes a las 6 capturas (no tengo tus coordenadas exactas: mismas alturas, calle/viaducto/azotea). */
  points: PointDef[] = [
    { name: "P1 0 m pegado a fachada", x: 18.2, y: 0.01, z: 40, yaw: -Math.PI / 2, pitch: 0.02 },
    { name: "P2 31 m", x: 0, y: 31, z: 60, yaw: -Math.PI * 0.75, pitch: 0.05 },
    { name: "P3 14 m", x: 0, y: 14, z: -200, yaw: -Math.PI * 0.75, pitch: 0.05 },
    { name: "P4 17 m calle elevada", x: 384, y: 18.01, z: 0, yaw: 0, pitch: 0.03 },
    { name: "P5 85 m", x: 0, y: 85, z: 0, yaw: -Math.PI * 0.75, pitch: -0.08 },
  ];

  constructor(private eng: Engine) {
    this.I = eng.internals;
    this.ov = new THREE.ShaderMaterial({
      uniforms: { uK: { value: 0.07 } },
      blending: THREE.AdditiveBlending, transparent: true, depthTest: true, depthWrite: true, fog: false,
      vertexShader: /* glsl */ `void main(){ vec4 p = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          p = instanceMatrix * p;
        #endif
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * p; gl_PointSize = 2.0; }`,
      fragmentShader: /* glsl */ `uniform float uK; void main(){ gl_FragColor = vec4(uK, uK*0.6, uK*0.3, 1.0); }`,
    });
    this.panel = document.createElement("div");
    this.panel.style.cssText = "position:fixed;left:4px;top:4px;z-index:99999;font:10px/1.25 monospace;color:#cfe;background:rgba(0,0,0,.72);padding:5px;border-radius:4px;max-width:92vw;max-height:70vh;overflow:auto;pointer-events:auto";
    const bar = document.createElement("div");
    const btn = (t: string, f: () => void) => { const b = document.createElement("button"); b.textContent = t; b.style.cssText = "margin:1px;padding:2px 5px;font:10px monospace"; b.onclick = (e) => { e.stopPropagation(); f(); }; bar.appendChild(b); return b; };
    this.points.forEach((_p, i) => btn(`P${i + 1}`, () => this.goto(i)));
    btn("medir5", () => { this.measureAll(); });
    btn("overdraw", () => { this.overdraw = !this.overdraw; });
    btn("ovMedida", () => { this.show(this.measureOverdraw()); });
    btn("AABB", () => this.toggleAABB());
    btn("informe", () => this.show(this.report()));
    btn("pop-in", () => { this.popScan(8).then((r) => this.show(r)); });
    btn("MSAA", () => this.show(this.msaa()));
    btn("z-prec", () => this.show(this.depthPrecision()));
    const fl = document.createElement("div");
    for (const k of OPT_NAMES) {
      const l = document.createElement("label"); l.style.marginRight = "6px";
      const c = document.createElement("input"); c.type = "checkbox"; c.checked = OPT[k];
      c.onchange = () => this.reloadWith(k, c.checked);
      l.appendChild(c); l.appendChild(document.createTextNode(k)); fl.appendChild(l);
    }
    this.head = document.createElement("pre"); this.head.style.cssText = "margin:3px 0 0;white-space:pre-wrap";
    this.pre = document.createElement("pre"); this.pre.style.cssText = "margin:3px 0 0;white-space:pre-wrap";
    this.panel.append(bar, fl, this.head, this.pre);
    document.body.appendChild(this.panel);
    (window as unknown as { __dbg: DebugTools }).__dbg = this;
  }

  private reloadWith(k: OptName, on: boolean) {
    const q = new URLSearchParams(location.search);
    const off = new Set((q.get("off") ?? "").split(",").filter(Boolean));
    const onl = new Set((q.get("on") ?? "").split(",").filter(Boolean));
    if (on) { off.delete(k); onl.add(k); } else { onl.delete(k); off.add(k); }
    q.set("off", [...off].join(",")); q.set("on", [...onl].join(","));
    if (!q.get("off")) q.delete("off"); if (!q.get("on")) q.delete("on");
    location.search = q.toString();
  }

  private show(o: unknown) {
    this.results = o;
    const t = typeof o === "string" ? o : JSON.stringify(o, null, 1);
    this.pre.textContent = t; console.log(o);
  }

  // ------------------------------------------------------------------ overdraw
  /** Llamado por el motor justo antes de renderizar. Devuelve true si hay que llamar a endOverdraw(). */
  beginOverdraw(): boolean {
    if (!this.overdraw) return false;
    const p = this.I.post.p;
    this.saved = { auto: p.auto, bloom: p.bloomI, rays: p.rays };
    p.auto = 0; p.bloomI = 0; p.rays = 0;
    this.ov.uniforms.uK.value = 0.07;
    this.I.sky.visible = false;
    this.I.scene.overrideMaterial = this.ov;
    return true;
  }
  endOverdraw() {
    const p = this.I.post.p;
    p.auto = this.saved.auto; p.bloomI = this.saved.bloom; p.rays = this.saved.rays;
    this.I.scene.overrideMaterial = null;
    this.I.sky.visible = true;
  }

  /** Capas pintadas por píxel (fragmentos que PASAN el test de profundidad, en el orden real de dibujo) y, aparte, sin test de profundidad. */
  measureOverdraw() {
    const { renderer, scene, camera, sky } = this.I;
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const w = Math.max(64, Math.round(size.x / 2)), h = Math.max(64, Math.round(size.y / 2));
    const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.UnsignedByteType, depthBuffer: true });
    const buf = new Uint8Array(w * h * 4);
    const old = { om: scene.overrideMaterial, rt: renderer.getRenderTarget(), sv: sky.visible, shadow: renderer.shadowMap.autoUpdate };
    const run = (depthTest: boolean) => {
      this.ov.uniforms.uK.value = 1 / 255; this.ov.depthTest = depthTest; this.ov.depthWrite = depthTest; this.ov.needsUpdate = true;
      scene.overrideMaterial = this.ov; sky.visible = false;
      renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, camera);
      renderer.readRenderTargetPixels(rt, 0, 0, w, h, buf);
      let sum = 0, cov = 0, mx = 0; const hist = [0, 0, 0, 0, 0, 0];
      for (let i = 0; i < w * h; i++) {
        const v = buf[i * 4]; sum += v; if (v > 0) cov++; if (v > mx) mx = v;
        hist[v === 0 ? 0 : v === 1 ? 1 : v === 2 ? 2 : v <= 4 ? 3 : v <= 8 ? 4 : 5]++;
      }
      return { capasPorPixelCubierto: +(sum / Math.max(1, cov)).toFixed(2), capasPorPixelTotal: +(sum / (w * h)).toFixed(2), max: mx, pixelesSinGeometria: +(1 - cov / (w * h)).toFixed(3), histo_0_1_2_3a4_5a8_9mas: hist.map((x) => +(x / (w * h)).toFixed(3)) };
    };
    const conEarlyZ = run(true), sinDepth = run(false);
    this.ov.depthTest = true; this.ov.depthWrite = true; this.ov.needsUpdate = true;
    scene.overrideMaterial = old.om; renderer.setRenderTarget(old.rt); sky.visible = old.sv; renderer.shadowMap.autoUpdate = old.shadow;
    rt.dispose();
    return { w, h, conEarlyZ_fragmentosSombreados: conEarlyZ, sinDepth_fragmentosRasterizados: sinDepth, nota: "el cielo (píxeles sin geometría) añade 1 capa más cuando se dibuja" };
  }

  // ------------------------------------------------------------------ puntos de medida
  goto(i: number) {
    const p = this.points[i], I = this.I;
    this.eng.attract = false; this.eng.locked = false;
    I.setEnv(0);
    I.player.respawn({ x: p.x, y: p.y, z: p.z, clone() { return this; } } as unknown as THREE.Vector3, p.yaw);
    I.resetCamera(p.yaw, p.pitch);
    for (let k = 0; k < 4; k++) I.frame(1 / 60);
    return p.name;
  }

  /** Mide `seconds` s de frames REALES (rAF) en el punto i. Con GPU timer (desktop Chrome) añade gpuMs; en móvil solo hay frame-time. */
  measure(i: number, seconds = 4): Promise<Record<string, unknown>> {
    const name = this.goto(i);
    return new Promise((resolve) => {
      const ts: number[] = [];
      let last = 0, t0 = 0;
      const tick = (now: number) => {
        if (!t0) t0 = now;
        if (now - t0 > 1000) { if (last) ts.push(now - last); }
        last = now;
        if (now - t0 < 1000 + seconds * 1000) { requestAnimationFrame(tick); return; }
        const s = [...ts].sort((a, b) => a - b), q = (f: number) => s[Math.min(s.length - 1, Math.floor(f * s.length))];
        const st = this.I.perf.stats, ws = this.I.world.stats;
        resolve({
          punto: name, fps: +(1000 / (ts.reduce((a, b) => a + b, 0) / ts.length)).toFixed(1), ft50: +q(0.5).toFixed(2), ft95: +q(0.95).toFixed(2),
          cpuMs: +st.cpuMean.toFixed(2), gpuMs: st.gpuSupported ? +st.gpuMs.toFixed(2) : "n/d", calls: st.calls, tris: st.tris,
          instSolidas: ws.drawnSolid, instEmisivas: ws.drawnEmis, instFollaje: ws.drawnFoli, chunksVisibles: ws.visible, chunksNieblaInvisible: ws.fogInvisible,
        });
      };
      requestAnimationFrame(tick);
    });
  }
  async measureAll(seconds = 4) {
    const rows: Record<string, unknown>[] = [];
    for (let i = 0; i < this.points.length; i++) { rows.push(await this.measure(i, seconds)); this.show(rows); }
    const w = this.I.world;
    const out = { flags: { ...OPT }, rows, build: w.buildMs, poda: w.prune, tier: this.I.tierName() };
    this.show(out); console.table(rows);
    return out;
  }

  // ------------------------------------------------------------------ AABB de colisión
  toggleAABB() {
    if (this.aabb) { this.aabb.visible = !this.aabb.visible; return; }
    const w = this.I.world, bx = w.bx, n = w.nBoxes;
    const pruned = new Set<string>();
    const k = (a: number[] | Float32Array, o: number) => [0, 1, 2, 3, 4, 5].map((j) => Math.round(a[o + j] * 100)).join(",");
    for (let i = 0; i < w.prunedBoxes.length; i += 6) pruned.add(k(w.prunedBoxes, i));
    const pos = new Float32Array(n * 24 * 3), col = new Float32Array(n * 24 * 3);
    const E = [[0, 1], [1, 3], [3, 2], [2, 0], [4, 5], [5, 7], [7, 6], [6, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
    let o = 0;
    for (let i = 0; i < n; i++) {
      const b = i * 6, hid = pruned.has(k(bx, b));
      const c = [hid ? 1 : 0.1, hid ? 0.5 : 1, 0.2];
      const v = (idx: number) => [bx[b + (idx & 1 ? 3 : 0)], bx[b + 1 + (idx & 4 ? 3 : 0)], bx[b + 2 + (idx & 2 ? 3 : 0)]];
      for (const [a, d] of E) { const A = v(a), D = v(d); pos.set(A, o); col.set(c, o); o += 3; pos.set(D, o); col.set(c, o); o += 3; }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    this.aabb = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, fog: false, transparent: true, opacity: 0.55 }));
    this.aabb.frustumCulled = false; this.aabb.matrixAutoUpdate = false; this.aabb.updateMatrix(); this.aabb.updateMatrixWorld(true);
    this.I.scene.add(this.aabb);
  }

  // ------------------------------------------------------------------ informe de estructuras invisibles
  report() {
    const I = this.I, w = I.world, src = w.src;
    const out: Record<string, unknown> = {
      semilla_flags: { ...OPT }, tiempos_generacion_ms: Object.fromEntries(Object.entries(w.buildMs).map(([k, v]) => [k, +(v as number).toFixed(1)])),
      generado: w.genCounts, poda_render: w.prune, cajasEliminadasEnRender: w.prunedBoxes.length / 6,
    };
    if (src) {
      const flat: number[] = [], dims: number[] = [];
      src.solid.forEach((l, kk) => { if (kk < 0) return; for (const o of l) { flat.push(o.x - o.sx / 2, o.y - o.sy / 2, o.z - o.sz / 2, o.x + o.sx / 2, o.y + o.sy / 2, o.z + o.sz / 2); dims.push(Math.min(o.sx, o.sz)); } });
      const m = matchBoxes(w.bx, flat), mp = matchBoxes(w.bx, w.prunedBoxes);
      let solidNoCol = 0, thin = 0;
      for (let j = 0; j < m.bMatched.length; j++) if (!m.bMatched[j]) { solidNoCol++; if (dims[j] < 0.6) thin++; }
      out.a_AABB_sin_instancia_de_render_PAREDES_INVISIBLES = m.aUnmatched;
      out.a2_AABB_cuya_malla_se_podo_por_estar_enterrada_legitimo = w.prunedBoxes.length / 6 - mp.bUnmatched;
      out.b_instancias_solidas_sin_AABB_atravesables = { total: solidNoCol, delgadas_menos_de_0_6m_antenas_farolas: thin, nota: "col:false en el generador (antenas, mástiles, farolas): intencional" };
    } else out.aviso = "Para a/b ejecuta con ?debug=1 (World.keepBuilder se activa solo)";
    out.b2_emisivas_sin_colision = w.genCounts.emis; out.b3_detalle_sin_colision = w.genCounts.det; out.b4_follaje_sin_colision = w.genCounts.foli;
    out.b5_gigantes_lejanos_sin_colision = w.genCounts.far;
    // d) chunks con transmitancia < 0.5 %
    const cam = I.camera.position, den = I.fog.density;
    let inv = 0, drawn = 0; const bins = [0, 0, 0, 0];
    for (const ch of w.chunkList) {
      if (ch.far || !ch.solid) continue;
      const nd = Math.max(0, Math.hypot(ch.cx - cam.x, ch.cz - cam.z) - 85), T = Math.exp(-((den * nd) ** 2));
      if (ch.solid.visible) { drawn++; if (T < 0.005) inv++; }
      bins[T < 0.005 ? 0 : T < 0.05 ? 1 : T < 0.5 ? 2 : 3]++;
    }
    out.d_chunks_dibujados_con_T_menor_0_5pct = { enCamaraActual: inv, dibujados: drawn, histograma_T_menor0p5_menor5_menor50_resto: bins, distanciaCorteNiebla_m: +w.stats.fogCutDist.toFixed(0), densidad: den };
    // gigantes lejanos
    const far = w.chunkList.filter((c) => c.far);
    out.gigantes_lejanos = { sectores: far.length, instancias: w.genCounts.far, distanciaMinRadial_m: far.length ? +Math.min(...far.map((c) => c.farMin)).toFixed(0) : 0, nota: "46 gigantes a 1450–2700 m generados en genBoundary: contenido legítimo (telón de fondo), sin colisión" };
    out.cajas_oscuras_85m = "El skyline falso (380 cajas, 1750–4350 m) y los 46 gigantes son telón de fondo legítimo. Las 'flotantes' eran el skyline con niebla sin bruma de altura (corregido con skylineFix); los puntitos, ventanas <1 px (corregido con skylineFix/shaderAA).";
    this.show(out);
    return out;
  }

  /** Recorre una línea moviendo la cámara y cuenta cuántas veces cambia la visibilidad de cada chunk (pop-in / parpadeo). */
  async popScan(seconds = 8) {
    const I = this.I, w = I.world, chs = w.chunkList;
    const last = new Map<unknown, boolean>(); const flips = new Map<number, number>(); const flipLog: number[][] = [];
    this.goto(1);
    const t0 = performance.now();
    let f = 0;
    while (performance.now() - t0 < seconds * 1000) {
      const t = (performance.now() - t0) / 1000;
      I.player.pos.set(-300 + t * 70, 31, 60 + Math.sin(t) * 40);
      I.resetCamera(-Math.PI * 0.75 + Math.sin(t * 0.7) * 0.8, 0.05);
      I.frame(1 / 60); f++;
      chs.forEach((c, idx) => {
        const v = !!c.solid?.visible;
        if (last.has(c) && last.get(c) !== v) { flips.set(idx, (flips.get(idx) ?? 0) + 1); flipLog.push([f, idx]); }
        last.set(c, v);
      });
      await new Promise((r) => requestAnimationFrame(r));
    }
    const flicker = [...flips.entries()].filter(([, n]) => n >= 4).map(([i, n]) => ({ chunk: i, cx: chs[i].cx, cz: chs[i].cz, cambios: n }));
    // esfera englobante: ¿contiene todas las instancias? (si no, three las recortaría con el frustum culling)
    let badSph = 0;
    const m = new THREE.Matrix4(), c = new THREE.Vector3();
    for (const ch of chs) {
      const mesh = ch.solid; if (!mesh || !mesh.boundingSphere) continue;
      for (let i = 0; i < mesh.count; i += Math.max(1, Math.floor(mesh.count / 40))) {
        mesh.getMatrixAt(i, m); c.setFromMatrixPosition(m);
        if (c.distanceTo(mesh.boundingSphere.center) > mesh.boundingSphere.radius + 1e-3) { badSph++; break; }
      }
    }
    return { frames: f, chunksConParpadeo_ge4cambios: flicker, totalCambiosDeVisibilidad: flipLog.length, mallasConEsferaIncorrecta: badSph, nota: "los cambios de visibilidad de chunk ocurren en niebla ≥ 99.5 % (fogCull) o por oclusión con histéresis" };
  }

  /** Comprobación de MSAA real del render target HDR (el canvas final no tiene antialias: solo recibe el composite). */
  msaa() {
    const { renderer, post } = this.I;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    renderer.setRenderTarget(post.sceneRT);
    const samplesBound = gl.getParameter(gl.SAMPLES) as number;
    renderer.setRenderTarget(null);
    let fmt: number[] = [];
    try { fmt = Array.from(gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES) as Int32Array); } catch { /* sin soporte */ }
    return {
      muestrasPedidasRT: post.sceneRT?.samples, muestrasEnFramebufferActivo: samplesBound, maxSamples: renderer.capabilities.maxSamples, soportadasRGBA16F: fmt,
      canvasAntialias: renderer.getContext().getContextAttributes()?.antialias, ext_color_buffer_float: !!gl.getExtension("EXT_color_buffer_float"), ext_color_buffer_half_float: !!gl.getExtension("EXT_color_buffer_half_float"),
      nota: "canvasAntialias=false es correcto (el canvas solo recibe un quad a pantalla completa). MSAA solo suaviza bordes geométricos; el alias de shader (rejillas, juntas, marcas viales) se trata con fwidth (shaderAA).",
    };
  }

  /** Resolución de profundidad (24 bit, near 0.15) y z-fighting entre emisivos y paredes. */
  depthPrecision() {
    const near = this.I.camera.near, far = this.I.camera.far;
    const ulp = (d: number) => (d * d) / (near * 16777216 - d); // paso de profundidad en metros a distancia d (proyección perspectiva, 24 bit)
    const table = [10, 50, 100, 300, 600, 1000, 2000].map((d) => ({ d_m: d, resolucion_cm: +(ulp(d) * 100).toFixed(2) }));
    const w = this.I.world, src = w.src;
    let nearFaces = 0; const gaps: number[] = [];
    if (src) {
      src.emis.forEach((le, kk) => {
        const ls = src.solid.get(kk); if (!ls) return;
        for (const e of le) for (const s of ls) {
          const dx = Math.abs(e.x - s.x) - (e.sx + s.sx) / 2, dy = Math.abs(e.y - s.y) - (e.sy + s.sy) / 2, dz = Math.abs(e.z - s.z) - (e.sz + s.sz) / 2;
          // solapados en 2 ejes y a <0.25 m en el tercero (neón pegado a pared) ó interpenetrados <0.25 m
          const ov = [dx, dy, dz]; const lt = ov.filter((v) => v < 0).length;
          const g = Math.max(...ov);
          if (lt >= 2 && Math.abs(g) < 0.25 && Math.abs(g) > 1e-6) { nearFaces++; gaps.push(Math.abs(g)); }
        }
      });
    }
    gaps.sort((a, b) => a - b);
    const zf = (g: number) => Math.sqrt(g * near * 16777216);
    return {
      near, far, bits: 24, resolucion: table, emisivosPegadosAParedes: nearFaces,
      distanciaDondeEmpiezaZfight_m: gaps.length ? { gapMin_cm: +(gaps[0] * 100).toFixed(1), d_para_gapMin: +zf(gaps[0]).toFixed(0), d_mediana: +zf(gaps[gaps.length >> 1]).toFixed(0) } : "n/d (requiere ?debug=1)",
      polygonOffsetEmisivo: OPT.emisOffset ? "activo (-2 unidades)" : "apagado",
      candidato: "reverse-Z (renderer reverseDepthBuffer + EXT_clip_control) o near dinámico: no aplicado porque cambia la cámara/el cielo (z=w)",
    };
  }

  // ------------------------------------------------------------------ panel
  afterFrame(dt: number) {
    this.acc += dt;
    if (this.acc < 0.5) return;
    this.acc = 0;
    const I = this.I, st = I.perf.stats, ws = I.world.stats;
    const p = I.player.pos;
    const head = `${I.tierName()} · ${st.renderer.slice(0, 28)}\nFPS ${st.fps.toFixed(0)}  ft50 ${st.ft50.toFixed(1)}  cpu ${st.cpuMean.toFixed(1)}ms  gpu ${st.gpuSupported ? st.gpuMs.toFixed(1) : "n/d"}\n`
      + `calls ${st.calls}  tris ${(st.tris / 1000).toFixed(0)}k  inst S/E/F ${ws.drawnSolid}/${ws.drawnEmis}/${ws.drawnFoli}\n`
      + `chunks vis ${ws.visible}/${ws.chunks} ocl ${ws.occluded} nieblaInv ${ws.fogInvisible} corte ${ws.fogCutDist.toFixed(0)}m  pos ${p.x.toFixed(0)},${p.y.toFixed(0)},${p.z.toFixed(0)}\n`;
    this.head.textContent = head;
  }
}
