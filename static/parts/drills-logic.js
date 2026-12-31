// Pure logic of the drills (no DOM): what is the truth in a position, which positions are clear enough to ask about,
// how an answer is scored, how a session of 10 behaves, and the numbers behind the progress chart.
// Everything here runs in node too (tests/js/drills*.test.mjs).
import { Chess } from '../vendor/chess.js';
import { threatened, checkMove, VALUE } from '../safety.js';

export const SET_SIZE = 10;
export const NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const other = (c) => (c === 'w' ? 'b' : 'w');
const withTurn = (fen, color) => { const f = fen.split(' '); f[1] = color; f[3] = '-'; return f.join(' '); };
const sideOf = (fen) => fen.split(' ')[1];

/** a seedable random generator (mulberry32), so tests are repeatable; the app passes Math.random */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function shuffled(list, rng = Math.random) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
export function san(fen, move) {
  try { return new Chess(fen).move({ from: move.slice(0, 2), to: move.slice(2, 4), promotion: move[4] }).san; } catch { return move; }
}
export const pawns = (cp) => (cp / 100).toFixed(1);

// ------------------------------------------------------------------ threat drills
/** Truth for "what does the last move threaten?" in a position where the player (side to move) is the victim.
 *  -> { clear, squares: sorted squares of the player's pieces under threat (+ king in check), threats, inCheck, reason } */
export function classifyThreat(fen) {
  let c;
  try { c = new Chess(fen); } catch { return { clear: false, squares: [], threats: [], reason: 'bad fen' }; }
  const victim = c.turn();
  if (c.moves().length === 0) return { clear: false, squares: [], threats: [], reason: 'game over' };
  const threats = threatened(fen, victim);
  const squares = threats.map((t) => t.sq).sort();
  const base = { squares, threats, inCheck: c.inCheck(), victim };
  if (squares.length > 4) return { ...base, clear: false, reason: 'too many' };
  if (!squares.length) {
    // "nothing" is only clear when the opponent has no even trade of pieces on offer either
    let t;
    try { t = new Chess(withTurn(fen, other(victim))); } catch { return { ...base, clear: false, reason: 'bad fen' }; }
    for (const m of t.moves({ verbose: true })) {
      if (!m.captured || m.captured === 'k') continue;
      if (VALUE[m.captured] >= 300) return { ...base, clear: false, reason: 'even trade' };
    }
  }
  return { ...base, clear: true, reason: squares.length ? 'threat' : 'nothing' };
}

/** Score a threat answer: the chosen squares must be exactly the threatened ones ('Nothing' = no squares). */
export function scoreThreat(truthSquares, picked) {
  const t = new Set(truthSquares), p = new Set(picked);
  const missed = [...t].filter((s) => !p.has(s)).sort();
  const wrong = [...p].filter((s) => !t.has(s)).sort();
  const hit = [...t].filter((s) => p.has(s)).sort();
  return { correct: !missed.length && !wrong.length, missed, wrong, hit };
}

/** One sentence that says what was threatened (or that nothing was). */
export function explainThreat(fen, truth) {
  const victim = sideOf(fen);
  if (!truth.squares.length) return 'Nothing of yours could be taken for free: every piece is safe, or defended well enough.';
  let t;
  try { t = new Chess(withTurn(fen, other(victim))); } catch { t = null; }
  const parts = truth.threats.map((x) => {
    if (x.check) return 'your king is in check';
    const by = t && t.get(x.by);
    return `the ${by ? NAMES[by.type] : 'enemy piece'} on ${x.by} can take your ${NAMES[x.piece]} on ${x.sq}`;
  });
  const s = parts.join('; ');
  return s.charAt(0).toUpperCase() + s.slice(1) + '.';
}
/** Arrows from each attacker to its victim, for the feedback board. */
export function threatArrows(truth) {
  return truth.threats.filter((x) => !x.check && x.by).map((x) => ({ orig: x.by, dest: x.sq, brush: 'red' }));
}

/** Pick `size` items for a set from the annotated pool (each item has .truth from classifyThreat): about 60% with
 *  threats, 40% "nothing"; fills from the other group when one is short; ambiguous positions never. */
export function selectThreatSet(pool, size = SET_SIZE, rng = Math.random, share = 0.6) {
  const clear = shuffled(pool.filter((i) => i.truth && i.truth.clear), rng);
  const hot = clear.filter((i) => i.truth.squares.length), cold = clear.filter((i) => !i.truth.squares.length);
  const wantHot = Math.round(size * share);
  const pick = hot.slice(0, wantHot).concat(cold.slice(0, size - wantHot));
  const left = hot.slice(wantHot).concat(cold.slice(size - wantHot));
  while (pick.length < size && left.length) pick.push(left.shift());
  return shuffled(pick, rng);
}

