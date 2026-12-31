import test from 'node:test';
import assert from 'node:assert/strict';
import { judge, classifyLoss, toCp, INACCURACY, MISTAKE, BLUNDER, DECIDED, MATE_CP } from '../../static/thresholds.js';

test('thresholds', () => {
  for (const [loss, want] of [[0, null], [49, null], [50, 'inaccuracy'], [99, 'inaccuracy'], [100, 'mistake'], [249, 'mistake'], [250, 'blunder']]) assert.equal(classifyLoss(loss), want);
});
test('mate scores clamp to +-1000, mate 0 is mated', () => {
  assert.equal(toCp({ mate: 3 }), 1000); assert.equal(toCp({ mate: -2 }), -1000); assert.equal(toCp({ mate: 0 }), -1000);
  assert.equal(toCp({ cp: 5000 }), 1000);
});
test('judge: the best move costs nothing, a blunder is a blunder, decided positions are not judged', () => {
  assert.equal(judge({ cp: -30 }, { cp: 90 }, 'a', 'a').loss, 0);
  const b = judge({ cp: -120 }, { mate: 1 }, 'g7g6', 'g8f6');   // before -120 for black; white then has mate in 1
  assert.deepEqual([b.loss, b.class], [880, 'blunder']);
  assert.equal(judge({ cp: 900 }, { cp: -800 }, 'a', 'b').class, null);   // +900 -> +800: still winning
});
