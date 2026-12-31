// "Why": turns the engine's lines into 1-3 plain sentences about a move. Pure: chess.js + safety.js, no engine, no DOM
// (except showWhy, which only calls the hooks it is given). Nothing is invented: a sentence is only written when the
// line shows it; otherwise the honest general reason or nothing.
//   buildWhy({ fenBefore, uci, beforeRes: {cp|mate, best, pv}, afterRes: {cp|mate, pv}|null, loss, cls })
//     -> { text, sentences, kind, punish: {fen, moves}|null, better: {fen, moves}|null }
//   describeLoss(loss, beforeEv, afterOppEv) -> "about a pawn worse"
//   showWhy(why, hooks) -> { cancel() }
import { Chess } from './vendor/chess.js';
import { threatened, checkMove, VALUE } from './safety.js';
import { toCp } from './thresholds.js';

const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const SIDE = { w: 'White', b: 'Black' };
const other = (c) => (c === 'w' ? 'b' : 'w');
const withTurn = (fen, color) => { const f = fen.split(' '); f[1] = color; f[3] = '-'; return f.join(' '); };
const list = (a) => (a.length <= 1 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);
const cap1 = (s) => s[0].toUpperCase() + s.slice(1);

/** Eval difference in words. loss in centipawns; the evals (side to move) tell about mate. */
export function describeLoss(loss, beforeEv, afterOppEv) {
  if (afterOppEv && afterOppEv.mate > 0 && !(beforeEv && beforeEv.mate < 0)) return 'allows a forced checkmate';
  if (beforeEv && beforeEv.mate > 0) return 'throws away a forced checkmate';
  if (loss < 30) return 'hardly any worse';
  if (loss < 75) return 'a little worse';
  if (loss < 130) return 'about a pawn worse';
  if (loss < 190) return 'about a pawn and a half worse';
  if (loss < 260) return 'about two pawns worse';
  if (loss < 340) return 'loses about a piece';
  if (loss < 450) return 'loses a piece and more';
  if (loss < 700) return 'loses about a rook';
  return 'loses a queen or more, or the game';
}

function material(fen, color) {
  let s = 0;
  for (const ch of fen.split(' ')[0]) {
    const l = ch.toLowerCase();
    if (VALUE[l] === undefined || !/[a-z]/i.test(ch)) continue;
    if ((ch === ch.toUpperCase() ? 'w' : 'b') === color) s += VALUE[l];
  }
  return s;
}

/** Play a uci line from fen (stops at the first illegal move) -> [{ san, from, to, piece, captured, color, fen, check }] */
function line(fen, ucis, n) {
  const c = new Chess(fen);
  const out = [];
  for (const u of (ucis || []).slice(0, n)) {
    let m;
    try { m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { break; }
    out.push({ san: m.san, uci: u, from: m.from, to: m.to, piece: m.piece, captured: m.captured || null, color: m.color, fen: c.fen(), check: c.inCheck(), flags: m.flags });
  }
  return out;
}

function pieces(fen, color) {
  const out = [];
  const b = new Chess(fen).board();
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const p = b[r][f];
    if (p && p.color === color) out.push({ sq: 'abcdefgh'[f] + (8 - r), type: p.type });
  }
  return out;
}

/** Opponent pieces (of `victim`) the piece on `sq` attacks, with a reason it matters:
 *  worth more than the attacker, undefended, or the king. */
function targetsOf(fen, sq, victim) {
  const c = new Chess(fen);
  const me = c.get(sq);
  if (!me) return [];
  const out = [];
  for (const p of pieces(fen, victim)) {
    if (!c.attackers(p.sq, me.color).includes(sq)) continue;
    const defended = c.attackers(p.sq, victim).length > 0;
    if (p.type === 'k' || VALUE[p.type] > VALUE[me.type] || !defended) out.push(p);
  }
  return out;
}

/** pin / skewer by a bishop, rook or queen that just moved to `sq`: the first and second piece of `victim` on a ray. */
function rayTactic(fen, sq, victim) {
  const c = new Chess(fen);
  const me = c.get(sq);
  if (!me || !'brq'.includes(me.type)) return null;
  const dirs = me.type === 'b' ? [[1, 1], [1, -1], [-1, 1], [-1, -1]] : me.type === 'r' ? [[1, 0], [-1, 0], [0, 1], [0, -1]]
    : [[1, 1], [1, -1], [-1, 1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]];
  const f0 = sq.charCodeAt(0) - 97, r0 = parseInt(sq[1], 10) - 1;
  for (const [df, dr] of dirs) {
    const hit = [];
    for (let k = 1; k < 8 && hit.length < 2; k++) {
      const f = f0 + df * k, r = r0 + dr * k;
      if (f < 0 || f > 7 || r < 0 || r > 7) break;
      const s = 'abcdefgh'[f] + (r + 1);
      const p = c.get(s);
      if (!p) continue;
      if (p.color !== victim) break;
      hit.push({ sq: s, type: p.type });
    }
    if (hit.length === 2) {
      const [a, b] = hit;
      if (VALUE[a.type] < VALUE[b.type] || (b.type === 'k' && a.type !== 'k')) return { kind: 'pin', a, b };
      if (VALUE[a.type] > VALUE[b.type] && VALUE[a.type] >= 300 && a.type !== 'k') return { kind: 'skewer', a, b };
      if (a.type === 'k') return { kind: 'skewer', a, b };
    }
  }
  return null;
}

