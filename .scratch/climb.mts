import * as THREE from "three";
import { World } from "../src/game/world";
import { Player as PN } from "../src/game/player";
import { Player as PO } from "../src/game/player_old";
import { WALL_IN as E } from "../src/game/materials";
(globalThis as any).document = { createElement: () => ({ getContext: () => new Proxy({}, { get: (_t, p) => p === "measureText" ? () => ({ width: 10 }) : () => {}, set: () => true }), width: 0, height: 0 }) };
const w = new World(false, true); await w.build();
for (const [name, P] of [["new", PN], ["old", PO]] as const) {
  let best = 0; const modes: Record<string, number> = {};
  for (const mode of [0, 1, 2]) {
    const p = new (P as typeof PN)(w); p.respawn(new THREE.Vector3(300, 0.01, E - 1.5), 0);
    let my = 0;
    for (let f = 0; f < 60 * 60; f++) {
      const yaw = Math.PI + Math.sin(f / 30) * (mode ? 0.4 : 0);
      p.update(1/60, { f: 1, r: 0, sprint: true, jump: true, jumpPressed: f % (mode === 2 ? 11 : mode ? 17 : 29) === 0, crouch: false, crouchPressed: false, yaw, pitch: 0 });
      my = Math.max(my, p.pos.y); modes[p.mode] = (modes[p.mode] ?? 0) + 1;
    }
    best = Math.max(best, my);
  }
  console.log(name, "max altura trepando", best.toFixed(1), JSON.stringify(modes));
}
