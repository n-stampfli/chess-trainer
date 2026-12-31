// Coach: judges one move of the player with the engine and explains the verdict in one plain sentence.
//   createCoach({ engine, depth }) -> { judge({ fenBefore, uci, color }) -> Promise<verdict> }
//   renderVerdict(container, verdict, { onTakeback, onKeep, onShowBest }) -> { clear() }
//   summarize(log) -> counts + one sentence
// The pure parts (buildVerdict, explainMove, summarize) take plain evals and need no engine, so node can test them.
// Loss rules are the ones of the game review (static/thresholds.js); the "why" uses static/safety.js.
import { Chess } from './vendor/chess.js';
import { threatened, checkMove, VALUE } from './safety.js';
import { judge as judgeLoss, toCp, MISTAKE } from './thresholds.js';
import { buildWhy, showWhy } from './why.js';
export { showWhy };

const PIECE = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const other = (c) => (c === 'w' ? 'b' : 'w');

export const KIND_PHRASE = {
  'hangs-piece': 'leaving a piece hanging',
  'allows-mate': 'allowing checkmate',
  'missed-mate': 'missing a checkmate',
  'missed-capture': 'missing a free capture or check',
  'missed-threat': 'ignoring a threat to your piece',
  other: 'choosing a weaker move',
};

function sanOf(fen, uci) {
  if (!uci) return null;
  try {
    const c = new Chess(fen);
    return c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).san;
  } catch { return null; }
}

/** Why was this move bad? Pure: fixed inputs, no engine.
 *  beforeEv: the engine's eval of fenBefore for the mover ({cp}|{mate}); best: uci|null; cls: 'inaccuracy'|'mistake'|'blunder'.
 *  -> { kind, reason } (one sentence) */
