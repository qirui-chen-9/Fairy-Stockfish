// Rules of "Zombie Apocalypse" (see public/builtin-variants.ini for the
// movement only version that Fairy-Stockfish can express). Like Area 51 Army
// (area51.js), the powers need state that Fairy-Stockfish does not have, so
// this module implements the whole variant in JavaScript behind the same
// interface as ffish.Board. customVariants.js installs it.
//
// White plays the zombie horde (the final wave of the video), Black plays
// normal chess:
//   Frostbitten (F)  a pawn that sprints: it moves straight ahead one to three
//                    empty squares and captures diagonally like a pawn. It
//                    can headbutt the first enemy piece up to four squares
//                    ahead: the piece freezes solid, or shatters (is removed)
//                    if it was already frozen. The Frostbitten shatters on
//                    impact. A frozen piece can never move again. Promotes to
//                    a Stitcher, Scorched or Brute.
//   Stitcher    (H)  jumps like a knight. Its hook flies in a straight line
//                    (any of the 8 directions) and drags the first enemy piece
//                    two or three squares away to the square next to the
//                    Stitcher. The hooked piece is stuck for a turn, and on
//                    the next move any Stitcher next to it can bite it
//                    (removing it). The hook takes 4 moves to reload.
//   Scorched    (S)  moves like a bishop and leaves a trail of fire on the
//                    squares it left: an enemy piece that steps on it during
//                    the next turn catches fire. Its inferno sets the enemy
//                    pieces on the three squares in front of it on fire.
//                    A burning piece turns to ash after one more move of its
//                    side. The inferno takes 4 moves to recharge.
//   Brute       (T)  moves like a rook. When its charge is ready it can run in
//                    a straight line until it slams into an enemy piece,
//                    which is shoved back one square; if a piece is behind it
//                    both are smashed (removed), and a piece shoved off the
//                    board is gone. The Brute stops where it hit. The charge
//                    takes 3 moves to recharge.
//   Parasite    (X)  leaps exactly two squares in any direction (over
//                    anything) and never captures. Landing on an enemy piece
//                    it crawls inside: the piece becomes White's. After two
//                    moves inside its host it can burst out, leaping two
//                    squares to an empty square or into a new host; the old
//                    host withers away. If the host is captured, the
//                    parasite dies with it.
// Kings are never frozen, hooked, burnt, shoved, smashed or infested. Frozen
// and hooked pieces cannot move, so they do not give check.
//
// Move strings are like UCI: "e2e4", "e7e8t". Extra moves of the powers:
//   Headbutt         from-square + square of the piece that is hit
//   Hook             from-square + square of the piece that is hooked
//   Bite             from-square + square of the hooked piece
//   Inferno          from-square + square right in front of the Scorched
//   Charge           from-square + square of the piece that is hit + "c"
//   Parasite leap    from-square + target square
//   Burst            host square + target square + "x"
// The FEN has the usual six fields and a seventh with the hidden state.

export const VARIANT = "zombie";
export const START_FEN =
  "rnbqkbnr/pppppppp/8/8/8/8/FFFFFFFF/THSXKSHT w kq - 0 1";
export const VARIANTS = [VARIANT];
export const isVariant = (name) => VARIANTS.includes(name);
export const startingFen = () => START_FEN;

const FILES = "abcdefgh";
const WHITE = "w";
const BLACK = "b";
export const HOOK_RELOAD = 4;
export const INFERNO_RECHARGE = 4;
export const CHARGE_RECHARGE = 3;
export const PARASITE_BURST = 2;
const SPRINT = 3;
const HEADBUTT_REACH = 4;
const VALUES = {
  P: 1,
  N: 3,
  B: 3,
  R: 5,
  Q: 9,
  F: 1,
  H: 3,
  S: 3,
  T: 5,
  X: 3,
};
const KNIGHT = [
  [1, 2],
  [2, 1],
  [2, -1],
  [1, -2],
  [-1, -2],
  [-2, -1],
  [-2, 1],
  [-1, 2],
];
const DIAGONAL = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];
const ORTHOGONAL = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const ALL_DIRECTIONS = DIAGONAL.concat(ORTHOGONAL);
const LEAP = ALL_DIRECTIONS.map(([df, dr]) => [2 * df, 2 * dr]);
// Board letters of the zombies whose power is not ready.
const RESTING = { H: "L", S: "D", T: "U" };
const READY = { L: "H", D: "S", U: "T" };
const COOLDOWN = { H: HOOK_RELOAD, S: INFERNO_RECHARGE, T: CHARGE_RECHARGE };

