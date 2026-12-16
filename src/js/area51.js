// Rules of "Area 51 Army" (see public/builtin-variants.ini for the movement
// only version that Fairy-Stockfish can express). The special powers need
// state that Fairy-Stockfish does not have, so this module implements the whole
// variant in JavaScript behind the same interface as ffish.Board. The pages
// install it with install(ffish), which makes `new ffish.Board("area51", ...)`
// return an Area51Board.
//
// White plays the aliens, Black plays normal chess:
//   Clone    (C)  moves like a pawn; every capture leaves a copy where it
//                 stood; promotes like a pawn.
//   Maw      (M)  jumps like a knight. A capture swallows the piece (one at a
//                 time) instead of killing it. With a full belly it can spit
//                 it in any of the 8 directions: the first enemy hit is
//                 removed. The missile flies over own pieces and can never
//                 hit a king.
//   Watcher  (W)  moves like a bishop. When charged it fires along its four
//                 diagonals; the beam bounces once at the edge of the board
//                 and removes the first enemy piece it touches (never a king).
//                 Own pieces block the beam. After firing it needs 3 moves to
//                 recharge. While charged, a diagonal enemy is fired at
//                 instead of captured by moving, so a charged Watcher does
//                 not give check.
//   UFO      (U)  hovers above the board and is not a piece on the board. It
//                 flies up to two squares in any direction, but not over its
//                 own pieces. It abducts one enemy piece that is next to it or
//                 under it (automatically, at the end of every move: the piece
//                 that just moved if it can, else the most valuable one) and
//                 can drop it on an adjacent empty square, or the empty square
//                 under it, as a piece of its own side, but not next to or
//                 under an enemy UFO.
//   Egg      (E)  cannot move. Every enemy piece White removes (capture,
//                 laser or spit) cracks it; the third crack hatches the
//                 Overlord.
//   Overlord (O)  moves like a queen and a knight. After a capture it may move
//                 again (up to three moves in a turn). When its turn ends,
//                 every enemy piece touching it (except kings) changes sides,
//                 even one under a UFO. Such a piece then shares the square
//                 with its own UFO and moves freely.
//
// Move strings are like UCI: "e2e4", "e7e8q". Extra moves of the powers:
//   Watcher fire / Maw spit    from-square + square of the piece that is hit
//   UFO flight                 from-square + target square
//   UFO drop                   from-square + adjacent square + piece letter
//                              ("d4d4n" drops straight down)
//   End of an Overlord frenzy  "d3d3" (the pass move)
// The FEN has the usual six fields and a seventh with the hidden state.

export const VARIANT = "area51";
export const START_FEN =
  "rnbqkbnr/pppppppp/8/8/8/8/CCCCCCCC/UMWEKWMU w kq - 0 1";
// "Area 51 Mirror": both sides play the alien army. Black's aliens are written
// in lowercase in the FEN.
export const MIRROR_VARIANT = "area51mirror";
export const MIRROR_START_FEN =
  "umwekwmu/cccccccc/8/8/8/8/CCCCCCCC/UMWEKWMU w - - 0 1";
export const VARIANTS = [VARIANT, MIRROR_VARIANT];
export const isVariant = (name) => VARIANTS.includes(name);
export const startingFen = (name) =>
  name == MIRROR_VARIANT ? MIRROR_START_FEN : START_FEN;

const FILES = "abcdefgh";
const WHITE = "w";
const BLACK = "b";
const MAX_FRENZY_MOVES = 3;
const WATCHER_RECHARGE = 3;
const EGG_CRACKS = 3;
const VALUES = { P: 1, N: 3, B: 3, R: 5, Q: 9, C: 1, M: 3, W: 3, O: 12, E: 1 };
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

const file = (sq) => sq & 7;
const rank = (sq) => sq >> 3;
const at = (f, r) => (f < 0 || f > 7 || r < 0 || r > 7 ? -1 : f + 8 * r);
const squareName = (sq) => FILES[file(sq)] + (rank(sq) + 1);
const squareOf = (name) => at(FILES.indexOf(name[0]), parseInt(name[1]) - 1);
const other = (color) => (color == WHITE ? BLACK : WHITE);
const distance = (a, b) =>
  Math.max(Math.abs(file(a) - file(b)), Math.abs(rank(a) - rank(b)));

function piece(kind, color) {
  return { k: kind, c: color, belly: null, cd: 0, cracks: 0 };
}

