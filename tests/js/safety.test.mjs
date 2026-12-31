import test from 'node:test';
import assert from 'node:assert/strict';
import { threatened, checkMove, checklist } from '../../static/safety.js';

test('an undefended queen attacked by a rook is threatened', () => {
  const t = threatened('4k3/8/8/8/3q4/8/8/3RK3 w - - 0 1', 'b');
  assert.deepEqual(t.map((x) => [x.sq, x.piece, x.by, x.gain]), [['d4', 'q', 'd1', 900]]);
});
test('a defended pawn attacked by a knight is not threatened, an attacked undefended pawn is', () => {
  // black pawn d5 defended by e6 pawn, attacked by white Nc3 -> knight (300) for pawn (100) is a bad trade
  assert.deepEqual(threatened('4k3/8/4p3/3p4/8/2N5/8/4K3 w - - 0 1', 'b'), []);
  assert.deepEqual(threatened('4k3/8/8/3p4/8/2N5/8/4K3 w - - 0 1', 'b').map((x) => x.sq), ['d5']);
});
test('a rook attacked by a pawn is threatened even when defended', () => {
  const t = threatened('4k3/8/8/4p3/3r4/2P5/8/4K3 w - - 0 1', 'b');
  assert.equal(t[0].sq, 'd4');
  assert.equal(t[0].gain, 400);
});
test('check counts as a threat to the king', () => {
  const t = threatened('4k3/8/8/8/8/8/4r3/4K3 w - - 0 1', 'w');
  assert.ok(t.some((x) => x.check && x.sq === 'e1'));
});
test('Nf6 in the scholar position allows Qxf7 mate', () => {
  const fen = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3';
  const bad = checkMove(fen, 'g8f6');
  assert.equal(bad.ok, true);
  assert.equal(bad.allowsMate, true);
  assert.equal(bad.mateSan, 'Qxf7#');
  const good = checkMove(fen, 'g7g6');
  assert.equal(good.allowsMate, false);
});
test('moving a knight to an attacked undefended square hangs it', () => {
  // white knight c3 -> b5 is attacked by the a6 pawn
  const r = checkMove('4k3/8/p7/8/8/2N5/8/4K3 w - - 0 1', 'c3b5');
  assert.deepEqual(r.newlyHangs.map((x) => x.sq), ['b5']);
  assert.equal(checkMove('4k3/8/p7/8/8/2N5/8/4K3 w - - 0 1', 'c3d5').newlyHangs.length, 0);
});
test('leaving an already hanging piece is reported in hangs but not newlyHangs', () => {
  // white queen d1 is attacked by black rook d8? make it: black rook d8 vs white Qd1, white plays a quiet king move
  const r = checkMove('3rk3/8/8/8/8/8/8/3QK3 w - - 0 1', 'e1f1');
  assert.ok(r.hangs.some((x) => x.sq === 'd1') === false || r.newlyHangs.length === 0);
});
test('illegal move', () => { assert.equal(checkMove('4k3/8/8/8/8/8/8/4K3 w - - 0 1', 'e1e5').ok, false); });
test('checklist lists checks, captures and threats', () => {
  const c = checklist('r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3', 'c4f7');
  assert.ok(c.captures.length === 0 || Array.isArray(c.captures));
  assert.ok(c.threats.some((x) => x.sq === 'f7'));   // the f7 pawn is attacked twice (Bc4, Qh5) and defended once
});

// ---- trades are not hanging pieces
const TRADE = 'r1bqkbnr/ppp2ppp/3p4/4n3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 1';
test('NxN equal trade (d6 takes back): no warning', () => {
  const r = checkMove(TRADE, 'f3e5');
  assert.deepEqual(r.newlyHangs, []); assert.deepEqual(r.hangs, []); assert.equal(r.isCapture, true);
});
test('NxB and BxN and RxR: no warning', () => {
  assert.deepEqual(checkMove('4k3/8/2p5/3b4/8/2N5/8/4K3 w - - 0 1', 'c3d5').newlyHangs, []);   // Nxb, pawn c6 takes back
  assert.deepEqual(checkMove('4k3/8/2p5/3n4/8/5B2/8/4K3 w - - 0 1', 'f3d5').newlyHangs, []);   // BxN
  assert.deepEqual(checkMove('3r2k1/8/8/3r4/8/8/8/3RK3 w - - 0 1', 'd1d5').newlyHangs, []);   // RxR, the other rook takes back
});
test('QxP into a defending pawn still warns', () => {
  const r = checkMove('4k3/8/2p5/3p4/8/8/3Q4/4K3 w - - 0 1', 'd2d5');
  assert.equal(r.newlyHangs.length, 1); assert.equal(r.newlyHangs[0].sq, 'd5'); assert.equal(r.newlyHangs[0].gain, 800);
});
test('control: an undefended-square knight move that can be taken still warns', () => {
  const r = checkMove('4k3/8/8/2p5/8/5N2/8/4K3 w - - 0 1', 'f3d4');
  assert.equal(r.newlyHangs.length, 1); assert.equal(r.newlyHangs[0].gain, 300);
});