const file = (sq) => sq & 7;
const rank = (sq) => sq >> 3;
const at = (f, r) => (f < 0 || f > 7 || r < 0 || r > 7 ? -1 : f + 8 * r);
const squareName = (sq) => FILES[file(sq)] + (rank(sq) + 1);
const squareOf = (name) => at(FILES.indexOf(name[0]), parseInt(name[1]) - 1);
const other = (color) => (color == WHITE ? BLACK : WHITE);
const forward = (color) => (color == WHITE ? 1 : -1);

// A piece: kind, colour, cooldown of its power, frozen, turns it stays
// hooked, turns until it burns to ash, and for a host the moves until its
// parasite can burst out (-1: no parasite inside).
function piece(kind, color) {
  return { k: kind, c: color, cd: 0, frozen: false, hook: 0, burn: 0, par: -1 };
}

// States share their pieces, which are never changed in place: a piece that
// changes is first replaced by a copy (`own`).
function own(st, sq) {
  const p = st.g[sq];
  const copy = {
    k: p.k,
    c: p.c,
    cd: p.cd,
    frozen: p.frozen,
    hook: p.hook,
    burn: p.burn,
    par: p.par,
  };
  st.g[sq] = copy;
  return copy;
}

function cloneState(st) {
  return {
    g: st.g.slice(),
    fire: st.fire.slice(),
    kings: st.kings,
    turn: st.turn,
    castle: { k: st.castle.k, q: st.castle.q },
    ep: st.ep,
    half: st.half,
    full: st.full,
  };
}

const isPawnLike = (p) => p.k == "P" || p.k == "F";
const canAct = (p) => !p.frozen && p.hook == 0;
// Whether a power can touch the piece.
const targetable = (p, color) => p && p.c != color && p.k != "K";

// ---------------------------------------------------------------- FEN ----

function gridLetter(p) {
  const letter = p.cd > 0 && RESTING[p.k] ? RESTING[p.k] : p.k;
  return p.c == WHITE ? letter : letter.toLowerCase();
}

export function toFen(st) {
  const rows = [];
  for (let r = 7; r >= 0; r--) {
    let row = "";
    let empty = 0;
    for (let f = 0; f < 8; f++) {
      const p = st.g[at(f, r)];
      if (!p) {
        empty++;
        continue;
      }
      row += (empty ? empty : "") + gridLetter(p);
      empty = 0;
    }
    rows.push(row + (empty ? empty : ""));
  }
  const castle = (st.castle.k ? "k" : "") + (st.castle.q ? "q" : "") || "-";
  const extras = [];
  st.g.forEach((p, sq) => {
    if (!p) {
      return;
    }
    const name = squareName(sq);
    if (p.cd > 0) {
      extras.push("c" + name + p.cd);
    }
    if (p.frozen) {
      extras.push("z" + name);
    }
    if (p.hook > 0) {
      extras.push("h" + name + p.hook);
    }
    if (p.burn > 0) {
      extras.push("b" + name + p.burn);
    }
    if (p.par >= 0) {
      extras.push("p" + name + p.par);
    }
  });
  st.fire.forEach((f) => extras.push("f" + squareName(f.sq) + f.c));
  return [
    rows.join("/"),
    st.turn,
    castle,
    st.ep >= 0 ? squareName(st.ep) : "-",
    st.half,
    st.full,
    extras.length ? extras.join(",") : "-",
  ].join(" ");
}

// Returns a state, or null when the FEN is not valid.
export function parseFen(fen) {
  const fields = String(fen).trim().split(/\s+/);
  if (fields.length < 2 || (fields[1] != "w" && fields[1] != "b")) {
    return null;
  }
  const st = {
    g: new Array(64).fill(null),
    fire: [],
    turn: fields[1],
    castle: { k: false, q: false },
    ep: -1,
    half: parseInt(fields[4]) || 0,
    full: parseInt(fields[5]) || 1,
  };
  const rows = fields[0].split("/");
  if (rows.length != 8) {
    return null;
  }
  for (let i = 0; i < 8; i++) {
    const r = 7 - i;
    let f = 0;
    for (const ch of rows[i]) {
      if (/[1-8]/.test(ch)) {
        f += parseInt(ch);
        continue;
      }
      if (f > 7) {
        return null;
      }
      const upper = ch.toUpperCase();
      if (!"PNBRQKFHSTXLDU".includes(upper)) {
        return null;
      }
      const p = piece(READY[upper] || upper, ch == upper ? WHITE : BLACK);
      // A resting zombie without a count in the seventh field has one more
      // move to wait.
      p.cd = READY[upper] ? 1 : 0;
      st.g[at(f, r)] = p;
      f++;
    }
    if (f != 8) {
      return null;
    }
  }
  const rights = fields[2] || "-";
  st.castle.k = rights.includes("k");
  st.castle.q = rights.includes("q");
  if (fields[3] && fields[3] != "-") {
    st.ep = squareOf(fields[3]);
  }
  if (fields[6] && fields[6] != "-") {
    for (const item of fields[6].split(",")) {
      const sq = squareOf(item.slice(1, 3));
      const rest = item.slice(3);
      if (sq < 0) {
        return null;
      }
      const p = st.g[sq];
      if (item[0] == "f") {
        st.fire.push({ sq: sq, c: rest == BLACK ? BLACK : WHITE });
        continue;
      }
      if (!p) {
        return null;
      }
      switch (item[0]) {
        case "c":
          p.cd = parseInt(rest) || 0;
          break;
        case "z":
          p.frozen = true;
          break;
        case "h":
          p.hook = parseInt(rest) || 0;
          break;
        case "b":
          p.burn = parseInt(rest) || 0;
          break;
        case "p":
          p.par = parseInt(rest) || 0;
          break;
        default:
          return null;
      }
    }
  }
  const kings = { w: 0, b: 0 };
  st.g.forEach((p) => {
    if (p && p.k == "K") {
      kings[p.c]++;
    }
  });
  if (kings.w != 1 || kings.b != 1) {
    return null;
  }
  return st;
}

