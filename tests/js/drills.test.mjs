import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../../static/parts/drills-logic.js';

const SCHOLAR = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3'; // black to move; Nf6?? allows Qxf7#
const QUEEN_HANGS = '4k3/2p5/8/8/8/8/8/3QK3 w - - 0 1';                              // Qd7?? is taken by the king

// ---------- threat truth
test('an undefended queen attacked by a rook is the whole truth', () => {
  const t = L.classifyThreat('4k3/8/8/8/3q4/8/8/3RK3 b - - 0 1');
  assert.equal(t.clear, true);
  assert.deepEqual(t.squares, ['d4']);
  assert.match(L.explainThreat('4k3/8/8/8/3q4/8/8/3RK3 b - - 0 1', t), /rook on d1 can take your queen on d4/i);
  assert.deepEqual(L.threatArrows(t), [{ orig: 'd1', dest: 'd4', brush: 'red' }]);
});
test('a quiet position is a clear "nothing"', () => {
  const t = L.classifyThreat('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1');
  assert.deepEqual([t.clear, t.squares, t.reason], [true, [], 'nothing']);
  assert.match(L.explainThreat('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', t), /Nothing of yours/);
});
test('an even trade on offer makes "nothing" ambiguous, so it is not asked', () => {
  const t = L.classifyThreat('4k3/8/4p3/3n4/8/2N5/8/4K3 b - - 0 1');
  assert.deepEqual([t.clear, t.reason], [false, 'even trade']);
});
test('check makes the king a threatened square; checkmate and bad fens are not asked', () => {
  const t = L.classifyThreat('4k3/8/8/8/8/8/4r3/4K3 w - - 0 1');
  assert.deepEqual([t.clear, t.squares, t.inCheck], [true, ['e1'], true]);
  assert.match(L.explainThreat('4k3/8/8/8/8/8/4r3/4K3 w - - 0 1', t), /king is in check/);
  assert.equal(L.classifyThreat('R5k1/5ppp/8/8/8/8/8/6K1 b - - 0 1').clear, false);    // black is mated
  assert.equal(L.classifyThreat('garbage').clear, false);
});
test('a defended pawn is not a threat but an attacked loose one is', () => {
  assert.deepEqual(L.classifyThreat('4k3/8/4p3/3p4/8/2N5/8/4K3 b - - 0 1').squares, []);   // 300 for 100: a bad trade for white
  assert.deepEqual(L.classifyThreat('4k3/8/8/3p4/8/2N5/8/4K3 b - - 0 1').squares, ['d5']);
});

// ---------- scoring
test('a threat answer must be exactly the threatened squares', () => {
  assert.deepEqual(L.scoreThreat(['d4'], ['d4']), { correct: true, missed: [], wrong: [], hit: ['d4'] });
  assert.equal(L.scoreThreat(['d4', 'e5'], ['d4']).correct, false);
  assert.deepEqual(L.scoreThreat(['d4', 'e5'], ['d4']).missed, ['e5']);
  assert.deepEqual(L.scoreThreat(['d4'], ['d4', 'a1']).wrong, ['a1']);
  assert.equal(L.scoreThreat([], []).correct, true);        // "Nothing" on a quiet position
  assert.equal(L.scoreThreat(['d4'], []).correct, false);   // "Nothing" when something hangs
  assert.equal(L.scoreThreat([], ['d4']).correct, false);
});
test('safe answers are scored against the label', () => {
  assert.equal(L.scoreSafe('safe', 'safe').correct, true);
  assert.equal(L.scoreSafe('safe', 'unsafe').correct, false);
  assert.equal(L.scoreSafe('unsafe', 'safe').correct, false);
});

