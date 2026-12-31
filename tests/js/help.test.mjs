import test from 'node:test';
import assert from 'node:assert/strict';
import { helpMax, pickIdea, helpShapes } from '../../static/help.js';

const idea = (fen, best, extra = {}) => pickIdea({ fen, best, ...extra });

test('a piece of yours is attacked', () => {
  const i = idea('4k3/8/8/3p4/4B3/8/8/4K3 w - - 0 30', 'e4f3');
  assert.equal(i.kind, 'attacked'); assert.equal(i.text, 'Your bishop on e4 is under attack.');
});
test('the opponent threatens mate if you pass (engine pass result)', () => {
  const i = idea('3r2k1/5ppp/8/8/8/8/5PPP/6K1 w - - 0 30', 'h2h3', { passRes: { best: 'd8d1', mate: 1 } });
  assert.equal(i.kind, 'threat'); assert.match(i.text, /threatening checkmate/);
});
test('a capture that wins material', () => {
  const i = idea('4k3/8/8/3q4/8/2N5/8/4K3 w - - 0 30', 'c3d5');
  assert.equal(i.kind, 'wins-material'); assert.equal(i.text, 'You can win the queen on d5.');
});
test('undeveloped pieces in the opening; castling when development is done', () => {
  const a = idea('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2', 'g1f3');
  assert.equal(a.kind, 'develop'); assert.match(a.text, /4 of your knights and bishops/);
  const b = idea('r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R w KQkq - 6 5', 'e1g1');
  assert.equal(b.kind, 'castle');
});
test('quiet position: the engine plan in words, no tactics invented', () => {
  const i = idea('4k3/8/8/8/8/8/4Q3/4K3 w - - 0 30', 'e2d3');
  assert.equal(i.kind, 'plan'); assert.equal(i.text, 'Improve your queen: aim it towards the centre.');
  assert.ok(!/attack|win|threat/.test(i.text));
});
test('middlegame: rook to an open file', () => {
  const i = idea('4k3/pp3ppp/8/8/8/8/PP3PPP/R3K3 w - - 0 20', 'a1d1');
  assert.equal(i.kind, 'rook-file'); assert.equal(i.text, 'Put a rook on the open d-file.');
});
test('middlegame: a pawn break that opens lines', () => {
  const i = idea('r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P1B2/2P1PN2/PP1N1PPP/R2QKB1R w KQ - 0 15', 'e3e4');
  assert.equal(i.kind, 'pawn-break'); assert.match(i.text, /pawn break \(e4\)/);
});
test('middlegame: a weak enemy pawn to attack', () => {
  const i = idea('4k3/8/p7/8/4N3/8/8/4K3 w - - 0 30', 'e4c5');
  assert.equal(i.kind, 'weak-pawn'); assert.match(i.text, /pawn on a6 is weak \(isolated\)/);
});
test('middlegame: attack a king that is short of defenders', () => {
  const i = idea('6k1/6pp/8/8/8/5N2/5PPP/3QR1K1 w - - 0 25', 'e1e8');
  assert.equal(i.kind, 'king-attack'); assert.match(i.text, /few defenders/);
});
test('middlegame: trade when ahead, avoid trades when behind', () => {
  const a = idea('3rk3/8/8/3q4/8/8/8/RR1QK3 w - - 0 30', 'd1d5', { pv: ['d1d5', 'd8d5'] });
  assert.equal(a.kind, 'trade');
  const b = idea('1r2k1r1/8/8/8/8/8/8/R3K3 w - - 0 30', 'a1a2');
  assert.equal(b.kind, 'avoid-trade');
});
test('middlegame: improve the least mobile minor piece', () => {
  const i = idea('4k3/8/8/8/8/8/PPPP4/RN2K3 w - - 0 30', 'b1c3');
  assert.equal(i.kind, 'worst-piece'); assert.match(i.text, /knight on b1 is doing little/);
});
test('an idea is never against the engine: a tempting but different idea is skipped', () => {
  // the bishop on e4 is attacked, but the engine prefers Bxd5 ... which also leaves e4: agrees; with a move elsewhere it must not be used
  const i = idea('4k3/8/8/3p4/4B3/8/8/R3K3 w - - 0 30', 'a1a7');
  assert.notEqual(i.kind, 'attacked');
});
test('only one legal move: says so; check: deal with it', () => {
  const f = idea('7r/2n5/3kb1Bp/b2n4/PR3KP1/1q6/5N2/8 w - - 2 53', 'f4e4');
  assert.equal(f.kind, 'forced'); assert.match(f.text, /only one legal move: Ke4/);
  const c = idea('4k3/8/8/8/8/8/4r3/4K3 w - - 0 30', 'e1e2');
  assert.equal(c.kind, 'check');
});
test('levels: 1 shows nothing on the board, 2 the piece only, 3 the move', () => {
  const i = idea('4k3/8/8/8/8/8/4Q3/4K3 w - - 0 30', 'e2d3');
  assert.deepEqual(helpShapes(i, 1), []);
  assert.deepEqual(helpShapes(i, 2), [{ orig: 'e2', brush: 'green' }]);
  assert.deepEqual(helpShapes(i, 3), [{ orig: 'e2', dest: 'd3', brush: 'green' }]);
});
test('no best move (empty or illegal): level 3 is never offered', () => {
  const fen = '4k3/8/8/8/8/8/4Q3/4K3 w - - 0 30';
  for (const best of ['', undefined, 'a1a2']) {
    const i = idea(fen, best);
    assert.equal(helpMax(i, null), 1, `best=${best}`);
    assert.deepEqual(helpShapes(i, 3), []);
  }
  const ok = idea(fen, 'e2d3');
  assert.equal(helpMax(ok, 'Qd3'), 3);
  assert.equal(helpMax(ok, null), 2, 'a move that cannot be named is not shown');
  assert.equal(helpMax(idea('7r/2n5/3kb1Bp/b2n4/PR3KP1/1q6/5N2/8 w - - 2 53', 'f4e4'), 'Ke4'), 1, 'forced: one level');
});
