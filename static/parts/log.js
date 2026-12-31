// Activity: what the event log has recorded (counts per kind and per day, the latest puzzle attempts with time per move).
// The full data is JSON at /api/log (see src/events.rs).
/** The three cells of a "Latest puzzles" row from one logged event. Defensive: any event row may be malformed
 * (old format, hand-edited, a client post), and one bad row must not break the whole view. */
export function attemptView(e) {
  const d = e && typeof e.data === 'object' && e.data !== null && !Array.isArray(e.data) ? e.data : {};
  const secs = (ms) => (ms / 1000).toFixed(1) + ' s';
  const moves = Array.isArray(d.moves) ? d.moves.filter((m) => m && typeof m === 'object' && Number.isFinite(m.ms)) : [];
  return {
    puzzle: `${typeof d.theme === 'string' ? d.theme : '?'} ${Number.isFinite(d.puzzle_rating) ? d.puzzle_rating : '?'}`,
    result: d.solved ? (d.score === 1 ? 'solved' : 'solved, helped') : 'missed',
    perMove: moves.map((m) => secs(m.ms) + (m.ok ? '' : ' (wrong)')).join(' · ') || '-',
  };
}

export function register(ctx) {
  const { h, api } = ctx;
  ctx.route(/^#\/log$/, () => activity());
  ctx.progressSection(async () => {
    const s = await api('/api/log/summary');
    return h('p', { class: 'muted', 'data-testid': 'log-link' }, `Everything you do is logged to adapt the training (${s.total} events). `,
      h('a', { href: '#/log' }, 'See the activity'));
  });

  async function activity() {
    const g = ctx.gen;
    const [sum, att] = await Promise.all([api('/api/log/summary'), api('/api/log?kind=puzzle_attempt&limit=5000')]);
    if (g !== ctx.gen) return;
    const kinds = Object.entries(sum.by_kind).sort((a, b) => b[1] - a[1]);
    const kindTable = h('table', { 'data-testid': 'log-kinds' }, h('tr', {}, h('th', {}, 'Event'), h('th', {}, 'Count')),
      ...kinds.map(([k, n]) => h('tr', {}, h('td', {}, k), h('td', {}, String(n)))));
    const dayTable = h('table', { 'data-testid': 'log-days' }, h('tr', {}, h('th', {}, 'Day'), h('th', {}, 'Events'), h('th', {}, 'What')),
      ...sum.by_day.slice(0, 14).map((d) => h('tr', {}, h('td', {}, d.day), h('td', {}, String(d.total)),
        h('td', { class: 'muted' }, Object.entries(d.kinds).map(([k, n]) => `${k} ${n}`).join(', ')))));
    const last = att.events.slice(-10).reverse();
    const attTable = h('table', { 'data-testid': 'log-attempts' }, h('tr', {}, h('th', {}, 'Puzzle'), h('th', {}, 'Result'), h('th', {}, 'Time per move')),
      ...last.map((e) => { const v = attemptView(e); return h('tr', {}, h('td', {}, v.puzzle), h('td', {}, v.result), h('td', {}, v.perMove)); }));
    ctx.view.append(h('h1', {}, 'Activity'),
      h('p', { class: 'sub', 'data-testid': 'log-total' }, `${sum.total} events logged. `, h('a', { href: '/api/log?limit=1000' }, 'Raw JSON')),
      h('h2', {}, 'Latest puzzles'), h('div', { class: 'panel logbox' }, last.length ? attTable : h('p', { class: 'muted' }, 'No puzzles yet. Play one from Themes and it shows up here.')),
      h('h2', {}, 'By day'), h('div', { class: 'panel logbox' }, sum.by_day.length ? dayTable : h('p', { class: 'muted' }, 'Nothing yet. Events appear as you train.')),
      h('h2', {}, 'By kind'), h('div', { class: 'panel logbox' }, kinds.length ? kindTable : h('p', { class: 'muted' }, 'Nothing yet. Events appear as you train.')));
  }
}
