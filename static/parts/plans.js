// "Plans": a short thinking routine, "What's the plan here?" drills (the right answer is computed from simple rules
// on the server; the browser engine then shows what it would play), and five core idea cards with their own drills.
// Route #/plans, #/plans/drill, #/plans/card/<id>. Game notes ("your plan problem in this game") come from the server.

const SET_SIZE = 8;
const SRC_LABEL = { game: 'From one of your games', puzzle: 'From a puzzle-bank position', card: 'Idea card drill' };
const ENGINE_PLIES = 4;
const ENGINE_DEPTH = 10;

export function register(ctx) {
  const { h, api, POST, view } = ctx;
  ctx.loadCss('parts/plans.css');
  ctx.nav('Plans', '#/plans', 'plans');
  ctx.route(/^#\/plans$/, () => hub());
  ctx.route(/^#\/plans\/drill$/, () => drillSet({ kind: 'plan' }));
  ctx.route(/^#\/plans\/card\/([a-z_]{1,20})$/, (m) => drillSet({ kind: 'card', card: m[1] }));

  const pct = (x) => Math.round(x * 100) + '%';

  // ---------------------------------------------------------------- the routine card
  function routineCard() {
    const step = (n, title, text) => h('li', { 'data-testid': 'routine-step-' + n },
      h('strong', {}, title), h('span', { class: 'muted' }, ' ' + text));
    return h('section', { class: 'panel routine', 'data-testid': 'routine-card' },
      h('h2', {}, 'Before every move, ask three things'),
      h('ol', { class: 'steps' },
        step(1, 'What did his last move do?', 'Does it attack something, threaten something, open a line?'),
        step(2, 'Is my move safe?', 'After it, can he take something of mine for free?'),
        step(3, 'What is my plan?', 'Finish development and castle. Then find a target: a loose piece, a weak pawn, a king in the open. Then bring your worst piece into play.')));
  }

  // ---------------------------------------------------------------- hub
  async function hub() {
    const g = ctx.gen;
    let cards = null, stats = null;
    try { [cards, stats] = await Promise.all([api('/api/plans/cards'), api('/api/plans/stats')]); } catch { /* shown below */ }
    if (g !== ctx.gen) return;
    view.append(h('h1', {}, 'Plans'),
      h('p', { class: 'sub' }, 'Knowing what to do when nothing is hanging. Short rules, then practice.'),
      routineCard(),
      h('h2', {}, 'What’s the plan here?'),
      h('a', { class: 'card plan-card', href: '#/plans/drill', 'data-testid': 'plan-drill-card' },
        h('h3', {}, 'Pick the plan'),
        h('div', { class: 'muted' }, 'A position from your games (or a puzzle-bank position), three plans in plain words. Then the engine plays it out.'),
        h('div', { class: 'row' }, h('span', {}, stats && stats.plan.n ? `${stats.plan.correct} of ${stats.plan.n} right so far` : 'Not tried yet'))),
      h('p', { class: 'muted rule-note', 'data-testid': 'rule-note' },
        'Honest note: the “right” plan is the first one of the routine that fits the position by a simple rule (a loose piece, a pin, undeveloped pieces, a king in the middle ...). It is a rule of thumb, not an engine verdict. Real chess often has more than one good plan.'),
      h('h2', {}, 'Core ideas'),
      cards ? h('div', { class: 'grid' }, cards.cards.map((c) => h('a', { class: 'card plan-card', href: '#/plans/card/' + c.id, 'data-testid': 'card-' + c.id },
        h('h3', {}, c.title), h('div', { class: 'muted' }, c.idea),
        h('div', { class: 'row' }, h('span', {}, c.answers ? `${c.correct} of ${c.answers} right` : `${c.drills} drills`)))))
        : h('p', { class: 'status bad' }, 'Could not load the idea cards.'));
  }

  // ---------------------------------------------------------------- one set of questions
  function drillSet(cfg) {
    const g = ctx.gen;
    const sessionId = ctx.newId();
    let title = 'Pick the plan', idea = '';
    let results = [], items = [], failed = 0, engine = null, token = 0, chain = Promise.resolve();

    async function load() {
      view.replaceChildren(h('p', { class: 'status', role: 'status' }, 'Finding positions...'));
      try {
        if (cfg.kind === 'plan') {
          const d = await api(`/api/plans/questions?n=${SET_SIZE}`);
          items = d.items;
        } else {
          const d = await api(`/api/plans/card/${cfg.card}?n=${SET_SIZE}`);
          title = d.card.title; idea = d.card.idea;
          items = d.items;
        }
      } catch (e) {
        if (g !== ctx.gen) return;
        view.replaceChildren(h('p', { class: 'status bad' }, 'Could not load positions: ' + e.message), h('a', { class: 'btn', href: '#/plans' }, 'Back'));
        return;
      }
      if (g !== ctx.gen) return;
      if (items.length < 3) {
        view.replaceChildren(h('p', { class: 'status bad', 'data-testid': 'no-positions' }, 'Not enough positions yet.'), h('a', { class: 'btn', href: '#/plans' }, 'Back'));
        return;
      }
      results = []; failed = 0;
      next();
    }

    function ask(q) {
      const side = h('div', { class: 'panel side' });
      const host = h('div', {});
      const orientation = q.color === 'w' ? 'white' : 'black';
      const boardEl = h('div', { class: 'board', 'data-testid': 'board', 'data-fen': q.fen, 'data-orientation': orientation });
      host.append(boardEl);
      const cg = ctx.Chessground(boardEl, {
        fen: q.fen, orientation, viewOnly: true, coordinates: true, animation: { enabled: false },
        lastMove: q.last ? [q.last.slice(0, 2), q.last.slice(2, 4)] : undefined, highlight: { lastMove: true, check: true },
      });
      ctx.setBoard(cg);
      const sideName = orientation === 'white' ? 'White' : 'Black';
      const status = h('p', { class: 'status', role: 'status', 'data-testid': 'feedback' }, '');
      const detail = h('div', { class: 'detail' });
      const buttons = q.choices.map((c) => h('button', { class: 'choice', 'data-testid': 'choice-' + c.id, 'data-choice': c.id,
        onclick: () => pick(c.id) }, c.text));
      side.append(
        h('p', { class: 'ask', 'data-testid': 'ask' }, q.question || `${sideName} to move. What is the plan here?`),
        cfg.kind === 'plan' && q.source === 'game' ? h('p', { class: 'muted' }, `Your move ${q.move_number} against ${q.opponent || 'your opponent'}.`) : '',
        h('div', { class: 'choices' }, buttons), status, detail);
      const started = Date.now();
      let answered = false;
      async function pick(choice) {
        if (answered) return;
        answered = true;
        buttons.forEach((b) => { b.disabled = true; });
        const ms = Date.now() - started;
        let r;
        try {
          r = await api('/api/plans/answer', POST({ kind: cfg.kind, item_key: q.key, choice, ms, attempt_id: ctx.newId(), session_id: sessionId }));
        } catch (e) {
          if (g !== ctx.gen) return;
          failed++;
          status.className = 'status bad';
          status.textContent = 'Could not check the answer: ' + e.message;
          answered = false;
          buttons.forEach((b) => { b.disabled = false; });
          return;
        }
        if (g !== ctx.gen) return;
        results.push({ q, choice, correct: r.correct, text: r.text });
        for (const b of buttons) {
          if (b.dataset.choice === r.answer) b.classList.add('right');
          else if (b.dataset.choice === choice) b.classList.add('wrong');
        }
        status.className = 'status ' + (r.correct ? 'good' : 'bad');
        status.dataset.correct = String(r.correct);
        status.textContent = r.correct ? 'Right.' : `Not this one. The plan that fits: ${r.text}.`;
        detail.append(h('p', { class: 'why', 'data-testid': 'why' }, r.why));
        cg.setAutoShapes(r.squares.map((s) => ({ orig: s, brush: 'green' })));
        detail.append(h('p', { class: 'muted rule', 'data-testid': 'rule-flag' },
          cfg.kind === 'plan' ? 'This is a rule of thumb: the first plan of the routine that fits by a simple check. It is not the engine’s verdict.'
            : 'A rule of thumb for this idea, checked on the position.'));
        side.append(h('div', { class: 'actions' }, h('button', { class: 'primary', 'data-testid': 'next', onclick: () => next() },
          results.length >= items.length || results.length >= SET_SIZE ? 'See the result' : 'Next')));
        side.querySelector('[data-testid=next]').focus();
        if (cfg.kind === 'plan') engineLine(q, r, cg, detail);
      }
      return { side, host };
    }

    function engineLine(q, r, cg, detail) {
      const box = h('div', { class: 'engine-line', 'data-testid': 'engine-line' }, h('p', { class: 'muted', role: 'status' }, 'The engine is looking...'));
      detail.append(box);
      const mine = token;
      // one search at a time on the one engine; a line for a question that is no longer on screen is dropped
      chain = chain.then(() => (mine === token ? engineWork(q, r, cg, box, mine) : null)).catch(() => {});
    }

    async function engineWork(q, r, cg, box, mine) {
      const live = () => g === ctx.gen && mine === token;
      try {
        if (!engine) { engine = new ctx.Engine(); ctx.setEngine(engine); await engine.init(); }
        if (!live()) return;
        const chess = new ctx.Chess(q.fen);
        const ucis = [], sans = [];
        for (let i = 0; i < ENGINE_PLIES; i++) {
          const res = await engine.bestMove({ fen: q.fen, moves: ucis }, { depth: ENGINE_DEPTH });
          if (!live()) return;
          if (!res.best) break;
          const mv = chess.move({ from: res.best.slice(0, 2), to: res.best.slice(2, 4), promotion: res.best[4] });
          if (!mv) break;
          ucis.push(res.best); sans.push(mv.san);
          if (chess.isGameOver()) break;
        }
        if (!ucis.length) { box.replaceChildren(h('p', { class: 'muted' }, 'The engine had no move to show.')); return; }
        const first = ucis[0];
        cg.setAutoShapes([...r.squares.map((s) => ({ orig: s, brush: 'green' })), { orig: first.slice(0, 2), dest: first.slice(2, 4), brush: 'blue' }]);
        const num0 = Number(q.fen.split(' ')[5]) || 1;
        let line = '', white = q.color === 'w', num = num0;
        sans.forEach((s, i) => {
          if (white) line += `${num}. ${s} `; else line += (i === 0 ? `${num}... ` : '') + s + ' ';
          if (!white) num++;
          white = !white;
        });
        const touches = r.squares.includes(first.slice(0, 2)) || r.squares.includes(first.slice(2, 4));
        box.replaceChildren(
          h('p', {}, h('strong', {}, 'The engine plays: '), h('span', { 'data-testid': 'engine-moves' }, line.trim())),
          h('p', { class: 'muted', 'data-testid': 'engine-verdict' }, touches
            ? 'Its first move uses a piece or square of this plan (green).'
            : 'Its first move is on other squares than the plan (green). The engine does not think in plans, it just plays the best moves, and a rule of thumb can differ from it.'));
      } catch (e) {
        if (!live()) return;
        box.replaceChildren(h('p', { class: 'muted', 'data-testid': 'engine-failed' }, 'The engine could not start here. The rule above still stands.'));
      }
    }

    function next() {
      if (g !== ctx.gen) return;
      token++;
      if (engine) engine.stop();
      if (results.length >= items.length || results.length >= SET_SIZE) return summary();
      const q = items[results.length];
      const { side, host } = ask(q);
      view.replaceChildren(
        h('div', { class: 'qhead' }, h('h2', { 'data-testid': 'qnum' }, `Question ${results.length + 1} of ${Math.min(SET_SIZE, items.length)}`),
          h('span', { class: 'src muted' }, SRC_LABEL[q.source] || '')),
        cfg.kind === 'card' ? h('p', { class: 'muted idea', 'data-testid': 'idea' }, `${title}: ${idea}`) : '',
        h('div', { class: 'layout drill' }, host, side));
    }

    function summary() {
      const ok = results.filter((x) => x.correct).length;
      const missed = results.filter((x) => !x.correct);
      view.replaceChildren(h('h1', {}, 'Set finished'), h('div', { class: 'panel summary', 'data-testid': 'summary' },
        h('div', { class: 'big', 'data-testid': 'summary-accuracy' }, `${ok} of ${results.length} right`),
        missed.length ? h('div', {}, h('h2', {}, 'Missed'), h('ul', { class: 'missed' }, missed.map((x) => h('li', {}, `The plan that fits: ${x.text}`))))
          : h('p', { class: 'good' }, 'No misses.'),
        failed ? h('p', { class: 'status bad', role: 'status' }, `${failed} answer${failed > 1 ? 's' : ''} could not be checked.`) : '',
        h('div', { class: 'actions' }, h('button', { class: 'primary', 'data-testid': 'again', onclick: () => load() }, 'Another set'),
          h('a', { class: 'btn', href: '#/plans' }, 'Done'))));
      view.querySelector('[data-testid=again]').focus();
    }

    function intro() {
      if (cfg.kind === 'plan') {
        view.replaceChildren(h('h1', {}, title), h('div', { class: 'panel intro' },
          h('p', {}, 'A position, three plans. Pick the one that fits. The right one is worked out from simple facts about the position: a loose piece, a pin, pieces still at home, a king in the middle, material, open files.'),
          h('p', { class: 'muted' }, 'The wrong ones do not fit those facts. After your answer you see the reason and the engine’s next moves.'),
          h('div', { class: 'actions' }, h('button', { class: 'primary', 'data-testid': 'plan-start', onclick: () => load() }, 'Start a set of 8'),
            h('a', { class: 'btn', href: '#/plans' }, 'Back'))));
        view.querySelector('[data-testid=plan-start]').focus();
      } else {
        load();
      }
    }
    intro();
  }
}
