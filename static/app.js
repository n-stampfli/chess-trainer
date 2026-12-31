import { Chessground } from './vendor/chessground.min.js';
import { Chess } from './vendor/chess.js';
import { Engine } from './engine.js';
import { stepNav } from './stepnav.js';
import { retryable } from './retryable.js';
import { BAR_LO, barPct, barTop } from './barscale.js';
import { renderCaptured } from './captured.js';
import { createCoach, showWhy } from './coach.js';

document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: 'puzzle.css' }));
const view = document.getElementById('view');
let board = null; // current Chessground instance
let timers = [];
let session = null; // state of the puzzle on screen
let engine = null; // Stockfish worker while a game is being analysed
let gen = 0; // bumps on every reset; async work from an older screen must not render

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}
const later = (fn, ms) => { const t = setTimeout(fn, ms); timers.push(t); return t; };
async function api(path, opts) {
  const r = await fetch(path, opts);
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    const err = new Error(data.error || r.statusText);
    err.data = data;
    err.status = r.status;
    throw err;
  }
  return r.json();
}
const POST = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
// an id for one attempt: sending the same attempt twice must count once (a lost answer is retried)
function newId() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}
const resetHooks = [];
function reset() {
  gen++;
  resetHooks.forEach((f) => { try { f(); } catch { /* a part's cleanup must not stop navigation */ } });
  timers.forEach(clearTimeout); timers = [];
  if (board) { board.destroy(); board = null; }
  if (engine) { engine.terminate(); engine = null; }
  document.onkeydown = null;
  session = null;
  view.replaceChildren();
}
const uci = (m) => ({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] });
const sideName = (c) => (c === 'w' ? 'white' : 'black');
function dests(chess) {
  const map = new Map();
  for (const m of chess.moves({ verbose: true })) {
    if (!map.has(m.from)) map.set(m.from, []);
    map.get(m.from).push(m.to);
  }
  return map;
}
function scoreDots(scores, total = 10) {
  const box = h('div', { class: 'dots', 'aria-hidden': 'true' });
  for (let i = 0; i < total; i++) {
    const s = scores[i];
    box.append(h('span', { class: 'dot' + (s === 1 ? ' on' : s === 0.5 ? ' half' : s === 0 ? ' fail' : '') }));
  }
  return box;
}
const round = (x) => Math.round(x);

