// Board vision: learn the board's letters and numbers. Two modes, as White and as Black, 30-second rounds:
//   find: a square name is shown (e.g. "e4"): click that square.
//   name: a square lights up: type or pick its name.
const FILES = 'abcdefgh';
const MODE_TEXT = { find: 'Click the square', name: 'Name the square' };
const KEY = 'vision.help';

function readHelp() { try { return localStorage.getItem(KEY) !== '0'; } catch { return true; } }
function saveHelp(v) { try { localStorage.setItem(KEY, v ? '1' : '0'); } catch { /* private window: just not remembered */ } }
const randSquare = (not) => {
  for (;;) {
    const sq = FILES[Math.floor(Math.random() * 8)] + (1 + Math.floor(Math.random() * 8));
    if (sq !== not) return sq;
  }
};
/** the square under a click on the board element (cgBoard = the <cg-board> element) */
export function squareAt(rect, x, y, orientation) {
  const fx = (x - rect.left) / rect.width, fy = (y - rect.top) / rect.height;
  if (fx < 0 || fx >= 1 || fy < 0 || fy >= 1) return null;
  const c = Math.floor(fx * 8), r = Math.floor(fy * 8);
  return orientation === 'white' ? FILES[c] + (8 - r) : FILES[7 - c] + (r + 1);
}
/** "E4", " e4 ", "e 4" -> "e4" or null */
export function parseSquare(text) {
  const m = String(text).toLowerCase().replace(/\s+/g, '').match(/^([a-h])([1-8])$/);
  return m ? m[1] + m[2] : null;
}

