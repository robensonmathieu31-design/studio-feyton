// Upgrade test: a project made with the Stage 1 app must open, play, edit and export
// unchanged in the new version (timeline version 2), and an older app copy must still
// open it afterwards.
// The old version is taken from git (OLD_REF, default 5d53bf3 = last Stage 1 format)
// and both versions are served on the SAME address, so they share the phone storage.
// Run: node upgrade.js   (needs git, python3, ffprobe; uses port 8093 by default)
const { chromium, devices } = require('playwright');
const { spawn, execSync } = require('child_process');
const fs = require('fs'), path = require('path');
const M = (process.env.MEDIA_DIR || path.join(__dirname, 'test-media')) + '/';
const OUT = process.env.OUT_DIR || path.join(__dirname, 'test-output');
const OLD_REF = process.env.OLD_REF || '5d53bf3';
const PORT = +(process.env.UPGRADE_PORT || 8093);
const APP = `http://localhost:${PORT}`;
const NEW_DIR = path.join(__dirname, '..');
const OLD_DIR = path.join(OUT, 'old-app');
const PROF = path.join(OUT, 'upgrade-profile');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, info = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  (' + info + ')' : ''}`); };

let server = null;
const errsAll = [];
async function serve(dir) {
  if (server) { server.kill(); await new Promise(r => server.once('exit', r)); }
  server = spawn('python3', [path.join(__dirname, 'serve-nocache.py'), String(PORT), dir], { stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await fetch(APP + '/'); return; } catch { await sleep(100); } }
  throw new Error('server did not start');
}
const readDB = (p) => p.evaluate(async () => {
  const db = await new Promise(r => { const q = indexedDB.open('studio-feyton'); q.onsuccess = () => r(q.result); });
  const all = (s) => new Promise(r => { const q = db.transaction(s).objectStore(s).getAll(); q.onsuccess = () => r(q.result); });
  const root = await navigator.storage.getDirectory(); const f = {};
  for (const n of ['media', 'exports']) { const d = await root.getDirectoryHandle(n, { create: true }); f[n] = {}; for await (const [k, h] of d.entries()) f[n][k] = (await h.getFile()).size; }
  const out = { episodes: await all('episodes'), media: await all('media'), exports: await all('exports'), files: f };
  db.close();
  return out;
});
const v1 = (clips) => clips.map(c => ({ id: c.id, mediaId: c.mediaId, in: c.in, out: c.out }));
async function openEpisode(p) {
  await p.goto(APP + '/'); await p.waitForSelector('[data-series]'); await p.click('[data-series]');
  await p.waitForSelector('[data-ep]'); await p.click('[data-ep]'); await p.waitForSelector('[data-el=tools]');
  await p.waitForFunction(() => document.querySelectorAll('.clip').length > 0, null, { timeout: 30000 }); await sleep(600);
}
async function exportAndSave(p, file) {
  await p.click('[data-act=export]');
  await p.click('.sheet [data-group=quality] [data-v="720"]');
  await p.click('.sheet [data-a=start]');
  await p.waitForSelector('text=Videyo a pare', { timeout: 180000 });
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('.sheet [data-a=dl]')]);
  await dl.saveAs(file);
  await p.click('.sheet [data-a=close]');
}
const probe = (f) => { try { return execSync(`ffprobe -v error -show_entries stream=codec_name,width,height,duration -of compact "${f}"`).toString().trim().replace(/\n/g, ' '); } catch (e) { return 'ffprobe failed'; } };
const scrollTo = (p, t) => p.evaluate((t) => { const s = document.querySelector('[data-el=scroll]'); const inner = document.querySelector('[data-el=inner]');
  const total = parseFloat(document.querySelector('[data-el=tc]').innerText.split('/')[1].split(':').reduce((a, b) => a * 60 + +b, 0));
  s.scrollLeft = (inner.scrollWidth - s.clientWidth) * (t / total); }, t);

