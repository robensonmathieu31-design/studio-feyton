const { chromium, devices } = require('playwright');
const path = require('path');
const M = (process.env.MEDIA_DIR || path.join(__dirname, 'test-media')) + '/';
const APP = process.env.APP_URL || 'http://localhost:8080';
const PROF = path.join(process.env.OUT_DIR || path.join(__dirname, 'test-output'), 'orphan-profile');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const listing = (p) => p.evaluate(async () => {
  const root = await navigator.storage.getDirectory(); const out = {};
  for (const dir of ['media', 'exports']) { const d = await root.getDirectoryHandle(dir, { create: true }); out[dir] = []; for await (const [n, h] of d.entries()) out[dir].push(n + ' (' + Math.round((await h.getFile()).size / 1e6) + ' MB)'); }
  const db = await new Promise(r => { const q = indexedDB.open('studio-feyton'); q.onsuccess = () => r(q.result); });
  const get = (s) => new Promise(r => { const q = db.transaction(s).objectStore(s).getAll(); q.onsuccess = () => r(q.result.length); });
  out.mediaRecords = await get('media'); out.exportRecords = await get('exports'); return out; });
(async () => {
  require('fs').rmSync(PROF, { recursive: true, force: true });
  let ctx = await chromium.launchPersistentContext(PROF, { ...devices['Pixel 7'], deviceScaleFactor: 1 });
  let p = ctx.pages()[0] || await ctx.newPage();
  await p.goto(APP + '/');
  await p.click('.fab'); await p.fill('input[name=name]', 'Kill'); await p.click('form button[type=submit]');
  await p.waitForSelector('text=Nouvo epizòd'); await p.click('.fab'); await p.click('form button[type=submit]');
  await p.waitForSelector('[data-el=tools]');
  await p.setInputFiles('input[type=file]', [M + 'scene1.mp4', M + 'scene1.mp4', M + 'scene1.mp4', M + 'scene1.mp4']);
  await p.waitForFunction(() => document.querySelectorAll('.clip').length === 4, null, { timeout: 60000 });
  await p.click('[data-act=export]'); await p.click('.sheet [data-a=start]');
  await p.waitForFunction(() => parseInt(document.querySelector('[data-x=pct]')?.innerText) >= 30);
  await ctx.close();                                   // simulate Android killing the app mid-export
  ctx = await chromium.launchPersistentContext(PROF, { ...devices['Pixel 7'], deviceScaleFactor: 1 });
  p = ctx.pages()[0] || await ctx.newPage();
  await p.goto(APP + '/'); await p.waitForSelector('.fab'); await sleep(1500);
  console.log('AFTER KILL + REOPEN:', JSON.stringify(await listing(p)));
  await sleep(3000);
  console.log('AFTER AUTO CLEANUP (file younger than 10 min must be kept):', JSON.stringify(await listing(p)));
  const removed = await p.evaluate(async () => (await import('/js/store.js')).cleanupOrphans(0));
  console.log('CLEANUP with age limit 0 removed:', JSON.stringify(removed));
  console.log('FINAL:', JSON.stringify(await listing(p)));
  await p.click('[data-series]'); await p.click('[data-ep]'); await p.waitForSelector('.clip');
  console.log('episode still opens with clips:', await p.locator('.clip').count());
  await ctx.close();
})().catch(e => { console.error('FAILED', e); process.exit(1); });
