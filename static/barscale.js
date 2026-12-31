// Scale of the level bars on the Progress page. One scale for all rows (so bars can be compared):
// 400 .. max(1400, highest level + 200). A level above 1400 no longer fills the bar completely.
export const BAR_LO = 400;
export function barTop(levels) {
  const top = Math.max(0, ...levels.filter(Number.isFinite));
  return Math.max(1400, Math.round(top / 100) * 100 + 200);
}
export function barPct(level, top) {
  return Math.max(0, Math.min(100, ((level - BAR_LO) / (top - BAR_LO)) * 100));
}
