// Full backup (.feyton file) and restore. Everything stays on the phone: the backup is
// written inside the app, checked, then saved to the phone's Downloads. Nothing is sent
// over the internet.
//
// A .feyton file is a ZIP (see zip.js):
//   media/<id>          every imported video/audio file, byte for byte
//   exports/<id>.mp4    exported videos (only if chosen)
//   feyton.json         the manifest: all series, episodes (with their timelines and
//                       backups), media and export records, and for each file its size,
//                       CRC-32 and SHA-256 hashes (one per 8 MB piece)
//
// Rules (see docs/STEP-3A.md):
// - Backup: every media file must be included and readable, or the backup stops and says
//   which one. After writing, the whole file is read again and every hash compared
//   before it is called "verified".
// - Restore: all or nothing. Every file is checked while it is copied and read again
//   after; the database records are written only at the end, in one transaction.
//   A restore never replaces anything: everything gets new ids (a copy).

import { db, files, FileWriter, uid, storageInfo, putAllAtomic } from './store.js';
import { ZipWriter, readZip, entryBlob, hashBlob, sameHashes, crc32, HASH_CHUNK, ZipError } from './zip.js';
import { TIMELINE_VERSION } from './schema.js';
import { APP_VERSION } from './version.js';
import { withFilesLock } from './lock.js';

export const FORMAT = 'studio-feyton-backup';
export const FORMAT_VERSION = 1;
export const MANIFEST = 'feyton.json';
const FOLDER = 'backups';
const LIST_KEY = 'sf.backups';
const STORES = ['series', 'episodes', 'media', 'exports'];

// code: notBackup | damaged | tooNew | noSpace | readFailed | writeCheck | incomplete
export class BackupError extends Error {
  constructor(code, info) { super(code); this.code = code; this.info = info; }
}

// ---------- helpers ----------
// Every value of a "mediaId" key, anywhere in a record (all tracks, backups, future fields).
export function mediaRefs(obj, out = new Set()) {
  if (Array.isArray(obj)) { for (const x of obj) mediaRefs(x, out); }
  else if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (k === 'mediaId' && (typeof v === 'string' || typeof v === 'number')) out.add(String(v));
      else if (v && typeof v === 'object') mediaRefs(v, out);
    }
  }
  return out;
}

// Copy of obj with every "mediaId" changed through map (old id → new id).
export function remapMediaIds(obj, map) {
  if (Array.isArray(obj)) return obj.map(x => remapMediaIds(x, map));
  if (obj && typeof obj === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(obj)) o[k] = k === 'mediaId' && map.has(String(v)) ? map.get(String(v)) : remapMediaIds(v, map);
    return o;
  }
  return obj;
}

const timelineVersion = (ep) => (ep.timeline && Number.isFinite(ep.timeline.version) ? ep.timeline.version : 1);
const abortCheck = (signal) => { if (signal && signal.aborted) throw new DOMException('canceled', 'AbortError'); };
const two = (n) => String(n).padStart(2, '0');

export function backupFileName(d = new Date()) {
  return `STUDIO-FEYTON-sovgad-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.feyton`;
}

function readError(e) {
  if (e && (e.name === 'AbortError' || e instanceof BackupError)) return e;
  if (e && e.name === 'QuotaExceededError') return new BackupError('noSpace');
  return null;
}

// ---------- list of backups kept inside the app ----------
export function listBackups() {
  try { const l = JSON.parse(localStorage.getItem(LIST_KEY) || '[]'); return Array.isArray(l) ? l.filter(x => x && x.id) : []; } catch { return []; }
}
function saveList(l) { try { localStorage.setItem(LIST_KEY, JSON.stringify(l)); } catch {} }

export async function backupFile(id) { return files.get(FOLDER, id + '.feyton'); }

export async function removeBackup(id) {
  await files.remove(FOLDER, id + '.feyton');
  saveList(listBackups().filter(x => x.id !== id));
}

export function markBackupDownloaded(id) {
  saveList(listBackups().map(x => (x.id === id ? { ...x, downloadedAt: Date.now() } : x)));
}