// ---------- routing ----------
function markNav(hash) {
  const links = [...document.querySelectorAll('nav a')];
  // the link whose href is the longest prefix of the current hash wins; "Games" also owns #/game/<id>
  let best = null, bestLen = -1;
  for (const a of links) {
    const base = a.getAttribute('href');
    if (base === '#/') continue;
    const own = hash === base || hash.startsWith(base + '/') || (base === '#/games' && hash.startsWith('#/game/'));
    if (own && base.length > bestLen) { best = a; bestLen = base.length; }
  }
  if (!best) best = links.find((a) => a.getAttribute('href') === '#/');
  links.forEach((a) => a.classList.toggle('on', a === best));
}
const routes = [
  [/^#\/theme\/(\w+)$/, (m) => themeIntro(m[1])],
  [/^#\/play\/(\w+)$/, (m) => play(m[1])],
  [/^#\/review\/(\w+)\/([\w-]+)$/, (m) => reviewView(m[1], m[2])],
  [/^#\/progress$/, () => progressView()],
  [/^#\/games$/, () => gamesView()],
  [/^#\/game\/([\w-]+)$/, (m) => gameView(m[1])],
  [/.*/, () => themeList()],
];
async function route() {
  const hash = location.hash || '#/';
  markNav(hash);
  reset();
  for (const [re, fn] of routes) {
    const m = hash.match(re);
    if (m) {
      try { await fn(m); } catch (e) { view.replaceChildren(h('p', { class: 'status bad' }, 'Something went wrong: ' + e.message)); }
      return;
    }
  }
}
window.addEventListener('hashchange', route);
// Chessground caches the board's position on the page and only refreshes it on window resize / scroll. When something
// above the board changes height after it was drawn (the nav grows as parts register, a line of text loads in), clicks
// then land on the wrong squares. Tell it whenever the page height changes.
if ('ResizeObserver' in window) {
  let queued = false;
  new ResizeObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; window.dispatchEvent(new Event('resize')); });
  }).observe(document.body);
}

const homeSections = [];
const progressSections = [];
// ---------- theme list ----------
async function themeList() {
  const g = gen;
  const themes = await api('/api/themes');
  if (g !== gen) return;
  themes.forEach((t) => (themeNames[t.id] = t.name));
  const grid = h('div', { class: 'grid themelist', 'data-testid': 'theme-list' });
  for (const t of themes) {
    grid.append(h('a', { class: 'card', href: '#/theme/' + t.id, 'data-theme': t.id },
      h('h3', {}, t.name),
      h('div', { class: 'muted' }, t.short),
      h('div', { class: 'row' }, h('span', {}, t.attempts ? `Set ${t.set_done}/${t.set_size} · ${t.solved} of ${t.attempts} solved` : `${t.count} puzzles · not started`),
        h('span', { class: 'lvl' }, round(t.rating)))));
  }
  const blocks = [];
  for (const sec of homeSections) {
    try { const el = await sec(); if (g !== gen) return; if (el) blocks.push(el); } catch { /* a broken part must not hide the themes */ }
  }
  // parts load in any order: after the Mixed card come Learn the board, Openings, then the drills
  const rank = (el) => ({ 'vision-home': 1, 'openings-home': 2, 'drills-home': 3 }[el.dataset && el.dataset.testid] || 0);
  view.append(...blocks.map((el, i) => [rank(el), i, el]).sort((x, y) => x[0] - y[0] || x[1] - y[1]).map((x) => x[2]));
  view.append(h('h1', { class: 'display' }, 'Pick a tactic'), h('p', { class: 'sub' }, 'Read the one-screen idea, then solve 10 puzzles. The number is your level in that theme (you start at 800).'), grid);
}

// ---------- theme intro ----------
async function themeIntro(id) {
  const g = gen;
  const all = await api('/api/themes');
  if (g !== gen) return;
  all.forEach((x) => (themeNames[x.id] = x.name));
  const t = all.find((x) => x.id === id);
  if (!t) throw new Error('unknown theme');
  const ex = t.example;
  const chess = new Chess(ex ? ex.fen : undefined);
  const layout = h('div', { class: 'layout' });
  const boardEl = h('div', { class: 'board', 'data-testid': 'example-board' });
  const caption = h('p', { class: 'caption', role: 'status' }, 'White to move.');
  const left = h('div', {}, boardEl, caption,
    h('div', { class: 'actions' },
      h('button', { id: 'show', onclick: () => demo() }, 'Show me'),
      h('button', { id: 'again', onclick: () => resetEx() }, 'Reset')));
  const empty = t.count === 0; // only "From your games" can be empty
  const right = h('div', { class: 'panel explain intro' },
    h('h1', {}, t.name), t.explain.map((p) => h('p', {}, p)),
    h('div', { class: 'tip' }, t.tip),
    h('div', { class: 'actions' },
      empty
        ? h('a', { class: 'btn primary', href: '#/games', 'data-testid': 'to-games' }, 'Open my games')
        : h('a', { class: 'btn primary', href: '#/play/' + id, 'data-testid': 'start' }, t.set_done ? `Continue (puzzle ${t.set_done + 1} of ${t.set_size})` : 'Start 10 puzzles'),
      h('a', { class: 'btn', href: '#/' }, 'All themes')),
    empty ? h('p', { class: 'muted' }, 'No puzzles queued yet. Play a game and press Train this on a mistake, or let the app check your games.')
      : h('div', { class: 'intro-level' }, h('span', { class: 'lvl' }, round(t.rating)), h('span', { class: 'muted' }, `your level here, ${t.count} puzzles to draw from`)));
  if (ex) layout.append(left, right); else layout.append(right);
  view.append(layout);
  if (!ex) return;
  board = Chessground(boardEl, { fen: ex.fen, orientation: sideName(chess.turn()), viewOnly: true, animation: { duration: 350 } });
  function resetEx() { timers.forEach(clearTimeout); chess.load(ex.fen); board.set({ fen: ex.fen, lastMove: undefined }); board.setShapes([]); caption.textContent = 'White to move.'; }
  function demo() {
    resetEx();
    ex.moves.forEach((m, i) => later(() => {
      const mv = chess.move(uci(m));
      board.move(mv.from, mv.to);
      board.set({ fen: chess.fen() });
      if (i === ex.moves.length - 1) caption.textContent = ex.caption;
    }, 400 + i * 900));
  }
  caption.textContent = 'Example: white to move.';
}

// ---------- puzzle ----------
async function play(theme, exclude, preset) {
  const g = gen;
  // preset: a puzzle opened from the set summary to practise: not rated, nothing is saved
  const data = preset ? { puzzle: preset, set_done: 0, set_size: 10 }
    : await api('/api/next?theme=' + encodeURIComponent(theme) + (exclude ? '&exclude=' + encodeURIComponent(exclude) : ''));
  if (g !== gen) return;
  const p = data.puzzle;
  if (!playable(p)) return brokenPuzzle(theme, p);
  const chess = new Chess(p.fen);
  const me = chess.turn() === 'w' ? 'b' : 'w'; // the first move in the data is the opponent's
  const s = session = { p, theme, chess, idx: 0, wrong: 0, wrongMove: 0, busy: true, hint: false, over: false, me, data, attemptId: newId(), preset: !!preset, practice: !!preset, needSolution: false, moves: [], tAsk: null, hintAt: -1,
    log: [{ fen: p.fen, lastMove: null }], view: null, askPending: false };

  const boardEl = h('div', { class: 'board', 'data-testid': 'board' });
  const status = h('div', { class: 'status', 'data-testid': 'status' }, 'Get ready…');
  const sub = h('div', { class: 'sub', 'data-testid': 'sub' }, '');
  const hintBtn = h('button', { 'data-testid': 'hint', onclick: () => hint() }, 'Hint');
  const nextBtn = h('button', { class: 'primary', 'data-testid': 'next', hidden: true, onclick: () => finishAndNext() }, 'Next puzzle');
  const info = h('div', { class: 'info meta', 'data-testid': 'info' }, '');
  const solBox = h('div', { class: 'solution', 'data-testid': 'solution', hidden: true });
  const histBar = mountHistory();
  const retryBtn = h('button', { 'data-testid': 'retry-save', onclick: () => saveResult() }, 'Try saving again');
  const errBox = h('div', { class: 'status bad', 'data-testid': 'save-error', role: 'alert', hidden: true }, h('span', {}, ''), ' ', retryBtn);
  const panel = h('div', { class: 'panel' },
    h('div', { class: 'meta puzzle-meta' }, preset ? `${themeName(theme)} · practice (not rated)` : `${themeName(theme)} · puzzle ${data.set_done + 1} of ${data.set_size}`),
    p.source ? sourceLine(p.source) : '',
    status, sub, info, errBox, solBox, histBar,
    h('div', { class: 'actions' }, hintBtn, nextBtn, h('a', { class: 'btn', href: '#/theme/' + theme }, 'Theme info'),
      theme === 'mygames' ? h('button', { 'data-testid': 'remove-puzzle', onclick: () => removePuzzle(p.id) }, 'Remove this puzzle') : ''));
  view.append(h('div', { class: 'layout puzzle' }, boardEl, panel));
  s.ui = { status, sub, hintBtn, nextBtn, info, errBox, retryBtn, solBox, histBar };

  board = Chessground(boardEl, {
    fen: p.fen, orientation: sideName(me), coordinates: true,
    animation: { duration: 250 },
    movable: { free: false, color: undefined, dests: new Map(), showDests: true, events: { after: onMove } },
    draggable: { showGhost: true }, premovable: { enabled: false },
    highlight: { lastMove: true, check: true },
  });
  s.opening = later(() => {
    applyMove(p.moves[0]);
    s.idx = 1;
    updateHist();
    ask();
  }, 700);
  document.onkeydown = (e) => {
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); histGo(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); histGo(+1); }
    else if (e.key === 'Escape' || e.key === 'End') histLive();
  };
}
// Where a 'From your games' puzzle came from: the game and the move (links to the game review).
function sourceLine(src) {
  const mark = { inaccuracy: '?!', mistake: '?', blunder: '??' }[src.class] || '';
  const who = src.bot ? 'your game against the bot' : `your game vs ${src.opponent}`;
  const n = src.move_number;
  const text = src.kind === 'punish'
    ? `From ${who} (${src.date.replaceAll('.', '-')}): your opponent played ${src.opp_san}, a mistake, and on move ${n} you played ${src.played_san}${mark} instead of punishing it.`
    : src.kind === 'mistake'
      ? `From ${who} (${src.date.replaceAll('.', '-')}): on move ${n} you played ${src.played_san}${mark}.`
      : `From ${who} (${src.date.replaceAll('.', '-')}), move ${n}.`;
  return h('p', { class: 'note-line', 'data-testid': 'puzzle-source' }, text, ' ', h('a', { href: '#/game/' + src.game_id }, 'Open the game'));
}
// A puzzle must replay on the board: legal position, legal moves. Puzzles made from your own games come
// from the browser, so a bad one must not leave you stuck.
function playable(p) {
  try {
    const c = new Chess(p.fen);
    if (!Array.isArray(p.moves) || p.moves.length < 2 || p.moves.length % 2) return false;
    for (const m of p.moves) c.move(uci(m));
    return true;
  } catch { return false; }
}
function brokenPuzzle(theme, p) {
  const mine = theme === 'mygames';
  view.append(h('div', { class: 'panel', 'data-testid': 'broken-puzzle' },
    h('h1', {}, 'This puzzle cannot be played'),
    h('p', {}, 'Its position or moves are not legal chess' + (mine ? '. It was queued from a game; you can remove it.' : '.')),
    h('div', { class: 'actions' },
      mine ? h('button', { class: 'primary', 'data-testid': 'remove-puzzle', onclick: () => removePuzzle(p.id) }, 'Remove this puzzle')
        : h('a', { class: 'btn primary', href: '#/theme/' + theme }, 'Back'),
      h('a', { class: 'btn', href: '#/' }, 'All themes'))));
}
async function removePuzzle(id) {
  try {
    await api('/api/puzzles/' + encodeURIComponent(id) + '/delete', POST({}));
  } catch (e) { return alert('Could not remove it: ' + e.message); }
  location.hash = '#/theme/mygames';
}
let themeNames = {};
function themeName(id) { return themeNames[id] || id; }