export function explainMove({ fenBefore, uci, best, beforeEv, cls, loss }) {
  const mover = new Chess(fenBefore).turn();
  const played = checkMove(fenBefore, uci);
  const bestSan = sanOf(fenBefore, best);
  const playedSan = played.ok ? played.san : uci;

  if (played.ok && played.allowsMate) {
    return { kind: 'allows-mate', reason: `This lets the opponent play ${played.mateSan} and it is checkmate.` };
  }
  if (beforeEv && beforeEv.mate > 0 && best && bestSan && !/#/.test(playedSan)) {
    return { kind: 'missed-mate', reason: beforeEv.mate === 1
      ? `You missed checkmate: ${bestSan} ends the game.`
      : `You had a forced checkmate in ${beforeEv.mate}, starting with ${bestSan}.` };
  }
  if (played.ok && played.newlyHangs.length) {
    const t = played.newlyHangs[0];
    return { kind: 'hangs-piece', reason: `Your ${PIECE[t.piece]} on ${t.sq} can now be captured and you would lose material.` };
  }
  if (played.ok) {
    // a piece that was already attacked before the move and still is afterwards (and did not move itself)
    const from = uci.slice(0, 2);
    const stillHanging = new Set(played.hangs.map((t) => t.sq));
    const was = threatened(fenBefore, mover).filter((t) => !t.check && t.sq !== from && stillHanging.has(t.sq));
    if (was.length) {
      return { kind: 'missed-threat', reason: `Your ${PIECE[was[0].piece]} on ${was[0].sq} was already under attack and ${playedSan} did not save it.` };
    }
  }
  if (best && bestSan) {
    const win = threatened(fenBefore, other(mover)).find((t) => !t.check && t.sq === best.slice(2, 4) && t.by === best.slice(0, 2));
    if (win) return { kind: 'missed-capture', reason: `You skipped ${bestSan}, which wins the ${PIECE[win.piece]} on ${win.sq}.` };
    if (/[+#]$/.test(bestSan) && loss >= MISTAKE) {
      return { kind: 'missed-capture', reason: `You missed the check ${bestSan}, which was much stronger.` };
    }
  }
  return { kind: 'other', reason: bestSan ? `A better move was ${bestSan}.` : 'There was a better move.' };
}

/** Everything but the engine calls. beforeRes: analyse(fenBefore) result {cp|mate, best}; afterRes: eval of the position
 *  after the move for the OPPONENT to move ({cp}|{mate}), or null if the move was the engine's best (loss 0). */
export function buildVerdict({ fenBefore, uci, beforeRes, afterRes }) {
  const best = beforeRes.best || null;
  const playedSan = sanOf(fenBefore, uci);
  if (playedSan === null) throw new Error('illegal move for coach: ' + uci);
  const bestSan = sanOf(fenBefore, best);
  const afterEv = afterRes || { cp: -toCp(beforeRes) };
  const j = judgeLoss(beforeRes, afterEv, best, uci);
  let cls = j.class || 'good';
  // no real choice: one legal move, every move loses to mate, or the engine sees the mover mated by force whatever he plays
  // (getting mated one move sooner is not a blunder). Never a mistake warning then; at most a calm note.
  const legal = new Chess(fenBefore).moves().length;
  const matedBefore = beforeRes.mate !== undefined && beforeRes.mate !== null && beforeRes.mate < 0;
  const noChoice = legal === 1 || matedBefore || checkMove(fenBefore, uci).forced;
  if (noChoice) cls = 'good';
  const verdict = {
    lost: noChoice && legal > 1 && (matedBefore || checkMove(fenBefore, uci).forced),
    class: cls, loss: j.loss, best, bestSan, playedSan, kind: null, reason: '', arrows: [],
    eval: { before: j.before, after: j.after },
  };
  if (cls === 'good') {
    verdict.reason = verdict.lost ? 'Every move loses here, so there is nothing to take back.' : 'Good move.';
    return verdict;
  }
  const why = explainMove({ fenBefore, uci, best, beforeEv: beforeRes, cls, loss: j.loss });
  verdict.kind = why.kind;
  const w = buildWhy({ fenBefore, uci, beforeRes, afterRes: afterRes || null, loss: j.loss, cls, fallback: why });
  verdict.why = w;                       // lines for "Show why": { punish: {fen, moves}, better: {fen, moves} }
  verdict.reason = w.text || why.reason;
  verdict.arrows.push({ orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush: 'red' });
  if (best && best !== uci) verdict.arrows.push({ orig: best.slice(0, 2), dest: best.slice(2, 4), brush: 'green' });
  return verdict;
}

export function createCoach({ engine, depth = 10 }) {
  let chain = Promise.resolve();   // the engine answers one search at a time
  async function run({ fenBefore, uci, color, stale }) {
    if (stale && stale()) return null;       // the screen moved on while this waited its turn: no search for it
    const c = new Chess(fenBefore);
    if (color && c.turn() !== color) throw new Error('not that side to move');
    const beforeRes = await engine.analyse(fenBefore, depth);
    if (stale && stale()) return null;
    if (!beforeRes.best || beforeRes.best === uci) return buildVerdict({ fenBefore, uci, beforeRes, afterRes: null });
    try { c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { throw new Error('illegal move for coach: ' + uci); }
    let afterRes;
    if (c.isCheckmate()) afterRes = { mate: 0 };       // the mover mated: as good as it gets for the mover
    else if (c.isGameOver()) afterRes = { cp: 0 };     // stalemate or a draw by rule
    else { if (stale && stale()) return null; afterRes = await engine.analyse(c.fen(), depth); }
    return buildVerdict({ fenBefore, uci, beforeRes, afterRes });
  }
  return {
    judge(args) {
      const p = chain.then(() => run(args));
      chain = p.catch(() => {});
      return p;
    },
  };
}

// ---------- rendering (DOM building only, no innerHTML) ----------
const MARK = { good: '✓', inaccuracy: '?!', mistake: '?', blunder: '??' };
const TITLE = { good: 'Good', inaccuracy: 'Inaccuracy', mistake: 'Mistake', blunder: 'Blunder' };

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'onclick') e.addEventListener('click', v); else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids) if (k !== null && k !== undefined) e.append(k);
  return e;
}

