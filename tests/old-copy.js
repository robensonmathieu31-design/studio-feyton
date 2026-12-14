// Part 3A test (A13): data made by this version (restored copies, music track, backups,
// settings) is opened, edited and saved by the PREVIOUS app (8d965c0 = the version on the
// phone now) without losing anything, and this version opens it again afterwards.
// Part 3A does not change any data version, so the old app must work exactly as before.
// Both versions are served on the SAME address, so they share the same storage.
// Run: node old-copy.js   (needs git, python3; port 8094 by default)
const { spawn, execSync } = require('child_process');
const fs = require('fs'), path = require('path');
const L = require('./lib3a');
const { check, summary } = L.checker();

const OLD_REF = process.env.OLD_REF || '8d965c0';
const PORT = +(process.env.OLDCOPY_PORT || 8094);
const APP = `http://localhost:${PORT}`; // full addresses are used below (not the lib3a default)
const NEW_DIR = path.join(__dirname, '..');
const OLD_DIR = path.join(L.OUT, 'old-copy-app');

let server = null;
async function serve(dir) {
  if (server) { server.kill(); await new Promise(r => server.once('exit', r)); }
  server = spawn('python3', [path.join(__dirname, 'serve-nocache.py'), String(PORT), dir], { stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await fetch(APP + '/'); return; } catch { await L.sleep(100); } }
  throw new Error('server did not start');
}
const epRecord = (p, id) => p.evaluate(async (id) => {
  const db = await new Promise(r => { const q = indexedDB.open('studio-feyton'); q.onsuccess = () => r(q.result); });
  const v = await new Promise(r => { const q = db.transaction('episodes').objectStore('episodes').get(id); q.onsuccess = () => r(q.result); });
  db.close(); return v;
}, id);

