// Worker of the engine that knows the special powers (area51Search.js), so
// that the page does not freeze while it thinks. Message:
// { id, variant, fen, timeMs, history }, where history holds the FENs of the
// earlier positions; answer: { id, result }.
import { bestMove, AREA51_RULES } from "./area51Search.js";
import { ZOMBIE_RULES } from "./zombieSearch.js";
import { isVariant as isZombie } from "./zombie.js";

self.onmessage = (event) => {
  const { id, variant, fen, timeMs, history } = event.data;
  const rules = isZombie(variant) ? ZOMBIE_RULES : AREA51_RULES;
  let result = null;
  try {
    result = bestMove(fen, timeMs, 64, history, rules);
  } catch (e) {
    console.error(e);
  }
  self.postMessage({ id: id, result: result });
};