/** a piece of `victim` that is attacked (with gain) and has no safe square to go to */
function trappedPiece(fen, victim) {
  const t = threatened(fen, victim).filter((x) => !x.check && x.piece !== 'p' && x.piece !== 'k');
  for (const x of t) {
    const c = new Chess(withTurn(fen, victim));
    const moves = c.moves({ square: x.sq, verbose: true });
    const safe = moves.some((m) => !threatened(m.after, victim).some((y) => y.sq === m.to));
    if (!safe) return x;
  }
  return null;
}

// ---------- the punishing line: what goes wrong after the move ----------
function punishment({ fenBefore, uci, afterPv, afterEv, mover, playedSan }) {
  const c = new Chess(fenBefore);
  c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  const fenA = c.fen();
  const steps = line(fenA, afterPv, 4);
  const opp = other(mover), oppName = SIDE[opp];
  if (!steps.length) return null;
  const R = steps[0];

  if (afterEv && afterEv.mate > 0) {
    return { kind: 'allows-mate', line: steps.slice(0, 3), text: afterEv.mate === 1 || R.fen && new Chess(R.fen).isCheckmate()
      ? `After ${playedSan}, ${oppName} plays ${R.san} and it is checkmate.`
      : `After ${playedSan}, ${oppName} has a forced checkmate in ${afterEv.mate}, starting with ${R.san}.` };
  }

  // material: settle on the position after the mover's answer (odd index), or after the reply if the line is that short
  const k = steps.length >= 2 ? (steps.length >= 4 ? 3 : 1) : 0;
  const net = (material(steps[k].fen, mover) - material(fenBefore, mover)) - (material(steps[k].fen, opp) - material(fenBefore, opp));   // from before the move: a trade nets 0
  const firstCap = steps.find((s) => s.color === opp && s.captured);
  if (net <= -200 && firstCap) {
    const sq = firstCap.to;
    const hung = checkMove(fenBefore, uci);
    const was = hung.ok && hung.newlyHangs.some((t) => t.sq === sq);
    const what = `${NAME[firstCap.captured]} on ${sq}`;
    const text = was
      ? `${cap1(`your ${what}`)} is left hanging: ${oppName} wins it with ${firstCap.san}.`
      : `After ${playedSan}, ${oppName} plays ${firstCap.san} and wins your ${what}.`;
    return { kind: 'hangs-piece', line: steps.slice(0, 3), text };
  }

  // tactics of the reply
  const forkTargets = targetsOf(R.fen, R.to, mover).filter((p) => p.type !== 'p');
  if (forkTargets.length >= 2 || (R.check && forkTargets.length >= 1)) {
    const names = forkTargets.slice(0, 3).map((p) => `${NAME[p.type]} on ${p.sq}`);
    const withCheck = R.check && !forkTargets.some((p) => p.type === 'k');
    return { kind: 'fork', line: steps.slice(0, 3), text: `After ${playedSan}, ${oppName} plays ${R.san}, attacking your ${list(withCheck ? ['king', ...names] : names)} at once.` };
  }
  const ray = rayTactic(R.fen, R.to, mover);
  if (ray) {
    const text = ray.kind === 'pin'
      ? `${oppName}'s ${R.san} pins your ${NAME[ray.a.type]} on ${ray.a.sq} to your ${NAME[ray.b.type]} on ${ray.b.sq}.`
      : `${oppName}'s ${R.san} attacks your ${NAME[ray.a.type]} on ${ray.a.sq} with your ${NAME[ray.b.type]} on ${ray.b.sq} behind it.`;
    return { kind: ray.kind, line: steps.slice(0, 3), text };
  }
  const trap = trappedPiece(R.fen, mover);
  if (trap) return { kind: 'trapped', line: steps.slice(0, 3), text: `After ${playedSan}, ${oppName}'s ${R.san} traps your ${NAME[trap.piece]} on ${trap.sq}: it cannot get away safely.` };
  const thr = threatened(R.fen, mover).filter((x) => !x.check && x.piece !== 'p' && x.gain >= 200);
  if (thr.length) {
    const took = R.captured ? `takes your ${NAME[R.captured]} on ${R.to} and ` : '';
    return { kind: 'threat', line: steps.slice(0, 3), text: `After ${playedSan}, ${oppName} can play ${R.san}, ${took}${took ? 'threatens' : 'threatening'} to win your ${NAME[thr[0].piece]} on ${thr[0].sq}.` };
  }
  if (R.check && net <= -100) {
    return { kind: 'king-safety', line: steps.slice(0, 3), text: `After ${playedSan}, ${oppName}'s ${R.san} is check and your king is pushed around.` };
  }
  return null;
}