(async () => {
  fs.rmSync(PROF, { recursive: true, force: true });
  fs.rmSync(OLD_DIR, { recursive: true, force: true }); fs.mkdirSync(OLD_DIR, { recursive: true });
  execSync(`git -C "${NEW_DIR}" archive ${OLD_REF} | tar -x -C "${OLD_DIR}"`);
  // Service worker off: this test is about the project data. App updates are tested in sw-update.js.
  const launch = () => chromium.launchPersistentContext(PROF, { ...devices['Pixel 7'], deviceScaleFactor: 1, acceptDownloads: true, serviceWorkers: 'block' });
  const errs = errsAll;
  const watch = (p) => { p.on('response', r => { if (r.status() >= 400) errsAll.push('HTTP ' + r.status() + ' ' + r.url()); }); p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); }); };

  // ---------- 1. Stage 1 app: make a project ----------
  await serve(OLD_DIR);
  let ctx = await launch(); let p = ctx.pages()[0] || await ctx.newPage(); watch(p);
  await p.goto(APP + '/'); await p.waitForSelector('.fab');
  await p.click('.fab'); await p.fill('input[name=name]', 'Lakay Manman'); await p.click('form button[type=submit]');
  await p.waitForSelector('text=Nouvo epizòd'); await p.click('.fab'); await p.fill('input[name=title]', 'Sekrè a'); await p.click('form button[type=submit]');
  await p.waitForSelector('[data-el=tools]');
  await p.setInputFiles('input[type=file]', [M + 'scene1.mp4', M + 'scene2.webm', M + 'scene3-noaudio.mp4']);
  await p.waitForFunction(() => document.querySelectorAll('.clip').length === 3, null, { timeout: 60000 }); await sleep(800);
  await scrollTo(p, 4); await sleep(400); await p.click('[data-tool=split]'); await sleep(300);   // 4 clips
  await p.click('[data-tool=right]'); await sleep(300);                                            // change the order
  await p.click('[data-tool=deselect]'); await sleep(300);
  await exportAndSave(p, path.join(OUT, 'upgrade-old.mp4'));
  const before = await readDB(p);
  const ep0 = before.episodes[0];
  check('1 Stage 1 app saved the old format', ep0 && ep0.timeline.version === undefined && ep0.timeline.clips.length === 4, JSON.stringify(ep0 && ep0.timeline).slice(0, 80));
  await ctx.close();

  // ---------- 2. New app, same storage ----------
  await serve(NEW_DIR);
  ctx = await launch(); p = ctx.pages()[0] || await ctx.newPage(); watch(p);
  await openEpisode(p);
  let now = await readDB(p);
  let ep = now.episodes[0];
  check('2 new code is running (project upgraded to version 2)', ep.timeline.version === 2, 'version=' + ep.timeline.version);
  check('3 same clips, same order, same in/out', JSON.stringify(v1(ep.timeline.tracks[0].clips)) === JSON.stringify(v1(ep0.timeline.clips)));
  check('4 Stage 1 copy of the edit still saved', JSON.stringify(ep.timeline.clips) === JSON.stringify(v1(ep0.timeline.clips)));
  check('5 backup equals the Stage 1 timeline', JSON.stringify(ep.timelineV1Backup) === JSON.stringify(ep0.timeline));
  check('6 absolute positions follow the play order', ep.timeline.tracks[0].clips.every((c, i, a) => i === 0 ? c.start === 0 : Math.abs(c.start - (a[i - 1].start + a[i - 1].out - a[i - 1].in)) < 1e-9));
  check('7 music and voice tracks prepared (empty)', ep.timeline.tracks.length === 3 && ep.timeline.tracks.slice(1).every(t => t.kind === 'audio' && !t.clips.length));
  const sameFields = ['id', 'seriesId', 'season', 'number', 'title', 'aspect', 'fit', 'duration', 'createdAt'].every(k => JSON.stringify(ep[k]) === JSON.stringify(ep0[k]));
  check('8 other episode fields unchanged', sameFields);
  check('9 imported videos untouched (records and files, same sizes)', JSON.stringify(now.media) === JSON.stringify(before.media) && JSON.stringify(now.files.media) === JSON.stringify(before.files.media));
  check('10 old export still listed and its file kept', now.exports.length === 1 && JSON.stringify(now.files.exports) === JSON.stringify(before.files.exports));
  const uiClips = await p.locator('.clip').count();
  const tc = await p.locator('[data-el=tc]').innerText();
  check('11 editor shows the same edit', uiClips === 4, `${uiClips} clips, ${tc}`);
  // play
  await p.click('[data-act=play]'); await sleep(2000); const tcPlay = await p.locator('[data-el=tc]').innerText(); await p.click('[data-act=play]');
  check('12 preview plays', !/^0:00\.0/.test(tcPlay), tcPlay);
  // edit: split + undo + split again
  await scrollTo(p, 14); await sleep(400); await p.click('[data-tool=split]'); await sleep(300);
  await p.click('[data-act=undo]'); await sleep(300); await p.click('[data-act=redo]'); await sleep(900);
  now = await readDB(p); ep = now.episodes[0];
  check('13 editing works and saves version 2', ep.timeline.version === 2 && ep.timeline.tracks[0].clips.length === 5 && ep.timeline.clips.length === 5);
  check('14 backup not changed by editing', JSON.stringify(ep.timelineV1Backup) === JSON.stringify(ep0.timeline));
  const editedV1 = JSON.stringify(ep.timeline.clips);
  // export with new code
  await p.click('[data-tool=deselect]').catch(() => {});
  await exportAndSave(p, path.join(OUT, 'upgrade-new.mp4'));
  const pr = probe(path.join(OUT, 'upgrade-new.mp4'));
  check('15 export after upgrade is a valid MP4', /h264/.test(pr) && /aac|opus/.test(pr), pr);
  // the old export still downloads
  await p.click('[data-act=export]');
  const [dlOld] = await Promise.all([p.waitForEvent('download'), p.locator('.sheet [data-dl]').last().click()]);
  await dlOld.saveAs(path.join(OUT, 'upgrade-old-again.mp4'));
  check('16 export made by the Stage 1 app still downloads', fs.statSync(path.join(OUT, 'upgrade-old-again.mp4')).size === fs.statSync(path.join(OUT, 'upgrade-old.mp4')).size);
  await p.click('.sheet [data-a=close]');
  await ctx.close();

  // ---------- 3. Older app copy opens the upgraded project ----------
  await serve(OLD_DIR);
  ctx = await launch(); p = ctx.pages()[0] || await ctx.newPage(); watch(p);
  await openEpisode(p);
  const oldUi = await p.locator('.clip').count();
  check('17 older app copy still shows the same edit', oldUi === 5, oldUi + ' clips');
  // the old app edits and saves (only the Stage 1 format)
  await p.click('.clip >> nth=0'); await sleep(200); await p.click('[data-tool=delete]'); await sleep(900);
  now = await readDB(p); const epOld = now.episodes[0];
  await ctx.close();

  // ---------- 4. Back to the new app ----------
  await serve(NEW_DIR);
  ctx = await launch(); p = ctx.pages()[0] || await ctx.newPage(); watch(p);
  await openEpisode(p);
  now = await readDB(p); ep = now.episodes[0];
  check('18 edit made in the older copy is kept after upgrading again', ep.timeline.version === 2 && JSON.stringify(ep.timeline.clips) === JSON.stringify(v1(epOld.timeline.clips)) && ep.timeline.clips.length === 4);
  check('19 original Stage 1 backup still kept', JSON.stringify(ep.timelineV1Backup) === JSON.stringify(ep0.timeline));
  check('20 imported videos still untouched', JSON.stringify(now.files.media) === JSON.stringify(before.files.media));
  void editedV1;
  await ctx.close();
  server.kill();

  check('no page errors', errs.length === 0, errs.join(' | '));
  console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch(e => { console.error('FAILED', e); console.error('PAGE ERRORS:', errsAll.join(' | ')); server && server.kill(); process.exit(1); });
