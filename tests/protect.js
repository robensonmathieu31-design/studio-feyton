// Part 3A test: one tab at a time may change an episode (3A-3), and media used on another
// track or in a read-only episode is never removed (3A-9).
// Run: node protect.js
const L = require('./lib3a');
const { check, summary } = L.checker();

const epRecord = (p, id) => p.evaluate(async (id) => {
  const db = await new Promise(r => { const q = indexedDB.open('studio-feyton'); q.onsuccess = () => r(q.result); });
  const v = await new Promise(r => { const q = db.transaction('episodes').objectStore('episodes').get(id); q.onsuccess = () => r(q.result); });
  db.close(); return v;
}, id);
const fileExists = (p, id) => p.evaluate(async (id) => { try { await (await (await navigator.storage.getDirectory()).getDirectoryHandle('media')).getFileHandle(id); return true; } catch { return false; } }, id);
const toastText = (p) => p.textContent('#toast');
const saveState = (p) => p.textContent('[data-el=save]');
const mainCount = (ep) => ep.timeline.tracks[0].clips.length;

(async () => {
  const errors = [];
  const { ctx, page: a } = await L.phone('protect');
  a.on('pageerror', e => errors.push(e.message));
  await L.newSeries(a, 'Kadna');
  const ep = await L.newEpisode(a, { title: 'K', files: ['scene1.mp4', 'scene3-noaudio.mp4'] });
  await L.sleep(800);
  const url = L.APP + '/#/ep/' + ep;

  // Tab B opens the same episode while tab A has it.
  const b = await ctx.newPage();
  b.on('pageerror', e => errors.push(e.message));
  await b.goto(url);
  await b.waitForSelector('.clip');
  await L.sleep(500);
  check('second tab: told the episode is open elsewhere', /deja louvri nan yon lòt fenèt/.test(await toastText(b)));
  check('second tab: shows "Lekti sèlman"', /Lekti sèlman/.test(await saveState(b)), await saveState(b));
  const before = await epRecord(a, ep);
  await L.splitAt(b, 0.3);
  await L.sleep(1200);
  const afterB = await epRecord(a, ep);
  check('second tab: a cut is shown but NOT saved', (await b.$$eval('.clip', x => x.length)) === 3 && L.stable(afterB) === L.stable(before));
  check('first tab: still saves normally', await (async () => { await L.splitAt(a, 0.6); await L.sleep(1200); return mainCount(await epRecord(a, ep)) === 3; })());

  // Tab A leaves the episode: tab B is told it can reopen it.
  await a.click('[data-act=back]');
  await a.waitForSelector('.fab');
  await b.waitForFunction(() => /kite epizòd la/.test(document.getElementById('toast').textContent), null, { timeout: 10000 }).catch(() => {});
  check('second tab: told when the first tab leaves', /kite epizòd la/.test(await toastText(b)), await toastText(b));
  await b.reload();
  await b.waitForSelector('.clip');
  await L.sleep(600);
  check('second tab after reopening: can change the episode', !/Lekti sèlman/.test(await saveState(b)) && await (async () => { await L.splitAt(b, 0.85); await L.sleep(1200); return mainCount(await epRecord(b, ep)) === 4; })());

  // Media used on the music track cannot be removed from the media bin.
  const musicId = await L.addMusic(a, ep);
  await b.reload(); await b.waitForSelector('.clip'); await L.sleep(500);
  await b.click('[data-tool=media]');
  await b.waitForSelector(`[data-rm="${musicId}"]`);
  await b.click(`[data-rm="${musicId}"]`);
  await L.sleep(400);
  check('music in use on the music track: not removed, clear message', /sèvi sou yon lòt track/.test(await toastText(b)) && await fileExists(b, musicId) && (await epRecord(b, ep)).timeline.tracks.find(t => t.id === 'a1').clips.length === 1);

  // Read-only tab cannot remove media either.
  const c = await ctx.newPage();
  c.on('pageerror', e => errors.push(e.message));
  await c.goto(url); await c.waitForSelector('.clip'); await L.sleep(500);
  const vid = (await epRecord(c, ep)).timeline.tracks[0].clips[0].mediaId;
  await c.click('[data-tool=media]');
  await c.waitForSelector(`[data-rm="${vid}"]`);
  await c.click(`[data-rm="${vid}"]`);
  await L.sleep(400);
  check('read-only tab: media removal refused, file kept', /lekti sèlman/.test(await toastText(c)) && await fileExists(c, vid));

  // A video only on the main track can still be removed (Stage 1 behaviour kept).
  await c.close();
  await b.reload(); await b.waitForSelector('.clip'); await L.sleep(500);
  await b.click('[data-tool=media]');
  await b.waitForSelector(`[data-rm="${vid}"]`);
  await b.click(`[data-rm="${vid}"]`);
  await b.waitForSelector('.sheet [data-a=yes]');
  await b.click('.sheet [data-a=yes]');
  await L.sleep(800);
  check('normal tab: unused-elsewhere video can still be removed (as before)', !(await fileExists(b, vid)));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  await ctx.close();
  process.exit(summary() ? 0 : 1);
})().catch(e => { console.error('FAILED', e); process.exit(2); });
