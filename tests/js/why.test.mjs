import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWhy, describeLoss, showWhy } from '../../static/why.js';
import { buildVerdict } from '../../static/coach.js';

const HANG_Q = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2';
const SCHOLAR = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 5 3';
const FORK = 'r3k2r/pp1p1ppp/8/3N4/8/8/PPPP1PPP/4K3 b kq - 0 1';
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const PIN = '4k3/3n3p/8/8/8/8/8/4KB2 b - - 0 1';

const why = (o) => buildWhy({ cls: 'blunder', ...o });

test('hanging piece: says which piece, who takes it, and the eval in words', () => {
  const w = why({ fenBefore: HANG_Q, uci: 'd8h4', loss: 900, beforeRes: { cp: -30, best: 'b8c6', pv: ['b8c6'] }, afterRes: { cp: 900, pv: ['f3h4'] } });
  assert.match(w.sentences[0], /Your queen on h4 is left hanging: White wins it with Nxh4\./);
  assert.match(w.text, /loses a queen/);
  assert.equal(w.kind, 'hangs-piece');
  assert.deepEqual(w.punish.moves, ['f3h4']);
  assert.ok(w.sentences.length <= 3);
});
test('fork: the reply attacks king and rook at once', () => {
  const w = why({ fenBefore: FORK, uci: 'h7h6', loss: 120, cls: 'mistake', beforeRes: { cp: 0, best: 'a8a7', pv: ['a8a7'] }, afterRes: { cp: 300, pv: ['d5c7', 'e8f8'] } });
  assert.equal(w.kind, 'fork');
  assert.match(w.sentences[0], /White plays Nc7\+, attacking your rook on a8 and king on e8 at once/);
});
test('mate threat: allows Qxf7#', () => {
  const w = why({ fenBefore: SCHOLAR, uci: 'g8f6', loss: 1000, beforeRes: { cp: 300, best: 'g7g6', pv: ['g7g6'] }, afterRes: { mate: 1, pv: ['h5f7'] } });
  assert.equal(w.kind, 'allows-mate');
  assert.match(w.sentences[0], /After Nf6, White plays Qxf7# and it is checkmate/);
  assert.match(w.text, /allows a forced checkmate/);
});
test('pin: the reply pins a piece to the king', () => {
  const w = why({ fenBefore: PIN, uci: 'h7h6', loss: 130, cls: 'mistake', beforeRes: { cp: 0, best: 'e8f8', pv: ['e8f8'] }, afterRes: { cp: 150, pv: ['f1b5'] } });
  assert.equal(w.kind, 'pin');
  assert.match(w.sentences[0], /White's Bb5 pins your knight on d7 to your king on e8/);
});
test('space / centre: no tactic, so the honest general reason; says what the better move does', () => {
  const w = why({ fenBefore: START, uci: 'a2a3', loss: 60, cls: 'inaccuracy', beforeRes: { cp: 30, best: 'd2d4', pv: ['d2d4', 'd7d5'] }, afterRes: { cp: -30, pv: ['d7d5', 'd2d4'] } });
  assert.equal(w.kind, null);
  assert.equal(w.sentences[0], 'a3 leaves the centre to Black.');
  assert.match(w.sentences[1], /d4 takes a share of the centre\./);
  assert.match(w.sentences[2], /a little worse/);
});
test('better move: wins a piece after the reply, with the engine line', () => {
  const FEN = '4k3/8/8/3q4/8/2N5/8/4K3 w - - 0 1';
  const w = why({ fenBefore: FEN, uci: 'e1e2', loss: 900, beforeRes: { cp: 900, best: 'c3d5', pv: ['c3d5'] }, afterRes: { cp: -100, pv: ['d5c3'] } });
  assert.match(w.text, /Nxd5 wins the queen on d5/);
});
test('nothing invented: no line, no tactic -> only the better move and the eval', () => {
  const w = why({ fenBefore: START, uci: 'h2h3', loss: 80, cls: 'inaccuracy', beforeRes: { cp: 30, best: 'g1f3', pv: ['g1f3'] }, afterRes: { cp: -50, pv: ['e7e5'] } });
  assert.equal(w.kind, null);
  assert.match(w.sentences[0], /Nf3 brings the knight into the game\./);
  assert.ok(!/fork|pin|hanging|checkmate/.test(w.text));
  assert.equal(w.punish, null);
});
test('good moves get no text', () => {
  assert.equal(why({ fenBefore: START, uci: 'e2e4', loss: 0, cls: 'good', beforeRes: { cp: 30, best: 'e2e4' }, afterRes: null }).text, '');
});
test('describeLoss words, never a bare number', () => {
  assert.equal(describeLoss(100), 'about a pawn worse');
  assert.equal(describeLoss(300), 'loses about a piece');
  assert.equal(describeLoss(900, { cp: 0 }, { mate: 3 }), 'allows a forced checkmate');
});
test('buildVerdict puts the why text in reason and keeps the old kind', () => {
  const v = buildVerdict({ fenBefore: HANG_Q, uci: 'd8h4', beforeRes: { cp: -30, best: 'b8c6', pv: ['b8c6'] }, afterRes: { cp: 900, pv: ['f3h4'] } });
  assert.equal(v.kind, 'hangs-piece');
  assert.match(v.reason, /left hanging/); assert.match(v.reason, /Nc6/);
  assert.deepEqual(v.why.punish.moves, ['f3h4']);
});
test('showWhy plays reply then better line through the hooks, then restores', async () => {
  const w = why({ fenBefore: HANG_Q, uci: 'd8h4', loss: 900, beforeRes: { cp: -30, best: 'b8c6', pv: ['b8c6', 'f1b5'] }, afterRes: { cp: 900, pv: ['f3h4'] } });
  const log = [];
  await new Promise((resolve) => showWhy(w, {
    setPosition: (fen, lm) => log.push(['pos', lm && lm.join('')]), setShapes: (s) => log.push(['arrow', s.map((x) => x.orig + x.dest + x.brush).join()]),
    restore: () => log.push(['restore']), onEnd: resolve,
  }, 5));
  const arrows = log.filter((l) => l[0] === 'arrow' && l[1]).map((l) => l[1]);
  assert.deepEqual(arrows, ['f3h4red', 'b8c6green', 'f1b5blue']);
  assert.deepEqual(log.at(-1), ['restore']);
});
test('an equal trade is not described as a hanging piece', () => {
  const F = 'r1bqkbnr/ppp2ppp/3p4/4n3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 1';
  const w = buildWhy({ cls: 'inaccuracy', fenBefore: F, uci: 'f3e5', loss: 60, beforeRes: { cp: 40, best: 'd2d4', pv: ['d2d4'] }, afterRes: { cp: -20, pv: ['d6e5', 'd2d4'] } });
  assert.notEqual(w.kind, 'hangs-piece'); assert.ok(!/hanging|wins your/.test(w.text), w.text);
});
