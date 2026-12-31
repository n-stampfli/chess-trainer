// Stockfish (lite, single-threaded WASM) in a Web Worker, spoken to over UCI.
// One position at a time at a fixed depth. Scores are from the side to move.
const ENGINE_URL = 'vendor/stockfish/stockfish-19-lite-single.js';

export class Engine {
  constructor() {
    this.worker = new Worker(ENGINE_URL);
    this.waiter = null;
    this.worker.onmessage = (ev) => {
      const line = typeof ev.data === 'string' ? ev.data : String(ev.data);
      if (this.waiter) this.waiter(line);
    };
    this.worker.onerror = (e) => { if (this.fail) this.fail(new Error('engine failed to start: ' + (e.message || 'unknown'))); };
  }

  _until(test, timeoutMs = 120000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.waiter = null; this.fail = null; reject(new Error('engine timed out')); }, timeoutMs);
      this.fail = (e) => { clearTimeout(t); this.waiter = null; this.fail = null; reject(e); };
      this.waiter = (line) => {
        const r = test(line);
        if (r !== undefined) { clearTimeout(t); this.waiter = null; this.fail = null; resolve(r); }
      };
    });
  }

  async init() {
    const ready = this._until((l) => (l.startsWith('uciok') ? true : undefined), 30000);
    this.worker.postMessage('uci');
    await ready;
    this.worker.postMessage('setoption name Hash value 16');
    const ok = this._until((l) => (l.startsWith('readyok') ? true : undefined), 30000);
    this.worker.postMessage('isready');
    await ok;
  }

  // -> { cp } or { mate }, plus best (uci or null) and pv (the engine's main line, uci[], first move = best)
  async analyse(fen, depth) {
    let score = { cp: 0 };
    let pv = [];
    const done = this._until((line) => {
      if (line.startsWith('info') && / score (cp|mate) /.test(line) && !/ (upper|lower)bound/.test(line)) {
        const m = line.match(/ score (cp|mate) (-?\d+)/);
        score = m[1] === 'cp' ? { cp: parseInt(m[2], 10) } : { mate: parseInt(m[2], 10) };
        const p = line.match(/ pv ((?:[a-h][1-8][a-h][1-8][qrbn]? ?)+)/);
        pv = p ? p[1].trim().split(' ') : [];   // score and pv only from the same line
      }
      const b = line.match(/^bestmove (\S+)/);
      if (b) return b[1] === '(none)' ? null : b[1];
      return undefined;
    });
    this.worker.postMessage('position fen ' + fen);
    this.worker.postMessage('go depth ' + depth);
    const best = await done;
    return { ...score, best, pv: pv[0] === best ? pv : (best ? [best] : []) };
  }

  /** UCI option, e.g. setOption('Skill Level', 0), setOption('UCI_LimitStrength', true), setOption('UCI_Elo', 1500). */
  async setOption(name, value) {
    this.worker.postMessage(`setoption name ${name} value ${value}`);
    const ok = this._until((l) => (l.startsWith('readyok') ? true : undefined), 30000);
    this.worker.postMessage('isready');
    await ok;
  }

  async newGame() {
    this.worker.postMessage('ucinewgame');
    const ok = this._until((l) => (l.startsWith('readyok') ? true : undefined), 30000);
    this.worker.postMessage('isready');
    await ok;
  }

  /** Best move for a game position. position: { fen } or { moves: [uci...] } (from the start position) or both
   *  (moves played from fen). limits: { depth } and/or { movetime } (ms). -> { best: uci|null, cp?, mate? } of the last info line. */
  async bestMove(position, limits = {}) {
    let score = {};
    const done = this._until((line) => {
      if (line.startsWith('info') && / score (cp|mate) /.test(line) && !/ (upper|lower)bound/.test(line)) {
        const m = line.match(/ score (cp|mate) (-?\d+)/);
        score = m[1] === 'cp' ? { cp: parseInt(m[2], 10) } : { mate: parseInt(m[2], 10) };
      }
      const b = line.match(/^bestmove (\S+)/);
      if (b) return b[1] === '(none)' ? null : b[1];
      return undefined;
    }, (limits.movetime || 0) + 60000);
    const base = position.fen ? 'position fen ' + position.fen : 'position startpos';
    this.worker.postMessage(base + (position.moves && position.moves.length ? ' moves ' + position.moves.join(' ') : ''));
    this.worker.postMessage('go' + (limits.depth ? ' depth ' + limits.depth : '') + (limits.movetime ? ' movetime ' + limits.movetime : '') + (!limits.depth && !limits.movetime ? ' depth 8' : ''));
    const best = await done;
    return { best, ...score };
  }

  /** stop a running search (the pending bestMove then resolves with the best so far) */
  stop() { this.worker.postMessage('stop'); }

  terminate() { this.worker.terminate(); }
}
