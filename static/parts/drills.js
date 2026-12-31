// "Stop blundering" drills: threat drills (#/drills/threats), "is this move safe?" (#/drills/safe), the start-page block
// and the Progress charts. Logic that needs no DOM lives in drills-logic.js (tested in node).
import * as L from './drills-logic.js';

const SECONDS = [5, 8, 10, 15, 20, 30];
const SRC_LABEL = { game: 'From one of your games', engine: 'From your games: the engine checked it', puzzle: 'From a puzzle position' };

export function register(ctx) {
  const { h, api, POST, view } = ctx;
  ctx.loadCss('parts/drills.css');
  ctx.nav('Drills', '#/drills', 'drills');
  ctx.route(/^#\/drills$/, () => hub());
  ctx.route(/^#\/drills\/threats(?:\?s=(\d{1,2}))?$/, (m) => threatsView(m[1] ? Math.min(60, Math.max(1, +m[1])) : null));
  ctx.route(/^#\/drills\/safe$/, () => safeView());
  ctx.homeSection(homeBlock);
  ctx.progressSection(progressBlock);

  // ---------------------------------------------------------------- small helpers
  const NS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs = {}, ...kids) {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    for (const kid of kids.flat()) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    return el;
  }
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private window: the setting just is not kept */ } },
  };
  const pct = (x) => Math.round(x * 100) + '%';
  const sec = (ms) => L.fmtSeconds(ms);

  function card(id, href, title, text, meta) {
    return h('a', { class: 'card drill-card', href, 'data-testid': 'drill-card-' + id },
      h('h3', {}, title), h('div', { class: 'muted' }, text), meta ? h('div', { class: 'row' }, h('span', {}, meta)) : '');
  }
  async function loadStats() { try { return await api('/api/drills/stats'); } catch { return null; } }
  function lastSession(st, kind) {
    const s = st && st[kind] && st[kind].sessions.slice(-1)[0];
    return s ? `Last set: ${s.correct} of ${s.n} right, ${sec(s.mean_ms)} each` : 'Not tried yet';
  }
  function cards(st) {
    return h('div', { class: 'grid rows' },
      card('threats', '#/drills/threats', 'Threat drills', 'Your opponent just moved. What does it attack? Ten seconds, ten positions.', lastSession(st, 'threat')),
      card('safe', '#/drills/safe', 'Is this move safe?', 'A move is shown. Does it lose material? Then see why.', lastSession(st, 'safe')),
      card('hanging', '#/play/hangingPiece/max/900', 'Hanging pieces', 'Easy puzzles (up to level 900): take what is left undefended.', 'Puzzles up to 900'),
      card('mate1', '#/play/mateIn1/max/900', 'Mate in 1', 'Easy puzzles (up to level 900): see the checkmate.', 'Puzzles up to 900'),
      card('slow', '#/bot', 'Play a slow game', 'Play the bot and run the safety check before every move.', 'Slow mode'));
  }
  async function homeBlock() {
    const st = await loadStats();
    return h('section', { class: 'drills-home', 'data-testid': 'drills-home' },
      h('h2', { class: 'home-head' }, 'Stop blundering'),
      h('p', { class: 'sub' }, 'Most lost games are one move played too fast. These drills train the pause: look at what the last move attacks, and ask if your move is safe.'),
      cards(st));
  }
  async function hub() {
    const g = ctx.gen;
    const st = await loadStats();
    if (g !== ctx.gen) return;
    const rows = [];
    for (const [kind, name] of [['threat', 'Threat drills'], ['safe', 'Is this move safe?']]) {
      const k = st && st[kind];
      rows.push(h('tr', {}, h('td', {}, name), h('td', {}, k && k.n ? String(k.n) : '0'),
        h('td', {}, k && k.n ? pct(k.accuracy) : '-'), h('td', {}, k && k.n ? sec(k.mean_ms) : '-')));
    }
    view.append(h('h1', {}, 'Stop blundering'),
      h('p', { class: 'sub' }, 'Short drills for the habit that costs you the most games: moving without looking.'),
      cards(st),
      h('h2', {}, 'Your drill record'),
      h('div', { class: 'panel' }, h('table', { 'data-testid': 'drill-record' },
        h('tr', {}, h('th', {}, 'Drill'), h('th', {}, 'Answers'), h('th', {}, 'Right'), h('th', {}, 'Average time')), rows)));
  }

  // ---------------------------------------------------------------- the board
  function mountBoard(host, q, opts = {}) {
    const el = h('div', { class: 'board', 'data-testid': 'board', 'data-fen': q.fen, 'data-move': q.move || '', 'data-orientation': q.orientation });
    host.append(el);
    const cg = ctx.Chessground(el, {
      fen: q.fen, orientation: q.orientation, viewOnly: true, coordinates: true, animation: { enabled: false },
      lastMove: q.last ? [q.last.slice(0, 2), q.last.slice(2, 4)] : undefined, highlight: { lastMove: true, check: true },
    });
    ctx.setBoard(cg);
    const api_ = { cg, el, shapes(list) { cg.setAutoShapes(list); }, onSquare: null };
    el.addEventListener('click', (e) => {
      const b = el.querySelector('cg-board');
      if (!b || !api_.onSquare) return;
      const r = b.getBoundingClientRect();
      let f = Math.floor(((e.clientX - r.left) / r.width) * 8), rk = Math.floor(((e.clientY - r.top) / r.height) * 8);
      if (f < 0 || f > 7 || rk < 0 || rk > 7) return;
      if (q.orientation === 'black') { f = 7 - f; rk = 7 - rk; }
      api_.onSquare('abcdefgh'[f] + (8 - rk));
    });
    return api_;
  }
  const circle = (sq, brush) => ({ orig: sq, brush });
  // no green or red on the board: right = blue, what you missed = yellow
