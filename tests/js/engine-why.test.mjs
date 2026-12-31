import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoach } from '../../static/coach.js';
import { showWhy } from '../../static/why.js';

test('engine.analyse: pv only from the same line as the score (no stale pv)', async () => {
  let worker;
  globalThis.Worker = class { constructor() { worker = this; } postMessage(cmd) {
    if (String(cmd).startsWith('go')) setTimeout(() => {
      for (const l of ['info depth 8 score cp 20 pv e2e4 e7e5', 'info depth 9 score cp 30', 'bestmove e2e4']) worker.onmessage({ data: l });
    }, 0);
  } terminate() {} };
  const { Engine } = await import('../../static/engine.js');
  const r = await new Engine().analyse('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 9);
  assert.equal(r.cp, 30); assert.deepEqual(r.pv, ['e2e4']);          // the depth-8 pv is dropped; falls back to just the best move
});

test('coach: one search at a time, and a stale request never reaches the engine', async () => {
  let running = 0, maxRunning = 0, calls = 0;
  const engine = { analyse: async () => { calls++; running++; maxRunning = Math.max(maxRunning, running); await new Promise((r) => setTimeout(r, 5)); running--; return { cp: 0, best: 'e2e4', pv: ['e2e4'] }; } };
  const coach = createCoach({ engine });
  const F = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  let live = true;
  const a = coach.judge({ fenBefore: F, uci: 'e2e4' });
  const b = coach.judge({ fenBefore: F, uci: 'd2d4', stale: () => !live });
  const c = coach.judge({ fenBefore: F, uci: 'a2a3', stale: () => !live });
  live = false;                                           // the user moved on before b and c got their turn
  const [ra, rb, rc] = await Promise.all([a, b, c]);
  assert.ok(ra); assert.equal(rb, null); assert.equal(rc, null);
  assert.equal(maxRunning, 1); assert.equal(calls, 1);     // only a searched (a good move needs one search)
});

test('showWhy: cancel ends the run like a finished one (restore + onEnd once), and no more moves are drawn', async () => {
  const why = { punish: { fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2', moves: ['d8h4'] }, better: null };
  const log = [];
  const run = showWhy(why, { setPosition: () => log.push('pos'), setShapes: () => log.push('shape'), restore: () => log.push('restore'), onEnd: () => log.push('end') }, 5);
  run.cancel();
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(log.filter((x) => x === 'restore' || x === 'end'), ['restore', 'end']);
  const n = log.length;
  run.cancel();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(log.length, n);                              // a second cancel does nothing
});