// Start-up: remove unfinished backup files (app closed while writing) and list entries
// whose file is gone. Only files untouched for minAgeMs are removed.
export async function cleanupBackupLeftovers(minAgeMs = 10 * 60 * 1000) {
  const removed = [];
  try {
    const root = await navigator.storage.getDirectory();
    const d = await root.getDirectoryHandle(FOLDER, { create: true });
    const known = new Set(listBackups().map(x => x.id + '.feyton'));
    const present = new Set();
    for await (const [name, h] of d.entries()) {
      if (h.kind !== 'file') continue;
      present.add(name);
      if (known.has(name)) continue;
      try {
        const f = await h.getFile();
        if (Date.now() - f.lastModified < minAgeMs) continue;
        await d.removeEntry(name);
        removed.push(name);
      } catch {}
    }
    const l = listBackups();
    const kept = l.filter(x => present.has(x.id + '.feyton'));
    if (kept.length !== l.length) saveList(kept);
  } catch (e) { console.warn('backup cleanup failed', e); }
  return removed;
}

// ---------- backup ----------
// Looks at everything that must go into the backup. Nothing is written.
// Returns { data, items, problems, totalBytes, counts, includeExports }
export async function planBackup({ includeExports = false } = {}) {
  const [series, episodes, media, allExports] = await Promise.all(STORES.map(s => db.all(s)));
  const exps = includeExports ? allExports : [];
  const sById = new Map(series.map(s => [s.id, s]));
  const eById = new Map(episodes.map(e => [e.id, e]));
  const label = (epId) => {
    const e = eById.get(epId);
    if (!e) return '';
    return `${sById.get(e.seriesId)?.name || '?'} · S${e.season} E${e.number}`;
  };
  const problems = [];
  const mediaIds = new Set(media.map(m => String(m.id)));
  for (const e of episodes) {
    for (const ref of mediaRefs(e)) if (!mediaIds.has(ref)) problems.push({ type: 'missingRecord', name: ref, where: label(e.id) });
  }
  const items = [];
  const check = async (folder, name, rec, kind, path) => {
    let f = null;
    try { f = await files.get(folder, name); } catch {}
    if (!f) { problems.push({ type: 'missingFile', name: rec.name || name, where: label(rec.episodeId) }); return; }
    if (typeof rec.size === 'number' && f.size !== rec.size) { problems.push({ type: 'sizeMismatch', name: rec.name || name, where: label(rec.episodeId) }); return; }
    items.push({ path, kind, id: rec.id, name: rec.name || name, blob: f });
  };
  for (const m of media) await check('media', m.id, m, 'media', 'media/' + m.id);
  for (const x of exps) await check('exports', x.id + '.mp4', x, 'export', 'exports/' + x.id + '.mp4');
  const totalBytes = items.reduce((n, it) => n + it.blob.size, 0);
  return {
    data: { series, episodes, media, exports: exps }, items, problems, totalBytes, includeExports,
    counts: { series: series.length, episodes: episodes.length, media: media.length, exports: exps.length },
  };
}

// Writes the backup file inside the app, then checks it completely.
// onProgress({ phase: 'write' | 'verify', done, total })   (bytes)
// Returns the saved list entry { id, name, size, createdAt, verified, counts, includesExports }
export async function runBackup(plan, { onProgress, signal } = {}) {
  if (plan.problems.length) throw new BackupError('incomplete', plan.problems);
  const id = uid(), created = new Date();
  const fname = id + '.feyton';
  const total = plan.totalBytes * 2 || 1;
  let done = 0;
  const tick = (phase) => (n) => { done += n; onProgress && onProgress({ phase, done, total }); };

  const writer = await FileWriter.open(FOLDER, fname);
  let manifestBytes;
  try {
    const zw = new ZipWriter({ write: (u8, at) => writer.write(u8, at) }, { now: created });
    const fileList = [];
    for (const it of plan.items) {
      abortCheck(signal);
      let h;
      try { h = await zw.addBlob(it.path, it.blob, { signal, onBytes: tick('write') }); }
      catch (e) { throw readError(e) || new BackupError('readFailed', it.name); }
      if (h.size !== it.blob.size) throw new BackupError('readFailed', it.name);
      fileList.push({ path: it.path, kind: it.kind, id: it.id, size: h.size, crc32: h.crc32, sha256: h.sha256, chunks: h.chunks });
    }
    const manifest = {
      format: FORMAT, formatVersion: FORMAT_VERSION,
      app: { name: 'STUDIO FEYTON', version: APP_VERSION },
      createdAt: created.getTime(),
      timelineVersion: TIMELINE_VERSION,
      schemaMax: Math.max(TIMELINE_VERSION, ...plan.data.episodes.map(timelineVersion)),
      hashChunk: HASH_CHUNK,
      includesExports: plan.includeExports,
      counts: plan.counts,
      data: plan.data,
      files: fileList,
    };
    manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
    await zw.addBytes(MANIFEST, manifestBytes);
    await zw.finish();
    await writer.close();
  } catch (e) {
    await writer.abort();
    throw readError(e) || e;
  }

  // Read the whole file again: it is "verified" only if every hash matches.
  try {
    const file = await files.get(FOLDER, fname);
    await verifyBackup(file, { expectManifest: manifestBytes, signal, onBytes: tick('verify') });
    const rec = { id, name: backupFileName(created), size: file.size, createdAt: created.getTime(), verified: true, counts: plan.counts, includesExports: plan.includeExports, totalBytes: plan.totalBytes };
    saveList([...listBackups(), rec]);
    return rec;
  } catch (e) {
    await files.remove(FOLDER, fname);
    throw e;
  }
}