// ---------- the better move: what it does ----------
function isCentralPush(m) {
  if (m.piece !== 'p' || !'de'.includes(m.to[0])) return false;
  return m.color === 'w' ? m.to[1] === '4' || m.to[1] === '5' : m.to[1] === '5' || m.to[1] === '4';
}

function betterReason({ fenBefore, best, beforePv, beforeEv, mover }) {
  const steps = line(fenBefore, beforePv && beforePv[0] === best ? beforePv : [best], 4);
  if (!steps.length) return null;
  const B = steps[0];
  const opp = other(mover);
  if (beforeEv && beforeEv.mate > 0) {
    return { kind: 'mate', line: steps.slice(0, 3), text: new Chess(B.fen).isCheckmate() ? `${B.san} is checkmate.` : `${B.san} starts a forced checkmate in ${beforeEv.mate}.` };
  }
  const k = steps.length >= 2 ? (steps.length >= 4 ? 3 : 1) : 0;
  const net = (material(steps[k].fen, mover) - material(fenBefore, mover)) - (material(steps[k].fen, opp) - material(fenBefore, opp));
  const firstCap = steps.find((s) => s.color === mover && s.captured);
  if (net >= 200 && firstCap) {
    const free = firstCap === B;
    return { kind: 'wins-material', line: steps.slice(0, 3), text: free
      ? `${B.san} wins the ${NAME[B.captured]} on ${B.to}.`
      : `${B.san} wins material: after ${steps[1] ? steps[1].san : 'the reply'} you play ${firstCap.san} and take the ${NAME[firstCap.captured]}.` };
  }
  const tg = targetsOf(B.fen, B.to, opp).filter((p) => p.type !== 'p');
  if (tg.length >= 2 || (B.check && tg.length >= 1)) {
    const names = tg.slice(0, 3).map((p) => `${NAME[p.type]} on ${p.sq}`);
    return { kind: 'fork', line: steps.slice(0, 3), text: `${B.san} attacks the ${list(B.check && !tg.some((p) => p.type === 'k') ? ['king', ...names] : names)} at once.` };
  }
  const had = threatened(fenBefore, mover).filter((x) => !x.check);
  const still = new Set(threatened(B.fen, mover).map((x) => x.sq));
  const saved = had.find((x) => x.sq === B.from || !still.has(x.sq));
  if (saved) {
    return { kind: 'defends', line: steps.slice(0, 3), text: saved.sq === B.from
      ? `${B.san} moves your ${NAME[saved.piece]} out of attack.` : `${B.san} deals with the threat to your ${NAME[saved.piece]} on ${saved.sq}.` };
  }
  const ray = rayTactic(B.fen, B.to, opp);
  if (ray && ray.kind === 'pin') return { kind: 'pin', line: steps.slice(0, 3), text: `${B.san} pins the ${NAME[ray.a.type]} on ${ray.a.sq} to the ${NAME[ray.b.type]} on ${ray.b.sq}.` };
  if (tg.length === 1) return { kind: 'attacks', line: steps.slice(0, 3), text: `${B.san} attacks the ${NAME[tg[0].type]} on ${tg[0].sq}.` };
  if (B.captured) return { kind: 'captures', line: steps.slice(0, 3), text: `${B.san} takes the ${NAME[B.captured]} on ${B.to}.` };
  if (B.flags.includes('k') || B.flags.includes('q')) return { kind: 'castle', line: steps.slice(0, 3), text: `${B.san} puts your king in safety.` };
  if (isCentralPush(B)) {
    const space = (mover === 'w' ? B.to[1] === '5' : B.to[1] === '4');
    return { kind: 'centre', line: steps.slice(0, 3), text: space ? `${B.san} gains space in the centre.` : `${B.san} takes a share of the centre.` };
  }
  const homeRank = mover === 'w' ? '1' : '8';
  if ('nb'.includes(B.piece) && B.from[1] === homeRank && B.to[1] !== homeRank) return { kind: 'develops', line: steps.slice(0, 3), text: `${B.san} brings the ${NAME[B.piece]} into the game.` };
  if (B.check) return { kind: 'check', line: steps.slice(0, 3), text: `${B.san} gives check and keeps the initiative.` };
  return null;
}

