// Help button: a general idea for the position, never the move itself (levels 2 and 3 show where to look and the move).
// Pure (chess.js + safety.js): the engine's best move for the position is given, and an idea is only used when the best move
// agrees with it, so the idea is never against the engine. Cheap checks first, then the middlegame ideas, then the plan in words.
//   pickIdea({ fen, best, bestEval, passRes }) -> { kind, text, from, to, forced? }
//     best: uci of the engine's best move; bestEval: {cp}|{mate} of the position; pv: engine line (uci[]);
//     passRes: engine result for the position with the opponent to move (what he would do if you passed), optional.
//   levels(fen, idea) -> the shapes for level 2 (the piece, no destination) and level 3 (the arrow)
import { Chess } from './vendor/chess.js';
import { threatened, VALUE } from './safety.js';

const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const other = (c) => (c === 'w' ? 'b' : 'w');
const FILES = 'abcdefgh';
const withTurn = (fen, color) => { const f = fen.split(' '); f[1] = color; f[3] = '-'; return f.join(' '); };
const dist = (a, b) => Math.max(Math.abs(a.charCodeAt(0) - b.charCodeAt(0)), Math.abs(a.charCodeAt(1) - b.charCodeAt(1)));

function piecesOf(c, color) {
  const out = [];
  const b = c.board();
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const p = b[r][f];
    if (p && p.color === color) out.push({ sq: FILES[f] + (8 - r), type: p.type });
  }
  return out;
}
const material = (c, color) => piecesOf(c, color).reduce((n, p) => n + VALUE[p.type], 0);

function region(sq) { const f = sq[0]; return 'abc'.includes(f) ? 'queenside' : 'fgh'.includes(f) ? 'kingside' : 'centre'; }