// ---------- reading a backup ----------
function checkManifest(m) {
  if (!m || typeof m !== 'object' || m.format !== FORMAT) throw new BackupError('notBackup');
  if (!Number.isInteger(m.formatVersion) || m.formatVersion < 1) throw new BackupError('notBackup');
  if (m.formatVersion > FORMAT_VERSION) throw new BackupError('tooNew');
  if (Number(m.schemaMax) > TIMELINE_VERSION) throw new BackupError('tooNew');
  const d = m.data;
  if (!d || STORES.some(s => !Array.isArray(d[s])) || !Array.isArray(m.files)) throw new BackupError('damaged', 'manifest');
  for (const s of STORES) {
    const ids = d[s].map(r => r && r.id);
    if (ids.some(x => x == null) || new Set(ids).size !== ids.length) throw new BackupError('damaged', s);
  }
  const paths = new Map(m.files.map(f => [f.path, f]));
  if (paths.size !== m.files.length) throw new BackupError('damaged', 'files');
  for (const f of m.files) {
    if (!f || typeof f.path !== 'string' || !Number.isFinite(f.size) || !Array.isArray(f.chunks) || typeof f.sha256 !== 'string') throw new BackupError('damaged', 'files');
  }
  const seriesIds = new Set(d.series.map(s => s.id));
  const epIds = new Set(d.episodes.map(e => e.id));
  const mediaIds = new Set(d.media.map(x => String(x.id)));
  for (const e of d.episodes) {
    if (!seriesIds.has(e.seriesId)) throw new BackupError('damaged', 'episode ' + e.id);
    for (const ref of mediaRefs(e)) if (!mediaIds.has(ref)) throw new BackupError('damaged', 'media ' + ref);
    if (timelineVersion(e) > TIMELINE_VERSION) throw new BackupError('tooNew');
  }
  for (const x of d.media) {
    if (!epIds.has(x.episodeId)) throw new BackupError('damaged', 'media ' + x.id);
    const f = paths.get('media/' + x.id);
    if (!f || f.kind !== 'media' || String(f.id) !== String(x.id)) throw new BackupError('damaged', 'media/' + x.id);
  }
  for (const x of d.exports) {
    if (!epIds.has(x.episodeId)) throw new BackupError('damaged', 'export ' + x.id);
    const f = paths.get('exports/' + x.id + '.mp4');
    if (!f || f.kind !== 'export') throw new BackupError('damaged', 'exports/' + x.id);
  }
  if (m.files.length !== d.media.length + d.exports.length) throw new BackupError('damaged', 'files');
}

// Opens a .feyton file and checks its structure (fast: no full read of the videos).
// Returns { manifest, entries, totalBytes }
export async function inspectBackup(file) {
  let entries;
  try { entries = await readZip(file); }
  catch (e) { throw new BackupError(e instanceof ZipError && e.code === 'notZip' ? 'notBackup' : 'damaged'); }
  const me = entries.get(MANIFEST);
  if (!me) throw new BackupError('notBackup');
  let bytes, manifest;
  try { bytes = new Uint8Array(await (await entryBlob(file, me)).arrayBuffer()); }
  catch { throw new BackupError('damaged', MANIFEST); }
  if (crc32(bytes) !== me.crc) throw new BackupError('damaged', MANIFEST);
  try { manifest = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new BackupError('notBackup'); }
  checkManifest(manifest);
  for (const f of manifest.files) {
    const e = entries.get(f.path);
    if (!e || e.size !== f.size || e.crc !== f.crc32) throw new BackupError('damaged', f.path);
  }
  if (entries.size !== manifest.files.length + 1) throw new BackupError('damaged', 'entries');
  return { manifest, entries, bytes, totalBytes: manifest.files.reduce((n, f) => n + f.size, 0) };
}

