// Pure helpers of the background analysis (node-testable): when to pause, and a cross-tab lock kept in localStorage.
const LOCK_KEY = 'autopuzzles.lock';
export const LOCK_STALE_MS = 45000;      // a tab that has not refreshed its stamp for this long is considered gone

/** Hashes where the machine must be left alone: a bot game, a puzzle, a drill, a mixed session, board vision, a plan/opening drill. */
export function pausedFor(hash) {
  return /^#\/(bot|play|drills|mixed|vision|openings|plans)(\/|\?|$)/.test(hash || '');
}

function read(storage) {
  try { return JSON.parse(storage.getItem(LOCK_KEY) || 'null'); } catch { return null; }
}
/** Take the lock if nobody holds a fresh one. -> true if this tab (id) now holds it. */
export function tryLock(storage, id, now) {
  try {
    const cur = read(storage);
    if (cur && cur.id !== id && now - cur.t < LOCK_STALE_MS) return false;
    storage.setItem(LOCK_KEY, JSON.stringify({ id, t: now }));
    const back = read(storage);                    // two tabs writing at once: the last writer wins, the other sees it here
    return !!back && back.id === id;
  } catch { return true; }                          // no storage (private mode): behave as a single tab
}
/** Keep the lock alive. -> false if another tab took it over. */
export function refreshLock(storage, id, now) {
  try {
    const cur = read(storage);
    if (cur && cur.id !== id && now - cur.t < LOCK_STALE_MS) return false;
    storage.setItem(LOCK_KEY, JSON.stringify({ id, t: now }));
    return true;
  } catch { return true; }
}
export function releaseLock(storage, id) {
  try { const cur = read(storage); if (cur && cur.id === id) storage.removeItem(LOCK_KEY); } catch { /* ignore */ }
}