export function pickIdea({ fen, best, bestEval, pv, passRes }) {
  const c = new Chess(fen);
  const me = c.turn(), opp = other(me);
  const legal = c.moves({ verbose: true });
  if (!legal.length) return { kind: 'over', text: 'The game is over.' };
  if (legal.length === 1) return { kind: 'forced', forced: true, text: `You have only one legal move: ${legal[0].san}.`, from: legal[0].from, to: legal[0].to };
  const B = legal.find((m) => m.from + m.to + (m.promotion || '') === best) || null;
  const mk = (kind, text) => ({ kind, text, from: B ? B.from : null, to: B ? B.to : null });
  if (!B) return { kind: 'none', text: 'Look at your pieces one by one: which one is doing the least?', from: null, to: null };
  const after = new Chess(B.after);
  const line = pv && pv[0] === best ? pv : [best];
  const full = parseInt(fen.split(' ')[5], 10) || 1;

  // --- tactics: cheap, concrete
  if (c.inCheck()) return mk('check', 'You are in check: deal with the check first.');
  if (bestEval && bestEval.mate > 0 && bestEval.mate <= 3) return mk('mate', 'There is a forced checkmate: look for checks and captures near the enemy king.');
  const mine = threatened(fen, me).filter((t) => !t.check && (t.piece !== 'p' || t.gain >= 200));
  if (mine.length) {
    const t = mine[0];
    if (B.from === t.sq || !threatened(B.after, me).some((x) => x.sq === t.sq)) return mk('attacked', `Your ${NAME[t.piece]} on ${t.sq} is under attack.`);
  }
  const win = threatened(fen, opp).filter((t) => !t.check && t.gain >= 200);
  if (win.length && B.captured && win.some((t) => t.sq === B.to)) {
    const t = win.find((x) => x.sq === B.to);
    return mk('wins-material', `You can win the ${NAME[t.piece]} on ${t.sq}.`);
  }
  if (passRes && passRes.best) {
    try {
      const o = new Chess(withTurn(fen, opp));
      const pm = o.move({ from: passRes.best.slice(0, 2), to: passRes.best.slice(2, 4), promotion: passRes.best[4] });
      if (passRes.mate > 0) return mk('threat', 'Your opponent is threatening checkmate: look for a way to stop it.');
      if (pm.captured && VALUE[pm.captured] >= 300 && (VALUE[pm.captured] > VALUE[pm.piece] || !c.attackers(pm.to, me).length)) {
        if (B.to === pm.to || !threatened(B.after, me).some((x) => x.sq === pm.to)) return mk('threat', `Your opponent is threatening to win your ${NAME[pm.captured]} on ${pm.to}.`);
      }
    } catch { /* the pass move is not legal after a flip: no threat to report */ }
  }

  // --- the opening
  if (full <= 12) {
    const home = me === 'w' ? '1' : '8';
    const minors = piecesOf(c, me).filter((p) => 'nb'.includes(p.type) && p.sq[1] === home);
    const castled = B.flags.includes('k') || B.flags.includes('q');
    if (castled) return mk('castle', 'Get your king to safety: castle.');
    if (B.piece !== 'k' && minors.length >= 2 && 'nb'.includes(B.piece) && B.from[1] === home && B.to[1] !== home) {
      return mk('develop', `Develop your pieces: ${minors.length} of your knights and bishops are still on the back rank.`);
    }
    if (B.piece === 'p' && 'de'.includes(B.to[0]) && full <= 8 && (me === 'w' ? '45' : '54').includes(B.to[1])) return mk('centre', 'Fight for the centre with a pawn.');
  }

  // --- the middlegame: the engine's best move must be part of the idea
  const ek = piecesOf(c, opp).find((p) => p.type === 'k');
  if (ek) {
    const guards = piecesOf(c, opp).filter((p) => p.type !== 'k' && dist(p.sq, ek.sq) <= 2).length;
    const attackers = piecesOf(c, me).filter((p) => 'qrbn'.includes(p.type)).length;
    if (guards <= 2 && attackers >= 3 && piecesOf(c, me).some((p) => p.type === 'q') && (B.san.includes('+') || (B.piece !== 'p' && dist(B.to, ek.sq) <= 2 && dist(B.from, ek.sq) > dist(B.to, ek.sq)))) {
      return mk('king-attack', 'The enemy king has few defenders: bring your pieces closer and attack it.');
    }
  }
  if (B.piece === 'r' && B.from[0] !== B.to[0]) {
    const f = B.to[0];
    const pawns = { w: 0, b: 0 };
    for (const p of [...piecesOf(c, 'w'), ...piecesOf(c, 'b')]) if (p.type === 'p' && p.sq[0] === f) pawns[c.get(p.sq).color]++;
    if (!pawns.w && !pawns.b) return mk('rook-file', `Put a rook on the open ${f}-file.`);
    if (!pawns[me] && pawns[opp]) return mk('rook-file', `Put a rook on the half-open ${f}-file, in front of the enemy pawn.`);
  }
  if (B.piece === 'p' && full > 4) {
    const ep = piecesOf(after, opp).filter((p) => p.type === 'p');
    const contact = B.captured || ep.some((p) => after.attackers(B.to, opp).includes(p.sq)) || ep.some((p) => after.attackers(p.sq, me).includes(B.to));
    if (contact) return mk('pawn-break', `A pawn break (${B.san}) can open lines for your pieces.`);
  }
  const weak = piecesOf(c, opp).filter((p) => p.type === 'p').map((p) => {
    const fi = FILES.indexOf(p.sq[0]);
    const iso = !piecesOf(c, opp).some((q) => q.type === 'p' && Math.abs(FILES.indexOf(q.sq[0]) - fi) === 1);
    const undefended = c.attackers(p.sq, opp).length === 0;
    return { ...p, iso, undefended };
  }).filter((p) => p.iso || p.undefended);
  for (const p of weak) {
    if (B.to === p.sq || after.attackers(p.sq, me).includes(B.to)) {
      return mk('weak-pawn', `The enemy pawn on ${p.sq} is weak (${p.iso ? 'isolated' : 'undefended'}): attack it.`);
    }
  }
  const diff = material(c, me) - material(c, opp);
  const trade = !!B.captured && line[1] && (() => { try { return new Chess(B.after).move({ from: line[1].slice(0, 2), to: line[1].slice(2, 4), promotion: line[1][4] }).to === B.to; } catch { return false; } })();
  if (diff >= 200 && trade) return mk('trade', 'You are ahead in material: trading pieces makes it easier to win.');
  if (diff <= -200 && !trade && !B.captured) return mk('avoid-trade', 'You are behind in material: keep the pieces on and look for tactics, do not trade.');
  const minors = piecesOf(c, me).filter((p) => 'nb'.includes(p.type)).map((p) => ({ ...p, mob: c.moves({ square: p.sq }).length })).sort((a, b) => a.mob - b.mob);
  if (minors.length && minors[0].sq === B.from && minors[0].mob <= 4) {
    return mk('worst-piece', `Your ${NAME[minors[0].type]} on ${minors[0].sq} is doing little: find it a better square.`);
  }

  // --- nothing stands out: the engine's plan in words (from the type and target of its first move)
  if (B.captured) return mk('plan', `Look at the capture on ${B.to}.`);
  if (B.san.includes('+')) return mk('plan', 'Look for a forcing move: a check.');
  if (B.piece === 'p') return mk('plan', `Pushing the ${B.from[0]}-pawn is the plan here.`);
  if (B.piece === 'r') return mk('plan', `Put your rook on the ${B.to[0]}-file.`);
  if (B.piece === 'k') return mk('plan', 'Improve your king: safety or activity.');
  return mk('plan', `Improve your ${NAME[B.piece]}: aim it towards the ${region(B.to)}.`);
}

/** shapes for the board: level 2 marks the piece to move (a ring, no destination), level 3 draws the move */
export function helpShapes(idea, level) {
  if (!idea || !idea.from || idea.forced && level < 2) return [];
  if (level === 2) return [{ orig: idea.from, brush: 'green' }];
  if (level >= 3) return [{ orig: idea.from, dest: idea.to, brush: 'green' }];
  return [];
}

/** the highest level this idea can offer: 1 when forced or no best move is known, 2 when only the piece is known, 3 when the move is known (and legal) */
export function helpMax(idea, san) {
  if (!idea || idea.forced || !idea.from) return 1;
  return san && idea.to ? 3 : 2;
}
