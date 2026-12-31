// The bots of the Play tab: Stockfish (static/engine.js) held back in two ways.
//   400..1200: "Skill Level" plus a small search limit, plus (400..1000) a chance of a random legal move.
//   1400..2400: UCI_LimitStrength + UCI_Elo (Stockfish accepts 1320..3190).
// The Elo numbers are NOMINAL: Stockfish's scale is not the chess.com scale. The app measures how you really do
// against each bot (src/play.rs) and shows that next to the label.
import { Chess } from '../vendor/chess.js';

export const BOTS = [
  { level: 400, name: 'Pip', skill: 0, depth: 1, random: 0.45, learning: true },
  { level: 600, name: 'Sunny', skill: 0, depth: 1, random: 0.25, learning: true },
  { level: 800, name: 'Rook', skill: 0, depth: 2, random: 0.12, learning: true },
  { level: 1000, name: 'Maple', skill: 2, depth: 2, random: 0.06 },
  { level: 1200, name: 'Ash', skill: 3, depth: 2, random: 0.01 },
  { level: 1400, name: 'Birch', elo: 1400, movetime: 120 },
  { level: 1600, name: 'Cedar', elo: 1600, movetime: 150 },
  { level: 1800, name: 'Dune', elo: 1800, movetime: 200 },
  { level: 2000, name: 'Ember', elo: 2000, movetime: 250 },
  { level: 2200, name: 'Frost', elo: 2200, movetime: 300 },
  { level: 2400, name: 'Gale', elo: 2400, movetime: 400 },
];
export const START_BOT = 600;
export const botFor = (level) => BOTS.find((b) => b.level === level) || null;

/** Set the engine up for a bot (call once per game; the options stick until changed). */
export async function configure(engine, bot) {
  if (bot.elo) {
    await engine.setOption('Skill Level', 20);
    await engine.setOption('UCI_LimitStrength', 'true');
    await engine.setOption('UCI_Elo', bot.elo);
  } else {
    await engine.setOption('UCI_LimitStrength', 'false');
    await engine.setOption('Skill Level', bot.skill);
  }
  await engine.newGame();
}

/** The bot's move for a game (uci moves from the start position). rng: () => [0,1) (tests pass their own).
 *  -> { uci, random, cp?, mate? } where cp/mate are the engine's eval for the bot (absent for a random move). */
export async function chooseMove(engine, bot, moves, rng = Math.random) {
  const c = new Chess();
  for (const m of moves) c.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] });
  const legal = c.moves({ verbose: true });
  if (!legal.length) return null;
  if (bot.random && rng() < bot.random) {
    const m = legal[Math.floor(rng() * legal.length)];
    return { uci: m.from + m.to + (m.promotion || ''), random: true };
  }
  const limits = bot.movetime ? { movetime: bot.movetime } : { depth: bot.depth };
  const r = await engine.bestMove({ moves }, limits);
  if (!r.best) return null;
  return { uci: r.best, cp: r.cp, mate: r.mate, random: false };
}