// ------------------------------------------------------------------ "is this move safe?"
const PIECE_LOSS = 300;   // a piece (or more) hanging; a lone pawn is too small to call it clearly
function toUci(m) { return m.from + m.to + (m.promotion || ''); }

/** Why would `uci` be a blunder in `fen`, by the static check? -> {kind:'mate'|'hang', text, arrows} or null. */
export function staticRefutation(fen, uci) {
  const r = checkMove(fen, uci);
  if (!r.ok) return null;
  if (r.allowsMate) {
    const after = new Chess(fen);
    after.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    const mate = after.moves({ verbose: true }).find((m) => m.san === r.mateSan);
    return { kind: 'mate', text: `after ${r.san} the opponent plays ${r.mateSan}, checkmate`,
      arrows: mate ? [{ orig: mate.from, dest: mate.to, brush: 'red' }] : [] };
  }
  const bad = r.newlyHangs.filter((t) => t.gain >= PIECE_LOSS).sort((a, b) => b.gain - a.gain)[0];
  if (bad) {
    const aft = new Chess(fen);
    aft.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    const f = aft.fen().split(' '); f[3] = '-';
    const by = new Chess(f.join(' ')).get(bad.by);
    return { kind: 'hang', text: `after ${r.san} your ${NAMES[bad.piece]} on ${bad.sq} can be taken by the ${by ? NAMES[by.type] : 'enemy piece'} on ${bad.by}`,
      arrows: [{ orig: bad.by, dest: bad.sq, brush: 'red' }] };
  }
  return null;
}

/** Is a move clearly safe by the static check? (no new hanging piece of any size, no mate in one, and nothing left hanging) */
export function staticSafe(fen, uci) {
  const r = checkMove(fen, uci);
  return r.ok && !r.allowsMate && r.hangs.length === 0;
}

/** A legal move in `fen` that the static check flags (hangs a piece or allows mate in one), or null. */
export function unsafeCandidate(fen, rng = Math.random, avoid = null) {
  const c = new Chess(fen);
  for (const m of shuffled(c.moves({ verbose: true }), rng)) {
    const u = toUci(m);
    if (u === avoid) continue;
    const ref = staticRefutation(fen, u);
    if (ref) return { move: u, ref };
  }
  return null;
}

/** Decide what to ask about one candidate item from the server and what the truth is.
 *  -> { clear: false } or { clear, key, label: 'safe'|'unsafe', move, text, arrows, source, fen, last, orientation } */
export function classifySafe(item, rng = Math.random) {
  const base = { source: item.source, fen: item.fen, last: item.last || null, orientation: sideOf(item.fen) === 'w' ? 'white' : 'black' };
  let c;
  try { c = new Chess(item.fen); } catch { return { clear: false }; }
  if (c.isGameOver()) return { clear: false };
  const legal = new Set(c.moves({ verbose: true }).map(toUci));
  if (item.source === 'engine') {
    if (!legal.has(item.move) || !legal.has(item.best)) return { clear: false };
    const bestSan = san(item.fen, item.best);
    if (item.hint === 'unsafe') {
      const ref = staticRefutation(item.fen, item.move);
      const arrows = [{ orig: item.best.slice(0, 2), dest: item.best.slice(2, 4), brush: 'green' }, ...(ref ? ref.arrows : [])];
      return { ...base, clear: true, key: item.key, label: 'unsafe', move: item.move, arrows,
        text: `The engine says this move lost ${pawns(item.loss)} pawns; better was ${bestSan}.${ref ? ' Look: ' + ref.text + '.' : ''}` };
    }
    // the engine's choice, offered as the safe one: skip it when the static check would object (a sacrifice)
    const r = checkMove(item.fen, item.best);
    if (!r.ok || r.allowsMate || r.newlyHangs.some((t) => t.gain >= PIECE_LOSS)) return { clear: false };
    const played = item.played ? san(item.fen, item.played) : null;
    return { ...base, clear: true, key: item.key, label: 'safe', move: item.best, arrows: [],
      text: `Safe: ${bestSan} is the engine's choice here.${played && item.loss ? ` In your game you played ${played}, which lost ${pawns(item.loss)} pawns.` : ''}` };
  }
  if (item.source === 'game') {          // a move he really played; label it by the static check, or skip when unclear
    if (!legal.has(item.move)) return { clear: false };
    const ref = staticRefutation(item.fen, item.move);
    if (ref) return { ...base, clear: true, key: item.key, label: 'unsafe', move: item.move, arrows: ref.arrows,
      text: `Loses material: ${ref.text}.` };
    if (staticSafe(item.fen, item.move)) return { ...base, clear: true, key: item.key, label: 'safe', move: item.move, arrows: [],
      text: `Safe: after ${san(item.fen, item.move)} nothing of yours can be taken and there is no mate in one.` };
    return { clear: false };
  }
  // puzzle: the solution move is the safe one; or make an unsafe candidate in the same position
  if (!legal.has(item.solution)) return { clear: false };
  if (rng() < 0.5) {
    const u = unsafeCandidate(item.fen, rng, item.solution);
    if (u) return { ...base, clear: true, key: item.key + '-u', label: 'unsafe', move: u.move, arrows: u.ref.arrows,
      text: `Loses material: ${u.ref.text}.` };
  }
  const r = checkMove(item.fen, item.solution);
  if (!r.ok || r.allowsMate || r.newlyHangs.some((t) => t.gain >= PIECE_LOSS)) return { clear: false };
  return { ...base, clear: true, key: item.key + '-s', label: 'safe', move: item.solution, arrows: [],
    text: `Safe: ${san(item.fen, item.solution)} is the winning move in this puzzle.` };
}