function clonePiece(p) {
  return p ? { k: p.k, c: p.c, belly: p.belly, cd: p.cd, cracks: p.cracks } : p;
}

function cloneState(st) {
  return {
    g: st.g.map(clonePiece),
    ufos: st.ufos.map((u) => ({ sq: u.sq, cargo: u.cargo, c: u.c })),
    turn: st.turn,
    castle: { k: st.castle.k, q: st.castle.q },
    ep: st.ep,
    half: st.half,
    full: st.full,
    frenzy: st.frenzy ? { sq: st.frenzy.sq, left: st.frenzy.left } : null,
  };
}

// ---------------------------------------------------------------- FEN ----

function gridLetter(p) {
  let letter = p.k;
  if (p.k == "M") {
    letter = p.belly ? "Y" : "M";
  } else if (p.k == "W") {
    letter = p.cd > 0 ? "X" : "W";
  } else if (p.k == "E") {
    letter = ["E", "F", "G"][Math.min(p.cracks, 2)];
  }
  return p.c == WHITE ? letter : letter.toLowerCase();
}

// What a square shows: the UFO, or the piece under it for the side that is not
// the one moving (so that every piece can be selected by its owner).
// A UFO hovers above the board, so the piece under it is on the ground below.
// A piece under its own UFO (after mind control or a drop) is shown instead
// of the UFO; their moves are told apart by the move generator.
function ufoShown(st, sq) {
  const ufo = st.ufos.find((u) => u.sq == sq);
  const ground = st.g[sq];
  return (
    ufo != undefined && (!ground || (st.turn == ufo.c && ground.c != ufo.c))
  );
}

function displayLetter(st, sq) {
  const ufo = st.ufos.find((u) => u.sq == sq);
  const ground = st.g[sq];
  if (ufoShown(st, sq)) {
    const letter = ufo.cargo ? "V" : "U";
    return ufo.c == WHITE ? letter : letter.toLowerCase();
  }
  return ground ? gridLetter(ground) : "";
}

export function toFen(st) {
  const rows = [];
  for (let r = 7; r >= 0; r--) {
    let row = "";
    let empty = 0;
    for (let f = 0; f < 8; f++) {
      const letter = displayLetter(st, at(f, r));
      if (letter == "") {
        empty++;
      } else {
        row += (empty ? empty : "") + letter;
        empty = 0;
      }
    }
    rows.push(row + (empty ? empty : ""));
  }
  const castle = (st.castle.k ? "k" : "") + (st.castle.q ? "q" : "") || "-";
  const extras = [];
  // White's UFOs are "u", Black's "U".
  st.ufos.forEach((u) =>
    extras.push(
      (u.c == WHITE ? "u" : "U") + squareName(u.sq) + (u.cargo ? u.cargo : ""),
    ),
  );
  st.g.forEach((p, sq) => {
    if (!p) {
      return;
    }
    // A piece hidden under a UFO comes first, so its state below applies to it.
    if (ufoShown(st, sq)) {
      extras.push(
        "h" + squareName(sq) + (p.c == WHITE ? p.k : p.k.toLowerCase()),
      );
    }
    if (p.k == "M" && p.belly) {
      extras.push("m" + squareName(sq) + p.belly);
    }
    if (p.k == "W" && p.cd > 0) {
      extras.push("w" + squareName(sq) + p.cd);
    }
    if (p.k == "E" && p.cracks > 0) {
      extras.push("e" + squareName(sq) + p.cracks);
    }
  });
  if (st.frenzy) {
    extras.push("f" + squareName(st.frenzy.sq) + st.frenzy.left);
  }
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
  if (fields.length < 2) {
    return null;
  }
  const st = {
    g: new Array(64).fill(null),
    ufos: [],
    turn: fields[1] == "b" ? BLACK : WHITE,
    castle: { k: false, q: false },
    ep: -1,
    half: parseInt(fields[4]) || 0,
    full: parseInt(fields[5]) || 1,
    frenzy: null,
  };
  if (fields[1] != "w" && fields[1] != "b") {
    return null;
  }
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
      const sq = at(f, r);
      f++;
      const upper = ch.toUpperCase();
      const isWhite = ch == upper;
      const color = isWhite ? WHITE : BLACK;
      if ("UV".includes(upper)) {
        st.ufos.push({ sq: sq, cargo: upper == "V" ? "P" : null, c: color });
      } else if ("MYWXCOEFG".includes(upper)) {
        const p = piece(
          { Y: "M", X: "W", F: "E", G: "E" }[upper] || upper,
          color,
        );
        p.belly = upper == "Y" ? "P" : null;
        p.cd = upper == "X" ? WATCHER_RECHARGE - 1 : 0;
        p.cracks = upper == "F" ? 1 : upper == "G" ? 2 : 0;
        st.g[sq] = p;
      } else if ("PNBRQK".includes(upper)) {
        st.g[sq] = piece(upper, isWhite ? WHITE : BLACK);
      } else {
        return null;
      }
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
      const ufo = st.ufos.find((u) => u.sq == sq);
      switch (item[0]) {
        case "u":
        case "U": {
          const color = item[0] == "u" ? WHITE : BLACK;
          if (ufo) {
            ufo.cargo = rest || null;
            ufo.c = color;
          } else {
            st.ufos.push({ sq: sq, cargo: rest || null, c: color });
          }
          break;
        }
        case "m":
          if (st.g[sq]) {
            st.g[sq].belly = rest;
          }
          break;
        case "w":
          if (st.g[sq]) {
            st.g[sq].cd = parseInt(rest) || 0;
          }
          break;
        case "e":
          if (st.g[sq]) {
            st.g[sq].cracks = parseInt(rest) || 0;
          }
          break;
        case "h":
          st.g[sq] = piece(
            rest.toUpperCase(),
            rest == rest.toUpperCase() ? WHITE : BLACK,
          );
          break;
        case "f":
          st.frenzy = { sq: sq, left: parseInt(rest) || 1 };
          break;
        default:
          return null;
      }
    }
  }
  st.ufos.sort((a, b) => a.sq - b.sq);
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