export function renderVerdict(container, verdict, { onTakeback, onKeep, onShowBest, onShowWhy } = {}) {
  container.replaceChildren();
  const cls = verdict.class;
  const box = el('div', { class: 'coach-verdict ' + cls, 'data-testid': 'coach-verdict', 'data-class': cls, 'data-kind': verdict.kind || '', role: 'status' });
  const head = el('div', { class: 'coach-head' },
    el('span', { class: 'coach-mark', 'aria-hidden': 'true' }, MARK[cls]),
    el('strong', { class: 'coach-title', 'data-testid': 'coach-title' }, verdict.lost ? 'Every move loses here' : cls === 'good' ? 'Good' : `${verdict.playedSan} is ${cls === 'inaccuracy' ? 'an' : 'a'} ${cls}`));
  box.append(head);
  if (verdict.lost) box.append(el('p', { class: 'coach-reason', 'data-testid': 'coach-reason' }, 'Play on, there is nothing to take back.'));
  if (cls !== 'good') {
    box.append(el('p', { class: 'coach-reason', 'data-testid': 'coach-reason' }, verdict.reason));
    const bestLine = el('p', { class: 'coach-best', 'data-testid': 'coach-best', hidden: true },
      verdict.bestSan ? `Better: ${verdict.bestSan} (green arrow)` : 'No better move found.');
    box.append(bestLine);
    const actions = el('div', { class: 'coach-actions actions' });
    const done = () => { for (const b of actions.querySelectorAll('button')) b.disabled = true; };
    if (cls === 'mistake' || cls === 'blunder') {
      actions.append(
        el('button', { type: 'button', class: 'btn primary', 'data-testid': 'coach-takeback', onclick: () => { done(); if (onTakeback) onTakeback(verdict); } }, 'Take back and try again'),
        el('button', { type: 'button', class: 'btn', 'data-testid': 'coach-keep', onclick: () => { done(); if (onKeep) onKeep(verdict); } }, 'Keep it'),
        el('button', { type: 'button', class: 'btn', 'data-testid': 'coach-show-best', onclick: (ev) => { bestLine.hidden = false; ev.currentTarget.disabled = true; if (onShowBest) onShowBest(verdict); } }, 'Show me the best move'));
    } else if (onKeep) {
      actions.append(el('button', { type: 'button', class: 'btn', 'data-testid': 'coach-keep', onclick: () => { done(); onKeep(verdict); } }, 'Keep it'));
    }
    const lines = verdict.why && (verdict.why.punish || verdict.why.better);
    if (lines && onShowWhy) {
      let run = null;
      const why = el('button', { type: 'button', class: 'btn', 'data-testid': 'coach-show-why', onclick: (ev) => {
        const b = ev.currentTarget;
        if (run) { run.cancel(); run = null; b.textContent = 'Show why'; return; }
        b.textContent = 'Stop';
        run = onShowWhy(verdict, () => { run = null; b.textContent = 'Show why'; });
      } }, 'Show why');
      actions.append(why);
    }
    if (actions.children.length) box.append(actions);
  }
  container.append(box);
  return { clear() { container.replaceChildren(); } };
}

// ---------- end-of-game summary ----------
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

export function summarize(log) {
  const s = { moves: log.length, good: 0, inaccuracies: 0, mistakes: 0, blunders: 0, takebacks: 0, kinds: {}, mostCommonKind: null, text: '' };
  for (const e of log) {
    if (e.takeback) s.takebacks++;
    if (e.class === 'inaccuracy') s.inaccuracies++;
    else if (e.class === 'mistake') s.mistakes++;
    else if (e.class === 'blunder') s.blunders++;
    else { s.good++; continue; }
    if (e.kind) s.kinds[e.kind] = (s.kinds[e.kind] || 0) + 1;
  }
  let top = 0;
  for (const [k, n] of Object.entries(s.kinds)) if (n > top) { top = n; s.mostCommonKind = k; }
  const bad = s.mistakes + s.blunders;
  const tail = s.mostCommonKind ? `; most often: ${KIND_PHRASE[s.mostCommonKind] || s.mostCommonKind}.` : '.';
  if (s.takebacks) s.text = `You took back ${plural(s.takebacks, 'move')}${tail}`;
  else if (bad) s.text = `You made ${(bad === 1 ? '1 mistake or blunder' : `${bad} mistakes or blunders`)}${tail}`;
  else s.text = s.moves ? 'No mistakes or blunders. Well played.' : 'No moves to look at yet.';
  return s;
}
