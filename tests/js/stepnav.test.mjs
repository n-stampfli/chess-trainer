import test from 'node:test';
import assert from 'node:assert/strict';
import { keyTarget, isTyping, stepNav } from '../../static/stepnav.js';

test('keys: Left/Right step and clamp, Home/End jump, others are ignored', () => {
  assert.equal(keyTarget('ArrowLeft', 3, 5), 2);
  assert.equal(keyTarget('ArrowLeft', 0, 5), 0);
  assert.equal(keyTarget('ArrowRight', 5, 5), 5);
  assert.equal(keyTarget('Home', 3, 5), 0);
  assert.equal(keyTarget('End', 3, 5), 5);
  assert.equal(keyTarget('a', 3, 5), null);
});
test('keys do nothing while focus is in a text field', () => {
  assert.ok(isTyping({ tagName: 'INPUT' }) && isTyping({ tagName: 'TEXTAREA' }) && !isTyping({ tagName: 'BUTTON' }));
  const h = (tag, attrs, ...kids) => ({ tag, attrs, kids, disabled: false, set innerHTML(v) {} });
  let at = 2; const seen = [];
  const nav = stepNav({ h, cur: () => at, max: () => 5, go: (n) => { seen.push(n); at = n; } });
  const ev = (key, target) => ({ key, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });
  assert.equal(nav.onKey(ev('ArrowLeft', { tagName: 'INPUT' })), false);
  assert.deepEqual(seen, []);
  assert.equal(nav.onKey(ev('ArrowLeft', { tagName: 'BODY' })), true);
  assert.equal(nav.onKey(ev('End', { tagName: 'BODY' })), true);
  assert.deepEqual(seen, [1, 5]);
});