// ---------- choosing a set
function pool(nHot, nCold, nAmbiguous) {
  const mk = (i, truth) => ({ key: 'x' + i, fen: 'f' + i, truth });
  const items = [];
  for (let i = 0; i < nHot; i++) items.push(mk('h' + i, { clear: true, squares: ['d4'] }));
  for (let i = 0; i < nCold; i++) items.push(mk('c' + i, { clear: true, squares: [] }));
  for (let i = 0; i < nAmbiguous; i++) items.push(mk('a' + i, { clear: false, squares: [] }));
  return items;
}
test('a set is 6 with threats and 4 "nothing", never an ambiguous position', () => {
  for (let s = 1; s <= 20; s++) {
    const set = L.selectThreatSet(pool(30, 30, 30), 10, L.seeded(s));
    assert.equal(set.length, 10);
    assert.equal(set.filter((i) => i.truth.squares.length).length, 6);
    assert.ok(set.every((i) => i.truth.clear));
    assert.equal(new Set(set.map((i) => i.key)).size, 10);
  }
});
test('a short group is topped up from the other; too little gives a short set', () => {
  const set = L.selectThreatSet(pool(2, 30, 5), 10, L.seeded(3));
  assert.equal(set.length, 10);
  assert.equal(set.filter((i) => i.truth.squares.length).length, 2);
  assert.equal(L.selectThreatSet(pool(1, 1, 50), 10, L.seeded(3)).length, 2);
});

// ---------- the session
test('a miss comes back three questions later, once, and does not change the score', () => {
  const items = Array.from({ length: 5 }, (_, i) => ({ key: 'q' + i }));
  const s = L.makeSession(items);
  const seen = [];
  const plan = { q1: [false, true], q3: [false, false] };      // first answer, answer on retry
  const given = {};
  while (!s.done) {
    const cur = s.current;
    const k = cur.item.key;
    seen.push(k + (cur.retry ? '*' : ''));
    const [first, again] = plan[k] || [true];
    given[k] = (given[k] || 0) + 1;
    s.answer(cur.retry ? again : first, 1000);
  }
  assert.deepEqual(seen, ['q0', 'q1', 'q2', 'q3', 'q4', 'q1*', 'q3*']);
  assert.equal(s.total, 5);
  const sum = s.summary();
  assert.deepEqual([sum.n, sum.correct, sum.accuracy, sum.mean_ms], [5, 3, 0.6, 1000]);
  assert.deepEqual(sum.missed.map((i) => i.key), ['q1', 'q3']);
});
test('a miss near the end still comes back, at the end', () => {
  const s = L.makeSession([{ key: 'a' }, { key: 'b' }]);
  s.answer(true, 10); s.answer(false, 30);
  assert.equal(s.current.retry, true);
  s.answer(true, 5);
  assert.equal(s.done, true);
  assert.deepEqual([s.summary().n, s.summary().mean_ms], [2, 20]);
});
test('the countdown never goes below zero', () => {
  assert.equal(L.timeLeft(1000, 1000, 10), 10);
  assert.equal(L.timeLeft(1000, 6000, 10), 5);
  assert.equal(L.timeLeft(1000, 99000, 10), 0);
});

