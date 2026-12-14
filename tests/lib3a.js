// Shared helpers for the Part 3A browser tests (backup.js, restore-bad.js, protect.js, old-copy.js).
const path = require('path');
const fs = require('fs');

const M = (process.env.MEDIA_DIR || path.join(__dirname, 'test-media')) + '/';
const OUT = process.env.OUT_DIR || path.join(__dirname, 'test-output');
const APP = process.env.APP_URL || 'http://localhost:8080';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function checker() {
  const results = [];
  const check = (name, ok, info = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  (' + info + ')' : ''}`); return !!ok; };
  const summary = () => { const n = results.filter(Boolean).length; console.log(`\n${n}/${results.length} checks passed`); return n === results.length; };
  return { check, summary };
}

// Everything the app stores: database records, every file with its SHA-256, backup list.
const snapshot = (p) => p.evaluate(async () => {
  const db = await new Promise((r, j) => { const q = indexedDB.open('studio-feyton'); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error); });
  const all = (s) => new Promise(r => { const q = db.transaction(s).objectStore(s).getAll(); q.onsuccess = () => r(q.result); });
  const out = {};
  for (const s of ['series', 'episodes', 'media', 'exports']) out[s] = await all(s);
  db.close();
  const root = await navigator.storage.getDirectory();
  out.files = {};
  for (const n of ['media', 'exports', 'backups']) {
    const d = await root.getDirectoryHandle(n, { create: true });
    for await (const [k, h] of d.entries()) {
      if (h.kind !== 'file') continue;
      const f = await h.getFile();
      let sha = '';
      if (f.size < 600e6) sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await f.arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join('');
      out.files[n + '/' + k] = { size: f.size, sha256: sha };
    }
  }
  out.backupList = JSON.parse(localStorage.getItem('sf.backups') || '[]');
  return out;
});

// Stable JSON for comparisons (keys sorted).
function stable(x) {
  if (Array.isArray(x)) return '[' + x.map(stable).join(',') + ']';
  if (x && typeof x === 'object') return '{' + Object.keys(x).sort().map(k => JSON.stringify(k) + ':' + stable(x[k])).join(',') + '}';
  return JSON.stringify(x);
}
const byId = (list) => Object.fromEntries(list.map(r => [r.id, r]));

// Same projects and same files (records compared exactly, files by size + SHA-256).
function sameData(a, b, { files = ['media/', 'exports/'] } = {}) {
  const diffs = [];
  for (const s of ['series', 'episodes', 'media', 'exports']) {
    if (stable(byId(a[s])) !== stable(byId(b[s]))) diffs.push(s);
  }
  const pick = (f) => Object.fromEntries(Object.entries(f).filter(([k]) => files.some(p => k.startsWith(p))));
  if (stable(pick(a.files)) !== stable(pick(b.files))) diffs.push('files');
  return diffs;
}

async function newSeries(p, name) {
  await p.goto(APP + '/#/');
  await p.waitForSelector('.fab');
  await p.click('.fab');
  await p.fill('input[name=name]', name);
  await p.click('form button[type=submit]');
  await p.waitForSelector('text=Nouvo epizòd');
  return p.evaluate(() => location.hash.split('/')[2]);
}

// Adds an episode to the open series screen and imports the files. Returns the episode id.
async function newEpisode(p, { title, aspect = '16:9', files }) {
  await p.click('.fab');
  await p.fill('input[name=title]', title);
  if (aspect === '9:16') await p.click('.sheet [data-group=aspect] [data-v="9:16"]');
  await p.click('form button[type=submit]');
  await p.waitForSelector('[data-el=tools]');
  const id = await p.evaluate(() => location.hash.split('/')[2]);
  await p.setInputFiles('input[type=file][accept="video/*"]', files.map(f => M + f));
  await p.waitForFunction((n) => document.querySelectorAll('.clip').length === n, files.length, { timeout: 120000 });
  await sleep(700);
  return id;
}

async function splitAt(p, fraction) {
  await p.evaluate((fr) => { const s = document.querySelector('[data-el=scroll]'); const inner = document.querySelector('[data-el=inner]'); s.scrollLeft = (inner.scrollWidth - s.clientWidth) * fr; }, fraction);
  await sleep(600);
  await p.click('[data-tool=split]');
  await sleep(500);
  await p.click('[data-tool=deselect]').catch(() => {});
  await sleep(300);
}

async function backToSeries(p) {
  await p.click('[data-act=back]');
  await p.waitForSelector('.fab');
  await sleep(300);
}