function isPawnLike(p) {
  return p.k == "P" || p.k == "C";
}

// Whether a piece of `color` standing on `from` attacks `sq`.
function attacks(st, p, from, sq) {
  const df = file(sq) - file(from);
  const dr = rank(sq) - rank(from);
  const adf = Math.abs(df);
  const adr = Math.abs(dr);
  const clear = () => {
    const stepf = Math.sign(df);
    const stepr = Math.sign(dr);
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
  };
  const diagonal = adf == adr && adf > 0;
  const straight = (adf == 0) != (adr == 0);
  switch (p.k) {
    case "P":
    case "C":
      return adf == 1 && dr == (p.c == WHITE ? 1 : -1);
    case "N":
      return adf * adr == 2;
    case "M":
      return !p.belly && adf * adr == 2;
    case "B":
      return diagonal && clear();
    case "W":
      // A charged Watcher fires instead of capturing, and its beam never
      // harms a king, so only a recharging one threatens the king.
      return p.cd > 0 && diagonal && clear();
    case "R":
      return straight && clear();
    case "Q":
      return (diagonal || straight) && clear();
    case "O":
      return adf * adr == 2 || ((diagonal || straight) && clear());
    case "K":
      return Math.max(adf, adr) == 1;
    default:
      return false;
  }
}

function isAttacked(st, sq, by) {
  for (let i = 0; i < 64; i++) {
    const p = st.g[i];
    if (p && p.c == by && i != sq && attacks(st, p, i, sq)) {
      return true;
    }
  }
  return false;
}

function kingSquare(st, color) {
  return st.g.findIndex((p) => p && p.k == "K" && p.c == color);
}

export function inCheck(st, color) {
  const k = kingSquare(st, color);
  return k >= 0 && isAttacked(st, k, other(color));
}

// --------------------------------------------------- beams and missiles ---

// The squares a Watcher's beam touches in one direction: it bounces once at
// the edge of the board.
function beamSquares(from, df, dr) {
  const squares = [];
  let f = file(from);
  let r = rank(from);
  let bounced = false;
  for (;;) {
    let nf = f + df;
    let nr = r + dr;
    const offf = nf < 0 || nf > 7;
    const offr = nr < 0 || nr > 7;
    if (offf || offr) {
      if (bounced) {
        break;
      }
      bounced = true;
      if (offf) {
        df = -df;
      }
      if (offr) {
        dr = -dr;
      }
      // The beam touched the edge square and turns around it.
      nf = f + df;
      nr = r + dr;
      if (nf < 0 || nf > 7 || nr < 0 || nr > 7) {
        break;
      }
    }
    f = nf;
    r = nr;
    squares.push(at(f, r));
  }
  return squares;
}

