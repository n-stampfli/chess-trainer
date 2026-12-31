import test from 'node:test';
import assert from 'node:assert/strict';
import { capturedInfo } from '../../static/captured.js';

test('start position: nothing taken, nobody ahead', () => {
  const i = capturedInfo('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  assert.deepEqual(i.w, { taken: [], lead: 0 }); assert.deepEqual(i.b, { taken: [], lead: 0 });
});
test('White took a knight and a pawn, Black took a pawn: White +3', () => {
  const i = capturedInfo('r1bqkbnr/ppp1pppp/8/8/8/8/PPPPPPP1/RNBQKBNR w KQkq - 0 1');
  assert.deepEqual(i.w.taken, [{ type: 'n', n: 1 }, { type: 'p', n: 1 }]);
  assert.deepEqual(i.b.taken, [{ type: 'p', n: 1 }]);
  assert.equal(i.w.lead, 3); assert.equal(i.b.lead, 0);
});
test('lead counts the board, so a promoted queen shows as +8', () => {
  const i = capturedInfo('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPQP/RNBQKBNR w KQkq - 0 1');
  assert.equal(i.w.lead, 8); assert.equal(i.b.lead, 0);
});
test('a promotion is not a capture: no phantom pawn in taken', () => {
  const i = capturedInfo('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPQP/RNBQKBNR w KQkq - 0 1');
  assert.deepEqual(i.b.taken, []);            // White's missing g-pawn became the second queen
  assert.deepEqual(i.w.taken, []);
  assert.equal(i.w.lead, 8);
});
test('promotion and a real capture of a pawn together', () => {
  // White: 7 pawns -> one promoted to a 2nd queen and one more pawn really captured (6 pawns on the board)
  const i = capturedInfo('rnbqkbnr/pppppppp/8/8/8/8/PPPPPQ1P/RNBQKBNR w KQkq - 0 1');
  assert.deepEqual(i.b.taken, [{ type: 'p', n: 1 }]);
});
