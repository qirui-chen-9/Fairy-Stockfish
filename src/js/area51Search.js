// A small search engine for the variants with special powers that
// Fairy-Stockfish cannot express (see customVariants.js). It is an alpha-beta
// search with iterative deepening and a quiescence search, using the move
// generator of the variant's rules and an evaluation that knows the powers.
// This file has the evaluation of "Area 51 Army" and "Area 51 Mirror";
// zombieSearch.js has the one of "Zombie Apocalypse". It runs in a worker
// (area51.worker.js).

import { parseFen, legalMoves, inCheck } from "./area51.js";

const MATE = 100000;
const INFINITE = 1000000;
const QUIESCENCE_DEPTH = 4;

// Piece values in centipawns.
const VALUE = { P: 100, N: 300, B: 320, R: 500, Q: 900, K: 0 };
const ALIEN = {
  C: 100, // Clone: a pawn that multiplies
  M: 320, // Maw
  W: 340, // Watcher
  O: 1100, // Overlord: queen + knight with frenzy and mind control
  E: 150, // Egg, more with every crack
};
const UFO = 350;
const LOADED_MAW = 60; // a full belly is a missile
const CHARGED_WATCHER = 40;
const EGG_CRACK = 250;
const CARGO_SHARE = 0.8; // a carried piece comes back as White's

const file = (sq) => sq & 7;
const rank = (sq) => sq >> 3;
const centre = (sq) =>
  3.5 - Math.max(Math.abs(file(sq) - 3.5), Math.abs(rank(sq) - 3.5));

function pieceValue(p) {
  if (!ALIEN[p.k]) {
    return VALUE[p.k];
  }
  switch (p.k) {
    case "M":
      return ALIEN.M + (p.belly ? LOADED_MAW : 0);
    case "W":
      return ALIEN.W + (p.cd == 0 ? CHARGED_WATCHER : 0);
    case "E":
      return ALIEN.E + EGG_CRACK * p.cracks;
    default:
      return ALIEN[p.k];
  }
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
    if (p.k == "P" || p.k == "C") {
      // Pawns gain value as they advance.
      v += 6 * (p.c == "w" ? rank(sq) - 1 : 6 - rank(sq));
    } else if (p.k != "K" && p.k != "E") {
      v += 6 * centre(sq);
    }
    score += p.c == "w" ? v : -v;
  }
  for (const u of st.ufos) {
    let v = UFO + 6 * centre(u.sq);
    if (u.cargo) {
      v += CARGO_SHARE * (VALUE[u.cargo] || 0);
    }
    score += u.c == "w" ? v : -v;
  }
  return score;
}

function evaluate(st) {
  const score = evaluateWhite(st);
  return st.turn == "w" ? score : -score;
}

// Moves that change the material: captures, lasers, spits, drops and the
// effects at the end of a turn (abduction, mind control, hatching).
function materialOf(st) {
  let n = 0;
  for (const p of st.g) {
    if (p) {
      n += p.c == "w" ? pieceValue(p) : -pieceValue(p);
    }
  }
  for (const u of st.ufos) {
    if (u.cargo) {
      n += u.c == "w" ? 1 : -1;
    }
  }
  return n;
}

// What the search needs to know about a variant: its rules (parseFen,
// legalMoves, inCheck), the evaluation of a state for the side to move, the
// material balance for White (to order the moves) and a key of a state.
export const AREA51_RULES = {
  parseFen: parseFen,
  legalMoves: legalMoves,
  inCheck: inCheck,
  evaluate: evaluate,
  materialOf: materialOf,
  keyOf: keyOf,
};

export class Search {
  constructor(rules) {
    this.rules = rules || AREA51_RULES;
    this.nodes = 0;
    this.deadline = 0;
    this.stopped = false;
    this.table = new Map();
    // Positions of the game so far and of the line being searched. Going back
    // to one of them is scored as a draw, so the side that is ahead avoids
    // repeating (the game is drawn by threefold repetition).
    this.seen = new Set();
    this.path = [];
  }

  timeUp() {
    if ((this.nodes & 255) == 0 && Date.now() > this.deadline) {
      this.stopped = true;
    }
    return this.stopped;
  }

  // The moves with their material gain for the side that moves (captures,
  // lasers, spits, drops, abductions, mind control, hatching), best first.
  ordered(st, entries, best) {
    const before = this.rules.materialOf(st);
    const sign = st.turn == "w" ? 1 : -1;
    return entries
      .map((e) => {
        const gain = sign * (this.rules.materialOf(e.next) - before);
        return { e: e, gain: gain, key: e.s == best ? INFINITE : gain };
      })
      .sort((a, b) => b.key - a.key);
  }

  // The value of a child state from the point of view of `st`'s side. The
  // side moves again during an Overlord frenzy.
  child(st, next, depth, alpha, beta, ply, quiet) {
    const key = this.rules.keyOf(next);
    if (this.seen.has(key) || this.path.includes(key)) {
      return 0;
    }
    this.path.push(key);
    let v;
    if (next.turn == st.turn) {
      v = quiet
        ? this.quiesce(next, alpha, beta, ply + 1, quiet - 1)
        : this.negamax(next, depth, alpha, beta, ply + 1);
    } else {
      v = -(quiet
        ? this.quiesce(next, -beta, -alpha, ply + 1, quiet - 1)
        : this.negamax(next, depth, -beta, -alpha, ply + 1));
    }
    this.path.pop();
    return v;
  }