// ---------------------------------------------------------- attacks -------

function clearBetween(st, from, sq) {
  const stepf = Math.sign(file(sq) - file(from));
  const stepr = Math.sign(rank(sq) - rank(from));
  for (
    let f = file(from) + stepf, r = rank(from) + stepr;
    f != file(sq) || r != rank(sq);
    f += stepf, r += stepr
  ) {
    if (st.g[at(f, r)]) {
      return false;
    }
  }
  return true;
}

// Whether the piece standing on `from` attacks `sq` (could capture there).
function attacks(st, p, from, sq) {
  if (!canAct(p)) {
    return false;
  }
  const df = file(sq) - file(from);
  const dr = rank(sq) - rank(from);
  const adf = Math.abs(df);
  const adr = Math.abs(dr);
  const diagonal = adf == adr && adf > 0;
  const straight = (adf == 0) != (adr == 0);
  switch (p.k) {
    case "P":
    case "F":
      return adf == 1 && dr == forward(p.c);
    case "N":
    case "H":
      return adf * adr == 2;
    case "B":
    case "S":
      return diagonal && clearBetween(st, from, sq);
    case "R":
    case "T":
      return straight && clearBetween(st, from, sq);
    case "Q":
      return (diagonal || straight) && clearBetween(st, from, sq);
    case "K":
      return Math.max(adf, adr) == 1;
    default:
      return false;
  }
}

// Whether a piece of `by` attacks `sq`; the same as asking `attacks` of
// every piece, but looking outwards from `sq`.
function isAttacked(st, sq, by) {
  const g = st.g;
  const f = file(sq);
  const r = rank(sq);
  const attacker = (s, kinds) => {
    const p = g[s];
    return p && p.c == by && kinds.includes(p.k) && canAct(p);
  };
  const pawnRank = r - forward(by);
  for (const df of [-1, 1]) {
    const s = at(f + df, pawnRank);
    if (s >= 0 && attacker(s, "PF")) {
      return true;
    }
  }
  for (const [df, dr] of KNIGHT) {
    const s = at(f + df, r + dr);
    if (s >= 0 && attacker(s, "NH")) {
      return true;
    }
  }
  for (const [df, dr] of ALL_DIRECTIONS) {
    const sliders = df != 0 && dr != 0 ? "BSQ" : "RTQ";
    for (let step = 1; ; step++) {
      const s = at(f + df * step, r + dr * step);
      if (s < 0) {
        break;
      }
      if (g[s]) {
        if (attacker(s, sliders) || (step == 1 && attacker(s, "K"))) {
          return true;
        }
        break;
      }
    }
  }
  return false;
}

// `st.kings` remembers where the kings were last seen, to look there first.
function kingSquare(st, color) {
  const seen = st.kings ? st.kings[color] : -1;
  const p = seen >= 0 ? st.g[seen] : null;
  if (p && p.k == "K" && p.c == color) {
    return seen;
  }
  for (let sq = 0; sq < 64; sq++) {
    const q = st.g[sq];
    if (q && q.k == "K" && q.c == color) {
      st.kings = Object.assign({}, st.kings, { [color]: sq });
      return sq;
    }
  }
  return -1;
}

export function inCheck(st, color) {
  const k = kingSquare(st, color);
  return k >= 0 && isAttacked(st, k, other(color));
}

// ------------------------------------------------------ move generation ---

