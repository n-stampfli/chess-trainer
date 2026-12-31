import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../../static/vendor/chess.js';
import { mateLine, formatLine, lineText } from '../../static/mateline.js';

// 
const FEN = 'k7/8/1K6/7r/8/8/8/1Q6 w - - 0 1';

// a stand-in for the engine: exact search for a mate in one (no engine in node), nothing else is claimed
const mate1 = async (fen) => {
  const c = new Chess(fen);
  for (const m of c.moves({ verbose: true })) { c.move(m.san); const ok = c.isCheckmate(); c.undo(); if (ok) { const u = m.from + m.to + (m.promotion || ''); return { mate: 1, best: u, pv: [u] }; } }
  return { cp: 0, best: null, pv: [] };
};

test('mate in 2 with two defences: the whole line to checkmate, the other defence listed', async () => {
  const r = await mateLine({ Chess, fen: FEN, first: 'b1a2', analyse: mate1 });
  assert.equal(r.complete, true);
  assert.equal(r.steps.length, 3);
  assert.deepEqual(r.steps.map((s) => s.by), ['mater', 'defender', 'mater']);
  assert.equal(r.steps[0].san, 'Qa2+');
  assert.match(r.steps[2].san, /#$/);
  assert.equal(new Chess(r.steps[2].fen).isCheckmate(), true);
  // every step's position is the previous one plus its move
  let c = new Chess(FEN);
  for (const s of r.steps) { c.move({ from: s.uci.slice(0, 2), to: s.uci.slice(2, 4) }); assert.equal(c.fen(), s.fen); }
  const d = r.steps[1];
  assert.equal(d.alts.length, 1);                                    // two defences: one played, one listed
  assert.notEqual(d.alts[0].san, d.san);
  assert.deepEqual([d.san, d.alts[0].san].sort(), ['Kb8', 'Ra5']);
  assert.match(d.alts[0].line, /^1\.\.\.(Kb8|Ra5) 2\.\S+#$/);
});

test('the most stubborn defence is played: the one that is mated last', async () => {
  // engine stand-in that says the interposed rook loses in 3 (a longer mate) and Kb8 in 1: Ra5 must be played, Kb8 listed
  const analyse = async (fen) => {
    const r = await mate1(fen);
    return fen.split('/')[3] === 'r7' ? { ...r, mate: 3 } : r;          // black rook on a5
  };
  const r = await mateLine({ Chess, fen: FEN, first: 'b1a2', analyse });
  assert.equal(r.steps[1].san, 'Ra5');
  assert.equal(r.steps[1].alts[0].san, 'Kb8');
  assert.equal(r.steps[1].alts[0].mate, 1);
});

test('a mate in 1 has no defender step; a defence that escapes stops the line as incomplete', async () => {
  const one = await mateLine({ Chess, fen: '6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1', first: 'a1a8', analyse: mate1 });
  assert.equal(one.complete, true);
  assert.equal(one.steps.length, 1);
  const none = await mateLine({ Chess, fen: FEN, first: 'b1a2', analyse: async () => ({ cp: 0, best: null, pv: [] }) });
  assert.equal(none.complete, false);
  assert.equal(none.steps.length, 1);
});

test('formatLine numbers moves like a score sheet', () => {
  assert.equal(formatLine(Chess, FEN, ['b1a2', 'a8b8']), '1.Qa2+ Kb8');
  assert.equal(formatLine(Chess, 'k7/8/1K6/8/8/8/8/7R b - - 0 1', ['a8b8']), '1...Kb8');
});

test('Black solver: standard numbering (1...Rf1+ 2.Kh2 Qg1#)', async () => {
  // the position after the setup move; the engine stand-in knows the one mate in 1
  const fen = '5r1k/2pR2p1/pq5p/1p2p3/8/1BP3QP/PP4P1/7K b - - 1 1';
  const analyse = async (f) => {
    const c = new Chess(f);
    for (const m of c.moves({ verbose: true })) { c.move(m.san); const ok = c.isCheckmate(); c.undo(); if (ok) return { mate: 1, best: m.from + m.to, pv: [m.from + m.to] }; }
    return { cp: 0, best: null, pv: [] };
  };
  const r = await mateLine({ Chess, fen, first: 'f8f1', analyse });
  assert.equal(r.complete, true);
  assert.equal(lineText(r.steps), '1...Rf1+ 2.Kh2 Qg1#');
  assert.equal(lineText(r.steps.slice(1)), '2.Kh2 Qg1#');
});
