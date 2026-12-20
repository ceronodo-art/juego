import { drawMemory, MEMORIES } from "./story";

/**
 * Capa visual de la historia (DOM imperativo, sin React): párpados, fundidos a negro/blanco y la pantalla de recuerdo.
 * Solo escribe en el DOM cuando un valor cambia de verdad. En juego normal todo está en `display:none`: no existe ni una capa de composición extra sobre el canvas (antes `visibility:hidden` + `will-change` mantenían 4 capas a pantalla casi completa que el compositor mezclaba cada frame).
 */
const css = (e: HTMLElement, s: string) => { e.style.cssText = s; return e; };
const q = (v: number) => Math.round(v * 500) / 500;

export class StoryFX {
  readonly root: HTMLDivElement;
  private lidT: HTMLDivElement; private lidB: HTMLDivElement;
  private mem: HTMLDivElement; private memCv: HTMLCanvasElement; private memTx: HTMLDivElement; private memTag: HTMLDivElement;
  private black: HTMLDivElement; private white: HTMLDivElement; private endBtn: HTMLButtonElement;
  private vLids = -1; private vBlack = -1; private vWhite = -1; private vMem = -1; private vZoom = -1;

  constructor(host: HTMLElement) {
    const root = this.root = document.createElement("div");
    css(root, "position:absolute;inset:0;pointer-events:none;overflow:hidden;contain:strict");
    const lid = (top: boolean) => css(document.createElement("div"),
      `position:absolute;left:0;right:0;${top ? "top" : "bottom"}:0;height:70%;will-change:transform;display:none;` +
      `background:linear-gradient(${top ? "to bottom" : "to top"},#000 0%,#000 86%,rgba(24,4,3,.72) 93%,rgba(0,0,0,0) 100%)`) as HTMLDivElement;
    this.lidT = lid(true); this.lidB = lid(false);
    this.mem = css(document.createElement("div"), "position:absolute;inset:0;background:#0a0706;opacity:0;display:none;will-change:opacity") as HTMLDivElement;
    this.memCv = css(document.createElement("canvas"), "position:absolute;inset:0;width:100%;height:100%;object-fit:cover;will-change:transform;transform-origin:50% 55%") as HTMLCanvasElement;
    this.memTx = css(document.createElement("div"),
      "position:absolute;left:0;right:0;bottom:0;padding:90px 8vw max(6vh,26px);background:linear-gradient(to top,rgba(0,0,0,.72),rgba(0,0,0,0));text-align:center;color:#f1e6d0;font:italic clamp(17px,2.6vw,30px)/1.35 Georgia,'Times New Roman',serif;text-shadow:0 2px 14px #000,0 0 3px #000;letter-spacing:.02em") as HTMLDivElement;
    this.memTag = css(document.createElement("div"),
      "position:absolute;left:max(4vw,16px);top:max(4vh,16px);color:rgba(241,230,208,.82);font:600 clamp(11px,1.5vw,15px)/1 ui-monospace,Menlo,Consolas,monospace;letter-spacing:.38em;text-shadow:0 1px 8px #000") as HTMLDivElement;
    this.mem.append(this.memCv, this.memTx, this.memTag);
    this.black = css(document.createElement("div"), "position:absolute;inset:0;background:#000;opacity:0;display:none") as HTMLDivElement;
    this.white = css(document.createElement("div"), "position:absolute;inset:0;background:#fff;opacity:0;display:none") as HTMLDivElement;
    this.endBtn = css(document.createElement("button"),
      "position:absolute;left:50%;bottom:max(6vh,24px);transform:translateX(-50%);width:52px;height:52px;border-radius:50%;border:1px solid rgba(255,255,255,.35);background:transparent;color:rgba(255,255,255,.7);" +
      "font-size:24px;line-height:1;cursor:pointer;pointer-events:auto;opacity:0;display:none;transition:opacity 2.5s ease") as HTMLButtonElement;
    this.endBtn.textContent = "↺"; this.endBtn.setAttribute("aria-label", "↺");
    this.endBtn.onclick = () => location.reload();
    root.append(this.lidT, this.lidB, this.mem, this.black, this.white, this.endBtn);
    host.append(root);
  }

  /** 0 = ojos cerrados … 1 = abiertos del todo. `null` desactiva los párpados (juego normal). */
  setLids(open: number | null) {
    const v = open === null ? -1 : q(open);
    if (v === this.vLids) return;
    this.vLids = v;
    if (v < 0 || v >= 1) { this.lidT.style.display = this.lidB.style.display = "none"; return; }
    this.lidT.style.display = this.lidB.style.display = "block";
    const o = v * v * 104; // los párpados no se mueven a velocidad constante: ceden más al final
    this.lidT.style.transform = `translate3d(0,${-o}%,0)`; this.lidB.style.transform = `translate3d(0,${o}%,0)`;
  }
  setBlack(a: number) {
    const v = q(a); if (v === this.vBlack) return; this.vBlack = v;
    this.black.style.opacity = String(v); this.black.style.display = v > 0 ? "block" : "none";
  }
  setWhite(a: number) {
    const v = q(a); if (v === this.vWhite) return; this.vWhite = v;
    this.white.style.opacity = String(v); this.white.style.display = v > 0 ? "block" : "none";
  }
  /** Prepara (dibuja una sola vez) el recuerdo `i`. */
  loadMemory(i: number, total: number) {
    drawMemory(this.memCv, i);
    this.memTx.textContent = MEMORIES[i] ?? "";
    this.memTag.textContent = `FARO ${i + 1}/${total}`; // el mismo número que el marcador y el letrero grande
    this.vMem = -1; this.vZoom = -1;
  }
  /** alpha 0…1 de la foto; zoom 0…1 = avance lento de la «cámara» sobre la foto. */
  setMemory(alpha: number, zoom: number) {
    const v = q(alpha);
    if (v !== this.vMem) { this.vMem = v; this.mem.style.opacity = String(v); this.mem.style.display = v > 0 ? "block" : "none"; }
    const z = q(zoom);
    if (z !== this.vZoom) { this.vZoom = z; this.memCv.style.transform = `scale(${1.02 + z * 0.07})`; }
  }
  /** Fin del juego: tras el negro aparece un único botón-icono (sin texto) para volver a empezar. */
  showEnd() {
    this.endBtn.style.display = "block";
    requestAnimationFrame(() => requestAnimationFrame(() => { this.endBtn.style.opacity = "1"; }));
  }
  dispose() { this.root.remove(); }
}