// The first enemy piece in a list of squares, or -1. A king stops the line
// (it can never be hit) and so do own pieces, unless the line flies over them.
function firstEnemy(st, squares, color, overOwn) {
  for (const sq of squares) {
    const p = st.g[sq];
    if (!p || (p.c == color && overOwn)) {
      continue;
    }
    return p.c != color && p.k != "K" ? sq : -1;
  }
  return -1;
}

function straightLine(from, df, dr) {
  const squares = [];
  for (
    let f = file(from) + df, r = rank(from) + dr;
    at(f, r) >= 0;
    f += df, r += dr
  ) {
    squares.push(at(f, r));
  }
  return squares;
}

// ------------------------------------------------------ move generation ---

function pushStep(moves, st, from, to, extra) {
  moves.push(Object.assign({ type: "step", from: from, to: to }, extra));
}

function stepMoves(st, from, moves) {
  const p = st.g[from];
  const color = p.c;
  const blockedByUfo = (sq) => st.ufos.some((u) => u.sq == sq && u.c == color);
  const canLand = (sq) => {
    const t = st.g[sq];
    return !t && !blockedByUfo(sq);
  };
  const canCapture = (sq) => {
    const t = st.g[sq];
    return t && t.c != color && t.k != "K";
  };
  const slide = (dirs) => {
    for (const [df, dr] of dirs) {
      for (
        let f = file(from) + df, r = rank(from) + dr;
        at(f, r) >= 0;
        f += df, r += dr
      ) {
        const sq = at(f, r);
        if (st.g[sq]) {
          if (canCapture(sq) && !(p.k == "W" && p.cd == 0)) {
            pushStep(moves, st, from, sq, {});
          }
          break;
        }
        if (!blockedByUfo(sq)) {
          pushStep(moves, st, from, sq, {});
        }
      }
    }
  };
  const jump = (offsets) => {
    for (const [df, dr] of offsets) {
      const sq = at(file(from) + df, rank(from) + dr);
      if (sq < 0) {
        continue;
      }
      if (canLand(sq) || (canCapture(sq) && !(p.k == "M" && p.belly))) {
        pushStep(moves, st, from, sq, {});
      }
    }
  };
  switch (p.k) {
    case "B":
    case "W":
      slide(DIAGONAL);
      break;
    case "R":
      slide(ORTHOGONAL);
      break;
    case "Q":
      slide(ALL_DIRECTIONS);
      break;
    case "O":
      slide(ALL_DIRECTIONS);
      jump(KNIGHT);
      break;
    case "N":
    case "M":
      jump(KNIGHT);
      break;
    case "K":
      jump(ALL_DIRECTIONS);
      castleMoves(st, from, moves);
      break;
    case "P":
    case "C":
      pawnMoves(st, from, moves, canLand, canCapture);
      break;
    default:
      break;
  }
}