function applyMove(m) {
  const s = session;
  const mv = s.chess.move(uci(m));
  s.log.push({ fen: s.chess.fen(), lastMove: [mv.from, mv.to], san: mv.san });
  if (s.view === null) {                  // while you look back at earlier moves the board stays where you are
    board.move(mv.from, mv.to);
    board.set({ fen: s.chess.fen(), check: s.chess.inCheck(), turnColor: sideName(s.chess.turn()) });
  } else { updateHist(); }
  return mv;
}

// Look back at the moves played so far (the opponent's setup move, your moves, the replies): view only.
function mountHistory() {
  const label = h('span', { class: 'meta', 'data-testid': 'hist-label', role: 'status' }, '');
  const back = h('button', { 'data-testid': 'hist-back', 'aria-label': 'Earlier move', onclick: () => histGo(-1) }, '◀');
  const fwd = h('button', { 'data-testid': 'hist-fwd', 'aria-label': 'Later move', onclick: () => histGo(+1) }, '▶');
  const live = h('button', { class: 'primary', 'data-testid': 'hist-live', hidden: true, onclick: () => histLive() }, 'Back to the puzzle');
  const list = h('div', { class: 'movelog', 'data-testid': 'move-list' });
  const bar = h('div', { class: 'histwrap', 'data-testid': 'hist-bar' }, h('div', { class: 'histbar' }, back, fwd, label, live), list);
  bar._parts = { label, back, fwd, live, list };
  return bar;
}
function updateHist() {
  const s = session;
  if (!s || !s.ui || !s.ui.histBar) return;
  const { label, back, fwd, live, list } = s.ui.histBar._parts;
  const n = s.log.length - 1;                       // moves played so far
  const at = s.view === null ? n : s.view;
  back.disabled = at <= 0;
  fwd.disabled = s.view === null;
  live.hidden = s.view === null;
  if (s.ui.hintBtn) s.ui.hintBtn.disabled = s.over || s.view !== null;   // no hints on an old board
  label.textContent = s.view === null ? (n ? `${n} move${n === 1 ? '' : 's'} so far` : '') : `Looking back: move ${at} of ${n}`;
  drawMoveLog(list, s, at);
}

// The moves so far as notation ("24... Rxf2 25. Kg1 ..."), numbered from the puzzle's own position; click one to look at it.
function drawMoveLog(list, s, at) {
  list.replaceChildren();
  const f = s.p.fen.split(' ');
  let black = f[1] === 'b';
  let num = parseInt(f[5], 10) || 1;
  for (let i = 1; i < s.log.length; i++) {
    if (!black) list.append(h('span', { class: 'mn' }, num + '.'));
    else if (i === 1) list.append(h('span', { class: 'mn' }, num + '...'));
    list.append(h('button', { class: 'mv' + (i === at ? ' cur' : ''), 'data-ply': i, 'aria-label': `Move ${i}: ${s.log[i].san}`, onclick: () => histTo(i) }, s.log[i].san));
    if (black) num++;
    black = !black;
  }
}
function histTo(k) {
  const s = session;
  if (!s || !s.log || s.promoting || (s.ui.solBox && !s.ui.solBox.hidden)) return;   // not while the promotion picker is open
  const n = s.log.length - 1;
  if (k >= n) return histLive();
  s.view = Math.max(0, k);
  lockBoard();
  const e = s.log[s.view];
  board.setShapes([]);
  board.set({ fen: e.fen, lastMove: e.lastMove || undefined, check: new Chess(e.fen).inCheck() });
  updateHist();
}
function histGo(d) {
  const s = session;
  if (!s || !s.log || s.promoting || s.ui.solBox && !s.ui.solBox.hidden) return;   // the solution stepper has its own controls
  const n = s.log.length - 1;
  const at = s.view === null ? n : s.view;
  const to = Math.max(0, Math.min(n, at + d));
  if (to === at) return;
  if (to === n) return histLive();
  s.view = to;
  lockBoard();
  const e = s.log[to];
  board.setShapes([]);
  board.set({ fen: e.fen, lastMove: e.lastMove || undefined, check: new Chess(e.fen).inCheck() });
  updateHist();
}
function histLive() {
  const s = session;
  if (!s || s.view === null) return;
  s.view = null;
  const last = s.log[s.log.length - 1];
  board.set({ fen: s.chess.fen(), lastMove: last.lastMove || undefined, check: s.chess.inCheck(), turnColor: sideName(s.chess.turn()) });
  updateHist();
  if (s.askPending) { s.askPending = false; ask(); }
  else if (!s.busy && !s.over) ask();
}
function ask() {
  const s = session;
  if (s.view !== null) { s.askPending = true; return; }   // looking back: you can't move; asked again when you return
  if (s.tAsk === null) s.tAsk = performance.now();   // thinking time of the move (kept while you look back)
  s.ui.status.className = 'status';
  s.ui.status.textContent = 'Your move';
  s.busy = false;
  s.ui.sub.textContent = `Find the best move for ${sideName(s.me)}.`;
  board.set({ turnColor: sideName(s.me), movable: { color: sideName(s.me), dests: dests(s.chess) } });
}
function lockBoard() { board.set({ movable: { color: undefined, dests: new Map() } }); }

async function onMove(orig, dest) {
  const s = session;
  if (!s || s.over) return;
  const want = s.p.moves[s.idx];
  const piece = s.chess.get(orig);
  const lastRank = dest[1] === '8' || dest[1] === '1';
  let promo;
  if (piece && piece.type === 'p' && lastRank) {
    // the player chooses the piece (no more silent queen); Escape or a click outside cancels the move
    lockBoard();
    const g = gen;
    s.promoting = true;
    promo = await pickPromotion(s.me);
    if (g !== gen || session !== s) return;
    s.promoting = false;
    if (!promo) { board.set({ fen: s.chess.fen() }); return ask(); }
  }
  let mv;
  try { mv = s.chess.move({ from: orig, to: dest, promotion: promo }); } catch { return ask(); }
  board.set({ fen: s.chess.fen(), check: s.chess.inCheck() });
  board.setShapes([]);
  const played = orig + dest + (promo || '');
  if (!s.practice && s.moves.length < 60) {      // per-move record for the event log: which move, how long, right or not, hint used
    s.moves.push({ i: s.idx, m: played, ms: s.tAsk === null ? 0 : Math.min(3600000, Math.round(performance.now() - s.tAsk)),
      ok: played === want || s.chess.isCheckmate(), hint: s.hintAt === s.idx });
  }
  s.tAsk = null;
  if (played === want || s.chess.isCheckmate()) { // any mating move also solves it, as on Lichess
    s.idx++;
    s.wrongMove = 0;
    s.log.push({ fen: s.chess.fen(), lastMove: [mv.from, mv.to], san: mv.san });
    updateHist();
    if (s.idx >= s.p.moves.length || s.chess.isCheckmate()) return done(true);
    s.ui.status.className = 'status good';
    s.ui.status.textContent = 'Good move…';
    lockBoard();
    s.busy = true;
    later(() => { applyMove(s.p.moves[s.idx]); s.idx++; ask(); }, 450);
    return;
  }
  s.chess.undo();
  s.wrong++;
  s.wrongMove++;
  s.busy = true;
  lockBoard();
  s.ui.status.className = 'status bad';
  s.ui.status.textContent = 'Not this one';
  if (s.wrongMove >= 2) { // one retry per move
    s.ui.sub.textContent = 'Here is the move.';
    later(() => showAnswer(), 500);
  } else {
    s.ui.sub.textContent = 'Try once more.';
    later(() => { if (s.view === null) board.set({ fen: s.chess.fen(), check: s.chess.inCheck() }); ask(); s.ui.status.className = 'status bad'; s.ui.status.textContent = 'Not this one – try again'; }, 700);
  }
}

