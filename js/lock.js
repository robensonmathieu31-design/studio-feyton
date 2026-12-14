// One tab at a time may change an episode.
// If the same episode is open in two Chrome tabs (or in the installed app and in Chrome),
// both could save and one would overwrite the other's work. The Web Locks API gives the
// episode to the first tab; the others open it read-only.
// Browsers without Web Locks keep the old behaviour (no lock).

// Returns { ok, supported, release() }.
//   ok: true  = this tab may change the episode (call release() when leaving it)
//   ok: false = another tab has it; onFreed() is called when that tab lets it go
export async function lockEpisode(epId, onFreed) {
  const name = 'sf-episode-' + epId;
  if (!navigator.locks || !navigator.locks.request) return { ok: true, supported: false, release() {} };
  let release;
  const hold = new Promise((r) => { release = r; });
  const ok = await new Promise((resolve) => {
    navigator.locks.request(name, { ifAvailable: true }, (lock) => {
      if (!lock) { resolve(false); return undefined; }
      resolve(true);
      return hold; // keep the lock until release()
    }).catch(() => resolve(true)); // lock system failed: behave as before (no lock)
  });
  if (ok) return { ok: true, supported: true, release };
  // Wait in the background until the other tab leaves the episode.
  const ctrl = new AbortController();
  navigator.locks.request(name, { signal: ctrl.signal }, () => { onFreed && onFreed(); }).catch(() => {});
  return { ok: false, supported: true, release() { ctrl.abort(); } };
}

// Runs fn() while holding the lock that keeps the start-up cleanup of left-behind files
// away (a restore writes many files before their database records exist).
export async function withFilesLock(fn) {
  if (!navigator.locks || !navigator.locks.request) return fn();
  return navigator.locks.request('sf-files', fn);
}

// Runs fn() only if no backup restore is writing files right now. Returns false if skipped.
export async function ifFilesFree(fn) {
  if (!navigator.locks || !navigator.locks.request) { await fn(); return true; }
  return navigator.locks.request('sf-files', { ifAvailable: true }, async (lock) => {
    if (!lock) return false;
    await fn();
    return true;
  });
}
