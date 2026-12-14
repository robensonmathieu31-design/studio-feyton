// App settings, kept on this phone (localStorage, key "sf.settings").
// Not in the IndexedDB database on purpose: a new database version would stop an older
// copy of the app from opening the database at all (see docs/STEP-3A.md).
// A missing or invalid value always falls back to its default, without an error.
// The language keeps its own key ("sf.lang"), exactly as before.

const KEY = 'sf.settings';

const SPEC = {
  // Include exported videos in a full backup (they can be made again from the projects).
  backupExports: { def: false, ok: (v) => typeof v === 'boolean' },
};

function readAll() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
}

export function getSetting(name) {
  const s = SPEC[name];
  if (!s) throw new Error('unknown setting ' + name);
  const v = readAll()[name];
  return s.ok(v) ? v : s.def;
}

// Returns true when saved. Invalid values are refused (the old value stays).
export function setSetting(name, value) {
  const s = SPEC[name];
  if (!s || !s.ok(value)) return false;
  const all = readAll();
  all[name] = value;
  try { localStorage.setItem(KEY, JSON.stringify(all)); return true; } catch { return false; }
}

export function allSettings() {
  return Object.fromEntries(Object.keys(SPEC).map((k) => [k, getSetting(k)]));
}