function stepMoves(st, from, moves) {
  const p = st.g[from];
  const color = p.c;
  const canCapture = (sq) => targetable(st.g[sq], color);
  const add = (to, extra) =>
    moves.push(Object.assign({ type: "step", from: from, to: to }, extra));
  const slide = (dirs) => {
    for (const [df, dr] of dirs) {
      for (
        let f = file(from) + df, r = rank(from) + dr;
        at(f, r) >= 0;
        f += df, r += dr
      ) {
        const sq = at(f, r);
        if (st.g[sq]) {
          if (canCapture(sq)) {
            add(sq, {});
          }
          break;
        }
        add(sq, {});
      }
    }
  };
  const jump = (offsets) => {
    for (const [df, dr] of offsets) {
      const sq = at(file(from) + df, rank(from) + dr);
      if (sq >= 0 && (!st.g[sq] || canCapture(sq))) {
        add(sq, {});
      }
    }
  };
  switch (p.k) {
    case "B":
    case "S":
      slide(DIAGONAL);
      break;
    case "R":
    case "T":
      slide(ORTHOGONAL);
      break;
    case "Q":
      slide(ALL_DIRECTIONS);
      break;
    case "N":
    case "H":
      jump(KNIGHT);
      break;
    case "K":
      jump(ALL_DIRECTIONS);
      castleMoves(st, from, moves);
      break;
    case "P":
    case "F":
      pawnMoves(st, from, moves, add, canCapture);
      break;
    case "X":
      for (const [df, dr] of LEAP) {
        const sq = at(file(from) + df, rank(from) + dr);
        if (sq < 0) {
          continue;
        }
        if (!st.g[sq]) {
          add(sq, {});
        } else if (canCapture(sq)) {
          moves.push({ type: "infest", from: from, to: sq });
        }
      }
      break;
    default:
      break;
  }
}

function pawnMoves(st, from, moves, add, canCapture) {
  const p = st.g[from];
  const dir = forward(p.c);
  const lastRank = p.c == WHITE ? 7 : 0;
  const promotions = p.k == "F" ? ["t", "h", "s"] : ["q", "r", "b", "n"];
  const addPromoting = (to, extra) => {
    if (rank(to) == lastRank) {
      promotions.forEach((c) => add(to, Object.assign({ promo: c }, extra)));
    } else {
      add(to, extra);
    }
  };
  // How far it may run: a Frostbitten sprints, a pawn steps (two squares from
  // its first rank).
  const reach =
    p.k == "F" ? SPRINT : rank(from) == (p.c == WHITE ? 1 : 6) ? 2 : 1;
  for (let n = 1; n <= reach; n++) {
    const to = at(file(from), rank(from) + n * dir);
    if (to < 0 || st.g[to]) {
      break;
    }
    addPromoting(to, p.k == "P" && n == 2 ? { double: true } : {});
    if (rank(to) == lastRank) {
      break;
    }
  }
  for (const df of [-1, 1]) {
    const to = at(file(from) + df, rank(from) + dir);
    if (to < 0) {
      continue;
    }
    if (canCapture(to)) {
      addPromoting(to, {});
    } else if (to == st.ep && !st.g[to]) {
      const victim = at(file(to), rank(from));
      const v = st.g[victim];
      if (v && v.k == "P" && v.c != p.c) {
        addPromoting(to, { enPassant: victim });
      }
    }
  }
}

function castleMoves(st, from, moves) {
  const p = st.g[from];
  if (p.c != BLACK || from != squareOf("e8") || inCheck(st, BLACK)) {
    return;
  }
  const rookAt = (name) => {
    const r = st.g[squareOf(name)];
    return r && r.k == "R" && r.c == BLACK && canAct(r);
  };
  const free = (names) => names.every((n) => !st.g[squareOf(n)]);
  const safe = (names) =>
    names.every((n) => !isAttacked(st, squareOf(n), WHITE));
  if (st.castle.k && rookAt("h8") && free(["f8", "g8"]) && safe(["f8", "g8"])) {
    moves.push({
      type: "step",
      from: from,
      to: squareOf("g8"),
      castle: "k",
    });
  }
  if (
    st.castle.q &&
    rookAt("a8") &&
    free(["b8", "c8", "d8"]) &&
    safe(["d8", "c8"])
  ) {
    moves.push({
      type: "step",
      from: from,
      to: squareOf("c8"),
      castle: "q",
    });
  }
}

// The squares of a ray from `from`, up to `limit` squares.
function ray(from, df, dr, limit) {
  const squares = [];
  for (
    let f = file(from) + df, r = rank(from) + dr;
    at(f, r) >= 0 && squares.length < limit;
    f += df, r += dr
  ) {
    squares.push(at(f, r));
  }
  return squares;
}

