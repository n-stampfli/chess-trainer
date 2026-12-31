// Play tab: games against Stockfish bots (#/bot picker, #/bot/game the board).
// The server (src/play.rs) is the referee and keeps the unfinished game, so a reload resumes it.
// Coach mode judges every move of yours (static/coach.js); slow mode asks for a second click and shows a checklist
// (static/safety.js). Bots: static/parts/play-bots.js.
import { BOTS, START_BOT, botFor, configure, chooseMove } from './play-bots.js';
import { pickIdea, helpShapes, helpMax } from '../help.js';
import { stepNav } from '../stepnav.js';
import { renderCaptured } from '../captured.js';
import { createCoach, renderVerdict, summarize, showWhy } from '../coach.js';
import { checkMove, checklist } from '../safety.js';

const PIECE = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const REASON = { checkmate: 'by checkmate', resignation: 'by resignation', time: 'on time', stalemate: 'by stalemate',
  threefold: 'by repetition', fifty: 'by the fifty-move rule', insufficient: 'with too little material to win', 'draw agreed': 'by agreement' };
const CLOCK_LABEL = { none: 'No clock', '10+0': '10 minutes', '15+10': '15 minutes + 10 s', '30+0': '30 minutes' };
const BOT_BLURB = {
  400: 'Moves fast and often plays a random move. Takes pieces when it sees them.',
  600: 'Sees one move ahead, still blunders now and then.',
  800: 'Looks two moves ahead; misses longer plans.',
  1000: 'Plays sensible moves, sometimes drops a piece.',
  1200: 'Solid club level. Rarely hangs things.',
};

function store(key, value) {
  try {
    if (value === undefined) return JSON.parse(localStorage.getItem(key) || 'null');
    localStorage.setItem(key, JSON.stringify(value));
  } catch { /* private window or blocked storage: no memory, no harm */ }
  return null;
}

