import * as THREE from "three";
import { Player } from "../src/game/player";
class Mini { bx: Float32Array; nBoxes: number;
  constructor(boxes: number[][]) { this.bx = new Float32Array(boxes.flat()); this.nBoxes = boxes.length; }
  query(a: number, b: number, c: number, d: number, e: number, f: number, out: number[]) { out.length = 0; for (let i = 0; i < this.nBoxes; i++) { const o = i * 6, x = this.bx; if (x[o] < d && x[o + 3] > a && x[o + 1] < e && x[o + 4] > b && x[o + 2] < f && x[o + 5] > c) out.push(i); } return out.length; }
  overlaps(a: number, b: number, c: number, d: number, e: number, f: number) { return this.query(a, b, c, d, e, f, []) > 0; }
  contain() { return false; } }
const p = new Player(new Mini([[-3, 0, -3, 3, 1.5, -2]]) as never); p.respawn(new THREE.Vector3(0,0,0),0);
for (let i=0;i<150;i++){ const t=i/60; p.update(1/60,{f:1,r:0,sprint:false,jump:t>0.7,jumpPressed:Math.abs(t-0.7)<1/60,crouch:false,crouchPressed:false,yaw:0,pitch:0}); if(i%6==0||p.mode!=="move") console.log(t.toFixed(2),p.mode,p.pos.y.toFixed(2),p.pos.z.toFixed(2),p.onGround);}