// After a miss you always get to see the whole solution, step by step, and can try the position again.
// Nothing moves on by itself; "Next" only appears once you have seen the solution (or tried again).
function showAnswer() {
  const s = session;
  s.failIdx = s.idx;
  s.failFen = s.chess.fen();
  const rest = s.p.moves.slice(s.idx);
  const first = new Chess(s.failFen).move(uci(rest[0])).san;
  s.ui.status.className = 'status bad';
  s.ui.status.textContent = `The answer was ${first}`;
  s.ui.sub.textContent = 'Step through the solution, or try it again from here.';
  s.needSolution = !s.practice;           // a second miss while practising: you have seen it already
  histLive();
  s.ui.histBar.hidden = true;
  const box = s.ui.solBox;
  mountSolution(box, s.failFen, rest, s.idx, () => {
    s.needSolution = false;
    if (s.over && (s.result || s.practice)) s.ui.nextBtn.hidden = false;
  });
  box.append(h('div', { class: 'actions' }, h('button', { 'data-testid': 'retry-puzzle', onclick: () => startPractice() }, 'Try again')));
  done(false);
}

// Step through a solution on the board. fen: the position before moves[0]; offset: the index of moves[0] in the
// puzzle's list (odd = the player's move); onEnd() is called when the last move is on the board.
function mountSolution(box, fen, moves, offset, onEnd) {
  const c = new Chess(fen);
  const fens = [c.fen()], sans = [], pairs = [];
  for (const m of moves) { const mv = c.move(uci(m)); sans.push(mv.san); pairs.push([mv.from, mv.to]); fens.push(c.fen()); }
  let k = 0;
  const label = h('div', { class: 'sol-label', 'data-testid': 'sol-label' }, '');
  const prev = h('button', { 'data-testid': 'sol-prev', onclick: () => go(k - 1) }, '◀ Back');
  const next = h('button', { class: 'primary', 'data-testid': 'sol-next', onclick: () => go(k + 1) }, 'Next move ▶');
  const all = h('button', { 'data-testid': 'sol-all', onclick: () => go(moves.length) }, 'Show all');
  function go(n) {
    k = Math.max(0, Math.min(moves.length, n));
    board.set({ fen: fens[k], lastMove: k ? pairs[k - 1] : undefined, check: new Chess(fens[k]).inCheck() });
    board.setShapes(k < moves.length ? [{ orig: pairs[k][0], dest: pairs[k][1], brush: 'blue' }] : []);
    label.textContent = k < moves.length
      ? `Step ${k + 1} of ${moves.length}: ${sans[k]} (${(offset + k) % 2 === 1 ? 'your move' : 'opponent'})`
      : 'That is the whole solution.';
    prev.disabled = k === 0;
    next.disabled = k === moves.length;
    if (k === moves.length && onEnd) onEnd();
  }
  box.replaceChildren(label, h('div', { class: 'actions' }, prev, next, all));
  box.hidden = false;
  go(0);
}

// Try the failed position again. The result was already saved when you missed it: this does not change the level.
function startPractice() {
  const s = session;
  if (!s || !s.failFen) return;
  window.scrollTo(0, 0);   // the solution panel can be long: bring the board back into view (phone)
  s.practice = true; s.over = false; s.wrong = 0; s.wrongMove = 0; s.hint = false; s.busy = true; s.needSolution = false;
  s.chess = new Chess(s.failFen);
  s.idx = s.failIdx;
  s.log = s.log.slice(0, s.failIdx + 1);   // the history goes back to the failed position
  s.view = null; s.askPending = false;
  s.ui.histBar.hidden = false;
  updateHist();
  s.ui.solBox.hidden = true;
  s.ui.nextBtn.hidden = true;
  s.ui.hintBtn.disabled = false;
  s.ui.info.textContent = 'Practice from the failed position: your level does not change again.';
  board.setShapes([]);
  board.set({ fen: s.failFen, lastMove: undefined, check: s.chess.inCheck() });
  ask();
}

function hint() {
  const s = session;
  if (!s || s.over || s.busy || s.view !== null || s.idx >= s.p.moves.length || s.idx % 2 === 0) return;   // not while looking back
  s.hint = true;
  s.hintAt = s.idx;
  board.setShapes([{ orig: s.p.moves[s.idx].slice(0, 2), brush: 'blue' }]);
  s.ui.sub.textContent = 'Move the highlighted piece.';
}

async function done(solved) {
  const s = session;
  s.over = true;
  lockBoard();
  s.ui.hintBtn.disabled = true;
  if (solved) {
    s.ui.status.className = 'status good';
    s.ui.status.textContent = s.wrong || s.hint ? 'Solved (with some help)' : 'Correct!';
    s.ui.sub.textContent = '';
  }
  s.solved = solved;
  if (s.practice) {                       // practising: nothing is saved, the level stays as it was
    if (solved) {
      s.ui.status.textContent = 'Solved this time!';
      s.ui.sub.textContent = 'Your level is unchanged.';
    }
    if (!s.needSolution) { s.ui.nextBtn.textContent = s.preset ? 'Back' : (s.result && s.result.set_done === 0 ? 'See set results' : 'Next puzzle'); s.ui.nextBtn.hidden = false; }
    return;
  }
  await saveResult();
}

async function saveResult() {
  const s = session;
  const g = gen;
  const { errBox, retryBtn } = s.ui;
  retryBtn.disabled = true;
  try {
    const r = await api('/api/result', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ puzzle_id: s.p.id, theme: s.theme, solved: s.solved, wrong_moves: s.wrong, hint_used: s.hint, attempt_id: s.attemptId, moves: s.moves }),
    });
    if (g !== gen) return;
    s.result = r;
    errBox.hidden = true;
    const sign = r.delta >= 0 ? '+' : '';
    s.ui.info.textContent = `${themeName(s.theme)} level: ${round(r.rating_before)} → ${round(r.rating_after)} (${sign}${round(r.delta)})${r.provisional ? ` · still finding your level (${r.attempts}/20)` : ''}`;
    s.ui.nextBtn.textContent = r.set_done === 0 ? 'See set results' : 'Next puzzle';
    if (!s.needSolution) {                // after a miss, "Next" waits until the solution has been seen
      s.ui.nextBtn.hidden = false;
      s.ui.nextBtn.focus({ preventScroll: true });
    }
  } catch (e) {
    if (g !== gen) return;
    if (e.status === 409) {     // the server no longer knows it served this puzzle (restart or 6 h): nothing to retry
      errBox.firstChild.textContent = 'This puzzle expired, load the next one.';
      errBox.hidden = false;
      retryBtn.hidden = true;
      s.ui.nextBtn.textContent = 'Next puzzle';
      s.ui.nextBtn.hidden = false;
      return;
    }
    // the result is not counted until it is saved, so do not offer "next" yet
    errBox.firstChild.textContent = 'Could not save this result (' + e.message + ').';
    errBox.hidden = false;
    retryBtn.disabled = false;
  }
}