export function register(ctx) {
  const { h, api, POST, Chess, Chessground } = ctx;
  ctx.loadCss('parts/coach.css');
  ctx.loadCss('parts/play.css');
  ctx.nav('Play', '#/bot', 'play');
  let cleanup = [];
  ctx.onReset(() => { const c = cleanup; cleanup = []; c.forEach((f) => { try { f(); } catch { /* ignore */ } }); });
  ctx.route(/^#\/bot$/, () => picker());
  ctx.route(/^#\/bot\/game$/, () => gameView());

  const botLabel = (b) => `${b.name} · ${b.level}`;

  // ---------------------------------------------------------------- picker
  async function picker() {
    const g0 = ctx.gen;
    const st = await api('/api/play/state');
    if (g0 !== ctx.gen) return;
    const prefs = Object.assign({ level: null, color: 'white', clock: 'none', coach: false, touched: false }, store('play.prefs') || {});
    if (!botFor(prefs.level)) prefs.level = null;
    const sel = { level: prefs.level || st.suggestion.level || START_BOT, color: ['white', 'black', 'random'].includes(prefs.color) ? prefs.color : 'white',
      clock: CLOCK_LABEL[prefs.clock] ? prefs.clock : 'none', coach: !!prefs.coach, touched: !!prefs.touched };
    sel.slow = sel.touched && typeof prefs.slow === 'boolean' ? prefs.slow : !!botFor(sel.level).learning;
    sel.warn = sel.touched && typeof prefs.warn === 'boolean' ? prefs.warn : !!botFor(sel.level).learning;
    const msg = h('p', { class: 'note-line', role: 'status', 'data-testid': 'play-msg' }, '');
    const stats = Object.fromEntries(st.bots.map((b) => [b.level, b]));

    const view = ctx.view;
    view.append(h('h1', {}, 'Play against a bot'));
    if (st.active) {
      const a = st.active;
      view.append(h('div', { class: 'resume', 'data-testid': 'resume' },
        h('strong', {}, `You have an unfinished game against ${a.name} (${a.level})`),
        h('div', { class: 'muted' }, `${Math.ceil(a.moves.length / 2)} moves played · you have ${a.color}.`),
        h('div', { class: 'actions' },
          h('a', { class: 'btn primary', href: '#/bot/game', 'data-testid': 'resume-go' }, 'Resume'),
          h('button', { type: 'button', 'data-testid': 'resume-abandon', onclick: async () => {
            try { await api('/api/play/abandon', POST({ id: a.id })); } catch (e) { msg.textContent = e.message; return; }
            if (g0 === ctx.gen) ctx.route_now();
          } }, (!a.coach && !a.warn && !a.takebacks && (a.color === 'white' ? Math.ceil(a.moves.length / 2) : Math.floor(a.moves.length / 2)) >= 2)
            ? 'Abandon it (counts as a loss)' : 'Abandon it'))));
    }
    const sug = botFor(st.suggestion.level);
    view.append(h('p', { class: 'sub' }, 'Pick a bot. The number is a nominal rating; after five games the app shows how the bot really plays for you.'),
      h('p', { class: 'note-line', 'data-testid': 'suggestion' }, `Suggested: ${sug.name} (${sug.level}), based on ${st.suggestion.why}.`));

    const list = h('div', { class: 'bots', role: 'radiogroup', 'aria-label': 'Bot' });
    const cards = new Map();
    const detail = (b) => {
      const s = stats[b.level];
      const lines = [];
      if (!s.games) lines.push('Not played yet');
      else {
        lines.push(`${s.games} rated game${s.games === 1 ? '' : 's'}: ${s.wins} won, ${s.draws} drawn, ${s.losses} lost`);
        if (s.calibrated && s.plays_like) lines.push(`Plays like ~${s.plays_like} for you`);
        else if (s.calibrated) lines.push(`You play like ~${s.you_play_like} against it`);
        else lines.push(`${st.min_games - s.games} more rated game${st.min_games - s.games === 1 ? '' : 's'} to show how it plays for you`);
      }
      return lines;
    };
    for (const b of BOTS) {
      const card = h('button', { type: 'button', class: 'botcard', role: 'radio', 'data-testid': 'bot-' + b.level, 'data-level': b.level,
        onclick: () => choose(b.level) },
        h('span', { class: 'bname' }, b.name, b.level === sug.level ? h('span', { class: 'badge', 'data-testid': 'suggested' }, 'suggested') : ''),
        h('span', { class: 'blvl num' }, String(b.level)),
        h('span', { class: 'bblurb' }, BOT_BLURB[b.level] || (b.elo ? 'Stockfish held back to a rating.' : '')));
      cards.set(b.level, card);
      list.append(card);
    }
    const heroName = h('h2', { class: 'hero-name' }, '');
    const heroLvl = h('div', { class: 'hero-lvl num' }, '');
    const heroBlurb = h('p', { class: 'hero-blurb' }, '');
    const heroStats = h('div', { class: 'hero-stats' });
    const hero = h('div', { class: 'herobot', 'aria-live': 'polite' }, heroLvl, heroName, heroBlurb, heroStats);

    const colorBtns = ['white', 'black', 'random'].map((c) => h('button', { type: 'button', role: 'radio', 'data-testid': 'color-' + c, class: 'seg',
      onclick: () => { sel.color = c; paint(); } }, c === 'white' ? 'White' : c === 'black' ? 'Black' : 'Random'));
    const clockSel = h('select', { 'data-testid': 'clock', 'aria-label': 'Clock', onchange: () => { sel.clock = clockSel.value; paint(); } },
      Object.entries(CLOCK_LABEL).map(([v, t]) => h('option', { value: v }, t)));
    const mkCheck = (id, label, hint, on) => {
      const box = h('input', { type: 'checkbox', 'data-testid': id, onchange: () => on(box.checked) });
      return { box, row: h('label', { class: 'opt' }, h('span', { class: 'opt-text' }, h('strong', {}, label), h('span', { class: 'muted' }, hint)), box) };
    };
    const coachO = mkCheck('opt-coach', 'Coach mode', 'after each move you get a verdict and can take it back. The game does not change the bot rating.',
      (v) => { sel.coach = v; paint(); });
    const slowO = mkCheck('opt-slow', 'Slow mode', 'a move is only played after you confirm it, with a checklist (checks, captures, threats).',
      (v) => { sel.slow = v; sel.touched = true; paint(); });
    const warnO = mkCheck('opt-warn', 'Blunder check', 'warns before a move that hangs a piece or allows mate in one. A game with the blunder check on is not rated (it does not change the bot rating).',
      (v) => { sel.warn = v; sel.touched = true; paint(); });
    const start = h('button', { type: 'button', class: 'primary', 'data-testid': 'start-game', onclick: startGame }, 'Start game');
    function paint() {
      for (const [lv, c] of cards) { c.setAttribute('aria-checked', String(lv === sel.level)); c.classList.toggle('sel', lv === sel.level); }
      const cur = botFor(sel.level);
      heroName.textContent = cur.name; heroLvl.textContent = String(cur.level);
      heroBlurb.textContent = BOT_BLURB[cur.level] || (cur.elo ? 'Stockfish held back to a rating.' : '');
      heroStats.replaceChildren(...detail(cur).map((t) => h('div', { class: 'stat' }, t)));
      colorBtns.forEach((b, i) => { const on = ['white', 'black', 'random'][i] === sel.color; b.setAttribute('aria-checked', String(on)); b.classList.toggle('sel', on); });
      clockSel.value = sel.clock; coachO.box.checked = sel.coach; slowO.box.checked = sel.slow; warnO.box.checked = sel.warn;
      const b = botFor(sel.level);
      start.textContent = `Start game against ${b.name} (${b.level})`;
      store('play.prefs', { level: sel.level, color: sel.color, clock: sel.clock, coach: sel.coach, slow: sel.slow, warn: sel.warn, touched: sel.touched });
    }
    function choose(level) {
      sel.level = level;
      if (!sel.touched) { sel.slow = !!botFor(level).learning; sel.warn = sel.slow; }
      paint();
    }
    async function startGame(replace) {
      start.disabled = true; msg.textContent = '';
      try {
        const r = await api('/api/play/start', POST({ id: ctx.newId(), level: sel.level, color: sel.color, clock: sel.clock, coach: sel.coach, slow: sel.slow, warn: sel.warn, replace: replace === true }));
        if (r.active) ctx.go('#/bot/game');
      } catch (e) {
        msg.textContent = e.data && e.data.active ? 'You have an unfinished game. Resume it or abandon it above first.' : 'Could not start the game: ' + e.message;
        start.disabled = false;
      }
    }
    view.append(h('div', { class: 'picker' }, hero, list, h('div', { class: 'setup' },
      h('div', { class: 'setrow' }, h('span', { class: 'lbl' }, 'You play'), h('div', { class: 'segs', role: 'radiogroup', 'aria-label': 'Colour' }, ...colorBtns)),
      h('div', { class: 'setrow' }, h('label', { class: 'lbl', for: 'clock-sel' }, 'Clock'), clockSel),
      coachO.row, slowO.row, warnO.row, h('div', { class: 'actions' }, start), msg)));
    clockSel.id = 'clock-sel';
    paint();
  }

  // ---------------------------------------------------------------- the game
  async function gameView() {
    const g0 = ctx.gen;
    const stale = () => g0 !== ctx.gen;
    const st = await api('/api/play/state');
    if (stale()) return;
    if (!st.active) { ctx.go('#/bot'); return; }
    const game = st.active;
    const bot = botFor(game.level);
    const me = game.color === 'white' ? 'w' : 'b';
    const chess = new Chess();
    const moves = [];
    for (const u of game.moves) { chess.move(ctx.uci(u)); moves.push(u); }
    const timed = game.clocks !== null;
    const inc = { none: 0, '10+0': 0, '15+10': 10, '30+0': 0 }[game.clock] * 1000;
    const clocks = timed ? game.clocks.slice() : [0, 0];
    const S = { help: null, hints: 0, view: null, fens: [], over: false, busy: false, pending: null, choice: null, botEngine: null, anaEngine: null, last: null, tick: performance.now(), sound: store('play.sound') === true };
    const coach = game.coach ? { c: null } : null;
    const myName = 'You';

    // ---- layout
    const boardEl = h('div', { class: 'board', 'data-testid': 'board' });
    const status = h('div', { class: 'status', role: 'status', 'data-testid': 'status' }, 'Starting…');
    const clockW = h('span', { class: 'clock', 'data-testid': 'clock-w', hidden: !timed }, '');
    const clockB = h('span', { class: 'clock', 'data-testid': 'clock-b', hidden: !timed }, '');
    const capBot = h('span', { class: 'caps', 'data-testid': 'caps-bot' });
    const capMe = h('span', { class: 'caps', 'data-testid': 'caps-me' });
    const botBar = h('div', { class: 'pbar' }, h('span', { class: 'pname' }, `${bot.name} (${bot.level})`), capBot, me === 'w' ? clockB : clockW);
    const meBar = h('div', { class: 'pbar' }, h('span', { class: 'pname' }, myName), capMe, me === 'w' ? clockW : clockB);
    const info = h('div', { class: 'ginfo', 'data-testid': 'game-info' },
      ...[game.coach ? 'Coach mode' : '', game.slow ? 'Slow mode' : '', game.warn ? 'Blunder check' : '', CLOCK_LABEL[game.clock]].filter(Boolean).map((t) => h('span', {}, t)));
    const checklistEl = h('p', { class: 'checklist', 'data-testid': 'slow-checklist', hidden: true });
    const confirmEl = h('div', { class: 'confirm', 'data-testid': 'confirm-box', hidden: true });
    const verdictEl = h('div', { 'data-testid': 'verdict-slot' });
    const msgEl = h('p', { class: 'note-line', role: 'status', 'data-testid': 'play-msg', hidden: true });
    const listEl = h('div', { class: 'plist', 'data-testid': 'movelist' });
    const btnTake = h('button', { type: 'button', 'data-testid': 'takeback', onclick: () => plainTakeback() }, 'Take back');
    const btnDraw = h('button', { type: 'button', 'data-testid': 'draw', onclick: () => offerDraw() }, 'Offer draw');
    const btnResign = h('button', { type: 'button', 'data-testid': 'resign', onclick: () => askResign() }, 'Resign');
    const btnSound = h('button', { type: 'button', 'data-testid': 'sound', 'aria-pressed': String(S.sound), onclick: () => {
      S.sound = !S.sound; store('play.sound', S.sound); btnSound.setAttribute('aria-pressed', String(S.sound)); btnSound.textContent = S.sound ? 'Sound: on' : 'Sound: off'; if (S.sound) beep(false);
    } }, S.sound ? 'Sound: on' : 'Sound: off');
    const btnHelp = h('button', { type: 'button', 'data-testid': 'help', onclick: () => askHelp() }, 'Help');
    const helpEl = h('p', { class: 'helpidea', 'data-testid': 'help-idea', role: 'status', hidden: true });
    const controls = h('div', { class: 'actions controls' }, btnHelp, btnTake, btnDraw, btnResign, btnSound);
    // first / back / forward / latest under the move list (and Left/Right/Home/End): a view of an old position is view-only; latest or any new move returns to live
    const steps = stepNav({ h, cur: () => (S.view === null ? moves.length : S.view), max: () => moves.length,
      go: (n) => { if (S.pending || S.choice) return; viewPly(Math.max(0, Math.min(moves.length, n))); } });
    const side = h('div', { class: 'playside' },
      h('h2', {}, `Game against ${bot.name} (${bot.level})`), info, status, checklistEl, confirmEl, verdictEl, msgEl, helpEl, controls,
      h('div', { class: 'plist-wrap' }, listEl), steps.el);
    const resultSlot = h('div', {});
    ctx.view.append(h('div', { class: 'layout playgame' }, h('div', { class: 'boardcol' }, botBar, boardEl, meBar), h('div', {}, side, resultSlot)));

    const cg = Chessground(boardEl, { fen: chess.fen(), orientation: game.color, coordinates: true, animation: { duration: 180 },
      highlight: { lastMove: true, check: true }, premovable: { enabled: false },
      movable: { free: false, color: undefined, dests: new Map(), showDests: true, events: { after: (o, d) => onUserMove(o, d) } },
      draggable: { showGhost: true } });
    ctx.setBoard(cg);
    cleanup.push(() => { clearInterval(timer); for (const e of [S.botEngine, S.anaEngine]) if (e && e !== null) { try { e.terminate(); } catch { /* gone */ } } S.botEngine = S.anaEngine = null; });

    // ---- helpers
    let audio = null;
    function beep(capture) {
      if (!S.sound) return;
      try {
        audio = audio || new (window.AudioContext || window.webkitAudioContext)();
        const o = audio.createOscillator(), gn = audio.createGain();
        o.frequency.value = capture ? 220 : 380; gn.gain.value = 0.06;
        o.connect(gn); gn.connect(audio.destination); o.start(); o.stop(audio.currentTime + 0.06);
      } catch { /* no audio available */ }
    }
    function setShapes(list) { S.shapes = list; cg.setShapes(list); }   // cg.set({fen}) clears drawn shapes: render() puts them back
    const turnName = () => (chess.turn() === 'w' ? 'white' : 'black');
    const userTurn = () => chess.turn() === me;
    const lastMove = () => (moves.length ? [moves.at(-1).slice(0, 2), moves.at(-1).slice(2, 4)] : undefined);
    const canMove = () => !S.over && !S.busy && !S.pending && !S.choice && userTurn();
    function fmt(ms) {
      const s = Math.max(0, Math.ceil(ms / 1000));
      return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }
    function drawClocks() {
      if (!timed) return;
      clockW.textContent = fmt(clocks[0]); clockB.textContent = fmt(clocks[1]);
      clockW.classList.toggle('low', clocks[0] < 20000); clockB.classList.toggle('low', clocks[1] < 20000);
    }
    function say(t) { status.textContent = t; }
    function note(t) { msgEl.textContent = t || ''; msgEl.hidden = !t; }

    // the move list: number, white, black; the shown move highlighted; a click shows that position (the last move = back to the live board)
    function drawList() {
      listEl.replaceChildren();
      const g = new Chess();
      const sans = [];
      S.fens = [g.fen()];
      for (const u of moves) { sans.push(g.move(ctx.uci(u)).san); S.fens.push(g.fen()); }
      const shown = S.view === null ? sans.length : S.view;
      const cell = (j) => {
        if (j >= sans.length) return h('span', { class: 'mv' });
        return h('button', { type: 'button', class: 'mv' + (shown === j + 1 ? ' cur' : ''), 'data-ply': j, 'aria-current': shown === j + 1 ? 'true' : null, onclick: () => viewPly(j + 1) }, sans[j]);
      };
      for (let i = 0; i < sans.length; i += 2) {
        listEl.append(h('span', { class: 'mn' }, (i / 2 + 1) + '.'), cell(i), cell(i + 1));
      }
      alignList();
    }
    // scroll in whole rows (no clipped row at the top) and keep the shown move in view; padding-bottom makes the end of the list row-aligned too
    function alignList() {
      const wrap = listEl.parentElement;
      const cells = listEl.querySelectorAll('button.mv');
      listEl.style.paddingBottom = '';
      if (!cells.length) return;
      const rows = listEl.querySelectorAll('.mn');
      if (rows.length < 2) { wrap.scrollTop = 0; return; }
      const pitch = rows[1].offsetTop - rows[0].offsetTop, h = wrap.clientHeight;
      const top0 = rows[0].offsetTop;
      const total = listEl.scrollHeight;
      if (total > h) listEl.style.paddingBottom = (((top0 + h - total) % pitch) + pitch) % pitch + 'px';
      if (S.view === 0) { wrap.scrollTop = 0; return; }
      const cur = listEl.querySelector('.cur') || cells[cells.length - 1];
      const need = cur.offsetTop + cur.offsetHeight - h;
      wrap.scrollTop = need <= 0 ? 0 : top0 + Math.ceil((need - top0) / pitch) * pitch;
    }
    // ---- Help: 1 an idea (a sentence), 2 the piece to look at, 3 the move. Counted per game; never touches the result.
    function clearHelp() { S.help = null; helpEl.hidden = true; helpEl.textContent = ''; btnHelp.textContent = 'Help'; }
    async function askHelp() {
      if (btnHelp.disabled) return;
      const fen = chess.fen();
      if (!S.help || S.help.fen !== fen) S.help = { fen, level: 0, idea: null };
      const hs = S.help;
      S.helping = true; btnHelp.disabled = true;
      try {
        if (!hs.idea) {
          helpEl.hidden = false; helpEl.textContent = 'Thinking about the position…';
          if (!S.anaEngine) { S.anaEngine = new ctx.Engine(); await S.anaEngine.init(); }
          if (stale()) return;
          const res = await S.anaEngine.analyse(fen, 10);
          let passRes = null;
          if (!chess.inCheck() && res.best) {
            const f = fen.split(' '); f[1] = f[1] === 'w' ? 'b' : 'w'; f[3] = '-';
            try { passRes = await S.anaEngine.analyse(f.join(' '), 8); } catch { passRes = null; }   // what the opponent would do if you passed
          }
          if (stale() || S.help !== hs) return;
          hs.idea = pickIdea({ fen, best: res.best, bestEval: res, pv: res.pv, passRes });
          try { hs.san = res.best ? new Chess(fen).move({ from: res.best.slice(0, 2), to: res.best.slice(2, 4), promotion: res.best[4] }).san : null; } catch { hs.san = null; }   // an empty or illegal best move: no level 3
          hs.max = helpMax(hs.idea, hs.san);
        }
        const next = Math.min(hs.max, hs.level + 1);
        if (next === 3) {   // the move shown makes the game unrated: the server must know before it is on the board
          try { await api('/api/play/hint', POST({ id: game.id, level: 3 })); } catch { if (!stale()) { helpEl.hidden = false; helpEl.textContent = 'Could not save the hint, so the move is not shown. Try Help again.'; } return; }
          if (stale() || S.help !== hs) return;
        } else if (next !== hs.level) api('/api/play/hint', POST({ id: game.id, level: next })).catch(() => {});   // counted on the server; a failure must not interrupt the game
        hs.level = next;
        S.hints++;
        const list = helpShapes(hs.idea, hs.level);
        setShapes(list);
        helpEl.hidden = false;
        helpEl.textContent = hs.level === 1 ? hs.idea.text : hs.level === 2 ? `${hs.idea.text} Look at the piece on the board.` : `${hs.idea.text} Best move: ${hs.san}. This game will be saved as unrated.`;
        btnHelp.textContent = hs.level >= hs.max ? 'Help' : 'More help';
      } catch (e) {
        if (!stale()) { helpEl.hidden = false; helpEl.textContent = 'Help could not check the position.'; }
      } finally { S.helping = false; if (!stale()) render(); }
    }
    function viewPly(n) {
      stopWhy();
      S.view = n >= moves.length ? null : n;
      render();
    }

    function render() {
      if (S.view !== null && S.view >= moves.length) S.view = null;
      const mv = canMove() && S.view === null;
      if (S.view !== null) {
        const g = new Chess(); let lm;
        for (let i = 0; i < S.view; i++) { const m = g.move(ctx.uci(moves[i])); lm = [m.from, m.to]; }
        cg.set({ fen: g.fen(), lastMove: lm, check: g.inCheck() ? (g.turn() === 'w' ? 'white' : 'black') : false, viewOnly: true, movable: { color: undefined, dests: new Map() } });
        cg.setShapes([]);
      } else {
        cg.set({ fen: chess.fen(), turnColor: turnName(), check: chess.inCheck() ? turnName() : false, lastMove: lastMove(),
          viewOnly: S.over, movable: { free: false, color: mv ? game.color : undefined, dests: mv ? ctx.dests(chess) : new Map(), showDests: true } });
        cg.setShapes(S.shapes || []);
      }
      drawList(); drawClocks(); steps.update();
      if (S.pending || S.choice) steps.el.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      const shownFen = S.view !== null ? S.fens[S.view] || chess.fen() : chess.fen();
      renderCaptured(capBot, shownFen, me === 'w' ? 'b' : 'w'); renderCaptured(capMe, shownFen, me);
      btnResign.disabled = S.over;
      btnHelp.disabled = !canMove() || S.view !== null || S.helping || !!(S.help && S.help.idea && S.help.level >= S.help.max && S.help.fen === chess.fen());
      if (S.help && S.help.fen !== chess.fen()) clearHelp();
      btnDraw.disabled = S.over || S.busy || !!S.pending || !!S.choice || !userTurn();
      btnTake.disabled = S.over || S.busy || !!S.pending || !!S.choice || !userTurn() || moves.length - 2 < (me === 'w' ? 0 : 1);
      if (S.over) return;
      if (S.pending) say('Confirm your move, or take it back.');
      else if (S.choice) say(`That was a ${S.choice.class}. Take it back or keep it?`);
      else if (S.busy) say(S.judging ? 'Checking your move…' : `${bot.name} is thinking…`);
      else say(chess.inCheck() ? 'Your move. You are in check.' : 'Your move');
      showChecklist();
    }

    function showChecklist() {
      checklistEl.hidden = !(game.slow && canMove());
      if (checklistEl.hidden) return;
      const c = checklist(chess.fen(), moves.at(-1));
      const lastTo = moves.length ? moves.at(-1).slice(2, 4) : null;
      const list = (a) => (a.length ? a.slice(0, 5).join(', ') : 'none');
      const threats = c.threats.map((t) => (t.check ? 'your king is in check' : `your ${PIECE[t.piece]} on ${t.sq}${t.by === lastTo ? ' (attacked by the piece he just moved)' : ''}`));
      let sanLast = '';
      if (moves.length) { const t = new Chess(); for (const u of moves.slice(0, -1)) t.move(ctx.uci(u)); sanLast = t.move(ctx.uci(moves.at(-1))).san; }
      checklistEl.replaceChildren(h('strong', {}, 'Before you move: '),
        `Checks: ${list(c.checks)}. Captures: ${list(c.captures)}. Under threat: ${list(threats)}.` + (sanLast ? ` He just played ${sanLast}: what does it attack?` : ''));
    }

    // ---- clock
    let timer = null;
    if (timed) {
      timer = setInterval(() => {
        const now = performance.now(), dt = now - S.tick; S.tick = now;
        if (S.over || stopClock) return;
        const i = chess.turn() === 'w' ? 0 : 1;
        clocks[i] = Math.max(0, clocks[i] - dt);
        drawClocks();
        if (clocks[i] <= 0) flag(i);
      }, 200);
    }
    let stopClock = false;
    const clocksOut = () => (timed ? [Math.round(clocks[0]), Math.round(clocks[1])] : undefined);
    async function flag(i) {
      if (S.over || S.flagging) return;
      S.flagging = true;
      for (const e of [S.botEngine]) if (e) try { e.stop(); } catch { /* ignore */ }
      const userFlag = (i === 0) === (me === 'w');
      try {
        const r = await api('/api/play/finish', POST({ id: game.id, reason: userFlag ? 'timeout-user' : 'timeout-bot', clocks: clocksOut() }));
        if (!stale() && r.finished) showResult(r.finished);
      } catch (e) { if (!stale()) note('Could not save the result: ' + e.message); S.flagging = false; }
    }

    // ---- talking to the server (a lost answer is retried, a 409 re-syncs from the server)
    async function send(path, body) {
      for (;;) {
        try { return await api(path, POST(Object.assign({ id: game.id }, body))); }
        catch (e) {
          if (stale()) throw e;
          if (e.data && e.data.active) { ctx.route_now(); throw new Error('resync'); }
          if (e.data && e.data.error) throw e;
          await new Promise((resolve) => {
            note('Could not reach the server.');
            msgEl.append(' ', h('button', { type: 'button', 'data-testid': 'retry', onclick: () => { note(''); resolve(); } }, 'Try again'));
          });
        }
      }
    }
    function applyMove(u) {
      stopWhy(); clearHelp();
      const wasCapture = !!chess.get(u.slice(2, 4));
      chess.move(ctx.uci(u)); moves.push(u); S.view = null;
      beep(wasCapture);
    }
    function addIncrement(moverWhite) { if (timed && inc) clocks[moverWhite ? 0 : 1] += inc; }
    function rebuild() {
      const t = new Chess(); for (const u of moves) t.move(ctx.uci(u));
      chess.load(t.fen()); S.view = null;
    }

    // ---- the user's move
    async function onUserMove(orig, dest) {
      if (!canMove()) { render(); return; }
      let promo = '';
      const p = chess.get(orig);
      if (p && p.type === 'p' && (dest[1] === '8' || dest[1] === '1')) {
        promo = await ctx.pickPromotion(me);
        if (stale()) return;
        if (!promo) { render(); return; }
      }
      const u = orig + dest + promo;
      if (!chess.moves({ verbose: true }).some((m) => m.from === orig && m.to === dest && (m.promotion || '') === promo)) { render(); return; }
      let warning = '';
      if (game.slow || game.warn) {
        const c = checkMove(chess.fen(), u);
        if (c.ok && c.forced) warning = '';   // only one legal move, or every move loses to mate: no warning
        else if (c.ok && c.allowsMate) warning = `Careful: after ${c.san} the opponent can play ${c.mateSan}, checkmate.`;
        else if (c.ok && c.newlyHangs.length) warning = `Careful: after ${c.san} your ${PIECE[c.newlyHangs[0].piece]} on ${c.newlyHangs[0].sq} can be captured.`;
      }
      if (game.slow || (game.warn && warning)) { askConfirm(u, warning); return; }
      commit(u);
    }

    function askConfirm(u, warning) {
      S.pending = u;
      const t = new Chess(chess.fen()); const m = t.move(ctx.uci(u));
      cg.set({ fen: t.fen(), lastMove: [u.slice(0, 2), u.slice(2, 4)], check: t.inCheck() ? (t.turn() === 'w' ? 'white' : 'black') : false, movable: { color: undefined, dests: new Map() } });
      confirmEl.hidden = false;
      confirmEl.replaceChildren(
        warning ? h('p', { class: 'warning', role: 'alert', 'data-testid': 'blunder-warning' }, warning) : '',
        h('div', { class: 'actions' },
          h('button', { type: 'button', class: warning ? '' : 'primary', 'data-testid': 'confirm-move', onclick: () => { clearConfirm(); commit(u); } }, warning ? `Play ${m.san} anyway` : `Play ${m.san}`),
          h('button', { type: 'button', class: warning ? 'primary' : '', 'data-testid': 'cancel-move', onclick: () => { clearConfirm(); render(); } }, 'Take it back')));
      checklistEl.hidden = true;
      say('Confirm your move, or take it back.');
      btnDraw.disabled = btnTake.disabled = true;
      confirmEl.querySelector('[data-testid=confirm-move]').focus();
    }
    function clearConfirm() { S.pending = null; confirmEl.hidden = true; confirmEl.replaceChildren(); }
    const onKey = (e) => {
      if (!S.pending) { steps.onKey(e); return; }
      if (e.key === 'Enter' && document.activeElement && document.activeElement.tagName === 'BODY') { e.preventDefault(); const u = S.pending; clearConfirm(); commit(u); }
      else if (e.key === 'Escape') { clearConfirm(); render(); }
    };
    document.addEventListener('keydown', onKey);
    cleanup.push(() => document.removeEventListener('keydown', onKey));

    async function commit(u) {
      stopWhy();
      const fenBefore = chess.fen(), ply = moves.length;
      S.busy = true; S.judging = !!coach; note('');
      verdictEl.replaceChildren(); setShapes([]);
      applyMove(u); addIncrement(me === 'w'); render();
      let verdict = null;
      if (coach) {
        try {
          if (!S.anaEngine) { S.anaEngine = new ctx.Engine(); await S.anaEngine.init(); }
          coach.c = coach.c || createCoach({ engine: S.anaEngine, depth: 10 });
          verdict = await coach.c.judge({ fenBefore, uci: u, color: me });
        } catch (e) { if (stale()) return; verdict = null; note('The coach could not check this move.'); }
        if (stale()) return;
        S.judging = false;
        if (verdict && verdict.lost) { if (S.lostNoted) verdict.silent = true; S.lostNoted = true; }   // the calm "every move loses" note once per game
      }
      let r;
      try {
        r = await send('/api/play/move', { by: 'user', ply, uci: u, clocks: clocksOut(), verdict: verdict ? { class: verdict.class, kind: verdict.kind } : undefined });
      } catch { return; }
      if (stale()) return;
      if (r.finished) { showVerdict(verdict, false); showResult(r.finished); return; }
      if (verdict && (verdict.class === 'mistake' || verdict.class === 'blunder')) {
        S.choice = verdict; S.busy = false;
        showVerdict(verdict, true);
        render();
        return;
      }
      showVerdict(verdict, false);
      botTurn();
    }

    function showVerdict(v, choose) {
      verdictEl.replaceChildren();
      if (!v || v.silent) return;
      setShapes(v.class === 'good' ? [] : v.arrows);
      const onShowWhy = (verdict, onEnd) => {
        stopWhy();
        const keep = S.shapes;
        S.whyRun = showWhy(verdict.why, {
          setPosition: (fen, lm) => cg.set({ fen, lastMove: lm || undefined, check: false, viewOnly: true, movable: { color: undefined, dests: new Map() } }),
          setShapes: (l) => cg.setShapes(l),
          restore: () => { S.whyRun = null; S.shapes = keep; render(); },
          onEnd,
        });
        return { cancel: () => stopWhy() };
      };
      renderVerdict(verdictEl, v, choose ? {
        onTakeback: () => { stopWhy(); coachTakeback(); },
        onKeep: () => { stopWhy(); S.choice = null; setShapes([]); botTurn(); },
        onShowBest: () => { /* the green arrow is already on the board */ },
        onShowWhy,
      } : { onShowWhy });
    }
    function stopWhy() { if (S.whyRun) { const r = S.whyRun; S.whyRun = null; r.cancel(); } }

    async function coachTakeback() {
      S.busy = true; render();
      try { await send('/api/play/takeback', { plies: 1 }); } catch { return; }
      if (stale()) return;
      moves.pop(); rebuild();
      S.choice = null; S.busy = false; verdictEl.replaceChildren(); setShapes([]);
      note('Move taken back. Try again.');
      render();
    }

    async function plainTakeback() {
      if (btnTake.disabled) return;
      S.busy = true; render();
      try { await send('/api/play/takeback', { plies: 2 }); } catch { return; }
      if (stale()) return;
      moves.pop(); moves.pop(); rebuild();
      S.busy = false; verdictEl.replaceChildren(); setShapes([]);
      note('Your last move and the reply were taken back. This game will be saved as unrated.');
      render();
    }

    // ---- the bot's move
    async function botTurn() {
      stopWhy();
      if (S.over || userTurn()) { S.busy = false; render(); return; }
      S.busy = true; S.judging = false; render();
      try {
        if (!S.botEngine) { S.botEngine = new ctx.Engine(); await S.botEngine.init(); await configure(S.botEngine, bot); }
        const t0 = performance.now();
        let m = null;
        const script = window.__PLAY_BOT_SCRIPT;       // test seam: a list of uci moves the bot plays when legal
        if (Array.isArray(script) && script.length) {
          const want = script.shift();
          if (chess.moves({ verbose: true }).some((x) => x.from + x.to + (x.promotion || '') === want)) m = { uci: want };
        }
        if (!m) m = await chooseMove(S.botEngine, bot, moves);
        const wait = 450 - (performance.now() - t0);
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        if (stale() || S.over) return;
        if (!m) { note('The bot has no move.'); S.busy = false; render(); return; }
        const ply = moves.length;
        applyMove(m.uci); addIncrement(me !== 'w');
        render();
        const r = await send('/api/play/move', { by: 'bot', ply, uci: m.uci, clocks: clocksOut() });
        if (stale()) return;
        if (r.finished) { showResult(r.finished); return; }
        S.busy = false; render();
      } catch (e) {
        if (stale() || e.message === 'resync') return;
        S.busy = false; note('The bot stopped: ' + e.message); render();
      }
    }

    // ---- resign, draw
    function askResign() {
      confirmEl.hidden = false;
      confirmEl.replaceChildren(h('p', {}, 'Resign this game? It counts as a loss.'),
        h('div', { class: 'actions' },
          h('button', { type: 'button', class: 'primary', 'data-testid': 'resign-yes', onclick: async () => {
            clearConfirm();
            try { const r = await send('/api/play/finish', { reason: 'resign', clocks: clocksOut() }); if (!stale() && r.finished) showResult(r.finished); } catch { /* shown */ }
          } }, 'Yes, resign'),
          h('button', { type: 'button', 'data-testid': 'resign-no', onclick: clearConfirm }, 'Keep playing')));
      confirmEl.querySelector('[data-testid=resign-no]').focus();
    }
    async function offerDraw() {
      if (btnDraw.disabled) return;
      btnDraw.disabled = true; note('Asking the bot…');
      try {
        const r = await send('/api/play/draw', {});     // the server decides from the position (repetition, material)
        if (stale()) return;
        note(r.message);
        if (r.accepted && r.finished) showResult(r.finished); else render();
      } catch { /* shown by send */ }
    }

    // ---- result
    function showResult(f) {
      S.over = true; stopClock = true; clearConfirm(); S.busy = false; S.choice = null; checklistEl.hidden = true;
      for (const e of [S.botEngine]) if (e) try { e.stop(); } catch { /* ignore */ }
      render();
      const word = f.result === 'win' ? 'You won' : f.result === 'loss' ? 'You lost' : 'Draw';
      const how = REASON[f.reason] || f.reason;
      say(`Game over: ${word.toLowerCase()} ${how}.`);
      const kids = [h('h2', { class: 'result-text', 'data-testid': 'result-text' }, `${word} ${how}`)];
      if (f.rated) kids.push(h('p', { 'data-testid': 'rating-line' }, `Your rating against ${bot.name}: ${ctx.round(f.rating_before)} → ${ctx.round(f.rating_after)}`));
      else kids.push(h('p', { class: 'muted', 'data-testid': 'rating-line' }, `Not rated: ${f.coach ? 'coach mode games' : f.takebacks ? 'games with a takeback' : f.hints && f.hints.move ? 'games where Help showed the move' : 'games with the blunder check on'} do not change the bot rating.`));
      if (f.takebacks) kids.push(h('p', { class: 'muted', 'data-testid': 'takebacks-line' }, `Takebacks: ${f.takebacks} (marked in the saved game).`));
      const hn = f.hints ? f.hints.idea + f.hints.where + f.hints.move : 0;
      if (hn) kids.push(h('p', { class: 'muted', 'data-testid': 'hints-line' }, `Hints used: ${hn} (${f.hints.idea} idea${f.hints.idea === 1 ? '' : 's'}, ${f.hints.where} where to look, ${f.hints.move} move${f.hints.move === 1 ? '' : 's'} shown). Hints do not change the result.`));
      if (f.coach) {
        const s = summarize(f.log || []);
        kids.push(h('div', { 'data-testid': 'coach-summary' }, h('h3', {}, 'Coach summary'), h('p', {}, s.text),
          h('p', { class: 'muted' }, `${s.moves} moves checked: ${s.good} good, ${s.inaccuracies} inaccuracies, ${s.mistakes} mistakes, ${s.blunders} blunders.`)));
      }
      kids.push(h('div', { class: 'actions' },
        h('a', { class: 'btn primary', href: '#/game/' + f.game_id, 'data-testid': 'review-link' }, 'Review this game'),
        h('button', { type: 'button', 'data-testid': 'again', onclick: async () => {
          try {
            const r = await api('/api/play/start', POST({ id: ctx.newId(), level: game.level, color: game.color, clock: game.clock, coach: game.coach, slow: game.slow, warn: game.warn }));
            if (r.active) ctx.route_now();
          } catch (e) { note('Could not start a new game: ' + e.message); }
        } }, 'Play again'),
        h('a', { class: 'btn', href: '#/bot', 'data-testid': 'other-bot' }, 'Choose another bot')));
      resultSlot.replaceChildren(h('div', { class: 'result', 'data-testid': 'result' }, ...kids));
      controls.hidden = true;
    }

    // ---- go
    S.tick = performance.now();
    render();
    if (!userTurn()) botTurn();
  }
}
