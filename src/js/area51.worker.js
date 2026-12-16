// Worker of the Area 51 engine (area51Search.js), so that the page does not
// freeze while it thinks. Message: { id, fen, timeMs, history }, where history
// holds the FENs of the earlier positions; answer: { id, result }.
import { bestMove } from "./area51Search.js";

self.onmessage = (event) => {
  const { id, fen, timeMs, history } = event.data;
  let result = null;
  try {
    result = bestMove(fen, timeMs, 64, history);
  } catch (e) {
    console.error(e);
  }
  self.postMessage({ id: id, result: result });
};