async function finishAndNext() {
  const s = session;
  if (s.preset) return backFromReview();
  if (s.result && s.result.set_done === 0) return setSummary(s.theme, s.result);
  const theme = s.theme, id = s.p.id;
  reset();
  await play(theme, id).catch((e) => view.append(h('p', { class: 'status bad' }, e.message)));
}

let lastSummary = null;
function backFromReview() {
  if (lastSummary) return setSummary(lastSummary.theme, lastSummary.r);
  location.hash = '#/';
}
function setSummary(theme, r) {
  reset();
  lastSummary = { theme, r };
  const avg = r.set_scores.reduce((a, b) => a + b, 0);
  const missed = (r.set_items || []).filter((x) => x.score === 0);
  view.append(h('div', { class: 'panel summary', 'data-testid': 'summary' },
    h('h1', {}, `${themeName(theme)}: set finished`),
    h('p', { class: 'big' }, `${avg} / 10`),
    scoreDots(r.set_scores),
    h('p', { class: 'sub' }, 'Cream: solved first try. Ice: solved with a retry or hint. Open ring: missed.'),
    h('p', {}, `Your ${themeName(theme)} level is now `, h('strong', { class: 'num' }, round(r.rating_after)), '.'),
    missed.length ? h('div', { 'data-testid': 'missed' }, h('h2', {}, 'Missed puzzles: see the solution'),
      h('div', { class: 'actions' }, missed.map((x, i) => h('a', { class: 'btn', 'data-testid': 'missed-' + x.puzzle_id, href: '#/review/' + theme + '/' + x.puzzle_id }, `Puzzle ${i + 1}`)))) : '',
    h('div', { class: 'actions' },
      h('a', { class: 'btn primary', href: '#/play/' + theme, 'data-testid': 'again', onclick: (e) => { e.preventDefault(); if (location.hash !== '#/play/' + theme) location.hash = '#/play/' + theme; else route(); } }, 'Another 10'),
      h('a', { class: 'btn', href: '#/' }, 'All themes'),
      h('a', { class: 'btn', href: '#/progress' }, 'Progress'))));
}

// ---------- review a puzzle you missed: the whole solution, step by step ----------
async function reviewView(theme, id) {
  const g = gen;
  const { puzzle: p } = await api('/api/puzzle/' + encodeURIComponent(id));
  if (g !== gen) return;
  if (!playable(p)) return brokenPuzzle(theme, p);
  const me = new Chess(p.fen).turn() === 'w' ? 'b' : 'w';
  const boardEl = h('div', { class: 'board', 'data-testid': 'board' });
  const solBox = h('div', { class: 'solution', 'data-testid': 'solution' });
  const panel = h('div', { class: 'panel' },
    h('div', { class: 'meta puzzle-meta' }, `${themeName(theme)} · a puzzle you missed`),
    solBox,
    h('div', { class: 'actions' },
      h('button', { class: 'primary', 'data-testid': 'practice', onclick: () => { reset(); play(theme, null, p); } }, 'Practise it'),
      h('button', { 'data-testid': 'back', onclick: () => backFromReview() }, 'Back')));
  view.append(h('div', { class: 'layout puzzle' }, boardEl, panel));
  board = Chessground(boardEl, { fen: p.fen, orientation: sideName(me), viewOnly: true, coordinates: true, animation: { duration: 250 }, highlight: { lastMove: true, check: true } });
  mountSolution(solBox, p.fen, p.moves, 0, null);
}

// ---------- progress ----------
function spark(values) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'spark'); svg.setAttribute('viewBox', '0 0 100 32'); svg.setAttribute('preserveAspectRatio', 'none');
  if (values.length > 1) {
    const lo = Math.min(...values, 700), hi = Math.max(...values, 900);
    const pts = values.map((v, i) => `${(i / (values.length - 1)) * 100},${30 - ((v - lo) / (hi - lo)) * 28}`).join(' ');
    const pl = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    pl.setAttribute('points', pts); pl.setAttribute('fill', 'none'); pl.setAttribute('stroke', 'currentColor');
    pl.setAttribute('stroke-width', '2'); pl.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(pl);
  }
  svg.style.color = 'var(--cream)';
  return svg;
}
async function progressView() {
  const g = gen;
  const d = await api('/api/progress');
  if (g !== gen) return;
  const rows = h('div', { class: 'panel', 'data-testid': 'progress-themes' });
  const top = barTop(d.themes.map((t) => t.rating));
  for (const t of d.themes) {
    const pct = barPct(t.rating, top);
    rows.append(h('div', { class: 'prow', 'data-theme': t.id },
      h('div', {}, h('strong', {}, t.name), h('div', { class: 'muted' }, t.attempts ? `${t.solved} of ${t.attempts} solved${t.provisional ? ', provisional level' : ''}` : 'not started')),
      h('div', {}, h('div', { class: 'bar', title: `level ${BAR_LO} to ${top}` }, h('i', { style: `width:${pct}%` })), t.history.length > 1 ? spark(t.history) : ''),
      h('div', { class: 'lvl' }, round(t.rating))));
  }
  const recent = h('table', {}, h('tr', {}, h('th', {}, 'Theme'), h('th', {}, 'Puzzle'), h('th', {}, 'Result'), h('th', {}, 'Level')));
  const label = { 1: 'solved', 0.5: 'solved, helped', 0: 'missed' };
  for (const r of d.recent) recent.append(h('tr', {}, h('td', {}, r.name), h('td', {}, r.puzzle_id + ' (' + r.puzzle_rating + ')'), h('td', {}, label[r.score]), h('td', {}, round(r.rating_after))));
  view.append(
    h('h1', {}, 'Your progress'),
    h('p', { class: 'sub pr-overall' }, d.total_attempts ? `Average level over the themes you played: ` : 'Nothing played yet. Start with any theme.',
      d.total_attempts ? h('strong', { class: 'num pr-big' }, round(d.overall)) : '',
      d.total_attempts ? '' : h('a', { class: 'btn primary', href: '#/themes' }, 'Pick a theme')),
    rows,
    ...(d.recent.length ? [h('h2', {}, 'Recent puzzles'), h('div', { class: 'panel' }, recent)] : []));
  for (const sec of progressSections) {
    try { const el = await sec(); if (g !== gen) return; if (el) view.append(el); } catch { /* a broken part must not hide the progress page */ }
  }
}