// The first piece on a list of squares: { sq, index } or null.
function firstPiece(st, squares) {
  for (let i = 0; i < squares.length; i++) {
    if (st.g[squares[i]]) {
      return { sq: squares[i], index: i };
    }
  }
  return null;
}

// The squares in front of a Scorched: diagonally left, ahead, diagonally right.
function infernoSquares(from, color) {
  const r = rank(from) + forward(color);
  return [-1, 0, 1].map((df) => at(file(from) + df, r)).filter((sq) => sq >= 0);
}

function powerMoves(st, from, moves) {
  const p = st.g[from];
  const color = p.c;
  switch (p.k) {
    case "F": {
      const hit = firstPiece(st, ray(from, 0, forward(color), HEADBUTT_REACH));
      if (hit && targetable(st.g[hit.sq], color)) {
        moves.push({ type: "headbutt", from: from, to: hit.sq });
      }
      break;
    }
    case "H": {
      for (const [df, dr] of ALL_DIRECTIONS) {
        const squares = ray(from, df, dr, 3);
        const hit = firstPiece(st, squares);
        if (hit && hit.index >= 1 && targetable(st.g[hit.sq], color)) {
          if (p.cd == 0) {
            moves.push({
              type: "hook",
              from: from,
              to: hit.sq,
              land: squares[0],
            });
          }
        }
        const next = squares[0];
        if (next !== undefined) {
          const t = st.g[next];
          if (t && t.c != color && t.hook > 0) {
            moves.push({ type: "bite", from: from, to: next });
          }
        }
      }
      break;
    }
    case "S": {
      if (p.cd > 0) {
        break;
      }
      const ahead = at(file(from), rank(from) + forward(color));
      const victims = infernoSquares(from, color).filter((sq) =>
        targetable(st.g[sq], color),
      );
      if (ahead >= 0 && victims.length > 0) {
        moves.push({ type: "inferno", from: from, to: ahead });
      }
      break;
    }
    case "T": {
      if (p.cd > 0) {
        break;
      }
      for (const [df, dr] of ORTHOGONAL) {
        const squares = ray(from, df, dr, 8);
        const hit = firstPiece(st, squares);
        if (!hit || !targetable(st.g[hit.sq], color)) {
          continue;
        }
        moves.push({
          type: "charge",
          from: from,
          to: hit.sq,
          stop: hit.index > 0 ? squares[hit.index - 1] : from,
          behind: at(file(hit.sq) + df, rank(hit.sq) + dr),
        });
      }
      break;
    }
    default:
      break;
  }
  if (p.par == 0) {
    for (const [df, dr] of LEAP) {
      const sq = at(file(from) + df, rank(from) + dr);
      if (sq >= 0 && (!st.g[sq] || targetable(st.g[sq], color))) {
        moves.push({ type: "burst", from: from, to: sq });
      }
    }
  }
}

function generate(st) {
  const moves = [];
  for (let sq = 0; sq < 64; sq++) {
    const p = st.g[sq];
    if (!p || p.c != st.turn || !canAct(p)) {
      continue;
    }
    stepMoves(st, sq, moves);
    powerMoves(st, sq, moves);
  }
  return moves;
}

// -------------------------------------------------------- applying -------

function moveString(m) {
  let s = squareName(m.from) + squareName(m.to);
  if (m.promo) {
    s += m.promo;
  }
  if (m.type == "charge") {
    s += "c";
  }
  if (m.type == "burst") {
    s += "x";
  }
  return s;
}

// A piece that ends a move on the enemy's trail of fire catches fire. It burns
// to ash at the end of its side's next turn.
function stepOnFire(st, sq, mover) {
  const p = st.g[sq];
  if (
    p &&
    p.k != "K" &&
    p.burn == 0 &&
    st.fire.some((f) => f.sq == sq && f.c != p.c)
  ) {
    own(st, sq).burn = p.c == mover ? 2 : 1;
  }
}

// A parasite crawls into the piece on `sq`, which changes sides.
function infest(st, sq, color) {
  const host = own(st, sq);
  host.c = color;
  host.par = PARASITE_BURST;
  host.hook = 0;
}

// The end of `mover`'s turn: its powers recharge, its burning pieces turn to
// ash, the hooks it threw let go a turn later and the enemy's fire trails go
// out.
// The squares of a finished state with a piece whose cooldown, hook, fire or
// parasite still counts down. Kept on the state, which does not change.
function timerSquares(st) {
  if (!st.timers) {
    st.timers = [];
    for (let sq = 0; sq < 64; sq++) {
      const p = st.g[sq];
      if (p && (p.cd > 0 || p.par > 0 || p.burn > 0 || p.hook > 0)) {
        st.timers.push(sq);
      }
    }
  }
  return st.timers;
}