export function scoreSafe(label, answer) { return { correct: answer === label }; }

/** Lazily classify the pool until a balanced set is found: about half safe, half unsafe; gives up cleanly when short. */
export function selectSafeSet(pool, size = SET_SIZE, rng = Math.random) {
  const safe = [], unsafe = [], half = Math.ceil(size / 2);
  for (const item of shuffled(pool, rng)) {
    if (safe.length >= half && unsafe.length >= half) break;
    if (safe.length + unsafe.length >= size * 3) break;
    const q = classifySafe(item, rng);
    if (!q.clear) continue;
    const list = q.label === 'safe' ? safe : unsafe;
    if (list.length < half) list.push(q);
  }
  // if one group is short, fill from a second pass of whatever else classifies
  const out = safe.concat(unsafe);
  if (out.length < size) {
    const have = new Set(out.map((q) => q.key));
    for (const item of shuffled(pool, rng)) {
      if (out.length >= size) break;
      const q = classifySafe(item, rng);
      if (q.clear && !have.has(q.key)) { out.push(q); have.add(q.key); }
    }
  }
  return shuffled(out.slice(0, size), rng);
}

// ------------------------------------------------------------------ a session of one set
/** A queue of questions. A miss (or timeout) counts as wrong and the same question comes back `gap` questions later,
 *  once; the retry is for learning only and is not part of the score. */
export function makeSession(items, gap = 3) {
  const queue = items.map((item) => ({ item, retry: false }));
  const firsts = [];
  return {
    get current() { return queue[0] || null; },
    get done() { return queue.length === 0; },
    get remaining() { return queue.length; },
    /** record the answer to the current question; ms = time taken */
    answer(correct, ms) {
      const q = queue.shift();
      if (!q.retry) {
        firsts.push({ item: q.item, correct: !!correct, ms });
        if (!correct) queue.splice(Math.min(gap, queue.length), 0, { item: q.item, retry: true });
      }
      return q;
    },
    results: firsts,
    total: items.length,
    summary() { return summarize(firsts); },
  };
}
export function summarize(results) {
  const n = results.length, ok = results.filter((r) => r.correct).length;
  const ms = n ? Math.round(results.reduce((s, r) => s + r.ms, 0) / n) : 0;
  return { n, correct: ok, accuracy: n ? ok / n : 0, mean_ms: ms, missed: results.filter((r) => !r.correct).map((r) => r.item) };
}

/** seconds left on the countdown (never below 0) */
export const timeLeft = (startMs, nowMs, totalSec) => Math.max(0, totalSec - (nowMs - startMs) / 1000);

// ------------------------------------------------------------------ progress numbers
export function movingAverage(values, window = 5) {
  return values.map((_, i) => {
    const s = values.slice(Math.max(0, i - window + 1), i + 1);
    return s.reduce((a, b) => a + b, 0) / s.length;
  });
}
/** per analysed game: bad = blunders + mistakes (the moves that cost real material), with the moving average over games */
export function blunderSeries(games, window = 5) {
  const bad = games.map((g) => g.blunders + g.mistakes);
  const avg = movingAverage(bad, window);
  return games.map((g, i) => ({ ...g, bad: bad[i], avg: avg[i] }));
}
export function fmtSeconds(ms) { return (ms / 1000).toFixed(1) + ' s'; }
