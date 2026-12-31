// First / back / forward / latest row for a move list, plus the keys (Left/Right step, Home/End jump).
// Pure DOM helper: state lives in the caller. stepNav({ h, cur, max, go }) -> { el, update(), onKey(e) }
//   cur(): the shown position 0..max, max(): number of plies, go(n): show position n (the caller clamps; max = live).
const ICON = {
  first: '<path d="M6 5v14M19 5L9 12l10 7z"/>',
  back: '<path d="M17 5L7 12l10 7z"/>',
  forward: '<path d="M7 5l10 7-10 7z"/>',
  last: '<path d="M18 5v14M5 5l10 7L5 19z"/>',
};
const LABEL = { first: 'First move', back: 'Back one move', forward: 'Forward one move', last: 'Latest position' };

export function isTyping(el) {
  if (!el) return false;
  const t = (el.tagName || '').toUpperCase();
  return t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || !!el.isContentEditable;
}

/** the position a key leads to, or null when the key is not a step key */
export function keyTarget(key, cur, max) {
  if (key === 'ArrowLeft') return Math.max(0, cur - 1);
  if (key === 'ArrowRight') return Math.min(max, cur + 1);
  if (key === 'Home') return 0;
  if (key === 'End') return max;
  return null;
}

export function stepNav({ h, cur, max, go }) {
  const btn = (k, to) => {
    const b = h('button', { type: 'button', class: 'stepbtn', 'data-testid': 'step-' + k, 'aria-label': LABEL[k], title: LABEL[k], onclick: () => go(to()) });
    b.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round">${ICON[k]}</svg>`;
    return b;
  };
  const b = { first: btn('first', () => 0), back: btn('back', () => cur() - 1), forward: btn('forward', () => cur() + 1), last: btn('last', () => max()) };
  const el = h('div', { class: 'stepnav', role: 'group', 'aria-label': 'Move navigation' }, b.first, b.back, b.forward, b.last);
  function update() {
    const c = cur(), m = max();
    b.first.disabled = b.back.disabled = c <= 0;
    b.forward.disabled = b.last.disabled = c >= m;
  }
  function onKey(e) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return false;
    const t = keyTarget(e.key, cur(), max());
    if (t === null) return false;
    e.preventDefault(); go(t);
    return true;
  }
  update();
  return { el, update, onKey };
}