// `squares`: every square that can hold a piece with a timer, each once.
function finishTurn(st, mover, squares) {
  for (const sq of squares) {
    let p = st.g[sq];
    if (!p) {
      continue;
    }
    if (p.c == mover) {
      if (p.cd == 0 && p.par <= 0 && p.burn == 0) {
        continue;
      }
      p = own(st, sq);
      if (p.cd > 0) {
        p.cd--;
      }
      if (p.par > 0) {
        p.par--;
      }
      if (p.burn > 0) {
        p.burn--;
        if (p.burn == 0) {
          st.g[sq] = null;
        }
      }
    } else if (p.hook > 0) {
      own(st, sq).hook--;
    }
  }
  st.fire = st.fire.filter((f) => f.c == mover);
}

function updateCastling(st) {
  const blackRook = (name) => {
    const p = st.g[squareOf(name)];
    return p && p.k == "R" && p.c == BLACK;
  };
  if (!blackRook("h8")) {
    st.castle.k = false;
  }
  if (!blackRook("a8")) {
    st.castle.q = false;
  }
  const king = st.g[squareOf("e8")];
  if (!king || king.k != "K" || king.c != BLACK) {
    st.castle.k = st.castle.q = false;
  }
}

// Plays a move on a copy of the state. Returns null if the move leaves the
// own king in check.
function play(st, m) {
  const ns = cloneState(st);
  // The squares this move can change (the others keep their pieces).
  const touched = [m.from, m.to];
  const mover = st.turn;
  let reset = false;
  ns.ep = -1;
  switch (m.type) {
    case "step": {
      const p = ns.g[m.from];
      let target = ns.g[m.to];
      if (m.enPassant !== undefined) {
        target = ns.g[m.enPassant];
        ns.g[m.enPassant] = null;
      }
      reset = !!target || isPawnLike(p);
      ns.g[m.from] = null;
      ns.g[m.to] = p;
      if (m.promo) {
        const promoted = piece(m.promo.toUpperCase(), p.c);
        promoted.par = p.par;
        promoted.burn = p.burn;
        ns.g[m.to] = promoted;
      }
      if (m.double) {
        ns.ep = at(file(m.from), (rank(m.from) + rank(m.to)) / 2);
      }
      if (m.castle) {
        const row = rank(m.from);
        const rookFrom = at(m.castle == "k" ? 7 : 0, row);
        const rookTo = at(m.castle == "k" ? 5 : 3, row);
        ns.g[rookTo] = ns.g[rookFrom];
        ns.g[rookFrom] = null;
        touched.push(rookTo);
      }
      if (p.k == "K" && p.c == BLACK) {
        ns.castle.k = ns.castle.q = false;
      }
      // The Scorched sets the squares it left on fire.
      if (p.k == "S") {
        ns.fire = ns.fire.filter((f) => f.c != mover);
        const df = Math.sign(file(m.to) - file(m.from));
        const dr = Math.sign(rank(m.to) - rank(m.from));
        for (
          let sq = m.from;
          sq != m.to;
          sq = at(file(sq) + df, rank(sq) + dr)
        ) {
          ns.fire.push({ sq: sq, c: mover });
        }
      }
      stepOnFire(ns, m.to, mover);
      break;
    }
    case "headbutt": {
      const target = ns.g[m.to];
      ns.g[m.from] = null;
      if (target.frozen) {
        ns.g[m.to] = null;
      } else {
        own(ns, m.to).frozen = true;
      }
      reset = true;
      break;
    }
    case "hook": {
      const victim = ns.g[m.to];
      ns.g[m.to] = null;
      ns.g[m.land] = victim;
      own(ns, m.land).hook = 2;
      touched.push(m.land);
      own(ns, m.from).cd = HOOK_RELOAD;
      stepOnFire(ns, m.land, mover);
      break;
    }
    case "bite": {
      ns.g[m.to] = null;
      reset = true;
      break;
    }
    case "inferno": {
      for (const sq of infernoSquares(m.from, mover)) {
        const p = ns.g[sq];
        if (targetable(p, mover) && p.burn == 0) {
          own(ns, sq).burn = 1;
          touched.push(sq);
        }
      }
      own(ns, m.from).cd = INFERNO_RECHARGE;
      break;
    }
    case "charge": {
      const brute = ns.g[m.from];
      const victim = ns.g[m.to];
      ns.g[m.from] = null;
      ns.g[m.stop] = brute;
      own(ns, m.stop).cd = CHARGE_RECHARGE;
      touched.push(m.stop);
      ns.g[m.to] = null;
      if (m.behind >= 0) {
        const behind = ns.g[m.behind];
        if (!behind) {
          ns.g[m.behind] = victim;
          stepOnFire(ns, m.behind, mover);
          touched.push(m.behind);
        } else if (behind.k != "K") {
          ns.g[m.behind] = null;
        }
      }
      reset = true;
      break;
    }
    case "infest": {
      ns.g[m.from] = null;
      infest(ns, m.to, mover);
      reset = true;
      break;
    }
    case "burst": {
      ns.g[m.from] = null;
      if (ns.g[m.to]) {
        infest(ns, m.to, mover);
      } else {
        ns.g[m.to] = piece("X", mover);
      }
      reset = true;
      break;
    }
    default:
      return null;
  }
  ns.half = reset ? 0 : ns.half + 1;
  const squares = timerSquares(st).slice();
  for (const sq of touched) {
    if (!squares.includes(sq)) {
      squares.push(sq);
    }
  }
  finishTurn(ns, mover, squares);
  if (inCheck(ns, mover)) {
    return null;
  }
  updateCastling(ns);
  ns.turn = other(mover);
  if (mover == BLACK) {
    ns.full++;
  }
  return ns;
}