/** general reason when no tactic is in the line: only what is true of the two moves themselves */
function generalPunish({ fenBefore, uci, best, mover }) {
  const c = new Chess(fenBefore);
  let pm, bm;
  try {
    pm = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    c.undo();
    bm = best ? c.move({ from: best.slice(0, 2), to: best.slice(2, 4), promotion: best[4] }) : null;
  } catch { return null; }
  if (bm && isCentralPush(bm) && !isCentralPush(pm)) return `${pm.san} leaves the centre to ${SIDE[other(mover)]}.`;
  return null;
}

export function buildWhy({ fenBefore, uci, beforeRes, afterRes, loss, cls, fallback }) {
  const mover = new Chess(fenBefore).turn();
  const best = beforeRes.best || null;
  const played = (() => { try { return new Chess(fenBefore).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).san; } catch { return uci; } })();
  const out = { text: '', sentences: [], kind: null, punish: null, better: null };
  if (cls === 'good') return out;
  const pun = afterRes && afterRes.pv && afterRes.pv.length ? punishment({ fenBefore, uci, afterPv: afterRes.pv, afterEv: afterRes, mover, playedSan: played }) : null;
  const bet = best && best !== uci ? betterReason({ fenBefore, best, beforePv: beforeRes.pv, beforeEv: beforeRes, mover }) : null;
  const sentences = [];
  const own = fallback && fallback.kind !== 'other' ? fallback : null;   // a static finding of safety.js/coach.js (missed capture, ...)
  if (pun) sentences.push(pun.text);
  else if (own) sentences.push(own.reason);
  else {
    const g = generalPunish({ fenBefore, uci, best, mover });
    if (g) sentences.push(g);
  }
  if (bet && !(own && !pun && /^missed-(mate|capture)$/.test(own.kind))) sentences.push(bet.text);
  const bestSan = best ? line(fenBefore, [best], 1)[0]?.san : null;
  sentences.push(sentences.length
    ? `Compared with ${bestSan || 'the best move'}, ${played} is ${describeLoss(loss, beforeRes, afterRes)}.`
    : `${bestSan ? `${bestSan} was better` : 'There was a better move'}: ${played} is ${describeLoss(loss, beforeRes, afterRes)}.`);
  out.sentences = sentences.slice(0, 3);
  out.text = out.sentences.join(' ');
  out.kind = pun ? pun.kind : (own ? own.kind : null);
  if (bet) out.better = { fen: fenBefore, moves: bet.line.map((s) => s.uci) };
  if (pun) {
    const c = new Chess(fenBefore);
    c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    out.punish = { fen: c.fen(), moves: pun.line.map((s) => s.uci), played: uci };
  }
  return out;
}

/** Play the punishing reply and the better line on a board, with arrows. hooks: { setPosition(fen, [from,to]|null), setShapes(shapes), restore(), onEnd() }.
 *  Position after the player's move -> opponent's reply (red arrows) -> back to the position before -> better line (green). */
export function showWhy(why, hooks, delay = 1100) {
  const phases = [];
  if (why.punish) phases.push({ fen: why.punish.fen, moves: why.punish.moves, brushes: (i) => (i % 2 === 0 ? 'red' : 'blue') });
  if (why.better) phases.push({ fen: why.better.fen, moves: why.better.moves, brushes: (i) => (i % 2 === 0 ? 'green' : 'blue') });
  let timer = null, dead = false, ended = false;
  const end = () => { if (ended) return; ended = true; hooks.restore(); if (hooks.onEnd) hooks.onEnd(); };
  const wait = (ms) => new Promise((r) => { timer = setTimeout(r, ms); });
  (async () => {
    for (const ph of phases) {
      if (dead) return;
      hooks.setPosition(ph.fen, null); hooks.setShapes([]);
      await wait(delay * 0.6);
      const c = new Chess(ph.fen);
      for (let i = 0; i < ph.moves.length; i++) {
        if (dead) return;
        const u = ph.moves[i];
        const from = u.slice(0, 2), to = u.slice(2, 4);
        hooks.setShapes([{ orig: from, dest: to, brush: ph.brushes(i) }]);
        await wait(delay * 0.5);
        if (dead) return;
        try { c.move({ from, to, promotion: u[4] }); } catch { break; }
        hooks.setPosition(c.fen(), [from, to]);
        await wait(delay);
      }
    }
    if (!dead) end();
  })();
  return { cancel() { dead = true; clearTimeout(timer); end(); } };
}