(async () => {
  fs.rmSync(OLD_DIR, { recursive: true, force: true });
  fs.mkdirSync(OLD_DIR, { recursive: true });
  execSync(`git -C "${NEW_DIR}" archive ${OLD_REF} | tar -x -C "${OLD_DIR}"`);
  const errors = [];
  const { ctx, page: p } = await L.phone('old-copy', { options: { serviceWorkers: 'block' } });
  p.on('pageerror', e => errors.push(e.message));

  // ---------- this version: projects, music track, backup, restored copy ----------
  await serve(NEW_DIR);
  await p.goto(APP + '/#/');
  await p.waitForSelector('.fab');
  await p.click('.fab'); await p.fill('input[name=name]', 'Ansyen'); await p.click('form button[type=submit]');
  await p.waitForSelector('text=Nouvo epizòd');
  await p.click('.fab'); await p.fill('input[name=title]', 'E1'); await p.click('form button[type=submit]');
  await p.waitForSelector('[data-el=tools]');
  const ep = await p.evaluate(() => location.hash.split('/')[2]);
  await p.setInputFiles('input[type=file][accept="video/*"]', [L.M + 'scene1.mp4', L.M + 'scene3-noaudio.mp4']);
  await p.waitForFunction(() => document.querySelectorAll('.clip').length === 2, null, { timeout: 60000 });
  await L.sleep(800);
  await p.click('[data-act=back]'); await p.waitForSelector('.fab');
  await p.evaluate(async ({ ep, url }) => {
    const buf = await (await fetch(url)).arrayBuffer();
    const id = 'mu1';
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('media', { create: true });
    const w = await (await d.getFileHandle(id, { create: true })).createWritable(); await w.write(buf); await w.close();
    const db = await new Promise(r => { const q = indexedDB.open('studio-feyton'); q.onsuccess = () => r(q.result); });
    const put = (s, v) => new Promise(r => { const t = db.transaction(s, 'readwrite'); t.objectStore(s).put(v); t.oncomplete = r; });
    const e = await new Promise(r => { const q = db.transaction('episodes').objectStore('episodes').get(ep); q.onsuccess = () => r(q.result); });
    await put('media', { id, episodeId: ep, name: 'music.m4a', size: buf.byteLength, duration: 12, thumbs: [], createdAt: Date.now() });
    e.timeline.tracks.find(t => t.id === 'a1').clips.push({ id: 'mc', mediaId: id, in: 0, out: 12, start: 1, volume: 0.5 });
    await put('episodes', e); db.close();
  }, { ep, url: APP + '/tests/test-media/music.m4a' });
  // backup + restore (makes records with restoredFrom, a backup file, settings keys)
  await p.goto(APP + '/#/settings'); await p.waitForSelector('[data-a=backup]');
  await p.click('[data-x=exp]'); // a setting change
  await p.click('[data-a=backup]'); await p.waitForSelector('.sheet [data-a=go]'); await p.click('.sheet [data-a=go]');
  await p.waitForSelector('.sheet [data-x=result]', { timeout: 120000 });
  const bk = path.join(L.OUT, 'old-copy.feyton');
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('.sheet [data-a=dl]')]);
  await dl.saveAs(bk);
  await p.goto(APP + '/#/'); await p.goto(APP + '/#/settings'); await p.waitForSelector('[data-a=restore]');
  await p.setInputFiles('input[type=file][data-x=file]', bk);
  await p.waitForSelector('.sheet [data-a=go]'); await p.click('.sheet [data-a=go]');
  await p.waitForSelector('.sheet [data-x=result]', { timeout: 120000 });
  const s0 = await L.snapshot(p);
  const rep = s0.episodes.find(e => e.restoredFrom === ep);
  check('set-up with this version: original + restored copy, music track, backup file', !!rep && s0.series.length === 2 && Object.keys(s0.files).some(k => k.startsWith('backups/')));
  const vBefore = rep.timeline.version;

  // ---------- previous app (8d965c0) on the same data ----------
  await serve(OLD_DIR);
  await p.goto(APP + '/#/');
  await p.waitForSelector('.fab');
  await L.sleep(4000); // its start-up cleanup runs after 3 s
  const names = await p.$$eval('.card .t1', x => x.map(e => e.textContent));
  check('old app: home lists both series (original and restored copy)', names.length === 2 && names.some(n => /restore/.test(n)), names.join(' | '));
  await p.goto(APP + '/#/ep/' + rep.id);
  await p.waitForSelector('.clip');
  await L.sleep(800);
  check('old app: restored episode opens with its 2 clips, not read-only', (await p.$$eval('.clip', x => x.length)) === 2 && !/Lekti|🔒/.test(await p.textContent('[data-el=save]')));
  await p.evaluate(() => { const s = document.querySelector('[data-el=scroll]'); const inner = document.querySelector('[data-el=inner]'); s.scrollLeft = (inner.scrollWidth - s.clientWidth) * 0.25; });
  await L.sleep(600); await p.click('[data-tool=split]'); await L.sleep(1200);
  await p.click('[data-act=back]'); await p.waitForSelector('.fab'); await L.sleep(300);
  const s1 = await L.snapshot(p);
  const r1 = s1.episodes.find(e => e.id === rep.id);
  check('old app: edit saved (3 clips), data version unchanged', r1.timeline.tracks[0].clips.length === 3 && r1.timeline.version === vBefore);
  check('old app: music clip kept on the music track', r1.timeline.tracks.find(t => t.id === 'a1').clips.length === 1);
  check('old app: restore marks kept on the record', r1.restoredFrom === ep);
  check('old app: no file removed (media, exports, backup file)', Object.keys(s0.files).every(k => s1.files[k] && s1.files[k].sha256 === s0.files[k].sha256), `${Object.keys(s1.files).length} files`);

  // ---------- this version again ----------
  await serve(NEW_DIR);
  await p.goto(APP + '/#/ep/' + rep.id);
  await p.waitForSelector('.clip');
  await L.sleep(800);
  check('this version again: episode opens with the 3 clips edited by the old app', (await p.$$eval('.clip', x => x.length)) === 3);
  await p.goto(APP + '/#/'); await p.goto(APP + '/#/settings'); await p.waitForSelector('[data-a=backup]');
  check('this version again: backup still listed, setting kept', (await p.$$('[data-bk]')).length === 1 && await p.isChecked('[data-x=exp]'));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  await ctx.close();
  server.kill();
  process.exit(summary() ? 0 : 1);
})().catch(e => { console.error('FAILED', e); if (server) server.kill(); process.exit(2); });
