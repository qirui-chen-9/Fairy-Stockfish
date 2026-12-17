// Variants whose rules fairyground implements in JavaScript, because
// Fairy-Stockfish cannot express their special powers: "Area 51 Army" and
// "Area 51 Mirror" (area51.js) and "Zombie Apocalypse" (zombie.js). Each
// module has a board class with the interface of ffish.Board, and the pages
// use this module to reach the one of the selected variant.

import * as area51 from "./area51.js";
import * as zombie from "./zombie.js";

const MODULES = [
  { rules: area51, Board: area51.Area51Board },
  { rules: zombie, Board: zombie.ZombieBoard },
];

const moduleOf = (variant) => MODULES.find((m) => m.rules.isVariant(variant));

export const isVariant = (variant) => moduleOf(variant) != undefined;

export const startingFen = (variant) =>
  moduleOf(variant).rules.startingFen(variant);

export function createBoard(variant, fen) {
  return new (moduleOf(variant).Board)(fen, variant);
}

export function parseFen(fen, variant) {
  const m = moduleOf(variant);
  return m ? m.rules.parseFen(fen) : null;
}

// The position as a normal chess engine sees it (only the moves of the pieces).
export function toEngineFen(fen, variant) {
  const m = moduleOf(variant);
  return m ? m.rules.toEngineFen(fen) : null;
}

// Badges for what the squares hide: [{ square, letter, color }].
export function hiddenMarkers(fen, variant) {
  const m = moduleOf(variant);
  return m && fen ? m.rules.hiddenMarkers(fen) : [];
}

// FENs of the earlier positions of a game on one of these boards.
export function historyFens(board) {
  const m = moduleOf(board.variant());
  return board.history.map((st) => m.rules.toFen(st));
}

// The name of the engine that knows the powers of the variant's pieces.
export function engineName(variant) {
  return zombie.isVariant(variant) ? "Zombie engine" : "Area 51 engine";
}

// Makes ffish.Board create the boards of these variants.
export function install(ffish) {
  if (ffish.customVariantsInstalled) {
    return;
  }
  const NativeBoard = ffish.Board;
  const nativeStartingFen = ffish.startingFen;
  const nativeValidateFen = ffish.validateFen;
  ffish.Board = function (variant, fen, is960) {
    if (isVariant(variant)) {
      return createBoard(variant, fen);
    }
    return new NativeBoard(variant, fen, is960);
  };
  ffish.Board.prototype = NativeBoard.prototype;
  // Embind functions find their overloads through their own property.
  const keepOverloads = (wrapper, native) => {
    wrapper.overloadTable = native.overloadTable;
    return wrapper;
  };
  ffish.startingFen = keepOverloads(function (variant, ...rest) {
    return isVariant(variant)
      ? startingFen(variant)
      : nativeStartingFen.call(ffish, variant, ...rest);
  }, nativeStartingFen);
  ffish.validateFen = keepOverloads(function (fen, variant, ...rest) {
    return isVariant(variant)
      ? parseFen(fen, variant)
        ? 1
        : -1
      : nativeValidateFen.call(ffish, fen, variant, ...rest);
  }, nativeValidateFen);
  ffish.customVariantsInstalled = true;
}
