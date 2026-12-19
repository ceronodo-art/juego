import "./harness";
import { World } from "../src/game/world";
import { setOpts } from "../src/game/opt";
(async () => {
  World.keepBuilder = !process.env.NOKEEP;
  setOpts({ prune: true });
  const w = new World(false, true);
  const t = performance.now();
  await w.build();
  console.log("ms", (performance.now() - t).toFixed(0), "stats", JSON.stringify(w.stats), "\ngen", JSON.stringify(w.genCounts), "\nprune", JSON.stringify(w.prune), "\nbuild", JSON.stringify(w.buildMs));
})();
