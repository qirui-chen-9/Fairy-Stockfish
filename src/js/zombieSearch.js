// The evaluation of "Zombie Apocalypse" (zombie.js) for the search engine of
// area51Search.js, which plays it as the "Zombie engine".

import { parseFen, legalMoves, inCheck } from "./zombie.js";

// Piece values in centipawns.
const VALUE = {
  P: 100,
  N: 300,
  B: 320,
  R: 500,
  Q: 900,
  K: 0,
  F: 110, // Frostbitten: a sprinting pawn that can freeze or shatter
  H: 330, // Stitcher
  S: 340, // Scorched
  T: 520, // Brute
  X: 300, // Parasite
};
const READY = { H: 40, S: 40, T: 40 }; // a power that is ready
const HOST = 80; // a parasite inside its host, worth more once it can burst
const FROZEN_SHARE = 0.35; // a frozen piece cannot move and shatters next
const HOOKED_SHARE = 0.5; // a hooked piece is bitten next unless saved
const BURNING_SHARE = 0.15; // a burning piece turns to ash

const file = (sq) => sq & 7;
const rank = (sq) => sq >> 3;
const centre = (sq) =>
  3.5 - Math.max(Math.abs(file(sq) - 3.5), Math.abs(rank(sq) - 3.5));

function pieceValue(p) {
  let v = VALUE[p.k];
  if (READY[p.k] && p.cd == 0) {
    v += READY[p.k];
  }
  if (p.par >= 0) {
    v += HOST + (p.par == 0 ? 20 : 0);
  }
  if (p.k == "K") {
    return 0;
  }
  if (p.burn > 0) {
    return v * BURNING_SHARE;
  }
  if (p.frozen) {
    return v * FROZEN_SHARE;
  }
  if (p.hook > 0) {
    return v * HOOKED_SHARE;
  }
  return v;
}

// Evaluation in centipawns from White's point of view.
function evaluateWhite(st) {
  let score = 0;
  for (let sq = 0; sq < 64; sq++) {
    const p = st.g[sq];
    if (!p) {
      continue;
    }
    let v = pieceValue(p);
    if (p.k == "P" || p.k == "F") {
      // Pawns gain value as they advance.
      v += 6 * (p.c == "w" ? rank(sq) - 1 : 6 - rank(sq));
    } else if (p.k != "K" && !p.frozen) {
      v += 6 * centre(sq);
    }
    score += p.c == "w" ? v : -v;
  }
  return score;
}

function evaluate(st) {
  const score = evaluateWhite(st);
  return st.turn == "w" ? score : -score;
}

// The material balance for White, to find the moves that change it. It is
// kept on the state, which does not change once it is made.
function materialOf(st) {
  if (st.material !== undefined) {
    return st.material;
  }
  let n = 0;
  for (const p of st.g) {
    if (p) {
      n += p.c == "w" ? pieceValue(p) : -pieceValue(p);
    }
  }
  st.material = n;
  return n;
}

function keyOf(st) {
  let key = st.turn;
  for (let sq = 0; sq < 64; sq++) {
    const p = st.g[sq];
    key += p
      ? p.c + p.k + p.cd + (p.frozen ? "z" : "") + p.hook + p.burn + p.par
      : ".";
  }
  for (const f of st.fire) {
    key += "f" + f.sq + f.c;
  }
  return key + st.ep + (st.castle.k ? "k" : "") + (st.castle.q ? "q" : "");
}

export const ZOMBIE_RULES = {
  parseFen: parseFen,
  legalMoves: legalMoves,
  inCheck: inCheck,
  evaluate: evaluate,
  materialOf: materialOf,
  keyOf: keyOf,
};