  quiesce(st, alpha, beta, ply, left) {
    this.nodes++;
    // Standing pat is good enough: no need to make the moves, unless the side
    // to move is in check (and may be mated).
    const early = this.rules.evaluate(st);
    if (early >= beta && !this.rules.inCheck(st, st.turn)) {
      return early;
    }
    const entries = this.rules.legalMoves(st);
    if (entries.length == 0) {
      return this.rules.inCheck(st, st.turn) ? -MATE + ply : 0;
    }
    const standPat = this.rules.evaluate(st);
    if (left <= 0 || this.timeUp()) {
      return standPat;
    }
    if (standPat >= beta) {
      return standPat;
    }
    if (standPat > alpha) {
      alpha = standPat;
    }
    for (const { e, gain } of this.ordered(st, entries, null)) {
      if (gain <= 0 && e.next.turn != st.turn) {
        continue;
      }
      const v = this.child(st, e.next, 0, alpha, beta, ply, left);
      if (this.stopped) {
        return alpha;
      }
      if (v >= beta) {
        return v;
      }
      if (v > alpha) {
        alpha = v;
      }
    }
    return alpha;
  }

  negamax(st, depth, alpha, beta, ply) {
    if (depth <= 0) {
      return this.quiesce(st, alpha, beta, ply, QUIESCENCE_DEPTH);
    }
    this.nodes++;
    if (this.timeUp()) {
      return 0;
    }
    if (st.half >= 100) {
      return 0;
    }
    const entries = this.rules.legalMoves(st);
    if (entries.length == 0) {
      return this.rules.inCheck(st, st.turn) ? -MATE + ply : 0;
    }
    const key = this.rules.keyOf(st);
    const known = this.table.get(key);
    let best = -INFINITE;
    let bestMove = known ? known.move : null;
    for (const { e } of this.ordered(st, entries, bestMove)) {
      const v = this.child(st, e.next, depth - 1, alpha, beta, ply, 0);
      if (this.stopped) {
        return best > -INFINITE ? best : 0;
      }
      if (v > best) {
        best = v;
        bestMove = e.s;
      }
      if (v > alpha) {
        alpha = v;
      }
      if (alpha >= beta) {
        break;
      }
    }
    this.table.set(key, { move: bestMove, depth: depth });
    return best;
  }

  // Returns { move, score, depth, nodes } for the side to move. `history`
  // holds the FENs of the earlier positions of the game.
  run(fen, timeMs, maxDepth, history) {
    const rules = this.rules;
    const st = rules.parseFen(fen);
    if (!st) {
      return null;
    }
    this.seen = new Set();
    for (const earlier of history || []) {
      const past = rules.parseFen(earlier);
      if (past) {
        this.seen.add(rules.keyOf(past));
      }
    }
    this.path = [rules.keyOf(st)];
    const entries = rules.legalMoves(st);
    if (entries.length == 0) {
      return null;
    }
    this.nodes = 0;
    this.stopped = false;
    this.deadline = Date.now() + timeMs;
    let result = { move: entries[0].s, score: 0, depth: 0, nodes: 0 };
    if (entries.length == 1) {
      return result;
    }
    for (let depth = 1; depth <= maxDepth; depth++) {
      let alpha = -INFINITE;
      let bestMove = null;
      let bestScore = -INFINITE;
      const known = this.table.get(rules.keyOf(st));
      for (const { e } of this.ordered(
        st,
        entries,
        known ? known.move : result.move,
      )) {
        const v = this.child(st, e.next, depth - 1, alpha, INFINITE, 0, 0);
        if (this.stopped) {
          break;
        }
        if (v > bestScore) {
          bestScore = v;
          bestMove = e.s;
        }
        if (v > alpha) {
          alpha = v;
        }
      }
      if (this.stopped && bestMove == null) {
        break;
      }
      // A partly searched depth still has a valid best move when it was
      // searched first (it is the best move of the previous depth).
      result = {
        move: bestMove,
        score: bestScore,
        depth: this.stopped ? depth - 1 : depth,
        nodes: this.nodes,
      };
      this.table.set(rules.keyOf(st), { move: bestMove, depth: depth });
      if (this.stopped || Math.abs(bestScore) > MATE - 1000) {
        break;
      }
    }
    return result;
  }
}

function keyOf(st) {
  let key = st.turn + (st.frenzy ? "f" + st.frenzy.sq + st.frenzy.left : "");
  for (let sq = 0; sq < 64; sq++) {
    const p = st.g[sq];
    key += p ? p.c + p.k + (p.belly || "") + p.cd + p.cracks : ".";
  }
  for (const u of st.ufos) {
    key += u.c + u.sq + (u.cargo || "");
  }
  return key + st.ep + (st.castle.k ? "k" : "") + (st.castle.q ? "q" : "");
}

export function bestMove(fen, timeMs, maxDepth, history, rules) {
  return new Search(rules).run(fen, timeMs, maxDepth || 64, history);
}
