import test from 'node:test';
import assert from 'node:assert/strict';
import { pausedFor, tryLock, refreshLock, releaseLock, LOCK_STALE_MS } from '../../static/parts/autopuzzles-logic.js';

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };

test('paused while a bot game, puzzle, drill or mixed session is open', () => {
  for (const h of ['#/bot', '#/bot/play', '#/play/fork', '#/drills', '#/drills/threat', '#/mixed', '#/vision?secs=4']) assert.equal(pausedFor(h), true, h);
  for (const h of ['', '#/', '#/games', '#/progress', '#/game/12', '#/theme/fork', '#/playground']) assert.equal(pausedFor(h), false, h);
});

test('two tabs do not both hold the lock; a stale lock is taken over; release frees it', () => {
  const s = mem();
  assert.equal(tryLock(s, 'A', 1000), true);
  assert.equal(tryLock(s, 'B', 2000), false);
  assert.equal(refreshLock(s, 'A', 5000), true);
  assert.equal(tryLock(s, 'B', 5000 + LOCK_STALE_MS - 1), false);
  assert.equal(tryLock(s, 'B', 5000 + LOCK_STALE_MS + 1), true);       // A went away
  assert.equal(refreshLock(s, 'A', 5000 + LOCK_STALE_MS + 2), false);  // A learns it lost the lock
  releaseLock(s, 'A');                                                 // a non-owner cannot release it
  assert.equal(tryLock(s, 'A', 5000 + LOCK_STALE_MS + 3), false);
  releaseLock(s, 'B');
  assert.equal(tryLock(s, 'A', 5000 + LOCK_STALE_MS + 4), true);
});

test('no storage: behave as a single tab', () => {
  const broken = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); }, removeItem() { throw new Error('x'); } };
  assert.equal(tryLock(broken, 'A', 1), true);
  assert.equal(refreshLock(broken, 'A', 2), true);
});
