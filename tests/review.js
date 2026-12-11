const { chromium, devices } = require('playwright');
const path = require('path');
const M = (process.env.MEDIA_DIR || path.join(__dirname, 'test-media')) + '/';
const APP = process.env.APP_URL || 'http://localhost:8080';
const OUT = (process.env.OUT_DIR || path.join(__dirname, 'test-output')) + '/';
require('fs').mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const which = process.argv[2] || 'all';
async function newEpisode(p) {
  await p.goto(APP + '/');
  await p.click('.fab'); await p.fill('input[name=name]', 'Review'); await p.click('form button[type=submit]');
  await p.waitForSelector('text=Nouvo epizòd'); await p.click('.fab'); await p.click('form button[type=submit]');
  await p.waitForSelector('[data-el=tools]');
}
async function importFiles(p, list) {
  const n0 = await p.locator('.clip').count();
  await p.setInputFiles('input[type=file]', list.map(f => M + f));
  await p.waitForFunction((n) => document.querySelectorAll('.clip').length === n, n0 + list.length, { timeout: 60000 });
  await sleep(500);
}
const scrollTo = (p, t) => p.evaluate((t) => { const s = document.querySelector('[data-el=scroll]'); const inner = document.querySelector('[data-el=inner]');
  const total = parseFloat(document.querySelector('[data-el=tc]').innerText.split('/')[1].split(':').reduce((a, b) => a * 60 + +b, 0));
  s.scrollLeft = (inner.scrollWidth - s.clientWidth) * (t / total); }, t);
(async () => {
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await b.newContext({ ...devices['Pixel 7'], deviceScaleFactor: 1, acceptDownloads: true });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });

  if (which === 'all' || which === 'play') {
    // ---- 1. playback across many short clips ----
    await newEpisode(p);
    await importFiles(p, ['scene1.mp4', 'scene2.webm']);
    for (let t = 0.6; t < 9.6; t += 0.6) { await scrollTo(p, t); await sleep(250); await p.click('[data-tool=split]'); await sleep(150); if (await p.locator('[data-tool=deselect]').count()) await p.click('[data-tool=deselect]'); }
    const nClips = await p.locator('.clip').count();
    await scrollTo(p, 0); await sleep(500);
    await p.click('[data-act=play]');
    const samples = await p.evaluate(async () => {
      const out = []; const t0 = performance.now();
      while (performance.now() - t0 < 13000) {
        const s = document.querySelector('[data-el=tc] b').innerText;
        const [m, sec] = s.split(':'); out.push([Math.round(performance.now() - t0), +m * 60 + +sec]);
        await new Promise(r => setTimeout(r, 50));
      }
      return out;
    });
    let maxStall = 0, stallStart = null, backwards = 0;
    for (let i = 1; i < samples.length; i++) {
      if (samples[i][1] < samples[i - 1][1] - 0.01) backwards++;
      if (samples[i][1] === samples[i - 1][1] && samples[i][1] < 17.9) { if (stallStart === null) stallStart = samples[i - 1][0]; maxStall = Math.max(maxStall, samples[i][0] - stallStart); }
      else stallStart = null;
    }
    const last = samples[samples.length - 1][1];
    console.log(`PLAY: clips=${nClips} reached=${last}s of 18s in 13s wall; longest frozen timecode=${maxStall}ms; backwards jumps=${backwards}`);
    const atSix = samples.find(s => s[0] >= 6000); console.log('PLAY: timeline time at 6.0s wall =', atSix && atSix[1]);
  }

  if (which === 'all' || which === 'cancel') {
    // ---- 2. cancel export ----
    await newEpisode(p);
    await importFiles(p, ['scene1.mp4', 'scene2.webm', 'scene1.mp4']);
    await p.click('[data-act=export]');
    await p.click('.sheet [data-a=start]');
    await p.waitForFunction(() => parseInt(document.querySelector('[data-x=pct]')?.innerText) >= 20, null, { timeout: 60000 });
    await p.click('.sheet [data-a=cancel]');
    await sleep(2500);
    const st = await p.evaluate(async () => {
      const root = await navigator.storage.getDirectory(); const d = await root.getDirectoryHandle('exports', { create: true });
      const names = []; for await (const [n] of d.entries()) names.push(n);
      const db = await new Promise(r => { const q = indexedDB.open('studio-feyton'); q.onsuccess = () => r(q.result); });
      const ex = await new Promise(r => { const q = db.transaction('exports').objectStore('exports').getAll(); q.onsuccess = () => r(q.result); });
      return { files: names, records: ex.length, sheetOpen: !!document.querySelector('.sheet'), toast: document.getElementById('toast').innerText };
    });
    console.log('CANCEL:', JSON.stringify(st));
  }

  if (which === 'all' || which === 'late') {
    // ---- 3. video track that starts 0.5 s late, placed after a red/colour clip ----
    await newEpisode(p);
    await importFiles(p, ['scene1.mp4', 'late-video.mp4']);
    await p.click('[data-act=export]');
    await p.click('.sheet [data-group=quality] [data-v="720"]');
    await p.click('.sheet [data-a=start]');
    await p.waitForSelector('text=Videyo a pare', { timeout: 120000 });
    const [dl] = await Promise.all([p.waitForEvent('download'), p.click('.sheet [data-a=dl]')]);
    await dl.saveAs(OUT + 'late.mp4');
    await p.click('.sheet [data-a=close]');
    console.log('LATE: exported', OUT + 'late.mp4', 'timeline', await p.locator('[data-el=tc]').innerText());
  }

  if (which === 'all' || which === 'offline') {
    // ---- 4. offline start ----
    await p.goto(APP + '/');
    await p.evaluate(() => navigator.serviceWorker.ready);
    await sleep(1500);
    await ctx.setOffline(true);
    let ok = false, msg = '';
    try { await p.reload({ timeout: 15000 }); await p.waitForSelector('.fab', { timeout: 10000 }); ok = true; } catch (e) { msg = e.message.split('\n')[0]; }
    console.log('OFFLINE: app loads offline =', ok, msg);
    await ctx.setOffline(false);
  }
  console.log('PAGE ERRORS:', errs.filter(e => !/willReadFrequently/.test(e)).join(' | ') || 'none');
  await b.close();
})().catch(e => { console.error('FAILED', e); process.exit(1); });
