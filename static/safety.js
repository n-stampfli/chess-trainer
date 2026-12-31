// Static safety checks on a position, with chess.js only (no engine): which pieces can the opponent win,
// and does a candidate move hang something or allow mate in one. One-ply exchange maths (a capture wins
// material if the victim is worth more than the capturing piece, or the square is not defended): good enough
// for "stop blundering" checks, not a substitute for the engine. Shared by Play (blunder check, slow mode),
// the drills and the coach.
import { Chess } from './vendor/chess.js';

export const VALUE = { p: 100, n: 300, b: 300, r: 500, q: 900, k: 0 };
const other = (c) => (c === 'w' ? 'b' : 'w');

// the same board with `color` to move (no en passant): lets us list the captures `color` could make now
function withTurn(fen, color) {
  const f = fen.split(' ');
  f[1] = color; f[3] = '-';
  return f.join(' ');
}

/** Pieces of `victim` ('w'|'b') that the other side can capture with a material gain.
 *  -> [{ sq, piece, by (from-square of the best capture), gain }] plus {sq: kingSquare, piece:'k', check:true} if `victim` is in check. */
export function threatened(fen, victim) {
  const out = new Map();
  let c;
  try { c = new Chess(withTurn(fen, other(victim))); } catch { return []; }
  for (const m of c.moves({ verbose: true })) {
    if (!m.captured || m.captured === 'k') continue;
    const after = new Chess(m.after);
    const recaptured = after.moves({ verbose: true }).some((x) => x.to === m.to && x.captured);
    const gain = VALUE[m.captured] - (recaptured ? VALUE[m.piece] : 0);
    if (gain > 0 && (!out.has(m.to) || out.get(m.to).gain < gain)) out.set(m.to, { sq: m.to, piece: m.captured, by: m.from, gain });
  }
  const list = [...out.values()].sort((a, b) => b.gain - a.gain || a.sq.localeCompare(b.sq));
  try {
    const v = new Chess(withTurn(fen, victim));
    if (v.inCheck()) {
      const board = v.board();
      for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
        const p = board[r][f];
        if (p && p.type === 'k' && p.color === victim) list.push({ sq: 'abcdefgh'[f] + (8 - r), piece: 'k', check: true, gain: 0 });
      }
    }
  } catch { /* position where the other king hangs: ignore */ }
  return list;
}

/** How free is the choice in this position (mover to move)? -> { legal: number of legal moves, allLose: every legal move lets the
 *  opponent mate in one (or there is just one move and it does) }. A warning about a move is pointless when legal === 1 or allLose. */
export function forcedness(fen) {
  const c = new Chess(fen);
  const moves = c.moves({ verbose: true });
  let lose = 0;
  for (const m of moves) {
    const t = new Chess(m.after);
    if (t.isCheckmate() || t.isGameOver()) continue;
    if (t.moves({ verbose: true }).some((x) => new Chess(x.after).isCheckmate())) lose++;
  }
  return { legal: moves.length, allLose: moves.length > 0 && lose === moves.length };
}

/** What does playing `uci` (from `fen`) leave exposed?
 *  -> { ok: false } if the move is illegal, else
 *  { ok, san, hangs: [pieces of the mover now capturable with gain], newlyHangs: those that were not before,
 *    allowsMate: bool, mateSan: opponent's mating move or null, capturedFree: value we took with a safe piece } */
export function checkMove(fen, uci) {
  const c = new Chess(fen);
  const mover = c.turn();
  const before = threatened(fen, mover).filter((t) => !t.check);
  let mv;
  try { mv = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { return { ok: false }; }
  // a capture already won material: the risk on the landing square is what can be lost there minus what was just taken
  // (NxN, BxN, RxR is an even trade, not a hanging piece; QxP into a pawn still is)
  const taken = mv.captured ? VALUE[mv.captured] : 0;
  const after = threatened(c.fen(), mover).filter((t) => !t.check)
    .map((t) => (t.sq === mv.to ? { ...t, gain: t.gain - taken } : t)).filter((t) => t.gain > 0);
  const beforeSq = new Set(before.map((t) => t.sq));
  // a piece that just moved keeps its identity: compare by square after the move, so map the moved piece's old square
  const hangs = after;
  const newlyHangs = after.filter((t) => !beforeSq.has(t.sq) || t.sq === mv.to);
  let mateSan = null;
  if (!c.isGameOver()) {
    for (const m of c.moves({ verbose: true })) {
      const t = new Chess(m.after);
      if (t.isCheckmate()) { mateSan = m.san; break; }
    }
  }
  const forced = new Chess(fen).moves().length === 1 || (mateSan !== null && forcedness(fen).allLose);   // no real choice: nothing to warn about
  return { ok: true, forced, san: mv.san, hangs, newlyHangs, allowsMate: mateSan !== null, mateSan, givesCheck: c.inCheck(), isCapture: !!mv.captured };
}

/** One line per question of the pre-move checklist, answered for the position BEFORE the player's move.
 *  -> { opponentLast: {san, from, to}|null, checks: [san], captures: [san], threats: [pieces of mover under threat] } */
export function checklist(fen, lastMoveUci) {
  const c = new Chess(fen);
  const mover = c.turn();
  const moves = c.moves({ verbose: true });
  return {
    checks: moves.filter((m) => m.san.includes('+') || m.san.includes('#')).map((m) => m.san),
    captures: moves.filter((m) => m.captured).map((m) => m.san),
    threats: threatened(fen, mover),
    lastMove: lastMoveUci ? { from: lastMoveUci.slice(0, 2), to: lastMoveUci.slice(2, 4) } : null,
  };
}
