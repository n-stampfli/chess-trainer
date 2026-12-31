// Puzzles from your own games, made automatically: while the app is open, a few not-yet-analysed games are
// analysed in a background worker (limited depth, paused while you play a bot game); the server turns every
// mistake/blunder of yours (and the punishments you missed) into puzzles in 'From your games'.
import { pausedFor, tryLock, refreshLock, releaseLock } from './autopuzzles-logic.js';
const FIRST_DELAY_MS = 3000;
const MIN_GAP_MS = 60000;

export function register(ctx) {
  const { h, api, POST, Chess } = ctx;
  let running = false, lastStart = 0, chip = null, chipTimer = null;
  const paused = () => pausedFor(location.hash);
  const tabId = Math.random().toString(36).slice(2) + Date.now().toString(36);
  const store = (() => { try { return window.localStorage; } catch { return null; } })();
  let lockLost = false;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function say(text, link) {
    if (!chip) { chip = h('div', { class: 'auto-chip', role: 'status', 'data-testid': 'auto-status' }); document.body.append(chip); }
    clearTimeout(chipTimer);
    chip.replaceChildren(text, link ? [' ', h('a', { href: link.href }, link.text)] : '');
    chip.hidden = false;
  }
  function done(text, link) {
    say(text, link);
    chipTimer = setTimeout(() => { if (chip) chip.hidden = true; }, 15000);
  }

  async function analyseOne(engine, id, depth) {
    const d = await api('/api/games/' + encodeURIComponent(id));
    if (d.analysis) return 0;
    const c = new Chess();
    const fens = [c.fen()], ucis = [];
    for (const san of d.sans) {
      const m = c.move(san);
      if (!m) throw new Error('game does not replay: ' + san);
      ucis.push(m.from + m.to + (m.promotion || ''));
      fens.push(c.fen());
    }
    const evals = [];
    for (let i = 0; i < fens.length; i++) {
      while (paused()) await sleep(2000);               // a bot game, puzzle or drill needs the machine: wait
      if (store && !refreshLock(store, tabId, Date.now())) { lockLost = true; throw new Error('another tab took over'); }
      const r = await engine.analyse(fens[i], depth);
      evals.push({ ...(r.mate !== undefined ? { mate: r.mate } : { cp: r.cp }), best: r.best || '', played: i < ucis.length ? ucis[i] : '' });
    }
    await api('/api/games/' + encodeURIComponent(id) + '/analysis', POST({ depth, evals }));
    return 1;
  }

  async function work() {
    if (paused()) return;                                           // a puzzle/drill/bot game is open: not now
    if (store && !tryLock(store, tabId, Date.now())) return;        // another tab is already analysing
    lockLost = false;
    try { await work2(); } finally { if (store) releaseLock(store, tabId); }
  }

  async function work2() {
    const p = await api('/api/autopuzzles/pending?limit=3');
    if (!p.enabled || !p.games.length) return;
    const before = (await api('/api/autopuzzles/stats')).queued;
    say(`Checking your games in the background (0 of ${p.games.length})…`);
    const engine = new ctx.Engine();            // own worker: it must survive navigation
    try {
      await engine.init();
      let n = 0;
      for (const g of p.games) {
        say(`Checking your games in the background (${n} of ${p.games.length}): game vs ${g.opponent}…`);
        try { await analyseOne(engine, g.id, p.depth); }
        catch (e) {
          ctx.log('autoanalysis_error', { game: g.id, error: String(e && e.message).slice(0, 200) });
          if (lockLost) break;                                       // not the game's fault
          try { await api('/api/autopuzzles/failed', POST({ id: g.id })); } catch { /* it will be offered again */ }
        }
        n++;
      }
      const after = (await api('/api/autopuzzles/stats')).queued;
      ctx.log('autoanalysis_done', { games: n, puzzles: after - before });
      if (after > before) done(`Added ${after - before} puzzle${after - before === 1 ? '' : 's'} from your games.`, { href: '#/theme/mygames', text: 'Open' });
      else done('Checked your games: no new puzzles.');
    } finally { engine.terminate(); }
  }

  async function kick() {
    if (running || Date.now() - lastStart < MIN_GAP_MS) return;
    running = true; lastStart = Date.now();
    try { await work(); } catch (e) { if (chip) chip.hidden = true; } finally { running = false; }
  }
  setTimeout(kick, FIRST_DELAY_MS);
  window.addEventListener('hashchange', () => { if (location.hash === '' || location.hash === '#/' || location.hash.startsWith('#/games')) setTimeout(kick, 1500); });
  ctx.loadCss('parts/autopuzzles.css');
}
