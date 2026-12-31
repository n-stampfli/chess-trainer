// The full mating line of a mate-in-N position, for "Play out the mate" in Mixed practice.
// The solver's first move is given (the puzzle's solution); every later move of the mating side is the engine's
// (mate score > 0, best move); at every move of the defender each legal reply is searched and the most stubborn
// one (the longest mate, ties: the first in move order) is played, the others are returned as text.
// Pure apart from the injected `analyse(fen) -> { mate?, cp?, best, pv }` (scores from the side to move, as engine.js).

/** "2.Kh2 Qg1#" / "1...Rf1+ 2.Qg1": SAN of the uci moves from `fen`, numbered; stops at the first illegal move. */
export function formatLine(Chess, fen, ucis) {
  const c = new Chess(fen);
  const out = [];
  for (const u of ucis) {
    const num = Number(c.fen().split(' ')[5]);
    const white = c.turn() === 'w';
    let m;
    try { m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { break; }
    out.push((white ? `${num}.` : out.length === 0 ? `${num}...` : '') + m.san);
  }
  return out.join(' ');
}

/** -> { start, steps: [{ uci, san, fen, by: 'mater'|'defender', label, alts: [{ san, line, mate }] }], complete, mateIn }
 *  alts of a defender step: the other replies that also lose to mate, longest first, with the mating continuation. */
export async function mateLine({ Chess, fen, first, analyse, maxPlies = 25, onProgress }) {
  const chess = new Chess(fen);
  const steps = [];
  let complete = false;
  const push = (uci, by, alts = []) => {
    const num = Number(chess.fen().split(' ')[5]);
    const white = chess.turn() === 'w';
    const m = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    steps.push({ uci, san: m.san, fen: chess.fen(), by, label: white ? `${num}.` : `${num}...`, alts });
  };
  push(first, 'mater');
  let pending = null;                       // analysis of the position the mating side is to move in, when already known
  while (steps.length < maxPlies) {
    if (chess.isCheckmate()) { complete = true; break; }
    if (chess.isGameOver()) break;
    if (steps[steps.length - 1].by === 'mater') {
      const scored = [];
      for (const m of chess.moves({ verbose: true })) {
        const c = new Chess(chess.fen());
        c.move(m.san);
        const uci = m.from + m.to + (m.promotion || '');
        if (c.isGameOver()) { scored.push({ uci, mate: -1, res: null, fen: c.fen() }); continue; }   // stalemate / draw: an escape
        if (onProgress) onProgress(steps.length);
        const res = await analyse(c.fen());
        scored.push({ uci, mate: res.mate > 0 ? res.mate : -1, res, fen: c.fen() });
      }
      if (!scored.length) break;
      let top = scored[0];
      for (const s of scored) if (s.mate > top.mate) top = s;
      if (top.mate < 0) break;              // the defender escapes (or the engine could not see the mate): no forced line
      const alts = scored.filter((s) => s !== top && s.mate > 0).sort((a, b) => b.mate - a.mate)
        .map((s) => ({ san: null, line: formatLine(Chess, chess.fen(), [s.uci, ...(s.res.pv || (s.res.best ? [s.res.best] : []))]), mate: s.mate }));
      push(top.uci, 'defender', alts);
      pending = top.res;
    } else {
      const res = pending || await analyse(chess.fen());
      pending = null;
      if (!(res.mate > 0) || !res.best) break;
      push(res.best, 'mater');
    }
  }
  if (chess.isCheckmate()) complete = true;
  for (const s of steps) for (const a of s.alts) a.san = a.line.split(' ')[0].replace(/^\d+\.(\.\.)?/, '');
  return { start: fen, steps, complete, mateIn: steps.filter((s) => s.by === 'mater').length };
}

/** The line as text, standard numbering: every White move "N.", a Black move "N..." only when it starts the line. */
export function lineText(steps) {
  return steps.map((s, i) => (s.label.endsWith('...') && i > 0 ? '' : s.label) + s.san).join(' ');
}