// ---------- games (chess.com import + engine review) ----------
const CLASS_MARK = { inaccuracy: '?!', mistake: '?', blunder: '??' };
const pawns = (cp) => (cp / 100).toFixed(1);
function timeControl(tc, cls) {
  const [base, inc] = String(tc).split('+').map(Number);
  if (!base) return cls || tc;
  const b = base >= 60 ? `${Math.round(base / 60)}` : `${base}s`;
  return `${b}${inc ? '+' + inc : ''} ${cls || ''}`.trim();
}
function uciToSan(fen, move) {
  try { return new Chess(fen).move(uci(move)).san; } catch { return move; }
}
const RESULT_TEXT = { win: 'Won', loss: 'Lost', draw: 'Draw' };

async function gamesView() {
  const g = gen;
  let d;
  try { d = await api('/api/games'); } catch (e) {
    if (g !== gen) return;
    view.append(h('h1', {}, 'Your games'), h('p', { class: 'status bad', role: 'status', 'data-testid': 'games-error' }, 'Could not load your games: ' + e.message),
      h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => route() }, 'Try again')));
    return;
  }
  if (g !== gen) return;
  const msg = h('p', { class: 'sub', 'data-testid': 'games-msg', role: 'status' }, '');
  const btn = h('button', { class: 'primary', 'data-testid': 'refresh', onclick: refresh }, 'Refresh from chess.com');
  const list = h('div', { class: 'grid games', 'data-testid': 'game-list' });
  function fill(games) {
    list.replaceChildren();
    if (!games.length) list.append(h('div', { class: 'empty', 'data-testid': 'games-empty' }, h('p', { class: 'status' }, 'No games yet.'), h('p', { class: 'muted' }, 'Press the button to fetch your recent games.')));
    for (const x of games) {
      const w = x.worst_loss && x.worst_loss[0];
      list.append(h('a', { class: 'card game', href: '#/game/' + x.id, 'data-game': x.id },
        h('div', { class: 'row gtop' }, h('strong', {}, 'vs ' + x.opponent + (x.opp_rating ? ` (${x.opp_rating})` : '')), x.source === 'bot' ? h('span', { class: 'badge bot', 'data-testid': 'bot-badge' }, 'vs bot') : '',
          h('span', { class: 'badge ' + x.result }, RESULT_TEXT[x.result])),
        h('div', { class: 'muted gmeta' }, `${x.date.replaceAll('.', '-')}, ${x.color === 'white' ? 'White' : 'Black'}, ${timeControl(x.time_control, x.time_class)}, ${x.reason}`),
        h('div', { class: 'opening' }, x.opening ? `${x.opening.name} (${x.opening.eco})` : 'Opening not in the list'),
        ...(x.notes || []).slice(0, 2).map((n) => h('div', { class: 'note-line', 'data-kind': n.kind || '' }, n.text)),
        h('div', { class: 'row' }, h('span', {}, x.analysed ? (w ? `Worst: move ${w.move_number} ${w.san}${CLASS_MARK[w.class]} (−${pawns(w.loss)})` : 'Analysed: no big mistakes') : 'Not analysed yet'),
          h('span', { class: 'muted' }, `${Math.ceil(x.plies / 2)} moves`))));
    }
  }
  function status(dd) {
    const when = dd.last_refresh ? new Date(dd.last_refresh * 1000).toLocaleString() : 'never';
    msg.textContent = `Player: ${dd.user || 'not set (CHESS_COM_USER)'}. Last refresh: ${when}.` + (dd.backoff_left ? ` chess.com asked us to wait, try again in ${dd.backoff_left} s.` : '');
    btn.disabled = dd.backoff_left > 0;
  }
  async function refresh() {
    btn.disabled = true;
    msg.textContent = 'Fetching…';
    try {
      const r = await api('/api/games/refresh', POST({}));
      if (g !== gen) return;
      const dd = await api('/api/games');
      fill(dd.games); status(dd);
      msg.textContent += ` ${r.added} new game${r.added === 1 ? '' : 's'}.` + (r.skipped ? ` ${r.skipped} could not be read and were skipped.` : '');
    } catch (e) {
      if (g !== gen) return;
      const wait = e.data && e.data.retry_after;
      msg.textContent = 'Could not refresh: ' + e.message + (wait ? `. Try again in ${wait} s.` : '');
      btn.disabled = !!wait;
    }
  }
  fill(d.games); status(d);
  view.append(h('h1', {}, 'Your games'), h('p', { class: 'sub' }, 'Recent games from chess.com, with engine review. Open one to replay it.'), h('div', { class: 'actions' }, btn), msg, list);
}