const BRUSH = { green: 'blue', red: 'yellow' };
const arrow = (a) => ({ orig: a.orig, dest: a.dest, brush: BRUSH[a.brush] || a.brush });
  const moveArrow = (uci, brush) => ({ orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush });

  // ---------------------------------------------------------------- saving answers
  let failed = 0;
  async function record(kind, q, correct, ms, timedOut, sessionId) {
    const body = { kind, item_key: q.key, correct, ms: Math.round(ms), source: q.source, attempt_id: ctx.newId(), session_id: sessionId };
    if (timedOut) body.timed_out = true;
    for (let attempt = 0; attempt < 2; attempt++) {
      try { await api('/api/drills/answer', POST(body)); return true; } catch { await new Promise((r) => setTimeout(r, 600)); }
    }
    failed++;
    return false;
  }

  // ---------------------------------------------------------------- the common shell of both drills
  /** Runs sets of questions. cfg: { kind, title, intro(host), load() -> questions, render(q, ui) } */
  function drill(cfg) {
    const g = ctx.gen;
    const sessionId = ctx.newId();

    function showIntro() {
      view.replaceChildren(h('h1', {}, cfg.title), h('div', { class: 'panel intro' }, cfg.intro(), h('div', { class: 'actions' },
        h('button', { class: 'primary', 'data-testid': cfg.kind + '-start', onclick: () => begin() }, 'Start a set of 10'),
        h('a', { class: 'btn', href: '#/drills' }, 'Back'))));
      view.querySelector('[data-testid=' + cfg.kind + '-start]').focus();
    }
    async function begin() {
      view.replaceChildren(h('p', { class: 'status', role: 'status' }, 'Finding positions from your games...'));
      let set;
      try { set = await cfg.load(); } catch (e) { if (g !== ctx.gen) return; view.replaceChildren(h('p', { class: 'status bad' }, 'Could not load positions: ' + e.message), h('a', { class: 'btn', href: '#/drills' }, 'Back')); return; }
      if (g !== ctx.gen) return;
      if (set.length < 4) { view.replaceChildren(h('p', { class: 'status bad', 'data-testid': 'no-positions' }, 'Not enough clear positions yet. Import some games first (Games page), then come back.'), h('a', { class: 'btn', href: '#/games' }, 'Games')); return; }
      const session = L.makeSession(set);
      failed = 0;
      next(session);
    }
    function next(session) {
      if (g !== ctx.gen) return;
      const cur = session.current;
      if (!cur) return summary(session);
      const q = cur.item, retry = cur.retry;
      const number = Math.min(session.results.length + (retry ? 0 : 1), L.SET_SIZE);
      const side = h('div', { class: 'panel side' });
      const host = h('div', {});
      const layout = h('div', { class: 'layout drill' }, host, side);
      view.replaceChildren(h('div', { class: 'qhead' },
        h('h2', { 'data-testid': 'qnum' }, retry ? 'A second look: you missed this one' : `Question ${number} of ${session.total}`),
        h('span', { class: 'src meta' }, SRC_LABEL[q.source] || '')), layout);
      cfg.render(q, { host, side, retry, session, sessionId, finish: (correct, ms, timedOut) => {
        const done = session.answer(correct, ms);
        if (!done.retry) record(cfg.kind, q, correct, ms, timedOut, sessionId);
        side.append(h('div', { class: 'actions' }, h('button', { class: 'primary', 'data-testid': 'next', onclick: () => next(session) },
          session.done ? 'See the result' : 'Next')));
        side.querySelector('[data-testid=next]').focus();
      } });
    }
    function summary(session) {
      const s = session.summary();
      const missed = s.missed.map((q) => h('li', {}, cfg.describe(q)));
      view.replaceChildren(h('h1', {}, 'Set finished'), h('div', { class: 'panel summary', 'data-testid': 'summary' },
        h('div', { class: 'big', 'data-testid': 'summary-accuracy' }, `${s.correct} of ${s.n} right`),
        h('p', { class: 'meta', 'data-testid': 'summary-time' }, `Average time per question: ${sec(s.mean_ms)}`),
        s.missed.length ? h('div', {}, h('h2', {}, 'Missed'), h('ul', { class: 'missed' }, missed), h('p', { class: 'muted' }, 'Each miss came back once. Only your first answers count in the score.'))
          : h('p', { class: 'good' }, 'No misses. Do another set while it is fresh.'),
        failed ? h('p', { class: 'status bad', role: 'status' }, `${failed} answer${failed > 1 ? 's' : ''} could not be saved.`) : '',
        h('div', { class: 'actions' }, h('button', { class: 'primary', 'data-testid': 'again', onclick: () => begin() }, 'Another set'),
          h('a', { class: 'btn', href: '#/drills' }, 'Done'))));
      view.querySelector('[data-testid=again]').focus();
    }
    showIntro();
  }

  // ---------------------------------------------------------------- threat drill
  function threatsView(overrideSec) {
    const secs = overrideSec || +store.get('drills.seconds', '10') || 10;
    let chosen = secs;
    drill({
      kind: 'threat', title: 'Threat drills',
      intro: () => {
        const sel = h('select', { 'data-testid': 'threat-seconds', 'aria-label': 'Seconds per position', onchange: (e) => { chosen = +e.target.value; store.set('drills.seconds', String(chosen)); } },
          ...[...new Set([...SECONDS, secs])].sort((a, b) => a - b).map((s) => h('option', { value: s, selected: s === secs }, s + ' seconds')));
        return h('div', {},
          h('p', {}, 'Your opponent has just moved. Before you do anything: what does that move attack or threaten?'),
          h('p', {}, 'Click every one of your pieces that can be taken for free, or that is in check, then press Submit. If nothing of yours is in danger, press Nothing. A miss, or running out of time, counts as wrong and the position comes back later in the set.'),
          h('label', { class: 'field' }, 'Time per position ', sel));
      },
      async load() {
        const d = await api('/api/drills/positions?kind=threat&n=40');
        const pool = d.items.map((i) => ({ ...i, orientation: i.color === 'w' ? 'white' : 'black', truth: L.classifyThreat(i.fen) }));
        return L.selectThreatSet(pool, L.SET_SIZE);
      },
      describe: (q) => `After ${q.last_san || 'the last move'}: ${q.truth.squares.length ? L.explainThreat(q.fen, q.truth) : 'nothing was threatened.'}`,
      render(q, ui) { threatQuestion(q, ui, chosen); },
    });
  }

  function threatQuestion(q, ui, totalSec) {
    const truth = q.truth, selected = new Set();
    const bd = mountBoard(ui.host, q);
    const mine = new ctx.Chess(q.fen);
    const fill = h('i', { style: 'width:100%' });
    const bar = h('div', { class: 'bar timer', 'data-testid': 'timer', role: 'timer', 'aria-label': 'Time left', 'data-left': String(totalSec) }, fill);
    const status = h('p', { class: 'status', role: 'status', 'data-testid': 'feedback' }, '');
    const hint = h('p', { class: 'muted', 'data-testid': 'picked' }, 'Nothing selected yet.');
    const submit = h('button', { class: 'primary', 'data-testid': 'threat-submit', onclick: () => answer(false) }, 'Submit');
    const nothing = h('button', { 'data-testid': 'threat-nothing', onclick: () => answer(true) }, 'Nothing');
    ui.side.append(bar,
      h('p', { class: 'ask' }, h('strong', {}, q.last_san ? `${q.last_san}` : 'That move'), ' was just played. What does it attack or threaten?'),
      h('p', { class: 'muted' }, 'Click your pieces that are in danger.'), hint,
      h('div', { class: 'actions' }, submit, nothing), status);
    const start = Date.now();
    let over = false;
    const showPicked = () => {
      bd.shapes([...selected].map((s) => circle(s, 'yellow')));
      hint.textContent = selected.size ? 'Selected: ' + [...selected].sort().join(', ') : 'Nothing selected yet.';
    };
    bd.onSquare = (sq) => {
      if (over) return;
      const p = mine.get(sq);
      if (!p || p.color !== mine.turn()) { hint.textContent = 'Click one of your own pieces (or press Nothing).'; return; }
      if (selected.has(sq)) selected.delete(sq); else selected.add(sq);
      showPicked();
    };
    function tick() {
      if (over) return;
      const left = L.timeLeft(start, Date.now(), totalSec);
      fill.style.width = (left / totalSec) * 100 + '%';
      bar.dataset.left = left.toFixed(1);
      bar.classList.toggle('low', left <= 3);
      if (left <= 0) return answer(false, true);
      ctx.later(tick, 100);
    }
    function answer(isNothing, timedOut = false) {
      if (over) return;
      over = true;
      const ms = timedOut ? totalSec * 1000 : Date.now() - start;
      const picked = timedOut ? [...selected] : isNothing ? [] : [...selected];
      const sc = L.scoreThreat(truth.squares, picked);
      const correct = sc.correct && !timedOut;
      submit.disabled = nothing.disabled = true;
      const shapes = L.threatArrows(truth).map(arrow);
      for (const s of sc.hit) shapes.push(circle(s, 'blue'));
      for (const s of sc.missed) shapes.push(circle(s, 'yellow'));
      bd.shapes(shapes);
      const lead = timedOut ? "Time's up. " : correct ? 'Right. ' : 'Not quite. ';
      status.className = 'status ' + (correct ? 'good' : 'bad');
      status.textContent = lead + L.explainThreat(q.fen, truth) + (!correct && sc.wrong.length ? ` (${sc.wrong.join(', ')} ${sc.wrong.length > 1 ? 'were' : 'was'} not in danger.)` : '');
      status.dataset.correct = String(correct);
      ui.finish(correct, ms, timedOut);
    }
    showPicked();
    ctx.later(tick, 100);
  }

  // ---------------------------------------------------------------- "is this move safe?"
  function safeView() {
    drill({
      kind: 'safe', title: 'Is this move safe?',
      intro: () => h('div', {},
        h('p', {}, 'A move is shown with a blue arrow. Would it lose material? Answer Safe or Loses material, then see why.'),
        h('p', {}, 'Some positions are your own mistakes from analysed games, some are your real moves checked for hanging pieces and mate in one, some come from puzzles. No timer: this one is about looking before you click.')),
      async load() {
        const d = await api('/api/drills/positions?kind=safe&n=50');
        return L.selectSafeSet(d.items, L.SET_SIZE);
      },
      describe: (q) => `${L.san(q.fen, q.move)}: ${q.text}`,
      render(q, ui) { safeQuestion(q, ui); },
    });
  }

  function safeQuestion(q, ui) {
    const bd = mountBoard(ui.host, q);
    const cand = L.san(q.fen, q.move);
    bd.shapes([moveArrow(q.move, 'blue')]);
    const status = h('p', { class: 'status', role: 'status', 'data-testid': 'feedback' }, '');
    const yes = h('button', { class: 'primary', 'data-testid': 'safe-yes', onclick: () => answer('safe') }, 'Safe');
    const no = h('button', { 'data-testid': 'safe-no', onclick: () => answer('unsafe') }, 'Loses material');
    ui.side.append(
      h('p', { class: 'ask' }, 'Would you play ', h('strong', { 'data-testid': 'candidate' }, cand), '?'),
      h('p', { class: 'muted' }, `Your move, ${q.orientation}. The blue arrow shows it. Does it hang a piece, allow mate in one, or lose material?`),
      h('div', { class: 'actions' }, yes, no), status);
    const start = Date.now();
    function answer(a) {
      yes.disabled = no.disabled = true;
      const ms = Date.now() - start;
      const correct = L.scoreSafe(q.label, a).correct;
      bd.shapes([moveArrow(q.move, 'blue'), ...q.arrows.map(arrow)]);
      status.className = 'status ' + (correct ? 'good' : 'bad');
      status.textContent = (correct ? 'Right. ' : 'Not quite. ') + q.text;
      status.dataset.correct = String(correct);
      status.dataset.label = q.label;
      ui.finish(correct, ms, false);
    }
    yes.focus();
  }

  // ---------------------------------------------------------------- Progress page
  async function progressBlock() {
    const [trend, st] = await Promise.all([api('/api/drills/blunder-trend').catch(() => null), loadStats()]);
    const box = h('section', { class: 'drills-progress', 'data-testid': 'progress-drills' }, h('h2', {}, 'Blunders per game'));
    if (!trend) { box.append(h('p', { class: 'muted' }, 'Could not load the game analysis.')); return box; }
    const games = L.blunderSeries(trend.games);
    box.append(h('p', { class: 'sub', 'data-testid': 'trend-note' },
      trend.analysed ? `Based on ${trend.analysed} analysed game${trend.analysed === 1 ? '' : 's'} out of ${trend.total} imported.` : `None of your ${trend.total} imported games is analysed yet.`,
      ' ', h('a', { href: '#/games', 'data-testid': 'analyse-more' }, trend.analysed < trend.total ? 'Analyse more games' : 'Open the Games page')));
    if (games.length >= 2) {
      box.append(h('div', { class: 'panel' }, blunderChart(games)),
        games.length < 6 ? h('p', { class: 'muted' }, 'Too few games for a real trend: analyse a few more.') : '');
    } else {
      box.append(h('p', { class: 'muted' }, 'A chart needs at least two analysed games.'));
    }
    box.append(h('h2', {}, 'Drill accuracy'), h('div', { class: 'panel', 'data-testid': 'drill-trend' }, accuracyCharts(st)));
    return box;
  }

  function blunderChart(games) {
    const W = Math.min(640, Math.max(300, (view.clientWidth || 640) - 30)), H = W < 500 ? 210 : 230, L_ = 30, R = 8, T = 12, B = 34;
    const n = games.length, top = Math.max(2, ...games.map((x) => x.bad), ...games.map((x) => Math.ceil(x.avg)));
    const x = (i) => L_ + ((i + 0.5) / n) * (W - L_ - R);
    const y = (v) => T + (1 - v / top) * (H - T - B);
    const bw = Math.max(3, Math.min(26, ((W - L_ - R) / n) * 0.7));
    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'data-testid': 'blunder-chart',
      'aria-label': `Blunders and mistakes per analysed game, ${n} games, moving average of five games shown as a line` });
    const step = top > 8 ? 2 : 1;
    for (let v = 0; v <= top; v += step) {
      root.append(svg('line', { x1: L_, x2: W - R, y1: y(v), y2: y(v), class: 'grid' }), svg('text', { x: L_ - 6, y: y(v) + 4, class: 'tick', 'text-anchor': 'end' }, v));
    }
    games.forEach((gm, i) => {
      const yb = y(gm.blunders), yt = y(gm.bad);
      const tip = `${gm.date.replaceAll('.', '-')} (${gm.source === 'bot' ? 'vs bot' : 'chess.com'}): ${gm.blunders} blunders, ${gm.mistakes} mistakes, ${gm.inaccuracies} inaccuracies in ${gm.moves} moves`;
      const gEl = svg('g', { 'data-game': gm.game_id }, svg('title', {}, tip));
      if (gm.blunders) gEl.append(svg('rect', { x: x(i) - bw / 2, y: yb, width: bw, height: y(0) - yb, class: 'blunder' }));
      if (gm.mistakes) gEl.append(svg('rect', { x: x(i) - bw / 2, y: yt, width: bw, height: yb - yt, class: 'mistake' }));
      if (!gm.bad) gEl.append(svg('rect', { x: x(i) - bw / 2, y: y(0) - 2, width: bw, height: 2, class: 'zero' }));
      if (gm.source === 'bot') gEl.append(svg('circle', { cx: x(i), cy: H - B + 10, r: 3, class: 'bot' }));
      root.append(gEl);
    });
    root.append(svg('polyline', { points: games.map((gm, i) => `${x(i).toFixed(1)},${y(gm.avg).toFixed(1)}`).join(' '), class: 'avg', 'data-testid': 'trend-line' }));
    root.append(svg('text', { x: L_, y: H - 4, class: 'tick' }, games[0].date.replaceAll('.', '-')),
      svg('text', { x: W - R, y: H - 4, class: 'tick', 'text-anchor': 'end' }, games[n - 1].date.replaceAll('.', '-')));
    const legend = h('div', { class: 'legend muted' },
      h('span', {}, h('i', { class: 'sw blunder' }), ' blunders'), h('span', {}, h('i', { class: 'sw mistake' }), ' mistakes'),
      h('span', {}, h('i', { class: 'sw avg' }), ' average of the last 5 games'),
      games.some((x) => x.source === 'bot') ? h('span', {}, h('i', { class: 'sw bot' }), ' game against the bot') : '');
    return h('div', {}, root, legend);
  }

  function accuracyCharts(st) {
    const out = h('div', { class: 'acc' });
    for (const [kind, name] of [['threat', 'Threat drills'], ['safe', 'Is this move safe?']]) {
      const k = st && st[kind], ss = k ? k.sessions : [];
      const line = h('div', { class: 'accrow', 'data-kind': kind }, h('strong', {}, name));
      if (!ss.length) { line.append(h('span', { class: 'muted' }, 'No sets played yet.')); out.append(line); continue; }
      const W = 220, H = 48, pts = ss.map((s, i) => `${(ss.length === 1 ? W / 2 : 4 + (i / (ss.length - 1)) * (W - 8)).toFixed(1)},${(H - 4 - s.accuracy * (H - 8)).toFixed(1)}`);
      line.append(svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'spark2', role: 'img', 'aria-label': `${name}: accuracy over the last ${ss.length} sets` },
        svg('polyline', { points: pts.join(' '), class: 'avg' }), ss.length === 1 ? svg('circle', { cx: W / 2, cy: pts[0].split(',')[1], r: 3, class: 'dotc' }) : ''),
        h('span', {}, `${ss.length} set${ss.length > 1 ? 's' : ''}: ${pct(ss[ss.length - 1].accuracy)} last, ${pct(k.accuracy)} overall, ${sec(k.mean_ms)} per answer`));
      out.append(line);
    }
    return out;
  }
}