export function register(ctx) {
  const { h, api, POST, view } = ctx;
  ctx.loadCss('parts/vision.css');
  ctx.nav('Board', '#/vision', 'vision');
  ctx.homeSection(() => h('a', { class: 'card vision-card', href: '#/vision', 'data-testid': 'vision-home' },
    h('h3', {}, 'Learn the board'), h('div', { class: 'muted' }, 'Coordinates: the letters and numbers of every square, as White and as Black. 30-second rounds.')));
  ctx.route(/^#\/vision(?:\?secs=(\d{1,3}))?$/, (m) => pickView(m[1] ? Math.max(3, Math.min(120, +m[1])) : 30));

  // ---------- picker ----------
  async function pickView(secs) {
    const g = ctx.gen;
    let stats = { best: {}, recent: [], rounds: 0 };
    try { stats = await api('/api/vision/stats'); } catch { /* scores are optional */ }
    if (g !== ctx.gen) return;
    const sel = { mode: 'find', side: 'white', help: readHelp() };
    const opt = (key, value, label, tid) => h('button', { class: 'vopt', 'data-testid': tid, 'aria-pressed': String(sel[key] === value), onclick: (e) => {
      sel[key] = value;
      e.currentTarget.parentElement.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === e.currentTarget)));
      bestLine.textContent = bestText();
    } }, label);
    const bestText = () => { const b = stats.best[sel.mode + '-' + sel.side]; return b ? `Your best (30 s): ${b}` : 'No round yet: your first score is your best.'; };
    const bestLine = h('p', { class: 'meta', 'data-testid': 'vision-best' }, bestText());
    const help = h('input', { type: 'checkbox', id: 'vhelp', 'data-testid': 'vision-help', ...(sel.help ? { checked: true } : {}), onchange: (e) => { sel.help = e.target.checked; saveHelp(sel.help); } });
    view.append(h('h1', {}, 'Learn the board'),
      h('div', { class: 'panel vision-pick' },
        h('p', { class: 'sub' }, `${secs} seconds per round. Score = correct answers. ${secs === 30 ? '' : '(Practice round: it does not set a record.)'}`),
        h('div', { class: 'optrow', role: 'group', 'aria-label': 'Mode' }, opt('mode', 'find', 'Click the square: "e4" is shown', 'mode-find'), opt('mode', 'name', 'Name the square: it lights up', 'mode-name')),
        h('div', { class: 'optrow', role: 'group', 'aria-label': 'Side' }, opt('side', 'white', 'As White (a1 bottom left)', 'side-white'), opt('side', 'black', 'As Black (h8 bottom left)', 'side-black')),
        h('label', { class: 'check', for: 'vhelp' }, help, ' Show the letters and numbers on the board edge (a help: turn it off to test yourself)'),
        bestLine,
        h('div', { class: 'actions' }, h('button', { class: 'primary', 'data-testid': 'vision-start', onclick: () => round({ ...sel }, secs, stats.best[sel.mode + '-' + sel.side] || 0) }, 'Start'))));
  }

  // ---------- one round ----------
  function round(cfg, secs, previousBest) {
    ctx.reset();
    const g = ctx.gen;
    const st = { score: 0, wrong: 0, target: randSquare(), over: false, start: performance.now() };
    const boardEl = h('div', { class: 'board vision-board', 'data-testid': 'board' });
    const target = h('div', { class: 'vision-target', 'data-testid': 'vision-target', role: 'status' }, '');
    const answer = h('span', { class: 'sr-only', 'data-testid': 'vision-answer' }, '');
    const scoreEl = h('div', { class: 'vision-score', 'data-testid': 'vision-score' }, '0');
    const msg = h('div', { class: 'status', 'data-testid': 'vision-msg', role: 'status' }, '');
    const bar = h('div', { class: 'bar', 'aria-hidden': 'true' }, h('i', { style: 'width:100%' }));
    const clock = h('div', { class: 'meta vision-clock', 'data-testid': 'vision-time' }, secs + ' s');
    let input = null;
    const nameUi = h('div', { class: 'vision-name', hidden: cfg.mode !== 'name' });
    if (cfg.mode === 'name') {
      input = h('input', { type: 'text', class: 'vision-input', 'data-testid': 'vision-input', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', maxlength: '3', 'aria-label': 'Square name, for example e4', placeholder: 'e4' });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitName(input.value); } });
      let pickedFile = null;
      const fileBtns = [...FILES].map((f) => h('button', { 'data-testid': 'pick-' + f, onclick: () => { pickedFile = f; fileBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.textContent === f))); } }, f));
      const rankBtns = [1, 2, 3, 4, 5, 6, 7, 8].map((r) => h('button', { 'data-testid': 'pick-' + r, onclick: () => { if (pickedFile) { const f = pickedFile; pickedFile = null; fileBtns.forEach((b) => b.setAttribute('aria-pressed', 'false')); submitName(f + r); } } }, String(r)));
      nameUi.append(h('div', { class: 'vision-pickrow' }, input, h('button', { class: 'primary', onclick: () => submitName(input.value) }, 'OK')),
        h('div', { class: 'vision-keys', 'aria-label': 'Pick the file, then the rank' }, ...fileBtns), h('div', { class: 'vision-keys' }, ...rankBtns));
    }
    view.append(h('div', { class: 'layout vision-layout' }, boardEl,
      h('div', { class: 'panel' }, h('div', { class: 'meta' }, `${MODE_TEXT[cfg.mode]} · as ${cfg.side === 'white' ? 'White' : 'Black'}`), target, answer, nameUi, scoreEl, msg, bar, clock,
        h('div', { class: 'actions' }, h('a', { class: 'btn', href: '#/vision', onclick: (e) => { e.preventDefault(); ctx.route_now(); } }, 'Stop')))));
    const board = ctx.Chessground(boardEl, { fen: '8/8/8/8/8/8/8/8', orientation: cfg.side, viewOnly: true, coordinates: cfg.help, animation: { enabled: false }, highlight: { lastMove: false, check: false } });
    ctx.setBoard(board);
    if (input) input.focus({ preventScroll: true });
    nextTarget(false);

    function show() {
      answer.textContent = st.target;
      if (cfg.mode === 'find') { target.textContent = st.target; board.setShapes([]); }
      else { target.textContent = 'Which square is lit?'; board.setShapes([{ orig: st.target, brush: 'blue' }]); board.set({ selected: st.target }); }
    }
    function nextTarget(advance = true) { if (advance) st.target = randSquare(st.target); show(); }
    function result(ok, shown) {
      if (st.over) return;
      if (ok) { st.score++; scoreEl.textContent = String(st.score); msg.className = 'status good'; msg.textContent = 'Correct'; }
      else { st.wrong++; msg.className = 'status bad'; msg.textContent = shown; }
      nextTarget();
      if (input) { input.value = ''; input.focus({ preventScroll: true }); }
    }
    function submitName(text) {
      if (st.over) return;
      const sq = parseSquare(text);
      if (!sq) { msg.className = 'status bad'; msg.textContent = 'Type a letter a-h and a number 1-8, like e4.'; return; }
      result(sq === st.target, `Not ${sq}: it was ${st.target}`);
    }
    boardEl.addEventListener('click', (e) => {
      if (cfg.mode !== 'find' || st.over) return;
      const cgb = boardEl.querySelector('cg-board');
      const sq = cgb && squareAt(cgb.getBoundingClientRect(), e.clientX, e.clientY, cfg.side);
      if (!sq) return;
      result(sq === st.target, `That was ${sq}`);
    });
    const tick = setInterval(() => {
      if (g !== ctx.gen) { clearInterval(tick); return; }
      const left = Math.max(0, secs - (performance.now() - st.start) / 1000);
      bar.firstChild.style.width = (left / secs * 100).toFixed(1) + '%';
      clock.textContent = Math.ceil(left) + ' s';
      if (left <= 0) { clearInterval(tick); finish(); }
    }, 100);
    ctx.onReset(() => clearInterval(tick));

    async function finish() {
      st.over = true;
      board.setShapes([]);
      const aid = ctx.newId();
      let res = null, err = '';
      try { res = await api('/api/vision/round', POST({ mode: cfg.mode, side: cfg.side, help: cfg.help, secs, score: st.score, wrong: st.wrong, attempt_id: aid })); }
      catch (e) { err = e.message; }
      if (g !== ctx.gen) return;
      const total = st.score + st.wrong;
      const acc = total ? Math.round(st.score / total * 100) : 0;
      const record = secs === 30 && res && res.new_best;
      view.replaceChildren(h('div', { class: 'panel vision-result', 'data-testid': 'vision-result' },
        h('h1', {}, `${st.score} correct`),
        h('dl', { class: 'vision-facts' },
          h('div', {}, h('dt', {}, 'Wrong'), h('dd', {}, String(st.wrong))),
          h('div', {}, h('dt', {}, 'Right'), h('dd', {}, acc + '%')),
          h('div', {}, h('dt', {}, 'Mode'), h('dd', {}, cfg.mode === 'find' ? 'Click the square' : 'Name the square')),
          h('div', {}, h('dt', {}, 'Side'), h('dd', {}, cfg.side === 'white' ? 'White' : 'Black')),
          h('div', {}, h('dt', {}, 'Coordinates'), h('dd', {}, cfg.help ? 'on' : 'off'))),
        record ? h('p', { class: 'status good', 'data-testid': 'vision-newbest' }, 'New best!') : '',
        res && secs === 30 ? h('p', { class: 'meta' }, `Best: ${res.best}` + (previousBest ? ` (before: ${previousBest})` : '')) : '',
        err ? h('p', { class: 'status bad', role: 'alert' }, 'Could not save this round: ' + err) : '',
        h('div', { class: 'actions' }, h('button', { class: 'primary', 'data-testid': 'vision-again', onclick: () => round(cfg, secs, res ? res.best : previousBest) }, 'Again'),
          h('a', { class: 'btn', href: '#/vision', onclick: (e) => { e.preventDefault(); ctx.route_now(); } }, 'Change mode'), h('a', { class: 'btn', href: '#/progress' }, 'Progress'))));
    }
  }

  // ---------- progress block ----------
  ctx.progressSection(async () => {
    const s = await api('/api/vision/stats');
    const box = h('div', { 'data-testid': 'vision-progress' }, h('h2', {}, 'Board vision (30-second rounds)'));
    if (!s.rounds) { box.append(h('p', { class: 'muted' }, 'No coordinate rounds yet.'), h('a', { class: 'btn', href: '#/vision' }, 'Try one')); return box; }
    const tbl = h('table', {}, h('tr', {}, h('th', {}, 'Mode'), h('th', {}, 'Best'), h('th', {}, 'Last rounds')));
    for (const mode of ['find', 'name']) for (const side of ['white', 'black']) {
      const rows = s.recent.filter((r) => r.mode === mode && r.side === side);
      if (!rows.length) continue;
      tbl.append(h('tr', {}, h('td', {}, `${mode === 'find' ? 'Click' : 'Name'} · ${side}`), h('td', {}, String(s.best[mode + '-' + side])), h('td', {}, rows.slice(-8).map((r) => r.score).join(' → '))));
    }
    box.append(h('div', { class: 'panel' }, tbl));
    return box;
  });
}