// Legal moves of a state: [{ s: "e2e4", m: move, next: state }].
export function legalMoves(st) {
  const result = [];
  const seen = new Set();
  for (const m of generate(st)) {
    const s = moveString(m);
    if (seen.has(s)) {
      continue;
    }
    const next = play(st, m);
    if (next) {
      seen.add(s);
      result.push({ s: s, m: m, next: next });
    }
  }
  return result;
}

// ------------------------------------------------------------ notation ----

function sanOf(st, entry) {
  const m = entry.m;
  const p = st.g[m.from];
  const letter = m.type == "burst" ? "X" : p.k == "P" ? "" : p.k;
  const from = squareName(m.from);
  const to = squareName(m.to);
  const marks = {
    headbutt: "*",
    hook: "~",
    bite: ":",
    inferno: "^",
    charge: "!",
    infest: ">",
    burst: ">",
  };
  let san;
  if (m.castle) {
    san = m.castle == "k" ? "O-O" : "O-O-O";
  } else if (marks[m.type]) {
    san = letter + from + marks[m.type] + to;
  } else {
    const capture = st.g[m.to] || m.enPassant !== undefined;
    san = letter + from + (capture ? "x" : "-") + to;
    if (m.promo) {
      san += "=" + m.promo.toUpperCase();
    }
  }
  if (inCheck(entry.next, entry.next.turn)) {
    san += legalMoves(entry.next).length == 0 ? "#" : "+";
  }
  return san;
}

// Badges for the state the pieces hide: { square, letter, color } with the
// letter of the badge piece: "i" frozen, "g" hooked, "j" burning or on fire,
// "x" a parasite inside.
export function hiddenMarkers(fen) {
  const st = parseFen(fen);
  if (!st) {
    return [];
  }
  const markers = [];
  const add = (sq, letter, color) =>
    markers.push({
      square: squareName(sq),
      letter: letter,
      color: color == WHITE ? "white" : "black",
    });
  st.g.forEach((p, sq) => {
    if (!p) {
      return;
    }
    if (p.par >= 0) {
      add(sq, "x", p.c);
    }
    if (p.frozen) {
      add(sq, "i", other(p.c));
    }
    if (p.hook > 0) {
      add(sq, "g", other(p.c));
    }
    if (p.burn > 0) {
      add(sq, "j", other(p.c));
    }
  });
  st.fire.forEach((f) => {
    if (!st.g[f.sq] || st.g[f.sq].burn == 0) {
      add(f.sq, "j", f.c);
    }
  });
  return markers;
}

// ------------------------------------------------------------- engine -----

// The position as a normal chess engine sees it: the zombies are the pieces
// whose moves they borrow, the Parasite is Fairy-Stockfish's custom piece of
// the "zombie" variant, and the powers are left out.
export function toEngineFen(fen) {
  const st = parseFen(fen);
  if (!st) {
    return null;
  }
  const letters = { F: "P", H: "N", S: "B", T: "R" };
  const rows = [];
  for (let r = 7; r >= 0; r--) {
    let row = "";
    let empty = 0;
    for (let f = 0; f < 8; f++) {
      const p = st.g[at(f, r)];
      if (!p) {
        empty++;
        continue;
      }
      let letter = letters[p.k] || p.k;
      letter = p.c == WHITE ? letter : letter.toLowerCase();
      row += (empty ? empty : "") + letter;
      empty = 0;
    }
    rows.push(row + (empty ? empty : ""));
  }
  return [
    rows.join("/"),
    st.turn,
    (st.castle.k ? "k" : "") + (st.castle.q ? "q" : "") || "-",
    st.ep >= 0 ? squareName(st.ep) : "-",
    st.half,
    st.full,
  ].join(" ");
}