async function gameView(id) {
  const g = gen;
  const d = await api('/api/games/' + encodeURIComponent(id));
  if (g !== gen) return;
  // positions: fens[i] is the board before ply i
  const chess = new Chess();
  const fens = [chess.fen()], ucis = [];
  try {
    for (const san of d.sans) {
      const m = chess.move(san);
      ucis.push(m.from + m.to + (m.promotion || ''));
      fens.push(chess.fen());
    }
  } catch {
    view.append(h('div', { class: 'panel', 'data-testid': 'broken-game' }, h('h1', {}, 'This game cannot be replayed'),
      h('p', {}, 'Its move list is not legal chess, so it cannot be shown.'), h('a', { class: 'btn', href: '#/games' }, 'Back to games')));
    return;
  }
  const N = d.sans.length;
  const mine = d.color === 'white' ? 0 : 1;
  const st = { k: 0, evals: d.analysis ? d.analysis.evals : null, review: d.review };
  const byPly = () => Object.fromEntries(((st.review && st.review.moves) || []).map((m) => [m.ply, m]));

  const capOpp = h('span', { class: 'caps' }), capMe = h('span', { class: 'caps' });
  const boardEl = h('div', { class: 'board', 'data-testid': 'board' });
  const barFill = h('i', {});
  const bar = h('div', { class: 'evalbar ' + (d.color === 'black' ? 'flip' : ''), 'data-testid': 'evalbar', title: 'Engine evaluation' }, barFill);
  const barText = h('div', { class: 'evaltext', 'data-testid': 'evaltext' }, '');
  const note = h('div', { class: 'movenote', 'data-testid': 'move-note', role: 'status' }, '');
  const progress = h('div', { class: 'muted', 'data-testid': 'analysis-status' }, '');
  const summary = h('div', { 'data-testid': 'summary' });
  const moveList = h('div', { class: 'moves', 'data-testid': 'move-list' });
  const stepper = stepNav({ h, cur: () => st.k, max: () => N, go: (k) => go(k) });
  const nav = stepper.el;

  const head = h('div', { class: 'panel ghead' },
    h('h1', {}, `vs ${d.opponent}`),
    h('div', { class: 'muted gmeta' }, `${d.date.replaceAll('.', '-')}, ${d.color === 'white' ? 'you had White' : 'you had Black'}, ${RESULT_TEXT[d.result]} (${d.reason}), ${timeControl(d.time_control, d.time_class)}`),
    h('div', { class: 'opening' }, d.opening ? `${d.opening.name} (${d.opening.eco})` : 'Opening not in the list'),
    d.source !== 'bot' && typeof d.url === 'string' && d.url.startsWith('https://www.chess.com/')
      ? h('a', { class: 'muted', href: d.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open on chess.com') : '');
  view.append(h('div', { class: 'layout game' },
    h('div', {}, h('div', { class: 'caprow', 'data-testid': 'caps-top' }, capOpp), h('div', { class: 'boardrow' }, bar, boardEl), h('div', { class: 'caprow', 'data-testid': 'caps-bottom' }, capMe), barText, nav, note),
    h('div', {}, head, h('div', { class: 'panel' }, progress, summary), h('div', { class: 'panel' }, moveList))));
  if (!st.evals) progress.textContent = 'Loading the review...';

  board = Chessground(boardEl, { fen: fens[0], orientation: d.color, viewOnly: true, coordinates: true, animation: { duration: 200 }, highlight: { lastMove: true, check: true } });

  function drawMoves() {
    moveList.replaceChildren();
    const bp = byPly();
    for (let i = 0; i < N; i += 2) {
      moveList.append(h('span', { class: 'mn' }, (i / 2 + 1) + '.'));
      for (const j of [i, i + 1]) {
        if (j >= N) { moveList.append(h('span', {})); continue; }
        const m = bp[j];
        const cls = m && m.class ? ' ' + m.class : '';
        moveList.append(h('button', { class: 'mv' + cls + (st.k === j + 1 ? ' cur' : ''), 'data-ply': j, onclick: () => go(j + 1) }, d.sans[j] + (m && m.class ? CLASS_MARK[m.class] : '')));
      }
    }
  }
  function evalWhite(k) {
    if (!st.evals) return null;
    const e = st.evals[k];
    const turnWhite = fens[k].split(' ')[1] === 'w';
    const sign = turnWhite ? 1 : -1;
    if (e.mate !== undefined && e.mate !== null) {
      return e.mate === 0 ? { cp: -1000 * sign, label: '#' } : { cp: 1000 * Math.sign(e.mate) * sign, label: 'M' + Math.abs(e.mate) };
    }
    return { cp: Math.max(-1000, Math.min(1000, e.cp)) * sign, label: (e.cp * sign >= 0 ? '+' : '') + pawns(e.cp * sign) };
  }
  function go(k) {
    if (whyRun) { const r = whyRun; whyRun = null; r.cancel(); }
    st.k = Math.max(0, Math.min(N, k));
    stepper.update();
    const k2 = st.k;
    const last = k2 > 0 ? [ucis[k2 - 1].slice(0, 2), ucis[k2 - 1].slice(2, 4)] : undefined;
    const c = new Chess(fens[k2]);
    board.set({ fen: fens[k2], lastMove: last, check: c.inCheck() });
    board.setShapes([]);
    renderCaptured(capOpp, fens[k2], d.color === 'white' ? 'b' : 'w'); renderCaptured(capMe, fens[k2], d.color === 'white' ? 'w' : 'b');
    // the move about to be played from here
    const m = byPly()[k2];
    note.className = 'movenote';
    note.textContent = '';
    if (m && m.class) {
      const bestSan = m.best ? uciToSan(fens[k2], m.best) : '?';
      const shapes = [{ orig: m.played.slice(0, 2), dest: m.played.slice(2, 4), brush: 'red' }];
      if (m.best && m.best !== m.played) shapes.push({ orig: m.best.slice(0, 2), dest: m.best.slice(2, 4), brush: 'green' });
      board.setShapes(shapes);
      note.classList.add('on', m.class);
      note.append(h('strong', {}, `Move ${m.move_number}: you played ${m.san}${CLASS_MARK[m.class]}`),
        h('div', {}, `${m.class[0].toUpperCase() + m.class.slice(1)}: it lost ${pawns(m.loss)} pawns. The engine preferred ${bestSan} (green arrow).`));
      explainMove(m, k2);
      if ((m.class === 'mistake' || m.class === 'blunder') && k2 >= 1) {
        const out = h('span', { class: 'muted', 'data-testid': 'train-result', role: 'status' }, '');
        note.append(h('div', { class: 'actions' }, h('button', { 'data-testid': 'train', onclick: () => train(m, out) }, 'Train this'), out));
      }
    }
    const ew = evalWhite(k2);
    if (ew) {
      const p = 1 / (1 + Math.exp(-ew.cp / 400));
      barFill.style.height = (p * 100).toFixed(1) + '%';
      barText.textContent = 'Engine: ' + ew.label + (st.evals ? ` (depth ${(d.analysis && d.analysis.depth) || d.engine_depth})` : '');
    } else {
      barFill.style.height = '50%';
      barText.textContent = st.evals ? '' : 'No engine review yet';
    }
    drawMoves();
    const cur = moveList.querySelector('.cur');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }
  // the engine lines for this move -> the plain-language reason and a "Show why" button (needs the engine; computed when the move is opened)
  // a failed engine start must not stay cached (Show why would be broken until reload): the cache is cleared on rejection
  let whyRun = null, whyCoach = null, whyEngineP = null;
  async function explainMove(m, k2) {
    const slot = h('div', { 'data-testid': 'why-slot', class: 'muted' }, 'Working out why…');
    note.append(slot);
    try {
      const stale = () => g !== gen || st.k !== k2;
      if (stale()) return;
      whyEngineP = whyEngineP || retryable(async () => { if (!engine) { engine = new Engine(); await engine.init(); } return engine; }, () => { whyEngineP = null; engine = null; });   // one engine, one search at a time (the coach queues, stale moves are dropped)
      const eng = await whyEngineP;
      if (stale()) return;
      whyCoach = whyCoach || createCoach({ engine: eng, depth: 12 });
      const v = await whyCoach.judge({ fenBefore: fens[k2], uci: m.played, stale });
      if (!v || stale()) return;
      slot.className = '';
      slot.replaceChildren(h('p', { 'data-testid': 'why-text' }, v.reason));
      if (v.why && (v.why.punish || v.why.better)) {
        const b = h('button', { type: 'button', 'data-testid': 'show-why' }, 'Show why');
        let run = null;
        b.onclick = () => {
          if (run) { run.cancel(); return; }
          b.textContent = 'Stop';
          const done = () => { run = null; whyRun = null; };
          run = showWhy(v.why, {
            setPosition: (fen, lm) => board.set({ fen, lastMove: lm || undefined, check: false }),
            setShapes: (l) => board.setShapes(l),
            restore: () => { done(); b.textContent = 'Show why'; if (st.k === k2) { board.set({ fen: fens[k2], lastMove: k2 > 0 ? [ucis[k2 - 1].slice(0, 2), ucis[k2 - 1].slice(2, 4)] : undefined }); board.setShapes([{ orig: m.played.slice(0, 2), dest: m.played.slice(2, 4), brush: 'red' }, ...(m.best && m.best !== m.played ? [{ orig: m.best.slice(0, 2), dest: m.best.slice(2, 4), brush: 'green' }] : [])]); } },
          });
        };
        slot.append(h('div', { class: 'actions' }, b));
        const startRun = b.onclick; b.onclick = () => { startRun(); whyRun = run; };
      }
    } catch (e) {
      if (g === gen && st.k === k2) slot.textContent = '';
    }
  }
  async function train(m, out) {
    try {
      const r = await api(`/api/games/${encodeURIComponent(id)}/train`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ply: m.ply, fen: fens[m.ply - 1], moves: [ucis[m.ply - 1], m.best] }),
      });
      out.textContent = r.created ? `Added. ${r.queued} in “From your games”.` : `Already in “From your games” (${r.queued}).`;
    } catch (e) { out.textContent = 'Could not add: ' + e.message; }
  }
  function drawSummary() {
    summary.replaceChildren();
    const bx = d.book_exit;
    const bookTxt = !bx ? 'The whole game stayed inside known opening lines.'
      : bx.by === 'you' ? `You left the known opening lines on move ${bx.move_number}: you played ${bx.san}.` + (bx.book.length ? ` Known lines continue with ${bx.book.join(', ')}.` : '')
        : `Your opponent left the known lines on move ${bx.move_number} (${bx.san}); after that you were on your own.`;
    summary.append(h('p', { 'data-testid': 'book-exit' }, bookTxt));
    for (const n of d.notes || []) {
      summary.append(h('p', { class: 'note-line', 'data-kind': n.kind || '', 'data-testid': 'game-note' }, n.text, n.href && /^#\//.test(n.href) ? [' ', h('a', { href: n.href }, n.link_text || 'Open')] : ''));
    }
    const r = st.review;
    if (!r) return;
    summary.append(h('p', {}, `Your moves: ${r.counts.blunder} blunder${r.counts.blunder === 1 ? '' : 's'}, ${r.counts.mistake} mistake${r.counts.mistake === 1 ? '' : 's'}, ${r.counts.inaccuracy} inaccurac${r.counts.inaccuracy === 1 ? 'y' : 'ies'}. Average loss ${pawns(r.avg_loss)} pawns per move.`));
    if (!r.worst.length) { summary.append(h('p', { class: 'muted' }, 'No move lost enough to count. Nice game.')); return; }
    summary.append(h('h2', {}, `Your ${r.worst.length === 1 ? 'worst move' : r.worst.length + ' worst moves'}`));
    const ul = h('ol', { class: 'worst', 'data-testid': 'worst' });
    for (const m of r.worst) {
      ul.append(h('li', {}, h('button', { class: 'linkish ' + m.class, onclick: () => go(m.ply) },
        `Move ${m.move_number}: ${m.san}${CLASS_MARK[m.class]} (−${pawns(m.loss)}), better: ${m.best ? uciToSan(fens[m.ply], m.best) : '?'}`)));
    }
    summary.append(ul);
  }

  drawSummary();
  go(0);
  document.onkeydown = (e) => { stepper.onKey(e); };
  if (st.evals) { progress.textContent = ''; return; }

  // no review stored yet: run the engine in this browser, one position after the other
  try {
    progress.textContent = 'Starting the engine…';
    engine = new Engine();
    const eng = engine;
    await eng.init();
    const evals = [];
    for (let i = 0; i <= N; i++) {
      if (g !== gen) return;
      progress.textContent = `Analysing position ${i + 1} of ${N + 1} (depth ${d.engine_depth})…`;
      const r = await eng.analyse(fens[i], d.engine_depth);
      const e = r.mate !== undefined ? { mate: r.mate } : { cp: r.cp };
      e.best = r.best || '';
      e.played = i < N ? ucis[i] : '';
      evals.push(e);
    }
    if (g !== gen) return;
    const res = await api(`/api/games/${encodeURIComponent(id)}/analysis`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ depth: d.engine_depth, evals }),
    });
    if (g !== gen) return;
    st.evals = evals; st.review = res.review; d.analysis = { depth: res.depth, evals };
    progress.textContent = '';
    drawSummary();
    go(st.k);
  } catch (e) {
    if (g !== gen) return;
    progress.textContent = 'Analysis failed: ' + e.message;
  }
}

