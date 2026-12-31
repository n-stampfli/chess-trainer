import test from 'node:test';
import assert from 'node:assert/strict';
import { barPct, barTop, BAR_LO } from '../../static/barscale.js';
import { attemptView } from '../../static/parts/log.js';

test('a level above 1400 does not fill the bar', () => {
  const top = barTop([1646, 900, 1000]);
  assert.ok(top >= 1800, 'scale reaches past the highest level');
  const pct = barPct(1646, top);
  assert.ok(pct < 100 && pct > 80, 'got ' + pct);
  assert.ok(barPct(900, top) < pct, 'lower levels stay shorter');
});
test('below 1400 the scale stays 400..1400 and the ends are clamped', () => {
  assert.equal(barTop([800, 1000, 1100]), 1400);
  assert.equal(barPct(900, 1400), 50);
  assert.equal(barPct(100, 1400), 0);
  assert.equal(barPct(5000, 1400), 100);
  assert.equal(BAR_LO, 400);
});
test('barTop copes with an empty or odd list', () => {
  assert.equal(barTop([]), 1400);
  assert.equal(barTop([NaN, undefined, 700]), 1400);
});

test('attemptView formats a good event', () => {
  const v = attemptView({ data: { theme: 'pin', puzzle_rating: 900, solved: true, score: 1, moves: [{ ms: 1500, ok: true }, { ms: 3200, ok: false }] } });
  assert.deepEqual(v, { puzzle: 'pin 900', result: 'solved', perMove: '1.5 s · 3.2 s (wrong)' });
});
test('attemptView survives malformed events', () => {
  for (const e of [null, undefined, {}, { data: null }, { data: 'x' }, { data: [] }, { data: { moves: 'oops', theme: 5 } },
    { data: { moves: { length: 3 } } }, { data: { moves: [null, 7, 'a', { ms: 'x' }, { ms: 2000 }] } }, { data: { puzzle_rating: 'high' } }]) {
    const v = attemptView(e);
    assert.equal(typeof v.puzzle, 'string');
    assert.equal(typeof v.result, 'string');
    assert.equal(typeof v.perMove, 'string');
  }
  assert.equal(attemptView({ data: { moves: [null, { ms: 2000, ok: true }] } }).perMove, '2.0 s');
  assert.equal(attemptView({ data: { moves: 'oops' } }).perMove, '-');
});
