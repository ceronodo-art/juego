import * as THREE from "three";
import { atmos } from "./atmosphere";

// Uniformes compartidos por todos los materiales (se actualizan una vez por frame).
export const shared = {
  uNight: { value: 0 },
  uTime: { value: 0 },
  uSkyTint: { value: new THREE.Color(0.5, 0.5, 0.55) },
  uWet: { value: 0.25 }, // humedad global (0 seco … 1 empapado)
  // sombra analítica de cápsula del jugador (barata y siempre dinámica, independiente del shadow map cacheado)
  uCapA: { value: new THREE.Vector3() },
  uCapB: { value: new THREE.Vector3() },
  uCapR: { value: 0 },
  uSunW: { value: new THREE.Vector3(0, 1, 0) },
};

export const MAP_HALF = 1152; // la ciudad ocupa [-MAP_HALF, MAP_HALF]
export const PITCH = 96; // distancia entre ejes de calles
export const BLOCKS = 24; // 24 x 24 manzanas
/** Cara interior del muro perimetral (plano de contención). Nada existe más allá de ±WALL_IN. */
export const WALL_IN = MAP_HALF + 6;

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
// Versiones FILTRADAS por huella de píxel. fw = tamaño del píxel medido en celdas de ruido de esa frecuencia.
// Cuando la celda es más pequeña que ~1 píxel el ruido ya no es resoluble (alias / moiré): se sustituye por su media (0.5) y
// además se ahorra el cálculo. Con fw = 0 (flag shaderAA apagado) son EXACTAMENTE vn / fbm.
float vnw(vec2 p, float fw){ float w = 1. - smoothstep(0.3, 0.9, fw); return w > 0.001 ? mix(0.5, vn(p), w) : 0.5; }
float fbmw(vec2 p, float fw){
  float v=0., a=.5;
  for(int i=0;i<OCT;i++){ v += a*vnw(p, fw); p=p*2.03+vec2(17.1,9.2); a*=.5; fw*=2.03; }
  return v;
}
`;

const WALL_GLSL = /* glsl */ `
{
  vec3 N = normalize(vWNor);
  vec3 P = vWPos;
  vec3 toP = P - cameraPosition;
  float dist = length(toP);
  float fdist = smoothstep(50., 230., dist);
  float nearF = 1. - fdist;
  bool side = abs(N.y) < 0.5;
  vec2 uv; float edgeH = 99.; vec3 Tn = vec3(1., 0., 0.);
  if (abs(N.x) > 0.5) { uv = vec2(P.z, P.y); edgeH = (0.5 - abs(vLocal.z)) * vSize.z; Tn = vec3(0., 0., 1.); }
  else if (abs(N.z) > 0.5) { uv = vec2(P.x, P.y); edgeH = (0.5 - abs(vLocal.x)) * vSize.x; }
  else { uv = P.xz; edgeH = min((0.5 - abs(vLocal.x)) * vSize.x, (0.5 - abs(vLocal.z)) * vSize.z); }
  // huella del píxel sobre la superficie (metros de 'uv' por píxel). Base de todo el filtrado anti-alias/moiré.
    vec2 fuv = fwidth(uv);
  float fpx = max(fuv.x, fuv.y);
  float styleI = floor(vStyle + 0.5);
  float bH = h21(floor(vSize.xz) + vSize.y * 0.37);

  #ifdef LODMID
    float mott = vnw(uv*0.43 + 3.1, fpx*0.43)*0.62 + vnw(uv*1.3, fpx*1.3)*0.38;
    float grain = 0.5;
  #else
    float mott = fbmw(uv*0.43 + 3.1, fpx*0.43);
    float grain = vnw(uv*6.0, fpx*6.0)*0.6 + vnw(uv*23.0, fpx*23.0)*0.4;
  #endif
  float c = 0.64 * (0.70 + 0.62*mott) * (0.92 + 0.16*grain*(1.-fdist*0.7));
  c *= 0.9 + 0.2*bH;
  gH = (grain-0.5)*0.025*(1.-fdist);
  vec3 tintShift = mix(vec3(0.97, 1.0, 1.04), vec3(1.03, 1.0, 0.95), bH);
  float wetM = 0.;
  float rough0 = 0.93 - 0.12*mott;

  if (side) {
    float fws = max(fuv.x*1.35, fuv.y*0.07);
    #ifdef LODMID
      float streak = vnw(vec2(uv.x*1.35, uv.y*0.07 + 4.), fws);
    #else
      float streak = fbmw(vec2(uv.x*1.35, uv.y*0.07 + 4.), fws);
    #endif
    c *= 0.74 + 0.5*streak;
    c *= mix(0.58, 1., smoothstep(0., 10., P.y));
    wetM = uWet * (smoothstep(0.4, 0.9, streak) * 0.55 + (1. - smoothstep(0., 2.2, P.y)) * 0.9);
    if (styleI < 4.5) {
      float bi = floor(uv.y*3.3333);
      float bl = abs(fract(uv.y*3.3333) - 0.5);
      // tablas de encofrado (0.3 m): líneas de 2 cm y tinte por tabla → se promedian cuando el píxel ya las supera
      float board = smoothstep(0.43, 0.5, bl) * (1. - smoothstep(0.03, 0.12, fpx));
      float rowF = smoothstep(0.15, 0.5, fpx);
      c *= 0.95 + 0.1*mix(h21(vec2(bi, floor(uv.x/2.4))), 0.5, rowF);
      c *= 1. - 0.12*board*nearF;
      gH -= 0.012*board;
      vec2 cellJ = vec2(7.2, 3.6);
      vec2 pj = abs(fract(uv/cellJ + 0.5) - 0.5) * cellJ;
      // juntas de paneles (3–10 cm): borde ensanchado por la huella del píxel y, si es mayor que la junta, cobertura media
      float joint = 1. - smoothstep(0.03 - 0.5*fpx, 0.10 + 0.5*fpx, min(pj.x, pj.y));
      joint = mix(joint, 0.054, smoothstep(0.1, 0.3, fpx));
      c *= 1. - 0.38*joint;
      gH -= 0.05*joint;
    }
  } else {
    // azoteas / losas: grava, juntas, manchas de agua y charcos que reflejan el cielo
    float jt = 1. - smoothstep(0.02 - 0.5*fpx, 0.09 + 0.5*fpx, min(abs(fract(uv.x/5.+0.5)-0.5)*5., abs(fract(uv.y/5.+0.5)-0.5)*5.));
    jt = mix(jt, 0.044, smoothstep(0.1, 0.3, fpx));
    c *= 0.82 + 0.3*vnw(uv*1.7, fpx*1.7);
    c *= 1. - 0.35*jt;
    gH -= 0.03*jt;
    float pr = vnw(uv*0.18 + 7., fpx*0.18)*0.65 + vnw(uv*0.55 + 2., fpx*0.55)*0.35;
    wetM = smoothstep(0.58 - uWet*0.12, 0.66 - uWet*0.12, pr) * (0.2 + 0.8*uWet);
  }

  #ifndef LODMID
  {
    // desgaste de bordes (pintura/mortero saltado) y grietas finas
    float wearN = vnw(uv*7.3 + 11., fpx*7.3);
    float edgeW = (1. - smoothstep(0., 0.28, edgeH)) * smoothstep(0.3, 0.8, wearN) * nearF;
    c = mix(c, c*1.38 + 0.04, edgeW);
    gH += edgeW*0.02;
    rough0 += edgeW*0.04;
    float crkN = vnw(uv*vec2(0.9, 0.55) + vec2(3., 9.), max(fuv.x*0.9, fuv.y*0.55))*0.6 + vnw(uv*2.3 + 1., fpx*2.3)*0.4;
    float crk = (1. - smoothstep(0., 0.02, abs(crkN - 0.5))) * (1. - smoothstep(0.03, 0.15, fpx)); // líneas finas: se desvanecen antes de aliasar
    c *= 1. - 0.5*crk*nearF;
    gH -= crk*0.02*nearF;
  }
  #endif

  vec3 albedo = vec3(c) * tintShift;
  float rough = rough0;
  vec3 emi = vec3(0.);

  if (styleI > 4.5) {
    // contenedor pintado y corrugado
    float cor = sin(uv.x*18.85)*0.5 + 0.5;
    cor = mix(0.5, cor, 1. - smoothstep(0.1, 0.3, fuv.x)); // corrugado de 0.33 m: se promedia a distancia
    albedo = vec3(0.55 + 0.35*cor) * (0.75 + 0.4*mott) * (side ? 1.0 : 0.9);
    albedo *= mix(0.65, 1., smoothstep(0., 3., P.y));
    gH = side ? cor*0.05 : gH;
    rough = 0.55;
    wetM *= 0.4;
  }

  // humedad: oscurece y pule la superficie (el entorno/PMREM aporta el reflejo)
  float wm = clamp(wetM, 0., 1.);
  albedo *= 1. - 0.38*wm;
  rough = mix(rough, side ? 0.3 : 0.05, clamp(wm*1.3, 0., 1.));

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
      float aaw = max(0.5*fpx, 1e-4);
      float inside = (1. - smoothstep(-aaw, aaw, d)) * okY * okE; // borde con cobertura analítica (sin escalones)
    float frame = smoothstep(0.55, 0.0, d) * (1. - inside) * okY * okE;
    // La rejilla se promedia cuando la celda mide menos de ~3 píxeles (moiré y "puntitos" de ventanas lejanas)
    float cellPx = fpx / min(cell.x, cell.y);
    float lodW = 1. - smoothstep(0.18, 0.5, cellPx);
    float winMean = win.x*win.y/(cell.x*cell.y) * okY * okE;
    float frameMean = clamp((win.x + 0.55)*(win.y + 0.55)/(cell.x*cell.y) - win.x*win.y/(cell.x*cell.y), 0., 1.) * 0.5 * okY * okE;
    albedo *= 1. - 0.42*mix(frameMean, frame, lodW);
    gH -= 0.02 * frame * lodW;
    #ifndef LODMID
    {
      // alféizar y manchas de escorrentía bajo la ventana
      float wy = -win.y*0.5;
      float sill = step(abs(m.x), win.x*0.5 + 0.12) * step(wy - 0.16, m.y) * step(m.y, wy) * okY * okE;
      albedo *= 1. + 0.18*sill*lodW; gH += 0.03*sill*lodW;
      float stain = step(abs(m.x), win.x*0.5) * smoothstep(wy - 1.7, wy, m.y) * step(m.y, wy) * (0.3 + 0.7*vn(vec2(uv.x*7., uv.y*0.5))) * okY * okE;
      albedo *= 1. - 0.3*stain*nearF*lodW;
    }
    #endif
    float wd = inside * lodW;             // cristal resoluble
    float wa = winMean * (1. - lodW);     // cristal promediado (lejos)
    vec3 alb0 = albedo; float rg0 = rough; float gH0 = gH;
    vec3 vd = toP / max(dist, 1e-3);
    float fres = pow(1. - abs(dot(vd, N)), 2.5);
    vec3 glassC = mix(vec3(0.012, 0.017, 0.024), uSkyTint*0.55, 0.25 + 0.75*fres);
    if (wd > 0.02) {
      float hh = h21(id + vec2(vSize.x*0.131 + vSize.y*0.071, vSize.z*0.17) + N.xz*7.3);
      float hh2 = h21(id*1.7 + vec2(vSize.z*0.3, vSize.x*0.11) + 3.3);
      albedo = glassC;
      rough = 0.07;
      float litP = 0.07 + uNight*0.30;
      bool lit = hh < litP;
      vec3 warm = mix(vec3(1.0, 0.62, 0.28), vec3(0.45, 0.78, 1.0), step(0.82, hh2));
      float fl = 0.75 + 0.25*sin(uTime*(2. + hh2*6.) + hh*100.);
      float litAmt = (0.3 + 1.3*uNight) * fl * (0.6 + 0.8*hh2);
      #ifdef LODMID
        if (lit) { emi = warm * litAmt; albedo *= 0.2; }
      #else
      float dfade = 1. - smoothstep(55., 130., dist);
      if (dfade > 0.02) {
        // habitación falsa: intersección rayo/caja en el espacio de la celda (parallax interior)
        vec3 vt = vec3(dot(vd, Tn), vd.y, dot(vd, N));
        vec2 u2 = vt.xy / max(-vt.z, 0.04) + vec2(1e-4);
        vec2 hi = vec2(cell.x*0.5, 1.8 - yo), lo = vec2(-cell.x*0.5, -1.8 - yo);
        vec2 tw = (mix(lo, hi, step(0., u2)) - m) / u2;
        float Dr = 2.2 + 2.4*hh2;
        float s = min(min(tw.x, tw.y), Dr);
        vec2 hp = m + u2*s;
        vec3 rc = mix(vec3(0.75, 0.7, 0.6), vec3(0.55, 0.62, 0.7), step(0.5, fract(hh*7.3))) * (0.6 + 0.6*h21(id*3.1 + 5.));
        float shade;
        if (s >= Dr - 1e-4) {
          float fur = step(hp.y, lo.y + 0.7 + hh*0.7) * step(abs(hp.x - (hh2 - 0.5)*cell.x*0.7), 0.45 + hh*0.5);
          rc *= 1. - 0.55*fur; shade = 0.8;
        } else if (tw.y < tw.x) {
          if (u2.y < 0.) { rc *= 0.55 + 0.25*step(0.5, fract(hp.x*3.2)); shade = 0.45; }
          else shade = 1.0;
        } else shade = 0.62;
        shade *= 1. - 0.45*s/Dr;
        vec3 rad = rc * shade;
        vec3 roomR = lit ? rad * warm * litAmt * 1.2 : rad * (0.05*(1. - uNight) + 0.008) * uSkyTint * 2.;
        float bl = step(0.58, hh2) * (0.25 + 0.75*hh);
        float blindM = step(win.y*0.5 - win.y*bl, m.y) * step(0.001, bl);
        emi = roomR * (1. - 0.85*fres) * dfade;
        vec3 slat = vec3(0.42, 0.4, 0.38) * (0.55 + 0.45*step(0.5, fract(m.y*16.)));
        albedo = mix(albedo, slat, blindM);
        emi *= 1. - 0.92*blindM;
        rough = mix(rough, 0.55, blindM);
        if (lit) albedo *= 1. - 0.7*(1. - blindM);
      } else if (lit) { emi = warm * litAmt; albedo *= 0.2; }
      #endif
      gH = 0.;
      // mezcla por cobertura (bordes con AA / transición a la rejilla promediada). Con wd = 1 es idéntico al original.
      albedo = mix(alb0, albedo, wd); rough = mix(rg0, rough, wd); emi *= wd; gH = mix(gH0, gH, wd);
    }
    if (wa > 0.001) {
      // ventanas lejanas: cristal medio + brillo medio de las encendidas (sin chispas individuales)
      float litPa = 0.07 + uNight*0.30;
      vec3 warmA = mix(vec3(1.0, 0.62, 0.28), vec3(0.45, 0.78, 1.0), 0.18);
      float litAa = (0.3 + 1.3*uNight) * 0.875;
      albedo = mix(albedo, glassC * (1. - 0.7*litPa), wa);
      rough = mix(rough, 0.07, wa);
      emi += warmA * litAa * litPa * wa;
    }
  }
  float ao = side ? mix(0.62, 1., smoothstep(0., 3.5, P.y)) : 1.0;
  gH *= 1. - smoothstep(0.04, 0.25, fpx); // el micro-relieve (cm) no es resoluble a distancia: sin bump → sin destellos en juntas
  diffuseColor.rgb *= albedo * ao;
  gRough = rough;
  gEmit = emi;
}
`;

const GROUND_GLSL = /* glsl */ `
{
  vec2 P2 = vWPos.xz;
  float dist = length(vWPos - cameraPosition);
  float fdist = smoothstep(70., 260., dist);
  float far2 = smoothstep(120., 420., dist);
  // huella del píxel sobre el suelo en cada eje (a ras de suelo es enorme en profundidad: ahí nacen el moiré y los dientes de las marcas)
    vec2 fp2 = fwidth(P2);
  float fpn = 0.5*(fp2.x + fp2.y);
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

  // anillo cercano: ruido completo · anillo lejano: ruido barato (el ojo no distingue la diferencia a >330 m)
  bool nearD = dist < 330.;
  float pudT = 0.60 - uWet*0.13;
  float mott, grain, pud, crack = 0., pat = 0., moss = 0.;
  if (nearD) {
    mott = fbmw(P2*0.35, fpn*0.35);
    grain = vnw(P2*5., fpn*5.)*0.6 + vnw(P2*21., fpn*21.)*0.4;
    pud = smoothstep(pudT, pudT + 0.08, fbmw(P2*0.05 + 31., fpn*0.05));
    // grietas y parches solo se usan en calzada; el musgo solo en suelo de manzana: no se calculan donde no se ven
    if (road) {
      float cr = abs(fbmw(P2*0.8 + 7., fpn*0.8) - 0.5);
      crack = (1. - smoothstep(0.0, 0.014, cr)) * (1. - smoothstep(0.03, 0.15, fpn));
      pat = smoothstep(0.7, 0.72, fbmw(P2*0.09 + 12., fpn*0.09));
    } else if (!walk) {
      moss = smoothstep(0.52, 0.78, fbmw(P2*0.06 + 50., fpn*0.06));
    }
  } else {
    mott = vnw(P2*0.35, fpn*0.35)*0.65 + vnw(P2*0.1 + 3., fpn*0.1)*0.35;
    grain = 0.5;
    pud = smoothstep(pudT, pudT + 0.08, vnw(P2*0.05 + 31., fpn*0.05)*0.62 + vnw(P2*0.13, fpn*0.13)*0.3 + 0.04);
    if (!road && !walk) moss = smoothstep(0.52, 0.78, vnw(P2*0.06 + 50., fpn*0.06)*0.7 + 0.15);
  }
  vec3 col; float rough = 0.9;
  gH = (grain - 0.5)*0.02*(1.-fdist);

  if (road) {
    col = vec3(0.085) * (0.65 + 0.7*mott) * (0.9 + 0.2*grain);
    col *= 1. + 0.5*pat;
    col *= 1. - 0.5*crack*(1.-fdist);
    gH -= 0.03*crack*(1.-fdist);
    rough = 0.85;
    float mk = 0.;
    vec3 mcol = vec3(0.85, 0.62, 0.1);
    // Tramo de calle entre dos cruces (la calzada de un solo eje; el interior del cruce no lleva ninguna marca).
    // Todo se mide desde el eje del cruce más cercano (so) para que las marcas sean simétricas, continuas y no se pisen:
    //   [hwO+1.5, hwO+5]  paso de cebra (barras centradas en el eje de la calle, sin llegar al borde ni a la línea de borde)
    //   > hwO+6           línea central / separadores de carril (los discontinuos reparten sus rayas para acabar justo a mitad de manzana)
    //   siempre           líneas de borde (blancas, junto al bordillo)
    bool one = roadA != roadB, aA = roadA;
    float lat = aA ? dd.x : dd.y;          // distancia al eje de esta calle
    float so = aA ? dd.y : dd.x;           // distancia, a lo largo de ella, al eje del cruce más cercano
    float hwL = aA ? hw.x : hw.y;          // semiancho de esta calle
    float hwO = aA ? hw.y : hw.x;          // semiancho de la que cruza
    float fl = aA ? fp2.x : fp2.y, fs = aA ? fp2.y : fp2.x; // huella del píxel: a lo ancho / a lo largo
    bool ave = hwL > 10.;
    if (one) {
      float slat = aA ? P2.x - lc.x : P2.y - lc.y;
      float inner = step(abs(aA ? lc.x : lc.y), HALFM - 1.); // las calles pegadas al muro están cortadas por él: sin cebra
      float g0 = hwO + 6.0;
      float lineOn = edgeStep(g0, so, fs);
      float span = 48. - g0, nd = max(1., floor(span / 8. + 0.5)), cell = span / nd;
      float dashOn = lineOn * sqw((so - g0) / cell - 0.225, 1.0, 0.55, fs / cell);
      float white = 0.;
      if (ave) {
        mk += (band(lat, 0.32, 0.10, fl) + band(lat, 0.72, 0.10, fl)) * lineOn;
        white = band(lat, 8.5, 0.11, fl) * dashOn + band(lat, hwL - 0.8, 0.13, fl);
      } else {
        mk += band(lat, 0.0, 0.11, fl) * dashOn;
        white = band(lat, hwL - 0.7, 0.11, fl);
      }
      col = mix(col, vec3(0.7), clamp(white, 0., 1.) * (0.4 + 0.6*grain) * (1.-far2));
      float nb = floor((hwL - 1.63) / 1.2);
      float zone = edgeStep(hwO + 1.5, so, fs) * (1. - edgeStep(hwO + 5.0, so, fs));
      float cw = zone * (1. - edgeStep(nb*1.2 + 0.38, abs(slat), fl)) * sqw(slat + 0.33, 1.2, 0.55, fl) * inner;
      col = mix(col, vec3(0.75), cw * (0.35 + 0.5*grain) * (1.-far2));
    }
    col = mix(col, mcol * (0.45 + 0.4*grain), clamp(mk, 0., 1.) * (1.-far2));

    // asfalto: roderas pulidas por los neumáticos, alcantarillas y sumideros (solo cerca), siempre en el centro de un carril y lejos de cebras y rayas
    if (nearD && one) {
      float laneC = ave ? (lat < 8.5 ? 4.25 : 12.75) : 4.5;
      float tr = abs(abs(lat - laneC) - 0.9);
      float track = (1. - smoothstep(0.12, 0.5, tr)) * (0.35 + 0.65*vnw(vec2(so*0.35, lat*2.), fpn*2.));
      col *= 1. - 0.3*track;
      rough = mix(rough, 0.32, track*0.85);
      vec2 mp = vec2(lat - (ave ? 4.25 : 4.5), mod(so - (hwO + 14.) + 17., 34.) - 17.);
      float mr = length(mp);
      float man = 1. - smoothstep(0.55, 0.6, mr);
      float ring = smoothstep(0.5, 0.55, mr) * (1. - smoothstep(0.6, 0.66, mr));
      float grate = 0.5 + 0.5*step(0.5, fract(mp.x*9.));
      grate = mix(0.75, grate, 1. - smoothstep(0.02, 0.08, fpn)); // rejilla de 11 cm: promedio a distancia
      col = mix(col, vec3(0.05, 0.045, 0.04)*grate, man);
      col *= 1. - 0.35*ring;
      rough = mix(rough, 0.45, man);
      gH -= 0.012*man;
      vec2 dp = vec2(lat - hwL + 0.28, mod(so - hwO - 10. + 24., 48.) - 24.);
      float drain = step(abs(dp.x), 0.28) * step(abs(dp.y), 0.9) * step(0.5, fract(dp.y*5.));
      drain *= 1. - smoothstep(0.04, 0.2, fpn);
      col *= 1. - 0.75*drain;
      gH -= 0.02*drain;
    }
    // asfalto húmedo: más oscuro y pulido; los charcos son espejos de cielo
    col *= 1. - 0.22*uWet;
    rough = mix(rough, 0.2, uWet*0.8);
    col *= 1. - 0.45*pud;
    rough = mix(rough, 0.04, pud);
  } else if (walk) {
    // juntas de losa cada 2 m (3–12 cm): borde ensanchado por la huella; a distancia, cobertura media
    vec2 fc = fp2/2.;
    float jx = abs(fract(P2.x/2.+0.5)-0.5), jy = abs(fract(P2.y/2.+0.5)-0.5);
    float joint = max(1. - smoothstep(0.015 - 0.5*fc.x, 0.06 + 0.5*fc.x, jx), 1. - smoothstep(0.015 - 0.5*fc.y, 0.06 + 0.5*fc.y, jy));
    joint = mix(joint, 0.14, smoothstep(0.1, 0.35, max(fc.x, fc.y)));
    col = vec3(0.30) * (0.7 + 0.6*mott) * (0.9 + 0.2*grain);
    float edgeD = min(abs(dd.x - hw.x), abs(dd.y - hw.y));
    float curbL = 1. - smoothstep(0.0 - 0.5*fpn, 0.4 + 0.5*fpn, edgeD);
    col *= 1. + 0.5*curbL;
    col *= 1. - 0.4*joint*(1.-fdist);
    col *= 1. - 0.18*uWet;
    gH -= 0.03*joint*(1.-fdist);
    col *= 1. - 0.3*pud;
    rough = mix(0.88, 0.08, pud);
    rough = mix(rough, 0.3, uWet*0.5);
  } else {
    float jx = abs(fract(P2.x/6.+0.5)-0.5)*6., jy = abs(fract(P2.y/6.+0.5)-0.5)*6.;
    float joint = max(1. - smoothstep(0.02 - 0.5*fp2.x, 0.07 + 0.5*fp2.x, jx), 1. - smoothstep(0.02 - 0.5*fp2.y, 0.07 + 0.5*fp2.y, jy));
    joint = mix(joint, 0.03, smoothstep(0.3, 1.0, max(fp2.x, fp2.y)));
    col = vec3(0.26) * (0.65 + 0.7*mott) * (0.9 + 0.2*grain);
    col = mix(col, vec3(0.07, 0.10, 0.045) * (0.6 + grain), moss*0.8);
    col *= 1. - 0.45*joint*(1.-fdist);
    gH -= 0.04*joint*(1.-fdist);
    col *= 1. - 0.45*pud;
    rough = mix(0.92, 0.06, pud*(1.-moss));
    float outer = smoothstep(${(MAP_HALF + 18).toFixed(1)}, ${(MAP_HALF + 40).toFixed(1)}, max(abs(P2.x), abs(P2.y)));
    col = mix(col, vec3(0.2, 0.165, 0.13)*(0.6+0.8*mott), outer);
  }
  gH *= 1. - smoothstep(0.04, 0.25, fpn);
  diffuseColor.rgb *= col;
  gRough = rough;
  gEmit = vec3(0.);
}
`;

// helpers de patrones procedurales filtrados (suelo). Con footprint 0 (shaderAA apagado) reproducen step() del original.
const PATTERN_GLSL = /* glsl */ `
// banda |x-c| < hw con borde ensanchado por la huella fw (área conservada)
float band(float x, float c, float hw, float fw){ float f = max(fw, 1e-4); return 1. - smoothstep(hw - 0.5*f, hw + 0.5*f, abs(x - c)); }
// step(edge, x) filtrado
float edgeStep(float edge, float x, float fw){ float f = max(fw, 1e-4); return smoothstep(edge - 0.5*f, edge + 0.5*f, x); }
// onda cuadrada de periodo p, 1 durante [0,duty) de cada periodo; se promedia (=duty) si el píxel abarca ~un periodo
float sqw(float x, float p, float duty, float fw){
  float u = x / p, w = max(fw / p, 1e-4), f = fract(u);
  float a = smoothstep(-0.5*w, 0.5*w, f) * (1. - smoothstep(duty - 0.5*w, duty + 0.5*w, f)) + smoothstep(1. - 0.5*w, 1., f) * 0.5;
  return mix(clamp(a, 0., 1.), duty, smoothstep(0.3, 0.8, w));
}
`;

/**
 * Hormigón/suelo PBR procedural.
 * lod 0 = anillo cercano (interiores con parallax, grietas, desgaste, FBM de 4 octavas)
 * lod 1 = anillo medio  (materiales simplificados: sin interiores/grietas, ruido barato)
 */
export function makeConcrete(low: boolean, ground = false, lod = 0, merged = false): THREE.MeshStandardMaterial {
  // merged = true: malla por chunk con SOLO las caras visibles (atributos por vértice aSize/aLoc/color); false = instanciada (detalle cercano)
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0.0, vertexColors: merged });
  m.onBeforeCompile = (sh) => {
    atmos(sh);
    sh.uniforms.uNight = shared.uNight;
    sh.uniforms.uTime = shared.uTime;
    sh.uniforms.uSkyTint = shared.uSkyTint;
    sh.uniforms.uWet = shared.uWet;
    sh.uniforms.uCapA = shared.uCapA;
    sh.uniforms.uCapB = shared.uCapB;
    sh.uniforms.uCapR = shared.uCapR;
    sh.uniforms.uSunW = shared.uSunW;
    sh.vertexShader = sh.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vWPos; varying vec3 vWNor; varying vec3 vLocal; varying vec3 vSize; varying float vStyle;
        ${ground ? "" : merged ? "attribute vec3 aSize; attribute vec4 aLoc;" : "attribute float aStyle;"}`
      )
      .replace(
        "#include <begin_vertex>",
        merged
          ? `#include <begin_vertex>
        vec4 wp4 = modelMatrix * vec4(transformed, 1.0);
        vWPos = wp4.xyz;
        vWNor = normalize(mat3(modelMatrix) * normal);
        vSize = aSize;
        vLocal = aLoc.xyz * 0.5;
        vStyle = floor(aLoc.w * 127.0 + 0.5);`
          : `#include <begin_vertex>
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
        ${lod > 0 ? "#define LODMID" : ""}
        #define OCT ${low || lod > 0 ? 2 : 4}
        uniform float uNight; uniform float uTime; uniform vec3 uSkyTint; uniform float uWet;
        uniform vec3 uCapA; uniform vec3 uCapB; uniform float uCapR; uniform vec3 uSunW;
        varying vec3 vWPos; varying vec3 vWNor; varying vec3 vLocal; varying vec3 vSize; varying float vStyle;
        float gH = 0.0; vec3 gEmit = vec3(0.0); float gRough = 0.9;
        float capsuleShadow(vec3 ro){
          vec3 ba = uCapB - uCapA; vec3 oa = ro - uCapA;
          float baba = dot(ba, ba), bard = dot(ba, uSunW), baoa = dot(ba, oa), rdoa = dot(uSunW, oa);
          float h = clamp((baoa - bard*rdoa) / max(baba - bard*bard, 1e-4), 0., 1.);
          float t = max(0., bard*h - rdoa);
          float d = length(oa + uSunW*t - ba*h);
          return smoothstep(uCapR*0.5, uCapR + t*0.06 + 0.12, d);
        }
        ${NOISE_GLSL}
        ${ground ? PATTERN_GLSL : ""}`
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
          vec3 nn = abs(fDet)*normal - grad; float nl2 = dot(nn, nn);
          if (nl2 > 1e-20) normal = nn * inversesqrt(nl2); // derivadas degeneradas (fDet = 0) → se conserva la normal geométrica, nunca NaN
        }`
      )
      .replace(
        "#include <lights_fragment_end>",
        `#include <lights_fragment_end>
        if (uCapR > 0.0 && distance(vWPos, uCapA) < 14.0) {
          float cs = capsuleShadow(vWPos);
          reflectedLight.directDiffuse *= cs;
          reflectedLight.directSpecular *= cs;
          reflectedLight.indirectDiffuse *= mix(0.8, 1.0, cs);
        }`
      )
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\ntotalEmissiveRadiance += gEmit;`);
  };
  m.customProgramCacheKey = () => `concrete-${low}-${ground}-${lod}-${merged}-aa`;
  return m;
}