// ---------- safe questions
test('his own move that allows mate in one is unsafe, with the mating move as the arrow', () => {
  const q = L.classifySafe({ key: 'g1-5-c', source: 'game', fen: SCHOLAR, move: 'g8f6', hint: 'check' });
  assert.deepEqual([q.clear, q.label], [true, 'unsafe']);
  assert.deepEqual(q.arrows, [{ orig: 'h5', dest: 'f7', brush: 'red' }]);
  assert.match(q.text, /Qxf7#/);
  assert.equal(q.orientation, 'black');
});
test('a move that leaves a piece to be taken for free is unsafe, with the attacker arrow', () => {
  const q = L.classifySafe({ key: 'g1-5-c', source: 'game', fen: QUEEN_HANGS, move: 'd1d7', hint: 'check' });
  assert.deepEqual([q.clear, q.label], [true, 'unsafe']);
  assert.deepEqual(q.arrows, [{ orig: 'e8', dest: 'd7', brush: 'red' }]);
  assert.match(q.text, /queen on d7 can be taken by the king on e8/);
});
test('a quiet move is safe; a move that leaves a pawn hanging is not asked at all', () => {
  const s = L.classifySafe({ key: 'k', source: 'game', fen: QUEEN_HANGS, move: 'd1d2', hint: 'check' });
  assert.deepEqual([s.clear, s.label], [true, 'safe']);
  const fen = '4k3/8/3n4/8/4P3/8/8/3QK3 w - - 0 1';      // the e4 pawn is attacked by the knight and stays loose after Qd2
  const amb = L.classifySafe({ key: 'k2', source: 'game', fen, move: 'd1d2', hint: 'check' });
  assert.equal(amb.clear, false);                          // the pawn was already hanging: unclear label
});
test('an engine verdict reads "lost N pawns; better was X" and shows the best move', () => {
  const q = L.classifySafe({ key: 'g1-5-p', source: 'engine', fen: SCHOLAR, move: 'g8f6', best: 'g7g6', played: 'g8f6', loss: 880, hint: 'unsafe' });
  assert.deepEqual([q.clear, q.label], [true, 'unsafe']);
  assert.match(q.text, /^The engine says this move lost 8\.8 pawns; better was g6\./);
  assert.deepEqual(q.arrows[0], { orig: 'g7', dest: 'g6', brush: 'green' });
  assert.equal(q.arrows.length, 2);                        // plus the static refutation (Qxf7#)
});
test('an engine best move is safe, unless the static check objects (a sacrifice)', () => {
  const ok = L.classifySafe({ key: 'g1-5-b', source: 'engine', fen: SCHOLAR, move: 'g7g6', best: 'g7g6', played: 'g8f6', loss: 880, hint: 'safe' });
  assert.deepEqual([ok.clear, ok.label, ok.move], [true, 'safe', 'g7g6']);
  assert.match(ok.text, /In your game you played Nf6, which lost 8\.8 pawns/);
  const sac = L.classifySafe({ key: 'z', source: 'engine', fen: QUEEN_HANGS, move: 'd1d7', best: 'd1d7', played: 'd1d2', loss: 300, hint: 'safe' });
  assert.equal(sac.clear, false);
});
test('puzzle positions give either the solution (safe) or a flagged move (unsafe)', () => {
  const item = { key: 'pAbc', source: 'puzzle', fen: SCHOLAR, solution: 'g7g6', move: 'g7g6', hint: 'puzzle' };
  const safe = L.classifySafe(item, () => 0.9);
  assert.deepEqual([safe.label, safe.key, safe.move], ['safe', 'pAbc-s', 'g7g6']);
  const unsafe = L.classifySafe(item, L.seeded(5).bind(null) && (() => 0.1));
  assert.deepEqual([unsafe.label, unsafe.key], ['unsafe', 'pAbc-u']);
  assert.notEqual(unsafe.move, 'g7g6');
  assert.ok(L.staticRefutation(item.fen, unsafe.move), 'the chosen unsafe move really is flagged');
  assert.equal(L.classifySafe({ ...item, solution: 'a1a1' }, () => 0.9).clear, false);   // illegal solution: not asked
});
test('a safe set is balanced and made of clear questions', () => {
  const items = [];
  for (let i = 0; i < 12; i++) items.push({ key: 'gu' + i, source: 'game', fen: SCHOLAR, move: 'g8f6', hint: 'check' });
  for (let i = 0; i < 12; i++) items.push({ key: 'gs' + i, source: 'game', fen: SCHOLAR, move: 'g7g6', hint: 'check' });
  const set = L.selectSafeSet(items, 10, L.seeded(9));
  assert.equal(set.length, 10);
  assert.equal(set.filter((q) => q.label === 'safe').length, 5);
  assert.ok(set.every((q) => q.clear && q.arrows !== undefined));
});

// ---------- progress numbers
test('moving average and the blunder series', () => {
  assert.deepEqual(L.movingAverage([2, 4, 6], 2), [2, 3, 5]);
  assert.deepEqual(L.movingAverage([], 5), []);
  const s = L.blunderSeries([{ blunders: 1, mistakes: 1 }, { blunders: 0, mistakes: 0 }, { blunders: 2, mistakes: 2 }], 2);
  assert.deepEqual(s.map((g) => [g.bad, g.avg]), [[2, 2], [0, 1], [4, 2]]);
});
