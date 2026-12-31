// The centipawn-loss rules of the game review (the server counts blunders with the same number, src/games.rs).
// evals are from the side to move: { cp } or { mate }.
export const MATE_CP = 1000;
export const CLAMP = 1000;
export const DECIDED = 700;
export const INACCURACY = 50, MISTAKE = 100, BLUNDER = 250;

export function toCp(ev) {
  if (ev.mate !== undefined && ev.mate !== null) return ev.mate <= 0 ? -MATE_CP : MATE_CP;
  return Math.max(-CLAMP, Math.min(CLAMP, Math.trunc(ev.cp)));
}
export function classifyLoss(loss) {
  if (loss >= BLUNDER) return 'blunder';
  if (loss >= MISTAKE) return 'mistake';
  if (loss >= INACCURACY) return 'inaccuracy';
  return null;
}
/** Judge one move. before: the engine's eval of the position before the move (mover to move);
 *  afterOpp: the eval of the position after it (opponent to move). best/played: uci.
 *  -> { loss, class: null|'inaccuracy'|'mistake'|'blunder', before, after } (cp for the mover) */
export function judge(before, afterOpp, best, played) {
  const b = toCp(before), a = -toCp(afterOpp);
  const loss = best && played && best === played ? 0 : Math.max(0, b - a);
  const decided = (b >= DECIDED && a >= DECIDED) || (b <= -DECIDED && a <= -DECIDED);
  return { loss, class: decided ? null : classifyLoss(loss), before: b, after: a };
}
