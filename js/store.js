// Storage layer.
// - Project data (series, episodes, media info, exports) lives in IndexedDB.
// - Video files live in the browser's private file system (OPFS).
//   Imported videos are COPIED there, so the phone's originals are never touched,
//   and the app can still open them after it is closed and reopened.

const DB_NAME = 'studio-feyton';
const DB_VERSION = 1;
const STORES = ['series', 'episodes', 'media', 'exports'];
let dbPromise;

function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of STORES) {
          if (!db.objectStoreNames.contains(name)) {
            const s = db.createObjectStore(name, { keyPath: 'id' });
            if (name === 'episodes') s.createIndex('seriesId', 'seriesId');
            if (name === 'media' || name === 'exports') s.createIndex('episodeId', 'episodeId');
          }
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(store, mode, fn) {
  const db = await openDB();
  const t = db.transaction(store, mode);
  const result = await fn(t.objectStore(store));
  await new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
  return result;
}

export const db = {
  get: (store, id) => tx(store, 'readonly', s => reqP(s.get(id))),
  all: (store) => tx(store, 'readonly', s => reqP(s.getAll())),
  byIndex: (store, index, value) => tx(store, 'readonly', s => reqP(s.index(index).getAll(value))),
  put: (store, value) => tx(store, 'readwrite', s => reqP(s.put(value))),
  del: (store, id) => tx(store, 'readwrite', s => reqP(s.delete(id))),
};

// Writes records into several stores in ONE database transaction: either all are
// saved, or none (used by backup restore). byStore = { series: [...], episodes: [...], ... }
export async function putAllAtomic(byStore) {
  const names = Object.keys(byStore).filter(n => STORES.includes(n) && byStore[n].length);
  if (!names.length) return;
  const d = await openDB();
  const t = d.transaction(names, 'readwrite');
  const done = new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('aborted')); });
  for (const n of names) for (const v of byStore[n]) t.objectStore(n).put(v);
  await done;
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// ---------- Private file system (OPFS) ----------
// Writes go through a background worker (see opfs-worker.js), which is the most
// reliable way to write very large files in Chrome.
export class FileWriter {
  static async open(folder, name) {
    const w = new FileWriter();
    w.worker = new Worker(new URL('./opfs-worker.js', import.meta.url));
    w.seq = 0; w.waiting = new Map();
    w.worker.onmessage = (e) => {
      const p = w.waiting.get(e.data.id); w.waiting.delete(e.data.id);
      if (!p) return;
      if (e.data.ok) p.resolve();
      else { const err = new Error(e.data.message); err.name = e.data.name; p.reject(err); }
    };
    await w._call({ cmd: 'open', folder, name });
    return w;
  }
  _call(msg, transfer) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => { this.waiting.set(id, { resolve, reject }); this.worker.postMessage({ ...msg, id }, transfer || []); });
  }
  // data is copied, so the caller can reuse its buffer
  write(data, at) {
    const copy = data.slice().buffer;
    return this._call({ cmd: 'write', data: copy, at }, [copy]);
  }
  async close() { await this._call({ cmd: 'close' }); this.worker.terminate(); }
  async abort() { try { await this._call({ cmd: 'abort' }); } catch {} this.worker.terminate(); }
  // A WritableStream that Mediabunny's StreamTarget can write into.
  stream() {
    return new WritableStream({
      write: (chunk) => this.write(chunk.data, chunk.position),
    }, { highWaterMark: 2 });
  }
}

async function dir(name) {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(name, { create: true });
}

export const files = {
  // Copy a File into private storage, reporting progress (0..1).
  async save(folder, name, file, onProgress) {
    const w = await FileWriter.open(folder, name);
    const total = file.size || 1;
    const reader = file.stream().getReader();
    const BUF = 4 * 1024 * 1024;
    let buf = new Uint8Array(BUF), fill = 0, pos = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        let off = 0;
        while (off < value.byteLength) {
          const n = Math.min(BUF - fill, value.byteLength - off);
          buf.set(value.subarray(off, off + n), fill);
          fill += n; off += n;
          if (fill === BUF) { await w.write(buf, pos); pos += fill; fill = 0; buf = new Uint8Array(BUF); onProgress && onProgress(pos / total); }
        }
      }
      if (fill) { await w.write(buf.subarray(0, fill), pos); pos += fill; }
      await w.close();
    } catch (e) {
      await w.abort();
      throw e;
    }
    onProgress && onProgress(1);
    return this.get(folder, name);
  },
  async get(folder, name) {
    const d = await dir(folder);
    const fh = await d.getFileHandle(name);
    return fh.getFile();
  },
  async handle(folder, name) {
    const d = await dir(folder);
    return d.getFileHandle(name, { create: true });
  },
  async remove(folder, name) {
    try { const d = await dir(folder); await d.removeEntry(name); } catch {}
  },
};

export async function storageInfo() {
  try {
    const e = await navigator.storage.estimate();
    const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
    return { usage: e.usage || 0, quota: e.quota || 0, persisted };
  } catch { return { usage: 0, quota: 0, persisted: false }; }
}

export async function askPersist() {
  try { if (navigator.storage.persist) return await navigator.storage.persist(); } catch {}
  return false;
}

// How the app's space is used, for the storage screen.
export async function storageBreakdown() {
  const [media, exps, info] = await Promise.all([db.all('media'), db.all('exports'), storageInfo()]);
  const sum = (a) => a.reduce((n, x) => n + (x.size || 0), 0);
  const downloaded = exps.filter(x => x.downloadedAt);
  return { ...info, mediaBytes: sum(media), mediaCount: media.length, exportBytes: sum(exps), exportCount: exps.length,
    downloadedBytes: sum(downloaded), downloadedIds: downloaded.map(x => x.id) };
}

// Files left behind when the app was closed or killed during an import or export
// (the file is written first, its database record only at the end). They are
// invisible in the app, so remove them. Only files untouched for `minAgeMs` are
// removed, and a file still open for writing cannot be removed anyway.
export async function cleanupOrphans(minAgeMs = 10 * 60 * 1000) {
  const removed = [];
  try {
    const root = await navigator.storage.getDirectory();
    const known = {
      media: new Set((await db.all('media')).map(m => m.id)),
      exports: new Set((await db.all('exports')).map(x => x.id + '.mp4')),
    };
    for (const folder of ['media', 'exports']) {
      const d = await root.getDirectoryHandle(folder, { create: true });
      const names = [];
      for await (const [name, h] of d.entries()) if (h.kind === 'file' && !known[folder].has(name)) names.push(name);
      for (const name of names) {
        try {
          const f = await (await d.getFileHandle(name)).getFile();
          if (Date.now() - f.lastModified < minAgeMs) continue;
          await d.removeEntry(name);
          removed.push(folder + '/' + name + ' (' + f.size + ' bytes)');
        } catch {}
      }
    }
  } catch (e) { console.warn('cleanup failed', e); }
  if (removed.length) console.info('Removed unfinished files:', removed);
  return removed;
}

// ---------- High-level helpers ----------
export async function deleteEpisode(id) {
  const media = await db.byIndex('media', 'episodeId', id);
  for (const m of media) { await files.remove('media', m.id); await db.del('media', m.id); }
  const exps = await db.byIndex('exports', 'episodeId', id);
  for (const x of exps) { await files.remove('exports', x.id + '.mp4'); await db.del('exports', x.id); }
  await db.del('episodes', id);
}

export async function deleteSeries(id) {
  const eps = await db.byIndex('episodes', 'seriesId', id);
  for (const e of eps) await deleteEpisode(e.id);
  await db.del('series', id);
}
