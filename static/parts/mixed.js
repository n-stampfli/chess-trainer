// Mixed / blind practice (#/mixed): tactic puzzles from every theme, positions with no tactic at all, and positions
// where the opponent threatens something. Nothing says which it is until you have answered; then the theme / the idea is
// shown. Tactics are checked against their solution; quiet and defend positions are judged by the engine's eval loss
// (same thresholds as the game review: static/thresholds.js through coach.js). Start-page card and Progress block here too.
import { buildVerdict } from '../coach.js';
import { threatened } from '../safety.js';
import { mateLine, lineText } from '../mateline.js';
import { stepNav } from '../stepnav.js';

const DEPTH = 11;
const MAX_REJECTS = 4;       // positions the engine shows to hold a tactic (or that turn out decided) are skipped this often
const PIECE = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const KIND_NAME = { tactic: 'Tactics', quiet: 'Quiet positions', defend: 'Defending' };
const HIDE_TAGS = new Set(['short', 'long', 'veryLong', 'oneMove', 'opening', 'middlegame', 'endgame']);

export function register(ctx) {
  const { h, api, POST, view } = ctx;
  ctx.loadCss('parts/mixed.css');
  ctx.nav('Mixed', '#/mixed', 'mixed');
  ctx.route(/^#\/mixed$/, () => session());
  ctx.homeSection(homeCard, { first: true });
  ctx.progressSection(progressBlock);

  const NS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs = {}, ...kids) {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    for (const kid of kids.flat()) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    return el;
  }
  const pct = (x) => (x === null || x === undefined ? '-' : Math.round(x * 100) + '%');
  const signed = (d) => (d > 0 ? '+' : d < 0 ? '−' : '±') + Math.abs(d);
  const an = (name) => (/^[aeiou]/i.test(name) ? 'an ' : 'a ') + name.toLowerCase();

  async function loadStats() { try { return await api('/api/mixed/stats'); } catch { return null; } }

  // ---------------------------------------------------------------- start page card
  function kindRow(st) {
    const box = h('div', { class: 'mixed-kinds', 'data-testid': 'mixed-kinds' });
    for (const k of ['tactic', 'quiet', 'defend']) {
      const s = st.kinds[k];
      box.append(h('span', { class: 'mixed-kind', 'data-kind': k }, h('strong', {}, KIND_NAME[k]), ' ', s.n ? `${pct(s.accuracy)} of ${s.n}` : 'not tried'));
    }
    return box;
  }
  async function homeCard() {
    const st = await loadStats();
    return h('a', { class: 'mixed-card', href: '#/mixed', 'data-testid': 'mixed-card' },
      h('div', { class: 'mixed-card-main' },
        h('h2', {}, 'Mixed practice'),
        h('p', { class: 'mixed-lead' }, 'You are not told what to look for. Puzzles from every theme are mixed with quiet positions and positions where your opponent threatens something. About one in four has no tactic at all: find the best or a safe move.'),
        st ? kindRow(st) : ''),
      h('div', { class: 'mixed-card-side' },
        st ? h('div', { class: 'mixed-rating' }, h('span', { class: 'muted' }, 'Mixed rating'), h('strong', { 'data-testid': 'mixed-card-rating' }, String(st.rating)),
          st.provisional ? h('span', { class: 'muted' }, 'still settling') : '') : '',
        h('span', { class: 'btn primary', 'data-testid': 'mixed-start' }, st && st.attempts ? 'Continue' : 'Start')));
  }

  // ---------------------------------------------------------------- Progress block
  async function progressBlock() {
    const st = await loadStats();
    const box = h('section', { class: 'mixed-progress', 'data-testid': 'progress-mixed' }, h('h2', {}, 'Mixed practice'));
    if (!st) { box.append(h('p', { class: 'muted' }, 'Could not load the mixed rating.')); return box; }
    box.append(h('p', { class: 'sub' }, 'Your own rating line for blind practice: ', h('strong', { 'data-testid': 'progress-mixed-rating' }, String(st.rating)),
      ` after ${st.attempts} answer${st.attempts === 1 ? '' : 's'}`, st.provisional ? ' (provisional: the first 20 answers move it fast)' : '', '. ', h('a', { href: '#/mixed' }, 'Practise')));
    const hist = st.history;
    const panel = h('div', { class: 'panel' });
    if (hist.length >= 2) {
      const W = 520, H = 90, lo = Math.min(...hist.map((p) => p.rating)) - 10, hi = Math.max(...hist.map((p) => p.rating)) + 10;
      const pts = hist.map((p, i) => `${(6 + (i / (hist.length - 1)) * (W - 12)).toFixed(1)},${(H - 8 - ((p.rating - lo) / (hi - lo)) * (H - 16)).toFixed(1)}`).join(' ');
      panel.append(svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'mixed-spark', role: 'img', 'aria-label': `Mixed rating over the last ${hist.length} answers, from ${hist[0].rating} to ${hist[hist.length - 1].rating}` },
        svg('polyline', { points: pts })));
    } else panel.append(h('p', { class: 'muted' }, 'A chart needs two answers.'));
    const rows = ['tactic', 'quiet', 'defend'].map((k) => {
      const s = st.kinds[k];
      return h('tr', { 'data-kind': k }, h('td', {}, KIND_NAME[k]), h('td', {}, String(s.n)), h('td', {}, pct(s.accuracy)), h('td', {}, pct(s.recent_accuracy)),
        h('td', {}, s.avg_loss === null ? '-' : (s.avg_loss / 100).toFixed(2) + ' pawns'));
    });
    panel.append(h('table', { 'data-testid': 'mixed-kind-table' }, h('tr', {}, h('th', {}, 'Kind'), h('th', {}, 'Answers'), h('th', {}, 'Score'), h('th', {}, 'Last 20'), h('th', {}, 'Avg eval loss')), rows));
    box.append(panel);
    return box;
  }

  // ---------------------------------------------------------------- the practice view
  async function session() {
    const g = ctx.gen;
    let engine = null, engineReady = null, answered = 0;
    const turn = (fen) => fen.split(' ')[1];
    const sideOf = (fen) => (turn(fen) === 'w' ? 'white' : 'black');

    const headRating = h('strong', { 'data-testid': 'mixed-rating' }, '');
    const headCount = h('span', { class: 'muted', 'data-testid': 'mixed-count' }, '');
    view.append(h('div', { class: 'qhead' }, h('h1', {}, 'Mixed practice'),
      h('span', {}, h('span', { class: 'muted' }, 'Mixed rating '), headRating, ' ', headCount)));
    const stage = h('div', { 'data-testid': 'mixed-stage' });
    view.append(stage);

    function showRating(st) {
      headRating.textContent = String(st.rating);
      headCount.textContent = st.provisional ? 'settling' : '';
    }
    loadStats().then((st) => { if (st && g === ctx.gen) showRating(st); });

    function getEngine() {
      if (!engineReady) {
        engine = new ctx.Engine();
        ctx.setEngine(engine);
        engineReady = engine.init().then(() => engine);
      }
      return engineReady;
    }

    async function load(exclude, forcedKind, rejects) {
      document.onkeydown = null;
      stage.replaceChildren(h('p', { class: 'status', role: 'status', 'data-testid': 'mixed-status' }, 'Setting up the next position...'));
      let d;
      try {
        d = await api('/api/mixed/next?' + new URLSearchParams({ ...(exclude.length ? { exclude: exclude.join(',') } : {}), ...(forcedKind ? { kind: forcedKind } : {}) }));
      } catch (e) {
        if (g !== ctx.gen) return;
        stage.replaceChildren(h('p', { class: 'status bad', role: 'alert' }, 'Could not load a position: ' + e.message), h('button', { onclick: () => load([], null, 0) }, 'Try again'));
        return;
      }
      if (g !== ctx.gen) return;
      const item = d.item;
      if (item.kind === 'tactic') return tactic(item);
      // quiet / defend: the engine must agree that the position is what it is meant to be, before it is shown
      let before, ok = true;
      try {
        const e = await getEngine();
        if (g !== ctx.gen) return;
        before = await e.analyse(item.fen, DEPTH);
        if (g !== ctx.gen) return;
        ok = acceptable(item, before);
      } catch (err) {
        if (g !== ctx.gen) return;
        stage.replaceChildren(h('p', { class: 'status bad', role: 'alert', 'data-testid': 'engine-error' }, 'The engine could not start: ' + err.message), h('a', { class: 'btn', href: '#/' }, 'Back'));
        return;
      }
      if (!ok && rejects < MAX_REJECTS) return load([...exclude, item.key].slice(-25), item.kind, rejects + 1);
      return judged(item, before);
    }

    // does the engine agree with the server's guess? quiet: nothing decided, best move is not a capture / check / mate.
    // defend: a piece of the mover really is threatened (safety.js) and the game is not already decided.
    function acceptable(item, before) {
      const chess = new ctx.Chess(item.fen);
      if (before.mate !== undefined && before.mate !== null) return false;
      if (item.kind === 'defend') return Math.abs(before.cp) < 600 && threatened(item.fen, chess.turn()).some((t) => !t.check);
      if (Math.abs(before.cp) > 300 || !before.best) return false;
      let san;
      try { san = chess.move(ctx.uci(before.best)).san; } catch { return false; }
      return !/[x+#]/.test(san) && threatened(item.fen, chess.turn() === 'w' ? 'b' : 'w').length === 0;
    }

    // ------------ the board shared by all kinds
    function mount(item, fen, lastMove) {
      const boardEl = h('div', { class: 'board', 'data-testid': 'mixed-board', 'data-fen': fen });
      const side = h('div', { class: 'mixed-side' });
      const hook = { fn: null };
      stage.replaceChildren(h('div', { class: 'layout' }, boardEl, side));
      const cg = ctx.Chessground(boardEl, {
        fen, orientation: item.orientation, coordinates: true, animation: { duration: 250 }, lastMove,
        movable: { free: false, color: undefined, dests: new Map(), showDests: true, events: { after: (o, d) => hook.fn && hook.fn(o, d) } },
        draggable: { showGhost: true }, premovable: { enabled: false }, highlight: { lastMove: true, check: true },
      });
      ctx.setBoard(cg);
      return { cg, boardEl, side, hook };
    }
    const promo = async (chess, orig, dest, color, cg) => {
      const p = chess.get(orig);
      if (!(p && p.type === 'p' && (dest[1] === '8' || dest[1] === '1'))) return undefined;
      cg.set({ movable: { color: undefined, dests: new Map() } });
      return ctx.pickPromotion(color);
    };

    // ------------ tactic: solution check, theme hidden until the end
    function tactic(item) {
      const chess = new ctx.Chess(item.fen);
      const me = chess.turn() === 'w' ? 'black' : 'white';
      const { cg, side, hook } = mount(item, item.fen);
      hook.fn = (o, d) => onMove(o, d);
      const status = h('p', { class: 'status', role: 'status', 'data-testid': 'mixed-status' }, 'Get ready...');
      const sub = h('p', { class: 'sub', 'data-testid': 'mixed-sub' }, 'Find the best move. What it is about is not told.');
      const giveUp = h('button', { 'data-testid': 'mixed-giveup', onclick: () => fail() }, 'Show me the answer');
      side.append(h('p', { class: 'muted' }, 'Mixed position'), status, sub, h('div', { class: 'actions' }, giveUp));
      const t0 = Date.now();
      let idx = 0, wrongMove = 0, wrongTotal = 0, over = false;
      const lock = () => cg.set({ movable: { color: undefined, dests: new Map() } });
      const ask = () => {
        status.className = 'status'; status.textContent = 'Your move';
        cg.set({ turnColor: me, check: chess.inCheck(), movable: { color: me, dests: ctx.dests(chess) } });
      };
      const play = (m) => { const mv = chess.move(ctx.uci(m)); cg.move(mv.from, mv.to); cg.set({ fen: chess.fen(), check: chess.inCheck(), turnColor: chess.turn() === 'w' ? 'white' : 'black' }); return mv; };
      ctx.later(() => { if (g !== ctx.gen) return; play(item.moves[0]); idx = 1; ask(); }, 700);

      async function onMove(orig, dest) {
        if (over) return;
        const pr = await promo(chess, orig, dest, me, cg);
        if (g !== ctx.gen) return;
        if (pr === null) { cg.set({ fen: chess.fen() }); return ask(); }
        let mv;
        try { mv = chess.move({ from: orig, to: dest, promotion: pr }); } catch { return ask(); }
        cg.set({ fen: chess.fen(), check: chess.inCheck() });
        const played = orig + dest + (pr || '');
        if (played === item.moves[idx] || chess.isCheckmate()) {
          idx++; wrongMove = 0;
          if (idx >= item.moves.length || chess.isCheckmate()) return finish(true);
          status.className = 'status good'; status.textContent = 'Good move...';
          lock();
          return ctx.later(() => { play(item.moves[idx]); idx++; ask(); }, 450);
        }
        chess.undo(); wrongTotal++; wrongMove++;
        lock();
        status.className = 'status bad';
        if (wrongMove >= 2) { status.textContent = 'Not this one'; return ctx.later(() => fail(), 500); }
        status.textContent = 'Not this one - try again';
        ctx.later(() => { cg.set({ fen: chess.fen(), check: chess.inCheck() }); ask(); status.className = 'status bad'; status.textContent = 'Not this one - try again'; }, 600);
      }
      function fail() {
        if (over) return;
        over = true; lock(); giveUp.disabled = true;
        const want = item.moves[idx];
        cg.setShapes([{ orig: want.slice(0, 2), dest: want.slice(2, 4), brush: 'green' }]);
        let san = want;
        try { san = new ctx.Chess(chess.fen()).move(ctx.uci(want)).san; } catch { /* keep the uci */ }
        finish(false, `The move was ${san}.`);
      }
      async function finish(solved, extra) {
        over = true; lock(); giveUp.disabled = true;
        status.className = 'status ' + (solved ? 'good' : 'bad');
        status.textContent = solved ? (wrongTotal ? 'Solved, with a miss' : 'Correct!') : 'Missed';
        status.dataset.solved = String(solved);
        sub.textContent = '';
        const body = { item_key: item.key, kind: 'tactic', solved, wrong_moves: Math.min(wrongTotal, 50), hint_used: false, ms: Math.min(Date.now() - t0, 3600000), attempt_id: ctx.newId() };
        await submit(side, body, (res) => revealTactic(res, extra, item, cg));
      }
    }

    // ------------ "Play out the mate": the whole mating line on the board, the defender's most stubborn replies included
    const isMate = (reveal) => [reveal.theme, ...reveal.themes].some((x) => /^mateIn\d+$/.test(x));
    function playoutBlock(item, cg) {
      const startFen = (() => { const c = new ctx.Chess(item.fen); c.move(ctx.uci(item.moves[0])); return c.fen(); })();
      const box = h('div', { class: 'mixed-playout', 'data-testid': 'mixed-playout' });
      const btn = h('button', { 'data-testid': 'mixed-playout-btn' }, 'Play out the mate');
      box.append(btn);
      btn.onclick = async () => {
        btn.disabled = true;
        const note = h('p', { class: 'muted', role: 'status', 'data-testid': 'mixed-playout-status' }, 'Working out the mating line with the engine...');
        box.append(note);
        let line;
        try {
          const e = await getEngine();
          line = await mateLine({ Chess: ctx.Chess, fen: startFen, first: item.moves[1], analyse: (fen) => e.analyse(fen, DEPTH),
            onProgress: () => { if (g === ctx.gen) note.textContent = 'Working out the mating line with the engine...'; } });
        } catch (err) {
          if (g !== ctx.gen) return;
          note.className = 'status bad'; note.textContent = 'The engine failed: ' + err.message;
          btn.disabled = false;
          return;
        }
        if (g !== ctx.gen) return;
        note.remove(); btn.remove();
        const st = { k: 0 }, N = line.steps.length;
        let timer = null;
        const stop = () => { if (timer) { clearTimeout(timer); timer = null; } auto.textContent = 'Play'; };
        const show = (k) => {
          st.k = Math.max(0, Math.min(N, k));
          const f = st.k ? line.steps[st.k - 1].fen : startFen;
          const last = st.k ? [line.steps[st.k - 1].uci.slice(0, 2), line.steps[st.k - 1].uci.slice(2, 4)] : undefined;
          cg.setShapes([]);
          const shown = new ctx.Chess(f);
          cg.set({ fen: f, lastMove: last, turnColor: shown.turn() === 'w' ? 'white' : 'black', check: shown.inCheck(), movable: { color: undefined, dests: new Map() } });
          box.dataset.step = String(st.k);
          nav.update();
          which.textContent = st.k ? `${line.steps[st.k - 1].label}${line.steps[st.k - 1].san}` : 'Start';
        };
        const go = (k) => { stop(); show(k); };
        const nav = stepNav({ h, cur: () => st.k, max: () => N, go });
        const which = h('span', { class: 'muted', 'data-testid': 'mixed-playout-move' }, 'Start');
        const tick = () => { timer = null; if (st.k >= N) return stop(); show(st.k + 1); if (st.k < N) timer = ctx.later(tick, 1000); else stop(); };
        const auto = h('button', { 'data-testid': 'mixed-playout-auto', onclick: () => { if (timer) return stop(); if (st.k >= N) show(0); auto.textContent = 'Pause'; timer = ctx.later(tick, 600); } }, 'Play');
        document.onkeydown = (e) => { nav.onKey(e); };
        const text = lineText(line.steps);
        const alts = line.steps.filter((s) => s.alts.length);
        box.append(
          h('p', { 'data-testid': 'mixed-playout-line' }, (line.complete ? `Mate in ${line.mateIn}: ` : 'The engine could not finish the line: ') + text),
          h('div', { class: 'actions' }, nav.el, auto, which),
          alts.length ? h('div', { class: 'muted', 'data-testid': 'mixed-playout-alts' }, h('p', {}, 'The defender played the most stubborn reply. Other defences, all mated too:'),
            h('ul', {}, alts.flatMap((s) => s.alts.map((a) => h('li', {}, a.line + (a.mate > 1 ? ` (mate in ${a.mate})` : '')))))) : '');
        show(0);
        ctx.later(() => { if (g === ctx.gen) { auto.textContent = 'Pause'; timer = ctx.later(tick, 400); } }, 300);
      };
      return box;
    }

    async function revealTactic(res, extra, item, cg) {
      let name = res.reveal.theme;
      try { const ts = await api('/api/themes'); const t = ts.find((x) => x.id === res.reveal.theme); if (t) name = t.name; } catch { /* the id is shown */ }
      const tags = res.reveal.themes.filter((x) => x !== res.reveal.theme && !HIDE_TAGS.has(x));
      return h('div', { class: 'mixed-reveal', 'data-testid': 'mixed-reveal', 'data-kind': 'tactic', 'data-theme': res.reveal.theme },
        h('p', { class: 'mixed-reveal-line' }, 'This was ', h('strong', { 'data-testid': 'mixed-theme' }, an(name)), '.'),
        extra ? h('p', {}, extra) : '',
        isMate(res.reveal) && item && item.moves.length >= 2 ? playoutBlock(item, cg) : '',
        tags.length ? h('p', { class: 'muted' }, 'Also tagged: ' + tags.map((x) => x.replace(/([A-Z])/g, ' $1').toLowerCase()).join(', ') + '.') : '');
    }

    // ------------ quiet / defend: the engine judges the move you play
    function judged(item, before) {
      const chess = new ctx.Chess(item.fen);
      const color = chess.turn();
      const me = sideOf(item.fen);
      const last = item.last ? [item.last.slice(0, 2), item.last.slice(2, 4)] : undefined;
      const { cg, side, hook } = mount(item, item.fen, last);
      hook.fn = (o, d) => onMove(o, d);
      const status = h('p', { class: 'status', role: 'status', 'data-testid': 'mixed-status' }, 'Get ready...');
      const sub = h('p', { class: 'sub', 'data-testid': 'mixed-sub' }, 'Find the best move, or at least a safe one. What it is about is not told.');
      side.append(h('p', { class: 'muted' }, 'Mixed position'), status, sub);
      const t0 = Date.now();
      let over = false;
      const lock = () => cg.set({ movable: { color: undefined, dests: new Map() } });
      ctx.later(() => {
        if (g !== ctx.gen) return;
        status.textContent = 'Your move';
        cg.set({ turnColor: me, check: chess.inCheck(), movable: { color: me, dests: ctx.dests(chess) } });
      }, 700);

      async function onMove(orig, dest) {
        if (over) return;
        const pr = await promo(chess, orig, dest, me, cg);
        if (g !== ctx.gen) return;
        if (pr === null) { cg.set({ fen: chess.fen() }); cg.set({ movable: { color: me, dests: ctx.dests(chess) } }); return; }
        over = true;
        const uci = orig + dest + (pr || '');
        const ms = Math.min(Date.now() - t0, 3600000);
        const after = new ctx.Chess(item.fen);
        try { after.move({ from: orig, to: dest, promotion: pr }); } catch { over = false; return; }
        cg.set({ fen: after.fen(), check: after.inCheck() });
        lock();
        status.className = 'status'; status.textContent = 'Checking your move with the engine...';
        let verdict;
        try {
          const e = await getEngine();
          let afterRes = null;
          if (before.best && before.best !== uci) {
            if (after.isCheckmate()) afterRes = { mate: 0 };
            else if (after.isGameOver()) afterRes = { cp: 0 };
            else afterRes = await e.analyse(after.fen(), DEPTH);
          }
          if (g !== ctx.gen) return;
          verdict = buildVerdict({ fenBefore: item.fen, uci, beforeRes: before, afterRes });
        } catch (err) {
          if (g !== ctx.gen) return;
          status.className = 'status bad'; status.textContent = 'The engine failed: ' + err.message;
          return;
        }
        const cls = verdict.class;
        status.className = 'status ' + (cls === 'good' ? 'good' : 'bad');
        status.dataset.class = cls;
        status.textContent = cls === 'good' ? `Good move: ${verdict.playedSan}` : `${verdict.playedSan} is ${cls === 'inaccuracy' ? 'an' : 'a'} ${cls}`;
        sub.textContent = '';
        const shapes = verdict.arrows.map((a) => ({ orig: a.orig, dest: a.dest, brush: a.brush }));
        if (item.kind === 'defend') for (const t of threatened(item.fen, color).filter((x) => !x.check)) shapes.push({ orig: t.sq, brush: 'yellow' });
        else if (cls === 'good' && verdict.best && verdict.best !== uci) shapes.push({ orig: verdict.best.slice(0, 2), dest: verdict.best.slice(2, 4), brush: 'green' });
        cg.setShapes(shapes);
        const body = { item_key: item.key, kind: item.kind, eval_loss_class: cls, loss_cp: Math.min(4000, Math.max(0, Math.round(verdict.loss))), ms, attempt_id: ctx.newId() };
        await submit(side, body, (res) => revealJudged(item, verdict, res, color));
      }
    }

    function revealJudged(item, verdict, res, color) {
      const r = res.reveal;
      const lines = [];
      if (item.kind === 'quiet') lines.push(h('p', { class: 'mixed-reveal-line' }, 'This was ', h('strong', {}, 'a quiet position'), ': there was no tactic. The engine wanted a calm, useful move.'));
      else {
        const t = threatened(item.fen, color).filter((x) => !x.check)[0];
        lines.push(h('p', { class: 'mixed-reveal-line' }, 'This was ', h('strong', {}, 'a defence'), t ? `: your ${PIECE[t.piece]} on ${t.sq} was under attack (by the piece on ${t.by}). The idea is to parry the threat.` : ': your opponent was threatening something.'));
      }
      if (verdict.bestSan) lines.push(h('p', {}, verdict.class === 'good' && verdict.best === verdict.played ? 'You found the engine\'s move.' : `The engine's choice: ${verdict.bestSan}.`));
      if (verdict.class !== 'good') lines.push(h('p', {}, verdict.reason));
      lines.push(h('p', { class: 'muted' }, `Eval loss: ${(verdict.loss / 100).toFixed(2)} pawns (inaccuracy from 0.50, mistake from 1.00, blunder from 2.50).`));
      if (r.source === 'game') lines.push(h('p', { class: 'muted' }, `From your game vs ${r.opponent} (${String(r.date).replaceAll('.', '-')}), move ${r.move_number}. `, h('a', { href: '#/game/' + r.game_id }, 'Open the game')));
      else lines.push(h('p', { class: 'muted' }, 'From a puzzle position, before the opponent\'s setup move.'));
      return h('div', { class: 'mixed-reveal', 'data-testid': 'mixed-reveal', 'data-kind': item.kind }, lines);
    }

    // ------------ saving + the next button
    async function submit(side, body, makeReveal) {
      const box = h('div', { 'data-testid': 'mixed-result' });
      side.append(box);
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await api('/api/mixed/result', POST(body));
          if (g !== ctx.gen) return;
          answered++;
          showRating(res.stats);
          headCount.textContent = `${answered} this session`;
          const reveal = await makeReveal(res);
          if (g !== ctx.gen) return;
          box.replaceChildren(reveal,
            h('p', { class: 'mixed-delta', 'data-testid': 'mixed-delta', 'data-delta': String(res.delta) }, `Mixed rating ${res.rating} (${signed(Math.round(res.delta))})`),
            h('div', { class: 'actions' }, h('button', { class: 'primary', 'data-testid': 'mixed-next', onclick: () => load([], null, 0) }, 'Next position'),
              h('a', { class: 'btn', href: '#/' }, 'Done')));
          const nb = box.querySelector('[data-testid=mixed-next]');
          if (nb) nb.focus();
          return;
        } catch (e) {
          if (g !== ctx.gen) return;
          if (e.status === 409) {      // not served any more (server restart or 6 h): saving again cannot work
            box.replaceChildren(h('p', { class: 'status bad', role: 'alert', 'data-testid': 'mixed-save-error' }, 'This position expired, load the next one. '),
              h('button', { class: 'primary', 'data-testid': 'mixed-next', onclick: () => load([], null, 0) }, 'Next position'));
            return;
          }
          if (attempt === 0) { await new Promise((r) => setTimeout(r, 600)); continue; }
          box.replaceChildren(h('p', { class: 'status bad', role: 'alert', 'data-testid': 'mixed-save-error' }, 'Could not save the answer: ' + e.message + ' '),
            h('button', { 'data-testid': 'mixed-retry', onclick: () => { box.remove(); submit(side, body, makeReveal); } }, 'Try saving again'));
        }
      }
    }

    load([], null, 0);
  }
}
