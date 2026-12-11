const { chromium, devices } = require('playwright');
require('fs').mkdirSync(require('path').join(__dirname, 'test-output'), { recursive: true });
const M = (process.env.MEDIA_DIR || require('path').join(__dirname, 'test-media')) + '/';
const S = (process.env.OUT_DIR || require('path').join(__dirname, 'test-output')) + '/';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
(async () => {
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await b.newContext({ ...devices['Pixel 7'], deviceScaleFactor: 1, acceptDownloads: true });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', e => errors.push('pageerror: ' + e.message));
  p.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.type() + ': ' + m.text()); });
  const shot = (n) => p.screenshot({ path: S + n + '.png' });
  const tc = () => p.locator('[data-el=tc]').innerText();
  const clipCount = () => p.locator('.clip').count();

  await p.goto('' + (process.env.APP_URL || 'http://localhost:8080') + '/');
  await p.waitForSelector('.fab');
  await shot('01-home');
  // create series
  await p.click('.fab');
  await p.fill('input[name=name]', 'Lakay Manman');
  await shot('02-new-series');
  await p.click('form button[type=submit]');
  await p.waitForSelector('text=Nouvo epizòd');
  await p.click('.fab');
  await p.fill('input[name=title]', 'Sekrè a');
  await shot('03-new-episode');
  await p.click('form button[type=submit]');
  await p.waitForSelector('[data-el=tools]');
  await shot('04-editor-empty');
  // import
  await p.setInputFiles('input[type=file]', [M + 'scene1.mp4', M + 'scene2.webm', M + 'scene3-noaudio.mp4']);
  await p.waitForFunction(() => document.querySelectorAll('.clip').length === 3, null, { timeout: 60000 });
  await sleep(800);
  console.log('after import: clips', await clipCount(), 'tc', await tc());
  await shot('05-imported');
  // seek to 5s by scrolling timeline
  await p.evaluate(() => { const ed = document.querySelector('[data-el=scroll]'); });
  const pps = await p.evaluate(() => document.querySelector('[data-el=inner]').scrollWidth);
  await p.evaluate(() => { const s = document.querySelector('[data-el=scroll]'); const inner = document.querySelector('[data-el=inner]'); const total = (inner.scrollWidth - s.clientWidth); s.scrollLeft = total * (5 / 24); });
  await sleep(800);
  console.log('after scroll tc', await tc());
  // split with no selection (clip under playhead)
  await p.click('[data-tool=split]');
  await sleep(500);
  console.log('after split clips', await clipCount(), await tc());
  await shot('06-split');
  // selected is second half; delete it
  await p.click('[data-tool=delete]');
  await sleep(500);
  console.log('after delete clips', await clipCount(), await tc());
  // undo
  await p.click('[data-act=undo]');
  await sleep(400);
  console.log('after undo clips', await clipCount());
  await p.click('[data-act=redo]');
  await sleep(400);
  console.log('after redo clips', await clipCount());
  // select first clip and trim its start by dragging left handle
  const first = p.locator('.clip').first();
  await first.click();
  await sleep(300);
  await shot('07-selected');
  const h = p.locator('.handle.l');
  const hb = await h.boundingBox();
  console.log('handle box', hb);
  await p.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await p.mouse.down();
  for (let i = 1; i <= 10; i++) { await p.mouse.move(hb.x + hb.width / 2 + i * 6, hb.y + hb.height / 2); await sleep(30); }
  await shot('08-trimming');
  await p.mouse.up();
  await sleep(600);
  const st = await p.evaluate(async () => {
    const db = await new Promise(r => { const q = indexedDB.open('studio-feyton'); q.onsuccess = () => r(q.result); });
    const eps = await new Promise(r => { const q = db.transaction('episodes').objectStore('episodes').getAll(); q.onsuccess = () => r(q.result); });
    return eps.map(e => e.timeline.clips.map(c => [c.in.toFixed(2), c.out.toFixed(2)]));
  });
  console.log('saved clips', JSON.stringify(st));
  await shot('09-trimmed');
  // move clip right
  await p.click('[data-tool=right]');
  await sleep(400);
  // play preview 2 seconds
  await p.click('[data-tool=deselect]');
  await p.evaluate(() => { const s = document.querySelector('[data-el=scroll]'); s.scrollLeft = 0; });
  await sleep(500);
  await p.click('[data-act=play]');
  await sleep(2500);
  console.log('playing tc', await tc());
  await shot('10-playing');
  await sleep(3000);
  console.log('playing tc2', await tc());
  await p.click('[data-act=play]');
  // reload -> persistence
  await p.reload();
  await p.waitForSelector('.clip');
  await sleep(1000);
  console.log('after reload clips', await clipCount(), await tc());
  await shot('11-reloaded');
  // export 720p 16:9
  await p.click('[data-act=export]');
  await sleep(300);
  await shot('12-export-sheet');
  await p.click('.sheet [data-group=quality] [data-v="720"]');
  const t0 = Date.now();
  await p.click('.sheet [data-a=start]');
  await sleep(1500);
  await shot('13-exporting');
  await p.waitForSelector('text=Videyo a pare', { timeout: 300000 });
  console.log('export took', (Date.now() - t0) / 1000, 's');
  await shot('14-export-done');
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('.sheet [data-a=dl]')]);
  await dl.saveAs(require('path').join(__dirname, 'test-output', 'out-16x9.mp4'));
  console.log('download name', dl.suggestedFilename());
  await p.click('.sheet [data-a=close]');
  // export vertical 1080
  await p.click('[data-act=export]');
  await p.click('.sheet [data-group=aspect] [data-v="9:16"]');
  await p.click('.sheet [data-group=fit] [data-v="cover"]');
  await p.click('.sheet [data-a=start]');
  await p.waitForSelector('text=Videyo a pare', { timeout: 300000 });
  const [dl2] = await Promise.all([p.waitForEvent('download'), p.click('.sheet [data-a=dl]')]);
  await dl2.saveAs(require('path').join(__dirname, 'test-output', 'out-9x16.mp4'));
  console.log('download2 name', dl2.suggestedFilename());
  // language switch on home
  await p.goto('' + (process.env.APP_URL || 'http://localhost:8080') + '/#/');
  await p.waitForSelector('[data-lang=fr]');
  await p.click('[data-lang=fr]');
  await sleep(400);
  await shot('15-home-fr');
  // Warnings are listed but do not fail the test (e.g. a Chrome canvas speed hint from the video library).
  const warnings = [...new Set(errors.filter(e => e.startsWith('warning:')))];
  const real = errors.filter(e => !e.startsWith('warning:'));
  console.log('WARNINGS:\n' + (warnings.join('\n') || 'none'));
  console.log('ERRORS:\n' + (real.join('\n') || 'none'));
  if (real.length) { await b.close(); process.exit(1); }
  await b.close();
})().catch(e => { console.error('FAILED', e); process.exit(1); });