// Puts a music file on the music track (a1) of an episode, the way Step 4 will store it.
// (Part 3A has no music button yet: this writes the data directly.)
async function addMusic(p, epId, file = 'music.m4a', { start = 2, volume = 0.7 } = {}) {
  return p.evaluate(async ({ epId, url, start, volume, file }) => {
    const buf = await (await fetch(url)).arrayBuffer();
    const id = 'mu' + Date.now().toString(36);
    const root = await navigator.storage.getDirectory();
    const d = await root.getDirectoryHandle('media', { create: true });
    const w = await (await d.getFileHandle(id, { create: true })).createWritable();
    await w.write(buf); await w.close();
    const db = await new Promise(r => { const q = indexedDB.open('studio-feyton'); q.onsuccess = () => r(q.result); });
    const get = (s, k) => new Promise(r => { const q = db.transaction(s).objectStore(s).get(k); q.onsuccess = () => r(q.result); });
    const put = (s, v) => new Promise((r, j) => { const t = db.transaction(s, 'readwrite'); t.objectStore(s).put(v); t.oncomplete = r; t.onerror = () => j(t.error); });
    await put('media', { id, episodeId: epId, name: file, size: buf.byteLength, duration: 12, width: 0, height: 0, hasAudio: true, hasVideo: false, thumbs: [], createdAt: Date.now() });
    const ep = await get('episodes', epId);
    const music = ep.timeline.tracks.find(t => t.id === 'a1');
    music.clips.push({ id: 'mclip1', mediaId: id, in: 0, out: 12, start, volume, fadeIn: 1 });
    await put('episodes', ep);
    db.close();
    return id;
  }, { epId, url: APP + '/tests/test-media/' + file, start, volume, file });
}

async function openSettings(p) {
  // via the home screen, so any open sheet is closed and the screen is drawn fresh
  await p.goto(APP + '/#/');
  await p.waitForSelector('[data-act=settings]');
  await p.click('[data-act=settings]');
  await p.waitForSelector('[data-a=backup]');
}

// Makes a full backup from Settings. Returns { text, file } (file = saved download path) or { text } on refusal.
async function makeBackup(p, { includeExports = false, saveAs, start = true } = {}) {
  await openSettings(p);
  const box = await p.$('[data-x=exp]');
  if ((await box.isChecked()) !== includeExports) await box.click();
  await p.click('[data-a=backup]');
  await p.waitForSelector('.sheet [data-a=go], .sheet .warn, .sheet [data-x=problems]', { timeout: 120000 });
  if (!start || !(await p.$('.sheet [data-a=go]'))) return { text: await p.textContent('.sheet') };
  await p.click('.sheet [data-a=go]');
  await p.waitForSelector('.sheet [data-x=result]', { timeout: 600000 });
  const text = await p.textContent('.sheet');
  if (!saveAs || !(await p.$('.sheet [data-a=dl]'))) return { text };
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('.sheet [data-a=dl]')]);
  await dl.saveAs(saveAs);
  return { text, file: saveAs, name: dl.suggestedFilename() };
}

// Restores a .feyton file from Settings. Returns the text of the result.
async function restore(p, file, { start = true } = {}) {
  await openSettings(p);
  await p.setInputFiles('input[type=file][data-x=file]', file);
  await p.waitForSelector('.sheet [data-a=go], .sheet [data-x=result], .sheet [data-x=nospace]', { timeout: 120000 });
  if (!start || !(await p.$('.sheet [data-a=go]'))) return await p.textContent('.sheet');
  await p.click('.sheet [data-a=go]');
  await p.waitForSelector('.sheet [data-x=result]', { timeout: 600000 });
  return await p.textContent('.sheet');
}

// A fresh "phone": its own browser profile on disk (like a real phone, storage is on disk,
// not in memory as in a private window). Returns { ctx, page }.
async function phone(name, { init, options = {} } = {}) {
  const { chromium, devices } = require('playwright');
  const dir = path.join(OUT, 'profiles', name);
  fs.rmSync(dir, { recursive: true, force: true });
  const ctx = await chromium.launchPersistentContext(dir, { ...devices['Pixel 7'], deviceScaleFactor: 1, acceptDownloads: true, args: ['--autoplay-policy=no-user-gesture-required'], ...options });
  if (init) await ctx.addInitScript(init);
  const page = ctx.pages()[0] || await ctx.newPage();
  return { ctx, page };
}

module.exports = { phone, M, OUT, APP, sleep, checker, snapshot, stable, byId, sameData, newSeries, newEpisode, splitAt, backToSeries, addMusic, openSettings, makeBackup, restore };