// Full check of a backup file: structure + every byte of every file.
export async function verifyBackup(file, { expectManifest, onBytes, signal } = {}) {
  const r = await inspectBackup(file);
  if (expectManifest && (expectManifest.length !== r.bytes.length || expectManifest.some((b, i) => b !== r.bytes[i]))) throw new BackupError('damaged', MANIFEST);
  for (const f of r.manifest.files) {
    abortCheck(signal);
    let h;
    try { h = await hashBlob(await entryBlob(file, r.entries.get(f.path)), { signal, onBytes }); }
    catch (e) { throw readError(e) || new BackupError('damaged', f.path); }
    if (!sameHashes(h, f)) throw new BackupError('damaged', f.path);
  }
  return r;
}

// ---------- restore ----------
// Copies everything from a checked backup (inspectBackup) as NEW series/episodes/media.
// onProgress({ phase: 'copy' | 'verify', done, total })
// Returns { series, episodes, media, exports, files, bytes, seriesNames }
export async function restoreBackup(file, inspected, { onProgress, signal, now = new Date() } = {}) {
  const { manifest, entries, totalBytes } = inspected;
  const st = await storageInfo();
  const need = Math.ceil(totalBytes * 1.1);
  if (st.quota && st.quota - st.usage < need) throw new BackupError('noSpace', { need, free: Math.max(0, st.quota - st.usage) });

  return withFilesLock(async () => {
    const d = manifest.data;
    // New ids for everything: a restore never replaces existing data.
    const map = new Map();
    const taken = new Set();
    for (const s of STORES) for (const r of await db.all(s)) taken.add(String(r.id));
    const fresh = () => { let x; do { x = uid(); } while (taken.has(x)); taken.add(x); return x; };
    for (const s of STORES) for (const r of d[s]) map.set(s + ':' + r.id, fresh());
    const nid = (store, old) => map.get(store + ':' + old);
    const mediaMap = new Map(d.media.map(m => [String(m.id), nid('media', m.id)]));

    const total = totalBytes * 2 || 1;
    let done = 0;
    const tick = (phase) => (n) => { done += n; onProgress && onProgress({ phase, done, total }); };
    const written = [];
    try {
      for (const f of manifest.files) {
        abortCheck(signal);
        const store = f.kind === 'media' ? 'media' : 'exports';
        const newId = nid(store, f.id);
        if (!newId) throw new BackupError('damaged', f.path);
        const folder = store, newName = store === 'media' ? newId : newId + '.mp4';
        const src = await entryBlob(file, entries.get(f.path));
        const w = await FileWriter.open(folder, newName);
        written.push([folder, newName]);
        let h;
        try {
          h = await hashBlob(src, { signal, onBytes: tick('copy'), onPiece: (u8, off) => w.write(u8, off) });
          await w.close();
        } catch (e) {
          await w.abort();
          throw readError(e) || new BackupError('damaged', f.path);
        }
        if (!sameHashes(h, f)) throw new BackupError('damaged', f.path);
        // Read back what was written on the phone.
        const back = await hashBlob(await files.get(folder, newName), { signal, onBytes: tick('verify') });
        if (!sameHashes(back, f)) throw new BackupError('writeCheck', f.path);
      }
      const at = now.getTime();
      const stamp = `${two(now.getDate())}/${two(now.getMonth() + 1)}`;
      const recs = {
        series: d.series.map(s => ({ ...s, id: nid('series', s.id), name: `${s.name} (restore ${stamp})`, restoredFrom: s.id, restoredAt: at })),
        episodes: d.episodes.map(e => ({ ...remapMediaIds(e, mediaMap), id: nid('episodes', e.id), seriesId: nid('series', e.seriesId), restoredFrom: e.id, restoredAt: at })),
        media: d.media.map(m => ({ ...m, id: nid('media', m.id), episodeId: nid('episodes', m.episodeId), restoredFrom: m.id, restoredAt: at })),
        exports: d.exports.map(x => ({ ...x, id: nid('exports', x.id), episodeId: nid('episodes', x.episodeId), restoredFrom: x.id, restoredAt: at })),
      };
      await putAllAtomic(recs);
      return {
        series: recs.series.length, episodes: recs.episodes.length, media: recs.media.length, exports: recs.exports.length,
        files: manifest.files.length, bytes: totalBytes, seriesNames: recs.series.map(s => s.name),
      };
    } catch (e) {
      for (const [folder, name] of written) await files.remove(folder, name);
      throw e;
    }
  });
}