// ---------- promotion picker ----------
// -> Promise<'q'|'r'|'b'|'n'|null>; null when cancelled (Escape or click outside)
function pickPromotion(color) {
  return new Promise((resolve) => {
    const glyph = color === 'w' || color === 'white'
      ? { q: '♕', r: '♖', b: '♗', n: '♘' } : { q: '♛', r: '♜', b: '♝', n: '♞' };
    const names = { q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' };
    const prev = document.activeElement;
    const done = (v) => { document.removeEventListener('keydown', onKey, true); box.remove(); if (prev && prev.focus) prev.focus(); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); done(null); } };
    const box = h('div', { class: 'promo-overlay', 'data-testid': 'promo', role: 'dialog', 'aria-label': 'Promote to', onclick: (e) => { if (e.target === box) done(null); } },
      h('div', { class: 'promo-box' }, h('div', { class: 'muted' }, 'Promote to'),
        h('div', { class: 'promo-row' }, ['q', 'r', 'b', 'n'].map((p) =>
          h('button', { class: 'promo-btn', 'data-testid': 'promo-' + p, 'aria-label': names[p], onclick: () => done(p) }, glyph[p])))));
    document.addEventListener('keydown', onKey, true);
    document.body.append(box);
    box.querySelector('[data-testid=promo-q]').focus();
  });
}

// ---------- parts (static/parts/<name>.js export register(ctx)) ----------
const PART_NAMES = ['play', 'drills', 'openings', 'plans', 'mixed', 'vision', 'autopuzzles', 'log'];
const ctx = {
  h, api, POST, view, Chessground, Chess, Engine, later, newId, uci, sideName, dests, round, pickPromotion,
  get gen() { return gen; }, themeName, themeNames,
  /** register a route: re is matched against location.hash; fn(match) renders into ctx.view (call before the catch-all) */
  route(re, fn) { routes.splice(routes.length - 1, 0, [re, fn]); },
  /** add a tab to the top nav */
  nav(label, href, key) { const a = h('a', { href, 'data-nav': key }, label); document.querySelector('nav').append(a); },
  /** add a block to the start page (above the theme list): fn() -> Node|null (may be async) */
  homeSection(fn, opts) { if (opts && opts.first) homeSections.unshift(fn); else homeSections.push(fn); },   // opts.first: above the other sections
  /** called on every navigation before the next view is drawn: stop timers, workers, listeners */
  onReset(fn) { resetHooks.push(fn); },
  /** write one event to the server's event log (see src/events.rs); never throws, never blocks */
  log(kind, data) { try { fetch('/api/log/event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, data }), keepalive: true }).catch(() => {}); } catch { /* logging must never break the app */ } },
  /** add a block to the Progress page (below the theme levels): fn() -> Node|null (may be async) */
  progressSection(fn) { progressSections.push(fn); },
  loadCss(href) { document.head.append(h('link', { rel: 'stylesheet', href })); },
  go(hash) { location.hash = hash; },
  reset, route_now: () => route(),
  setBoard(b) { if (board) board.destroy(); board = b; },   // the shell destroys it on the next navigation
  setEngine(e) { if (engine) engine.terminate(); engine = e; },
};
window.__trainer = ctx;   // for tests and for parts that cannot import this module

// theme names for headings, then go
(async () => {
  await Promise.allSettled(PART_NAMES.map(async (name) => {
    try { (await import('./parts/' + name + '.js')).register(ctx); }
    catch (e) { if (!/Failed to fetch dynamically imported module|Unexpected token|error loading dynamically/i.test(String(e && e.message))) console.error('part ' + name + ': ' + (e && e.message)); }
  }));
  // the theme list and theme pages fill themeNames themselves; only a direct load of a puzzle URL needs it up front
  if (/^#\/play\//.test(location.hash)) api('/api/themes').then((ts) => { ts.forEach((t) => (themeNames[t.id] = t.name)); }).finally(route);
  else route();
})();