function pawnMoves(st, from, moves, canLand, canCapture) {
  const p = st.g[from];
  const dir = p.c == WHITE ? 1 : -1;
  const startRank = p.c == WHITE ? 1 : 6;
  const lastRank = p.c == WHITE ? 7 : 0;
  const add = (to, extra) => {
    if (rank(to) == lastRank) {
      ["q", "r", "b", "n"].forEach((c) =>
        pushStep(moves, st, from, to, Object.assign({ promo: c }, extra)),
      );
    } else {
      pushStep(moves, st, from, to, extra);
    }
  };
  const one = at(file(from), rank(from) + dir);
  if (one >= 0 && canLand(one)) {
    add(one, {});
    const two = at(file(from), rank(from) + 2 * dir);
    if (rank(from) == startRank && canLand(two)) {
      pushStep(moves, st, from, two, { double: true });
    }
  }
  for (const df of [-1, 1]) {
    const to = at(file(from) + df, rank(from) + dir);
    if (to < 0) {
      continue;
    }
    if (canCapture(to)) {
      add(to, {});
    } else if (to == st.ep && !st.g[to]) {
      const victim = at(file(to), rank(from));
      const v = st.g[victim];
      if (v && isPawnLike(v) && v.c != p.c) {
        add(to, { enPassant: victim });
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
    return r && r.k == "R" && r.c == BLACK;
  };
  const free = (names) => names.every((n) => !st.g[squareOf(n)]);
  const safe = (names) =>
    names.every((n) => !isAttacked(st, squareOf(n), WHITE));
  if (st.castle.k && rookAt("h8") && free(["f8", "g8"]) && safe(["f8", "g8"])) {
    pushStep(moves, st, from, squareOf("g8"), { castle: "k" });
  }
  if (
    st.castle.q &&
    rookAt("a8") &&
    free(["b8", "c8", "d8"]) &&
    safe(["d8", "c8"])
  ) {
    pushStep(moves, st, from, squareOf("c8"), { castle: "q" });
  }
}

function generate(st) {
  const moves = [];
  if (st.frenzy) {
    stepMoves(st, st.frenzy.sq, moves);
    moves.push({ type: "pass", from: st.frenzy.sq, to: st.frenzy.sq });
    return moves;
  }
  for (let sq = 0; sq < 64; sq++) {
    const p = st.g[sq];
    if (!p || p.c != st.turn) {
      continue;
    }
    stepMoves(st, sq, moves);
    if (p.k == "W" && p.cd == 0) {
      const victims = new Set();
      for (const [df, dr] of DIAGONAL) {
        const v = firstEnemy(st, beamSquares(sq, df, dr), p.c);
        if (v >= 0 && !victims.has(v)) {
          victims.add(v);
          moves.push({ type: "fire", from: sq, to: v });
        }
      }
    }
    if (p.k == "M" && p.belly) {
      const victims = new Set();
      for (const [df, dr] of ALL_DIRECTIONS) {
        const v = firstEnemy(st, straightLine(sq, df, dr), p.c, true);
        if (v >= 0 && !victims.has(v)) {
          victims.add(v);
          moves.push({ type: "spit", from: sq, to: v });
        }
      }
    }
  }
  for (let i = 0; i < st.ufos.length; i++) {
    const u = st.ufos[i];
    if (u.c != st.turn) {
      continue;
    }
    // No pawn on the first or last rank, and nothing in reach of an enemy UFO
    // (in Area 51 Mirror it would be abducted at once).
    const dropAllowed = (to) =>
      !(u.cargo == "P" && (rank(to) == 0 || rank(to) == 7)) &&
      !st.ufos.some((o) => o.c != u.c && distance(o.sq, to) <= 1);
    // Dropping straight down: "d4d4n", played with the Pass button.
    if (u.cargo && !st.g[u.sq] && dropAllowed(u.sq)) {
      moves.push({
        type: "drop",
        ufo: i,
        from: u.sq,
        to: u.sq,
        cargo: u.cargo,
      });
    }
    for (let f = file(u.sq) - 2; f <= file(u.sq) + 2; f++) {
      for (let r = rank(u.sq) - 2; r <= rank(u.sq) + 2; r++) {
        const to = at(f, r);
        if (to < 0 || to == u.sq || st.ufos.some((o) => o.sq == to)) {
          continue;
        }
        const ground = st.g[to];
        if (!ground || ground.c != u.c) {
          moves.push({ type: "fly", ufo: i, from: u.sq, to: to });
        }
        if (u.cargo && distance(u.sq, to) == 1 && !ground && dropAllowed(to)) {
          moves.push({
            type: "drop",
            ufo: i,
            from: u.sq,
            to: to,
            cargo: u.cargo,
          });
        }
      }
    }
  }
  return moves;
}

// -------------------------------------------------------- applying -------

function moveString(m) {
  let s = squareName(m.from) + squareName(m.to);
  if (m.promo) {
    s += m.promo;
  }
  if (m.type == "drop") {
    s += m.cargo.toLowerCase();
  }
  return s;
}

// The effects of the side that moved at the end of its turn: mind control by
// its Overlord, recharging of its Watchers and abductions by its UFOs.
function ownEffects(st, mover, info) {
  const overlord = info.overlord >= 0 ? st.g[info.overlord] : null;
  if (overlord && overlord.k == "O" && overlord.c == mover) {
    for (let sq = 0; sq < 64; sq++) {
      const p = st.g[sq];
      if (p && p.c != mover && p.k != "K" && distance(sq, info.overlord) == 1) {
        p.c = mover;
      }
    }
  }
  st.g.forEach((p) => {
    if (p && p.k == "W" && p.c == mover && p.cd > 0) {
      p.cd--;
    }
  });
  abduct(st, mover, info);
}

// Every empty UFO of `owner` abducts an enemy piece next to it or under it:
// the piece that just moved if it is in reach, else the most valuable one.
function abduct(st, owner, info) {
  for (const u of st.ufos) {
    if (u.c != owner || u.cargo) {
      continue;
    }
    let best = -1;
    for (let sq = 0; sq < 64; sq++) {
      const p = st.g[sq];
      if (!p || p.c == owner || p.k == "K" || distance(sq, u.sq) > 1) {
        continue;
      }
      if (
        best < 0 ||
        (best != info.last &&
          (sq == info.last || VALUES[p.k] > VALUES[st.g[best].k]))
      ) {
        best = sq;
      }
    }
    if (best >= 0) {
      u.cargo = st.g[best].k;
      st.g[best] = null;
    }
  }
}

// The rest of the turn: the other side's UFOs abduct, then the turn passes.
function finishTurn(st, mover, info) {
  abduct(st, other(mover), info);
  if (
    !st.g[squareOf("h8")] ||
    st.g[squareOf("h8")].k != "R" ||
    st.g[squareOf("h8")].c != BLACK
  ) {
    st.castle.k = false;
  }
  if (
    !st.g[squareOf("a8")] ||
    st.g[squareOf("a8")].k != "R" ||
    st.g[squareOf("a8")].c != BLACK
  ) {
    st.castle.q = false;
  }
  const king = st.g[squareOf("e8")];
  if (!king || king.k != "K" || king.c != BLACK) {
    st.castle.k = st.castle.q = false;
  }
  st.turn = other(mover);
  if (mover == BLACK) {
    st.full++;
  }
  st.frenzy = null;
}

// Every enemy piece a side removes (by capture, laser or spit) cracks its Egg.
function crackEggs(st, color) {
  st.g.forEach((e, sq) => {
    if (e && e.k == "E" && e.c == color) {
      e.cracks++;
      if (e.cracks >= EGG_CRACKS) {
        st.g[sq] = piece("O", color);
      }
    }
  });
}

// Plays a move on a copy of the state. Returns null if the move leaves the
// own king in check.
function play(st, m) {
  const ns = cloneState(st);
  const mover = st.turn;
  const info = { overlord: -1, last: m.type == "step" ? m.to : -1 };
  let capture = false;
  let reset = false;
  let continues = false;
  ns.ep = -1;
  switch (m.type) {
    case "step": {
      const p = ns.g[m.from];
      let target = ns.g[m.to];
      if (m.enPassant !== undefined) {
        target = ns.g[m.enPassant];
        ns.g[m.enPassant] = null;
      }
      capture = !!target;
      reset = capture || isPawnLike(p);
      if (target && p.k == "M") {
        p.belly = target.k;
      }
      ns.g[m.from] = null;
      ns.g[m.to] = p;
      if (p.k == "C" && capture) {
        ns.g[m.from] = piece("C", p.c);
      }
      if (m.promo) {
        const promoted = piece(m.promo.toUpperCase(), p.c);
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
      }
      if (p.k == "K" && p.c == BLACK) {
        ns.castle.k = ns.castle.q = false;
      }
      if (capture) {
        crackEggs(ns, mover);
      }
      if (p.k == "O") {
        info.overlord = m.to;
        if (capture) {
          const left = st.frenzy ? st.frenzy.left - 1 : MAX_FRENZY_MOVES - 1;
          if (left > 0) {
            continues = true;
            ns.frenzy = { sq: m.to, left: left };
          }
        }
      }
      break;
    }
    case "fire": {
      ns.g[m.to] = null;
      ns.g[m.from].cd = WATCHER_RECHARGE;
      reset = true;
      crackEggs(ns, mover);
      break;
    }
    case "spit": {
      ns.g[m.to] = null;
      ns.g[m.from].belly = null;
      reset = true;
      crackEggs(ns, mover);
      break;
    }
    case "fly": {
      ns.ufos[m.ufo].sq = m.to;
      break;
    }
    case "drop": {
      ns.ufos[m.ufo].cargo = null;
      ns.g[m.to] = piece(m.cargo, ns.ufos[m.ufo].c);
      reset = m.cargo == "P";
      break;
    }
    case "pass": {
      info.overlord = m.from;
      break;
    }
    default:
      return null;
  }
  ns.half = reset ? 0 : ns.half + 1;
  if (continues) {
    return inCheck(ns, mover) ? null : ns;
  }
  // The own king must be safe after the own effects (which may remove the
  // checking piece); the other side's abductions come after.
  ownEffects(ns, mover, info);
  if (inCheck(ns, mover)) {
    return null;
  }
  finishTurn(ns, mover, info);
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
  const ufo = m.type == "fly" || m.type == "drop";
  const letter = ufo
    ? "U"
    : p.k == "P" || p.k == "C"
      ? p.k == "C"
        ? "C"
        : ""
      : p.k;
  const from = squareName(m.from);
  const to = squareName(m.to);
  let san;
  switch (m.type) {
    case "fire":
      san = letter + from + "*" + to;
      break;
    case "spit":
      san = letter + from + ">" + to;
      break;
    case "fly":
      san = letter + from + "-" + to;
      break;
    case "drop":
      san = letter + from + "^" + to + "=" + m.cargo;
      break;
    case "pass":
      san = letter + from + "~";
      break;
    default: {
      if (m.castle) {
        san = m.castle == "k" ? "O-O" : "O-O-O";
        break;
      }
      const capture = st.g[m.to] || m.enPassant !== undefined;
      san = letter + from + (capture ? "x" : "-") + to;
      if (m.promo) {
        san += "=" + m.promo.toUpperCase();
      }
    }
  }
  if (!entry.next.frenzy) {
    if (inCheck(entry.next, entry.next.turn)) {
      san += legalMoves(entry.next).length == 0 ? "#" : "+";
    }
  }
  return san;
}

// What the squares hide: the piece under a UFO when the UFO is shown, or the
// UFO over a piece when the piece is shown. [{ square, letter, color }] with
// the piece letter and colour of the hidden thing, for a badge on the board.
export function hiddenMarkers(fen) {
  const st = parseFen(fen);
  if (!st) {
    return [];
  }
  const markers = [];
  for (const u of st.ufos) {
    const ground = st.g[u.sq];
    if (!ground) {
      continue;
    }
    const hidden = ufoShown(st, u.sq)
      ? { letter: gridLetter(ground), color: ground.c }
      : { letter: u.cargo ? "V" : "U", color: u.c };
    markers.push({
      square: squareName(u.sq),
      letter: hidden.letter.toLowerCase(),
      color: hidden.color == WHITE ? "white" : "black",
    });
  }
  return markers;
}

// ------------------------------------------------------------- engine -----

// The position as a normal chess engine sees it: no UFO, the Egg is a pawn.
// Used with Fairy-Stockfish's "area51" movement only variant.
export function toEngineFen(fen) {
  const st = parseFen(fen);
  if (!st) {
    return null;
  }
  const letters = { C: "P", M: "N", W: "B", E: "P", O: "O" };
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

export class Area51Board {
  constructor(fen, variant) {
    this.variantName = isVariant(variant) ? variant : VARIANT;
    this.history = [];
    this.moves = [];
    this.setFen(fen || startingFen(this.variantName));
  }

  setFen(fen) {
    const st = parseFen(fen);
    if (!st) {
      throw new Error("Invalid Area 51 FEN: " + fen);
    }
    this.start = st;
    this.state = st;
    this.history = [];
    this.moves = [];
    this.cache = null;
  }

  reset() {
    this.setFen(startingFen(this.variantName));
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
    const board = new Area51Board(toFen(this.state), this.variantName);
    const out = [];
    const list = String(moves)
      .split(/\s+/)
      .filter((m) => m != "");
    for (const move of list) {
      const san = board.sanMove(move);
      if (san == "" || !board.push(move)) {
        break;
      }
      const number =
        board.state.turn == BLACK ? board.state.full : board.state.full - 1;
      const wasWhite = board.state.turn == BLACK;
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
    const key = (st) =>
      toFen(st)
        .split(" ")
        .slice(0, 4)
        .concat(toFen(st).split(" ")[6])
        .join(" ");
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
        row.push(displayLetter(this.state, at(f, r)) || ".");
      }
      lines.push(row.join(" "));
    }
    return lines.join("\n");
  }
}

// Makes ffish.Board create an Area51Board for the variants.
export function install(ffish) {
  if (ffish.area51Installed) {
    return;
  }
  const NativeBoard = ffish.Board;
  const nativeStartingFen = ffish.startingFen;
  const nativeValidateFen = ffish.validateFen;
  ffish.Board = function (variant, fen, is960) {
    if (isVariant(variant)) {
      return new Area51Board(fen, variant);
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
      ? parseFen(fen)
        ? 1
        : -1
      : nativeValidateFen.call(ffish, fen, variant, ...rest);
  }, nativeValidateFen);
  ffish.area51Installed = true;
}
