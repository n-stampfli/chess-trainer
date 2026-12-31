import test from 'node:test';
import assert from 'node:assert/strict';
import { buildVerdict, explainMove, summarize } from '../../static/coach.js';

const SCHOLAR = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 5 3';
const HANG_Q = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2';
const BACK = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1';
const FREE_Q = '4k3/8/8/3q4/8/2N5/8/4K3 w - - 0 1';
const BISHOP_ATT = '4k3/8/8/8/3p4/2B5/8/4K3 w - - 0 1';

test('the best move costs 0 and is good, no arrows', () => {
  const v = buildVerdict({ fenBefore: BACK, uci: 'a1a8', beforeRes: { mate: 1, best: 'a1a8' }, afterRes: null });
  assert.equal(v.class, 'good'); assert.equal(v.loss, 0); assert.deepEqual(v.arrows, []); assert.equal(v.kind, null);
});
test('a small loss is still good, 60 is an inaccuracy, 150 a mistake, 400 a blunder', () => {
  const f = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const cls = (loss) => buildVerdict({ fenBefore: f, uci: 'a2a3', beforeRes: { cp: 30, best: 'e2e4' }, afterRes: { cp: -(30 - loss) } }).class;
  assert.deepEqual([20, 60, 150, 400].map(cls), ['good', 'inaccuracy', 'mistake', 'blunder']);
});
test('hanging the queen: kind hangs-piece, names piece and square, red + green arrows', () => {
  const v = buildVerdict({ fenBefore: HANG_Q, uci: 'd8h4', beforeRes: { cp: -30, best: 'b8c6' }, afterRes: { cp: 900 } });
  assert.equal(v.class, 'blunder'); assert.equal(v.kind, 'hangs-piece');
  assert.match(v.reason, /queen on h4/); assert.equal(v.playedSan, 'Qh4'); assert.equal(v.bestSan, 'Nc6');
  assert.deepEqual(v.arrows, [{ orig: 'd8', dest: 'h4', brush: 'red' }, { orig: 'b8', dest: 'c6', brush: 'green' }]);
});
test('allowing Qxf7#: kind allows-mate with the mating move', () => {
  const v = buildVerdict({ fenBefore: SCHOLAR, uci: 'g8f6', beforeRes: { cp: 300, best: 'g7g6' }, afterRes: { mate: 1 } });
  assert.equal(v.kind, 'allows-mate'); assert.match(v.reason, /Qxf7#/); assert.equal(v.class, 'blunder');
});
test('missed mate in 1 and missed longer mate', () => {
  const v = buildVerdict({ fenBefore: BACK, uci: 'f2f3', beforeRes: { mate: 1, best: 'a1a8' }, afterRes: { cp: -100 } });
  assert.equal(v.kind, 'missed-mate'); assert.match(v.reason, /Ra8#/);
  const w = explainMove({ fenBefore: BACK, uci: 'f2f3', best: 'a1a8', beforeEv: { mate: 3 }, cls: 'blunder', loss: 900 });
  assert.match(w.reason, /mate in 3/);
});
test('missed capture of a free queen', () => {
  const v = buildVerdict({ fenBefore: FREE_Q, uci: 'e1e2', beforeRes: { cp: 900, best: 'c3d5' }, afterRes: { cp: -100 } });
  assert.equal(v.kind, 'missed-capture'); assert.match(v.reason, /Nxd5/); assert.match(v.reason, /queen on d5/);
});
test('missed threat: bishop already attacked by a pawn and left there', () => {
  const v = buildVerdict({ fenBefore: BISHOP_ATT, uci: 'e1e2', beforeRes: { cp: 100, best: 'c3d4' }, afterRes: { cp: 200 } });
  assert.equal(v.kind, 'missed-threat'); assert.match(v.reason, /bishop on c3/);
});
test('the attacked piece moving away is not a missed threat; a capture of a pawn is a missed capture', () => {
  const v = buildVerdict({ fenBefore: BISHOP_ATT, uci: 'c3b2', beforeRes: { cp: 100, best: 'c3d4' }, afterRes: { cp: -20 } });
  assert.equal(v.kind, 'missed-capture'); assert.match(v.reason, /Bxd4/);
});
test('a quiet worse move: kind other names the better move in SAN', () => {
  const f = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const v = buildVerdict({ fenBefore: f, uci: 'a2a3', beforeRes: { cp: 30, best: 'g1f3' }, afterRes: { cp: 40 } });
  assert.equal(v.kind, 'other'); assert.match(v.reason, /^Nf3 brings the knight into the game\. Compared with Nf3, a3 is /);
});
test('decided positions are not judged', () => {
  const v = buildVerdict({ fenBefore: FREE_Q, uci: 'e1e2', beforeRes: { cp: 900, best: 'c3d5' }, afterRes: { cp: -800 } });
  assert.equal(v.class, 'good');
});
test('illegal move throws', () => {
  assert.throws(() => buildVerdict({ fenBefore: BACK, uci: 'a1b3', beforeRes: { cp: 0, best: 'a1a8' }, afterRes: { cp: 0 } }));
});
test('summarize', () => {
  const s = summarize([
    { ply: 1, class: 'good', kind: null, loss: 0, takeback: false },
    { ply: 3, class: 'blunder', kind: 'hangs-piece', loss: 500, takeback: true },
    { ply: 5, class: 'mistake', kind: 'hangs-piece', loss: 150, takeback: true },
    { ply: 7, class: 'inaccuracy', kind: 'other', loss: 60, takeback: false },
  ]);
  assert.deepEqual([s.moves, s.good, s.inaccuracies, s.mistakes, s.blunders, s.takebacks], [4, 1, 1, 1, 1, 2]);
  assert.deepEqual(s.kinds, { 'hangs-piece': 2, other: 1 }); assert.equal(s.mostCommonKind, 'hangs-piece');
  assert.equal(s.text, 'You took back 2 moves; most often: leaving a piece hanging.');
  assert.equal(summarize([{ class: 'good' }]).text, 'No mistakes or blunders. Well played.');
  assert.equal(summarize([{ class: 'mistake', kind: 'missed-mate' }]).text, 'You made 1 mistake or blunder; most often: missing a checkmate.');
  assert.equal(summarize([]).mostCommonKind, null);
});

// ---- no warning when there was no real choice
import { Chess } from '../../static/vendor/chess.js';
import { forcedness, checkMove } from '../../static/safety.js';
const ONE = '7r/2n5/3kb1Bp/b2n4/PR3KP1/1q6/5N2/8 w - - 2 53';              // White has exactly one legal move, Ke4, and it walks into mate
const ALL = '3n4/4p3/pQ1p1k2/7p/PPrPpP1b/1b2K2q/1R5n/Rr6 w - - 12 55';     // 3 legal moves, every one allows mate in one
const SCHOLAR_F = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 5 3';
test('forced single legal move: never a warning, even if the engine scores it as a huge loss', () => {
  assert.equal(new Chess(ONE).moves().length, 1);
  const v = buildVerdict({ fenBefore: ONE, uci: 'f4e4', beforeRes: { cp: -300, best: 'f4e4' }, afterRes: { mate: 1 } });
  assert.equal(v.class, 'good'); assert.deepEqual(v.arrows, []);
  // even if a shallow engine named another best move: one legal move is never judged
  const w = buildVerdict({ fenBefore: ONE, uci: 'f4e4', beforeRes: { cp: 100, best: 'f4f5' }, afterRes: { mate: 1 } });
  assert.equal(w.class, 'good');
  assert.equal(checkMove(ONE, 'f4e4').forced, true);
});
test('static check: every legal move allows mate -> forced, no warning on any of them', () => {
  const f = forcedness(ALL);
  assert.deepEqual(f, { legal: 3, allLose: true });
  for (const m of new Chess(ALL).moves({ verbose: true })) assert.equal(checkMove(ALL, m.from + m.to + (m.promotion || '')).forced, true);
  const v = buildVerdict({ fenBefore: ALL, uci: 'e3e4', beforeRes: { cp: -600, best: 'e3d2' }, afterRes: { mate: 1 } });
  assert.equal(v.class, 'good'); assert.equal(v.kind, null); assert.equal(v.lost, true);
});
test('forced mate: the engine sees mate against the mover whatever he plays -> no mistake, one calm note', () => {
  const v = buildVerdict({ fenBefore: ALL, uci: 'e3e4', beforeRes: { mate: -2, best: 'e3d2' }, afterRes: { mate: 1 } });
  assert.equal(v.class, 'good'); assert.equal(v.lost, true); assert.match(v.reason, /Every move loses here/);
  assert.deepEqual(v.arrows, []);
});
test('mated in 2 vs mated in 3 (and in 1): getting mated sooner is not a blunder', () => {
  const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  for (const [before, after] of [[-3, 2], [-3, 1], [-2, 1], [-5, 4]]) {
    const v = buildVerdict({ fenBefore: START, uci: 'a2a3', beforeRes: { mate: before, best: 'e2e4' }, afterRes: { mate: after } });
    assert.equal(v.class, 'good', `mate ${before} -> ${after}`);
  }
});
test('control: a move that allows mate when others do not still warns', () => {
  const v = buildVerdict({ fenBefore: SCHOLAR_F, uci: 'g8f6', beforeRes: { cp: 300, best: 'g7g6' }, afterRes: { mate: 1 } });
  assert.equal(v.class, 'blunder'); assert.equal(v.kind, 'allows-mate'); assert.equal(v.lost, false);
  assert.equal(checkMove(SCHOLAR_F, 'g8f6').forced, false);
});
