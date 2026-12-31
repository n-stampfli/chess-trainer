import test from 'node:test';
import assert from 'node:assert/strict';
import { retryable } from '../../static/retryable.js';

test('a rejected start clears the cache so the next call tries again', async () => {
  let cache = null, calls = 0, fail = true;
  const get = () => (cache = cache || retryable(async () => { calls++; if (fail) throw new Error('init failed'); return 'engine'; }, () => { cache = null; }));
  await assert.rejects(get(), /init failed/);
  await new Promise((r) => setImmediate(r));
  assert.equal(cache, null);
  fail = false;
  assert.equal(await get(), 'engine');
  assert.equal(await get(), 'engine');
  assert.equal(calls, 2, 'a good start is cached');
});