export function makeFoliage(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, flatShading: true });
  m.onBeforeCompile = (sh) => {
    atmos(sh);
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

/** Emisivo sin iluminación; las instancias con aStyle=1 (farolas, rótulos) solo brillan de noche. */
export function makeEmissive(): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({ color: 0xffffff });
  // Tiras de neón a 4–20 cm de la pared: con depth de 24 bits y near 0.15 la resolución a 300 m es ~4 cm y a 1 km ~40 cm → z-fighting.
  // polygonOffset en UNIDADES (1 unidad = 1 paso de profundidad, escala solo con la distancia) los acerca a la cámara lo justo.
  m.polygonOffset = true; m.polygonOffsetFactor = 0; m.polygonOffsetUnits = -2; // neones a pocos cm de la pared: sin z-fighting a distancia
  m.onBeforeCompile = (sh) => {
    atmos(sh);
    sh.uniforms.uNight = shared.uNight;
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aStyle; varying float vSt;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvSt = aStyle;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uNight; varying float vSt;")
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= mix(1.0, 0.03 + uNight*1.1, step(0.5, vSt));");
  };
  m.customProgramCacheKey = () => "emissive-night";
  m.customProgramCacheKey = () => "emissive-night-po";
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

/** Profundidad (seno del ángulo bajo el horizonte) de la falda del cielo visible: ~8°. Por debajo de ella solo hay color de fondo (vacío). */
const SKY_SKIRT = Math.sin(0.1405);
/** Color del vacío bajo el horizonte: exactamente lo que el cielo da en y = 0 sin sol/nubes (horizonte·1.044 + resplandor nocturno de la ciudad). */
export function skyVoidColor(horizon: THREE.Color, night: number, out: THREE.Color): THREE.Color {
  return out.setRGB(horizon.r * 1.044 + 0.25 * night, horizon.g * 1.044 + 0.25 * night * 0.42, horizon.b * 1.044 + 0.25 * night * 0.18);
}

/**
 * skirt = true: cielo VISIBLE. Solo se dibuja el hemisferio superior más una falda de ~8° bajo el horizonte (visible desde torres, por encima del muro),
 * donde el resplandor del sol/halo se funde con el color del vacío. skirt = false: esfera completa (solo para el mapa de entorno/IBL, nunca se ve).
 */
export function makeSkyMaterial(skirt = false): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    defines: skirt ? { SKIRT: 1 } : {},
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
        // cirros: velos finos y alargados que atrapan la luz del sol
        float cirrus = 0.0;
        if (y > 0.02) {
          vec2 cq = d.xz / (y + 0.35) * vec2(1.1, 3.2) + vec2(uTime*0.006, 7.0);
          cirrus = smoothstep(0.45, 0.85, vn(cq*1.2)*0.6 + vn(cq*3.1)*0.4) * smoothstep(0.02, 0.3, y) * 0.38;
          col = mix(col, mix(uHorizon, uSunColor, exp(-ang*1.2))*0.95 + uZenith*0.15, cirrus*(1.-cloud));
        }
        // contaminación lumínica: resplandor ámbar de la ciudad en el horizonte nocturno
        col += vec3(1.0, 0.42, 0.18) * (0.20*uNight*exp(-abs(y)*5.5) + 0.05*uNight*exp(-abs(y)*1.6));
        // halo de 22°
        col += uSunColor * exp(-pow((ang-0.38)*16., 2.)) * 0.045 * (1.-cloud);
        float disc = 1. - smoothstep(uSunSize*0.88, uSunSize, ang);
        col += uSunColor * (disc*7.0*(1.-cloud*0.85) + exp(-ang*10.)*0.75 + exp(-ang*2.6)*0.28);
        if (uNight > 0.01 && y > 0.0) {
          vec3 g = floor(d*640.);
          float r = h31(g);
          float s = step(0.9984, r) * (0.4 + 0.6*h31(g+7.3));
          col += vec3(0.8,0.9,1.0) * s * uNight * smoothstep(0.02, 0.3, y) * (1.-cloud);
        }
        #ifdef SKIRT
        if (y < 0.0) {
          vec3 bg = uHorizon*1.044 + vec3(1.0, 0.42, 0.18)*0.25*uNight;
          col = mix(bg, col, smoothstep(${(-SKY_SKIRT).toFixed(5)}, 0.0, y));
        }
        #endif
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
