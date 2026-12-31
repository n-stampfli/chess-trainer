// Openings: a small repertoire for each colour. Learn it move by move (with the reason), drill it with spaced repetition,
// see in the Games list where a game left it, swap a line for your own.
const KIND = { main: 'Main line', deviation: 'If they deviate', trap: 'Trap to punish' };

/** [{san}] or [san] -> "1. e4 e5 2. Nf3" (a line starting from the initial position) */
export function moveText(sans) {
  return sans.map((s, i) => (i % 2 === 0 ? `${i / 2 + 1}. ` : '') + (typeof s === 'string' ? s : s.san)).join(' ');
}
const BRUSHES = {   // arrows: cream = your move, ice = theirs, amber = the wrong move (no green or red)
  green: { key: 'g', color: '#f1e6c8', opacity: 0.9, lineWidth: 10 },
  blue: { key: 'b', color: '#b4c8dc', opacity: 0.85, lineWidth: 10 },
  red: { key: 'r', color: '#f2c46b', opacity: 0.9, lineWidth: 10 },
};
const sideLabel = (s) => (s === 'white' ? 'White' : 'Black');
const openingLabel = (o) => (o ? `${o.name} (${o.eco})` : 'No book name');

export function register(ctx) {
  const { h, api, POST, view } = ctx;
  ctx.loadCss('parts/openings.css');
  ctx.nav('Openings', '#/openings', 'openings');
  ctx.route(/^#\/openings$/, () => homeView());
  ctx.route(/^#\/openings\/learn\/([\w-]{1,64})$/, (m) => learnView(m[1]));
  ctx.route(/^#\/openings\/drill(?:\/([0-9a-f]{16}))?(?:\?(any))?$/, (m) => drillView(m[1] || null, !!m[2]));
  ctx.route(/^#\/openings\/edit(?:\/([\w-]{1,64}))?$/, (m) => editView(m[1] || null));
  ctx.homeSection(async () => {
    let r;
    try { r = await api('/api/openings/repertoire'); } catch { return null; }
    const s = r.stats;
    return h('a', { class: 'card openings-card', href: '#/openings/drill', 'data-testid': 'openings-home' },
      h('h3', {}, 'Openings'),
      h('div', { class: 'muted' }, s.due || s.new ? `${s.due} due, ${s.new} new positions in your repertoire. Train them for five minutes.` : 'Your repertoire is up to date. Come back tomorrow.'));
  });

  const board = (host, fen, orientation, extra = {}) => {
    const el = h('div', { class: 'board', 'data-testid': 'board', 'data-fen': fen });
    host.append(el);
    const cg = ctx.Chessground(el, { fen, orientation, viewOnly: true, coordinates: true, animation: { duration: 200 }, highlight: { lastMove: true, check: true }, drawable: { brushes: BRUSHES }, ...extra });
    ctx.setBoard(cg);
    return { el, cg };
  };
  const arrow = (uci, brush) => ({ orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush });
  const lastOf = (uci) => (uci ? [uci.slice(0, 2), uci.slice(2, 4)] : undefined);

  // ------------------------------------------------------------------ home
  let showSide = 'white';                       // the White | Black switch survives re-renders (turn on/off) within the session
  const family = (l) => {
    const n = l.opening && l.opening.name;
    if (n) return n.split(':')[0].trim();
    return l.custom ? 'My own lines' : l.title.split(':')[0].trim();
  };
  const disc = (side) => h('span', { class: 'disc ' + side, 'aria-hidden': 'true' });

  async function homeView() {
    const g = ctx.gen;
    let r;
    try { r = await api('/api/openings/repertoire'); } catch (e) { view.append(h('p', { class: 'status bad', role: 'alert' }, 'Could not load the repertoire: ' + e.message), h('a', { class: 'btn', href: '#/openings' }, 'Try again')); return; }
    if (g !== ctx.gen) return;
    const s = r.stats;
    const first = s.new === s.cards;            // nothing trained yet
    view.append(h('h1', {}, 'Openings'),
      h('div', { class: 'train-box' },
        first
          ? h('p', { class: 'train-why', 'data-testid': 'train-why' }, 'Pick the openings you want to know by heart. The app plays the opponent, you play your repertoire move.', h('br'), 'A wrong move comes back sooner, a right one comes back after a day or more.')
          : h('p', { class: 'train-why', 'data-testid': 'train-why' }, 'The app plays the opponent, you play your repertoire move.'),
        h('a', { class: 'btn primary train-btn', href: '#/openings/drill', 'data-testid': 'drill-start' }, 'Train openings'),
        h('p', { class: 'train-meta' }, s.due || s.new ? `${s.due} due today, ${s.new} new` : 'Nothing due. Come back tomorrow.'),
        h('p', { class: 'train-more' }, h('a', { href: '#/openings/drill?any', 'data-testid': 'drill-any' }, 'Practise anyway'), h('a', { href: '#/openings/edit', 'data-testid': 'new-line' }, 'Add my own line'))),
      h('div', { class: 'openings-stats', 'data-testid': 'openings-stats' },
        ...[[s.cards, 'positions'], [s.learned, 'known well'], [s.due, 'due', 'due-count'], [s.new, 'new']].map(([n, label, tid]) =>
          h('div', {}, h('strong', tid ? { 'data-testid': tid } : {}, String(n)), h('span', {}, label)))));
    if (r.conflicts.length) {
      view.append(h('p', { class: 'conflict', role: 'status', 'data-testid': 'conflicts' },
        h('strong', {}, 'Two of your lines disagree. '), `In ${r.conflicts.length} position${r.conflicts.length === 1 ? '' : 's'} two different moves are prepared (${r.conflicts[0].moves.join(' and ')}). The drill accepts both, but you should pick one: turn off or swap a line.`));
    }
    const sections = {};
    const switcher = h('div', { class: 'side-switch', role: 'group', 'aria-label': 'Which colour' });
    const apply = () => {
      for (const sd of ['white', 'black']) {
        sections[sd].hidden = sd !== showSide;
        switcher.querySelector('[data-testid=side-' + sd + ']').setAttribute('aria-pressed', String(sd === showSide));
      }
    };
    for (const side of ['white', 'black']) {
      const mine = r.lines.filter((l) => l.side === side);
      switcher.append(h('button', { 'data-testid': 'side-' + side, 'aria-pressed': 'false', onclick: () => { showSide = side; apply(); } }, disc(side), `As ${sideLabel(side)}`, h('span', { class: 'cnt' }, String(mine.length))));
      const sec = h('section', { class: 'side-section', 'data-testid': 'section-' + side, 'aria-label': 'Lines as ' + sideLabel(side) });
      const fams = new Map();
      for (const kind of ['main', 'deviation', 'trap']) for (const l of mine.filter((x) => x.kind === kind)) {
        const f = family(l);
        if (!fams.has(f)) fams.set(f, []);
        fams.get(f).push(l);
      }
      if (!mine.length) sec.append(h('p', { class: 'muted' }, `No lines as ${sideLabel(side)} yet. Add your own line to start.`));
      for (const [name, ls] of fams) {
        sec.append(h('section', { class: 'family', 'data-testid': 'family' },
          h('h3', {}, name, h('span', { class: 'cnt' }, `${ls.length} ${ls.length === 1 ? 'line' : 'lines'}`)),
          ...ls.map(lineRow)));
      }
      sections[side] = sec;
    }
    view.append(h('div', { class: 'side-head' }, switcher), sections.white, sections.black);
    apply();
    view.append(h('p', { class: 'muted foot' }, 'Opening names come from the lichess opening list. Lines are stored in openings/repertoire.json and in the database.'));
  }

  function lineRow(l) {
    const toggle = h('button', { 'data-testid': 'toggle-' + l.id, onclick: async (e) => {
      e.currentTarget.disabled = true;
      try { await api('/api/openings/line/active', POST({ id: l.id, active: !l.active })); ctx.route_now(); } catch (err) { e.currentTarget.disabled = false; e.currentTarget.textContent = 'Failed: ' + err.message; }
    } }, l.active ? 'Turn off' : 'Turn on');
    const menu = h('div', { class: 'line-menu', id: 'menu-' + l.id, hidden: true },
      h('a', { class: 'btn', href: '#/openings/learn/' + l.id, 'data-testid': 'learn-' + l.id }, 'Learn'),
      h('a', { class: 'btn', href: '#/openings/edit/' + l.id, 'data-testid': 'swap-' + l.id }, 'Swap line'), toggle,
      l.custom ? h('button', { 'data-testid': 'delete-' + l.id, onclick: async () => { if (confirm('Delete this line of yours?')) { try { await api('/api/openings/line/delete', POST({ id: l.id })); ctx.route_now(); } catch (e) { alert(e.message); } } } }, 'Delete') : '');
    const btn = h('button', { class: 'line-menu-btn', 'data-testid': 'menu-' + l.id, 'aria-expanded': 'false', 'aria-controls': 'menu-' + l.id, 'aria-label': 'Options for ' + l.title,
      onclick: () => { const open = menu.hidden; menu.hidden = !open; btn.setAttribute('aria-expanded', String(open)); } }, 'Options');
    return h('div', { class: 'line-row' + (l.active ? '' : ' off'), 'data-testid': 'line-' + l.id },
      h('div', { class: 'line-main' },
        h('div', { class: 'line-title' }, disc(l.side), h('strong', {}, l.title)),
        h('div', { class: 'line-moves' }, moveText(l.steps.slice(0, 12))),
        h('div', { class: 'line-meta' }, h('span', {}, sideLabel(l.side)), l.kind === 'main' ? '' : h('span', {}, KIND[l.kind]), h('span', {}, l.active ? `${l.known} of ${l.cards} known` : 'Turned off: not in your drill')),
        h('div', { class: 'line-book' }, openingLabel(l.opening))),
      btn, menu);
  }

  // ------------------------------------------------------------------ learn
  async function learnView(id) {
    const g = ctx.gen;
    let r;
    try { r = await api('/api/openings/repertoire'); } catch (e) { view.append(h('p', { class: 'status bad', role: 'alert' }, 'Could not load: ' + e.message)); return; }
    if (g !== ctx.gen) return;
    const line = r.lines.find((l) => l.id === id);
    if (!line) { view.append(h('p', { class: 'status bad', 'data-testid': 'no-line' }, 'That line does not exist.'), h('a', { class: 'btn', href: '#/openings' }, 'Back')); return; }
    const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    let k = 0;
    const host = h('div', { class: 'layout openings-learn' });
    const left = h('div', {});
    const panel = h('div', { class: 'panel' });
    host.append(left, panel);
    const b = board(left, START, line.side);
    const title = h('div', { class: 'learn-head' }, h('h1', {}, line.title), h('div', { class: 'muted', 'data-testid': 'learn-opening' }, ''), h('p', { class: 'plan', 'data-testid': 'learn-plan' }, line.plan));
    const stepNo = h('div', { class: 'step-no muted', 'data-testid': 'learn-step' }, '');
    const who = h('div', { class: 'who', 'data-testid': 'learn-who' }, '');
    const why = h('p', { class: 'why', 'data-testid': 'learn-why', role: 'status' }, '');
    const list = h('div', { class: 'movelist', 'data-testid': 'learn-moves' });
    const prev = h('button', { 'data-testid': 'learn-prev', onclick: () => show(k - 1) }, 'Back');
    const next = h('button', { class: 'primary', 'data-testid': 'learn-next', onclick: () => show(k + 1) }, 'Next move');
    line.steps.forEach((s, i) => list.append(h('button', { class: 'mv ' + (s.mine ? 'mine' : 'theirs'), 'data-testid': 'mv-' + (i + 1), onclick: () => show(i + 1) }, (s.ply % 2 === 1 ? `${(s.ply + 1) / 2}. ` : '') + s.san)));
    panel.append(title, stepNo, who, why, h('div', { class: 'actions' }, prev, next), list,
      h('div', { class: 'actions' }, h('a', { class: 'btn', href: '#/openings/drill', 'data-testid': 'learn-drill' }, 'Drill the positions'), h('a', { class: 'btn', href: '#/openings' }, 'All lines')));
    view.append(host);
    function show(n) {
      k = Math.max(0, Math.min(line.steps.length, n));
      const s = k ? line.steps[k - 1] : null;
      b.cg.set({ fen: s ? s.fen : START, lastMove: s ? lastOf(s.uci) : undefined });
      b.cg.setAutoShapes(s ? [arrow(s.uci, s.mine ? 'green' : 'blue')] : []);
      b.el.setAttribute('data-fen', s ? s.fen : START);
      title.querySelector('[data-testid=learn-opening]').textContent = openingLabel(s ? s.opening : null);
      stepNo.textContent = k ? `Move ${k} of ${line.steps.length}` : `Start: ${line.steps.length} moves in this line`;
      who.textContent = s ? (s.mine ? `You play ${s.san}` : `${line.side === 'white' ? 'Black' : 'White'} plays ${s.san}`) : `You are ${sideLabel(line.side)}. Press "Next move" to walk through the line.`;
      who.className = 'who ' + (s ? (s.mine ? 'mine' : 'theirs') : '');
      why.textContent = s ? (s.why || (s.mine ? '' : 'The usual reply at this point.')) : '';
      if (s && k === line.steps.length) why.textContent += ` End of the line. ${line.plan}`;
      list.querySelectorAll('.mv').forEach((el, i) => { el.classList.toggle('now', i === k - 1); if (i === k - 1) el.setAttribute('aria-current', 'step'); else el.removeAttribute('aria-current'); });
      prev.disabled = k === 0;
      next.disabled = k === line.steps.length;
    }
    show(0);
    document.onkeydown = (e) => { if (e.key === 'ArrowRight') show(k + 1); else if (e.key === 'ArrowLeft') show(k - 1); };
    ctx.onReset(() => { document.onkeydown = null; });
  }

  // ------------------------------------------------------------------ drill
  async function drillView(key, any) {
    const g = ctx.gen;
    let d;
    try { d = await api(key ? '/api/openings/card/' + key : '/api/openings/drill?n=10' + (any ? '&any=1' : '')); } catch (e) {
      view.append(h('p', { class: 'status bad', role: 'alert', 'data-testid': 'drill-error' }, e.message), h('a', { class: 'btn', href: '#/openings' }, 'Back'));
      return;
    }
    if (g !== ctx.gen) return;
    if (!d.cards.length) {
      view.append(h('h1', {}, 'Train openings'), h('div', { class: 'panel', 'data-testid': 'drill-empty' }, h('p', {}, 'Nothing is due right now. Wrong answers come back after a minute, right ones after a day or more.'),
        h('div', { class: 'actions' }, h('a', { class: 'btn primary', href: '#/openings/drill?any' }, 'Practise anyway'), h('a', { class: 'btn', href: '#/openings' }, 'Back'))));
      return;
    }
    const queue = d.cards.slice();
    const requeued = new Set();
    const results = [];
    let i = 0;
    const total = queue.length;
    next();

    function next() {
      if (g !== ctx.gen) return;
      if (i >= queue.length) return summary();
      card(queue[i]);
    }

    function card(c) {
      const color = c.side;
      const turn = color === 'white' ? 'w' : 'b';
      const wrap = h('div', { class: 'layout openings-drill' });
      const left = h('div', {});
      const panel = h('div', { class: 'panel' });
      wrap.append(left, panel);
      view.replaceChildren(wrap);
      const first = !!c.prev_fen;
      const b = board(left, first ? c.prev_fen : c.fen, color, { viewOnly: false });
      const head = h('div', { class: 'qhead' }, h('strong', { 'data-testid': 'drill-progress' }, `Position ${Math.min(i + 1, queue.length)} of ${queue.length}`), h('span', { class: 'muted' }, key ? 'One position from a game' : ''));
      const where = h('div', { class: 'where' }, h('div', {}, c.line.title), c.opening ? h('div', { class: 'muted' }, openingLabel(c.opening)) : '');
      const line = h('p', { class: 'moves-line', 'data-testid': 'drill-line' }, c.path.length ? moveText(c.path) : 'Start of the game');
      const ask = h('p', { class: 'ask status', role: 'status', 'data-testid': 'drill-msg' }, first ? 'Watch the opponent...' : `Your move as ${sideLabel(color)}.`);
      const fb = h('div', { class: 'feedback', 'data-testid': 'drill-feedback', role: 'status' });
      const actions = h('div', { class: 'actions' });
      panel.append(head, where, line, ask, fb, actions);
      let locked = true;
      const unlock = () => {
        const chess = new ctx.Chess(c.fen);
        b.cg.set({ fen: c.fen, lastMove: lastOf(c.last), turnColor: color, movable: { free: false, color, dests: ctx.dests(chess), showDests: true, events: { after: (from, to) => answer(from, to, chess) } } });
        b.el.setAttribute('data-fen', c.fen);
        ask.textContent = `Your move as ${sideLabel(color)}. What does your repertoire play?`;
        locked = false;
      };
      if (first) {
        b.cg.set({ lastMove: undefined });
        ctx.later(() => { if (g === ctx.gen) { b.cg.set({ fen: c.fen, lastMove: lastOf(c.last), turnColor: color }); ctx.later(unlock, 350); } }, 500);
      } else unlock();

      async function answer(from, to, chess) {
        if (locked) return;
        locked = true;
        let uci = from + to;
        const mv = chess.moves({ verbose: true }).find((m) => m.from === from && m.to === to);
        if (mv && mv.promotion) { const p = await ctx.pickPromotion(turn); uci += p || 'q'; }
        b.cg.set({ movable: { color: undefined } });
        let r;
        try { r = await api('/api/openings/answer', POST({ key: c.key, move: uci, attempt_id: ctx.newId() })); } catch (e) {
          if (g !== ctx.gen) return;
          b.cg.set({ fen: c.fen, lastMove: lastOf(c.last) });
          ask.className = 'ask status bad';
          ask.textContent = 'Could not save that answer (' + e.message + '). Try the move again.';
          unlock();
          return;
        }
        if (g !== ctx.gen) return;
        const exp = r.expected[0];
        fb.replaceChildren();
        if (r.correct) {
          ask.className = 'ask status good';
          ask.textContent = `Correct: ${r.played.san}`;
          b.cg.setAutoShapes([arrow(r.played.uci, 'green')]);
          results.push({ c, ok: true });
        } else {
          ask.className = 'ask status bad';
          ask.textContent = `Not ${r.played.san}. Your repertoire plays ${r.expected.map((x) => x.san).join(' or ')}.`;
          b.cg.set({ fen: c.fen, lastMove: lastOf(c.last) });
          b.cg.setAutoShapes([arrow(exp.uci, 'green'), arrow(r.played.uci, 'red')]);
          results.push({ c, ok: false, played: r.played.san, expected: r.expected.map((x) => x.san).join(' or ') });
          if (!requeued.has(c.key)) { requeued.add(c.key); queue.splice(Math.min(i + 4, queue.length), 0, c); }
        }
        fb.append(h('p', { class: 'why', 'data-testid': 'drill-why' }, exp.why || ''),
          r.correct ? '' : h('p', { class: 'muted' }, 'This position comes back in a minute, and again sooner than the others.'));
        const nextBtn = h('button', { class: 'primary', 'data-testid': 'drill-next', onclick: () => { i++; next(); } }, i + 1 >= queue.length ? 'Finish' : 'Next position');
        actions.replaceChildren(nextBtn, h('a', { class: 'btn', href: '#/openings/learn/' + c.line.id, 'data-testid': 'drill-learn' }, 'See the line'));
        nextBtn.focus();
      }
    }

    function summary() {
      const first = new Map();
      for (const r of results) if (!first.has(r.c.key)) first.set(r.c.key, r);
      const right = [...first.values()].filter((r) => r.ok).length;
      const missed = [...first.values()].filter((r) => !r.ok);
      const box = h('div', { class: 'panel', 'data-testid': 'drill-summary' }, h('h1', {}, `${right} of ${first.size} right first time`));
      if (missed.length) {
        box.append(h('p', {}, 'To remember:'), h('ul', { class: 'missed' }, missed.map((m) => h('li', {}, `${moveText(m.c.path.concat([{ san: '?' }]))}: your repertoire plays ${m.expected}`))));
      } else box.append(h('p', { class: 'good' }, 'All of them. They come back after a day.'));
      box.append(h('div', { class: 'actions' }, h('a', { class: 'btn primary', href: '#/openings', 'data-testid': 'drill-done' }, 'Back to the repertoire'),
        key ? '' : h('button', { 'data-testid': 'drill-again', onclick: () => ctx.route_now() }, 'Another set')));
      ctx.setBoard(null);   // the old board (with its arrows) must not redraw on the page's next resize once its element is gone
      view.replaceChildren(h('h1', {}, 'Training done'), box);
    }
  }

  // ------------------------------------------------------------------ editor: swap a line for your own
  async function editView(replaceId) {
    const g = ctx.gen;
    let r = null;
    try { r = await api('/api/openings/repertoire'); } catch { /* the editor works without it, only no prefill */ }
    if (g !== ctx.gen) return;
    const old = r && replaceId ? r.lines.find((l) => l.id === replaceId) : null;
    if (replaceId && !old) { view.append(h('p', { class: 'status bad' }, 'That line does not exist.'), h('a', { class: 'btn', href: '#/openings' }, 'Back')); return; }
    const st = { side: old ? old.side : 'white', title: old ? (old.custom ? old.title : 'My ' + old.title) : '', kind: old ? old.kind : 'main', moves: [] };
    const chess = new ctx.Chess();
    const wrap = h('div', { class: 'layout openings-edit' });
    const left = h('div', {});
    const panel = h('div', { class: 'panel' });
    wrap.append(left, panel);
    const b = board(left, chess.fen(), st.side, { viewOnly: false });
    const titleIn = h('input', { type: 'text', maxlength: '90', 'data-testid': 'edit-title', value: st.title, 'aria-label': 'Title of the line', oninput: (e) => { st.title = e.target.value; } });
    const sideSel = h('select', { 'data-testid': 'edit-side', 'aria-label': 'Which colour you play', onchange: (e) => { st.side = e.target.value; b.cg.set({ orientation: st.side }); } },
      h('option', { value: 'white', ...(st.side === 'white' ? { selected: true } : {}) }, 'I play White'), h('option', { value: 'black', ...(st.side === 'black' ? { selected: true } : {}) }, 'I play Black'));
    const kindSel = h('select', { 'data-testid': 'edit-kind', 'aria-label': 'Kind of line', onchange: (e) => { st.kind = e.target.value; } },
      ...Object.entries(KIND).map(([k, v]) => h('option', { value: k, ...(st.kind === k ? { selected: true } : {}) }, v)));
    const list = h('ol', { class: 'edit-moves', 'data-testid': 'edit-moves' });
    const msg = h('p', { class: 'status', role: 'status', 'data-testid': 'edit-msg' }, '');
    function rerender() {
      list.replaceChildren(...st.moves.map((m, idx) => {
        const mine = (idx % 2 === 0) === (st.side === 'white');
        return h('li', { class: mine ? 'mine' : 'theirs' }, h('span', { class: 'san' }, (idx % 2 === 0 ? `${idx / 2 + 1}. ` : '') + m.san + (mine ? ' (you)' : '')),
          h('input', { type: 'text', maxlength: '300', placeholder: mine ? 'Why this move? (one sentence)' : 'What they want (optional)', 'aria-label': 'Why move ' + (idx + 1), 'data-testid': 'edit-why-' + (idx + 1), value: m.why, oninput: (e) => { m.why = e.target.value; } }));
      }));
      cgSync();
    }
    function cgSync() {
      const turn = chess.turn() === 'w' ? 'white' : 'black';
      b.cg.set({ fen: chess.fen(), turnColor: turn, lastMove: st.moves.length ? lastOf(st.moves[st.moves.length - 1].uci) : undefined,
        movable: { free: false, color: turn, dests: ctx.dests(chess), showDests: true, events: { after: onMove } } });
    }
    async function onMove(from, to) {
      const mv = chess.moves({ verbose: true }).find((m) => m.from === from && m.to === to);
      if (!mv) return cgSync();
      let promo = mv.promotion ? await ctx.pickPromotion(chess.turn()) : undefined;
      const done = chess.move({ from, to, promotion: promo || (mv.promotion ? 'q' : undefined) });
      st.moves.push({ uci: from + to + (done.promotion || ''), san: done.san, why: '' });
      msg.textContent = '';
      rerender();
    }
    function replay(moves) {
      chess.reset();
      st.moves = [];
      for (const m of moves) {
        const done = chess.move({ from: m.uci.slice(0, 2), to: m.uci.slice(2, 4), promotion: m.uci[4] });
        if (!done) break;
        st.moves.push({ uci: m.uci, san: done.san, why: m.why || '' });
      }
      rerender();
    }
    const undo = h('button', { 'data-testid': 'edit-undo', onclick: () => { replay(st.moves.slice(0, -1)); } }, 'Take back the last move');
    const clear = h('button', { 'data-testid': 'edit-clear', onclick: () => replay([]) }, 'Start again');
    const copy = old ? h('button', { 'data-testid': 'edit-copy', onclick: () => { st.side = old.side; sideSel.value = old.side; b.cg.set({ orientation: old.side }); replay(old.steps.map((s) => ({ uci: s.uci, why: s.why }))); } }, 'Start from the line I am swapping') : '';
    const save = h('button', { class: 'primary', 'data-testid': 'edit-save', onclick: async (e) => {
      const btn = e.currentTarget;
      msg.className = 'status';
      if (!st.title.trim()) { msg.className = 'status bad'; msg.textContent = 'Give the line a name.'; return; }
      if (!st.moves.length) { msg.className = 'status bad'; msg.textContent = 'Play at least one move on the board.'; return; }
      btn.disabled = true;
      try {
        const res = await api('/api/openings/line', POST({ side: st.side, kind: st.kind, title: st.title.trim(), plan: '', ...(old ? { replaces: old.id } : {}), moves: st.moves.map((m) => ({ uci: m.uci, why: m.why.trim() })) }));
        if (g !== ctx.gen) return;
        ctx.go('#/openings');
        void res;
      } catch (err) { btn.disabled = false; msg.className = 'status bad'; msg.textContent = 'Not saved: ' + err.message; }
    } }, old ? 'Save and turn the old line off' : 'Save line');
    panel.append(h('h1', {}, old ? 'Swap a line' : 'Add my own line'),
      h('p', { class: 'sub' }, old ? `You are replacing "${old.title}". Play your line on the board, both colours, from the start. Every move is checked. The old line is only turned off, you can turn it on again.` : 'Play the line on the board, both colours, from the start. Every move is checked.'),
      h('label', { class: 'field' }, 'Name ', titleIn), h('div', { class: 'field' }, sideSel, kindSel),
      h('div', { class: 'actions' }, copy, undo, clear), list, msg, h('div', { class: 'actions' }, save, h('a', { class: 'btn', href: '#/openings' }, 'Cancel')));
    view.append(wrap);
    cgSync();
  }
}