// ------------------------------------------------------------- the board ---

export class ZombieBoard {
  constructor(fen, variant) {
    this.variantName = isVariant(variant) ? variant : VARIANT;
    this.history = [];
    this.moves = [];
    this.setFen(fen || START_FEN);
  }

  setFen(fen) {
    const st = parseFen(fen);
    if (!st) {
      throw new Error("Invalid Zombie Apocalypse FEN: " + fen);
    }
    this.state = st;
    this.history = [];
    this.moves = [];
    this.cache = null;
  }

  reset() {
    this.setFen(START_FEN);
  }

  variant() {
    return this.variantName;
  }

  is960() {
    return false;
  }

  delete() {}

  turn() {
    return this.state.turn == WHITE;
  }

  fen() {
    return toFen(this.state);
  }

  // FENs of the earlier positions of the game.
  historyFens() {
    return this.history.map((st) => toFen(st));
  }

  fullmoveNumber() {
    return this.state.full;
  }

  halfmoveClock() {
    return this.state.half;
  }

  gamePly() {
    return (this.state.full - 1) * 2 + (this.state.turn == BLACK ? 1 : 0);
  }

  legal() {
    if (!this.cache) {
      this.cache = legalMoves(this.state);
    }
    return this.cache;
  }

  legalMoves() {
    return this.legal()
      .map((e) => e.s)
      .join(" ");
  }

  legalMovesSan() {
    return this.legal()
      .map((e) => sanOf(this.state, e))
      .join(" ");
  }

  push(move) {
    const entry = this.legal().find((e) => e.s == String(move).trim());
    if (!entry) {
      return false;
    }
    this.history.push(this.state);
    this.moves.push(entry.s);
    this.state = entry.next;
    this.cache = null;
    return true;
  }

  pushMoves(moves) {
    const list = String(moves)
      .split(/\s+/)
      .filter((m) => m != "");
    for (const move of list) {
      if (!this.push(move)) {
        return false;
      }
    }
    return true;
  }

  pushSan(san) {
    const entry = this.legal().find(
      (e) =>
        sanOf(this.state, e).replace(/[+#]$/, "") == san.replace(/[+#]$/, ""),
    );
    return entry ? this.push(entry.s) : false;
  }

  pop() {
    if (this.history.length == 0) {
      return "";
    }
    this.state = this.history.pop();
    this.cache = null;
    return this.moves.pop();
  }

  moveStack() {
    return this.moves.join(" ");
  }

  sanMove(move) {
    const entry = this.legal().find((e) => e.s == String(move).trim());
    return entry ? sanOf(this.state, entry) : "";
  }

  variationSan(moves) {
    const board = new ZombieBoard(toFen(this.state), this.variantName);
    const out = [];
    const list = String(moves)
      .split(/\s+/)
      .filter((m) => m != "");
    for (const move of list) {
      const san = board.sanMove(move);
      if (san == "" || !board.push(move)) {
        break;
      }
      const wasWhite = board.state.turn == BLACK;
      const number = wasWhite ? board.state.full : board.state.full - 1;
      if (wasWhite || out.length == 0) {
        out.push(wasWhite ? number + "." : number + "...");
      }
      out.push(san);
    }
    return out.join(" ");
  }

  isCheck() {
    return inCheck(this.state, this.state.turn);
  }

  checkedPieces() {
    return this.isCheck()
      ? squareName(kingSquare(this.state, this.state.turn))
      : "";
  }

  isGameOver() {
    return this.result() != "*";
  }

  // Whether the position (with all hidden state) occurred three times.
  isRepetition() {
    const key = (st) => {
      const fields = toFen(st).split(" ");
      return fields.slice(0, 4).concat(fields[6]).join(" ");
    };
    const current = key(this.state);
    let count = 1;
    for (const st of this.history) {
      if (key(st) == current) {
        count++;
      }
    }
    return count >= 3;
  }

  result() {
    if (this.legal().length == 0) {
      if (this.isCheck()) {
        return this.state.turn == WHITE ? "0-1" : "1-0";
      }
      return "1/2-1/2";
    }
    if (this.state.half >= 100 || this.isRepetition()) {
      return "1/2-1/2";
    }
    return "*";
  }

  hasInsufficientMaterial() {
    return false;
  }

  pocket() {
    return "";
  }

  toString() {
    const lines = [];
    for (let r = 7; r >= 0; r--) {
      const row = [];
      for (let f = 0; f < 8; f++) {
        const p = this.state.g[at(f, r)];
        row.push(p ? gridLetter(p) : ".");
      }
      lines.push(row.join(" "));
    }
    return lines.join("\n");
  }
}

export { ZombieBoard as Board };
