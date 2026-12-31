// Captured pieces next to the board: what each side has taken, grouped by type, plus the material lead (+2) of the side that is ahead.
// Counted from the position (start set minus what is on the board), so promotions and takebacks need no history.
import { VALUE } from './safety.js';

const START = { q: 1, r: 2, b: 2, n: 2, p: 8 };
const ORDER = ['q', 'r', 'b', 'n', 'p'];
const NAME = { q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };

/** fen -> { w: {taken: [{type, n}], lead}, b: {...} }. w.taken = black pieces White has captured. lead = points ahead (0 if not ahead). */
export function capturedInfo(fen) {
  const on = { w: {}, b: {} };
  let pts = { w: 0, b: 0 };
  for (const ch of fen.split(' ')[0]) {
    const l = ch.toLowerCase();
    if (!(l in VALUE) || l === 'k') continue;
    const side = ch === l ? 'b' : 'w';
    on[side][l] = (on[side][l] || 0) + 1;
    pts[side] += VALUE[l];
  }
  // pieces above the start count are promotions: each one stands for a pawn that is not on the board but was not captured
  const promoted = (side) => ['q', 'r', 'b', 'n'].reduce((n, t) => n + Math.max(0, (on[side][t] || 0) - START[t]), 0);
  const taken = (victim) => ORDER.map((t) => ({ type: t, n: Math.max(0, START[t] - (on[victim][t] || 0) - (t === 'p' ? promoted(victim) : 0)) })).filter((x) => x.n > 0);
  const diff = (pts.w - pts.b) / 100;
  return { w: { taken: taken('b'), lead: Math.max(0, diff) }, b: { taken: taken('w'), lead: Math.max(0, -diff) } };
}

/** Fill `el` with the pieces `color` ('w'|'b') has captured and the lead. Plain DOM, no innerHTML. */
export function renderCaptured(el, fen, color) {
  const info = capturedInfo(fen)[color];
  const victim = color === 'w' ? 'black' : 'white';
  el.replaceChildren();
  el.dataset.lead = String(info.lead);
  el.dataset.taken = info.taken.map((x) => x.n + x.type).join('');
  for (const g of info.taken) {
    const grp = document.createElement('span');
    grp.className = 'cap-group';
    for (let i = 0; i < g.n; i++) {
      const w = document.createElement('span');
      w.className = 'cg-wrap capwrap';
      const p = document.createElement('piece');
      p.className = `${NAME[g.type]} ${victim}`;
      w.append(p);
      grp.append(w);
    }
    el.append(grp);
  }
  if (info.lead > 0) {
    const s = document.createElement('span');
    s.className = 'cap-lead';
    s.textContent = '+' + info.lead;
    el.append(s);
  }
  el.setAttribute('aria-label', info.taken.length ? 'Captured: ' + info.taken.map((x) => `${x.n} ${NAME[x.type]}${x.n > 1 ? 's' : ''}`).join(', ') + (info.lead ? `, ${info.lead} points ahead` : '') : 'Nothing captured yet');
}
