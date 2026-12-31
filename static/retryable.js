// Run an async starter once and share the promise; when it rejects, call onFail (to clear the cache) and rethrow,
// so one failed start (e.g. engine.init) does not break the feature until reload.
export function retryable(start, onFail) {
  const p = start();
  p.catch(() => { onFail(); });
  return p;
}
