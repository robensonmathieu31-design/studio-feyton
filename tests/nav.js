const { chromium, devices } = require('playwright');
const path = require('path');
const M = (process.env.MEDIA_DIR || path.join(__dirname, 'test-media')) + '/';
const APP = process.env.APP_URL || 'http://localhost:8080';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['Pixel 7'], deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await p.goto(APP + '/');
  await p.click('.fab'); await p.fill('input[name=name]', 'Nav'); await p.click('form button[type=submit]');
  await p.waitForSelector('text=Nouvo epizòd'); await p.click('.fab'); await p.click('form button[type=submit]');
  await p.waitForSelector('[data-el=tools]');
  const edUrl = p.url().split('#')[1];
  await p.setInputFiles('input[type=file]', [M + 'scene1.mp4', M + 'scene1.mp4', M + 'scene1.mp4', M + 'scene1.mp4']);
  await p.waitForFunction(() => document.querySelectorAll('.clip').length === 4, null, { timeout: 60000 });
  await p.click('[data-act=export]'); await p.click('.sheet [data-a=start]');
  await p.waitForFunction(() => parseInt(document.querySelector('[data-x=pct]')?.innerText) >= 5);
  await p.goBack(); await sleep(600);
  const dlg = await p.locator('text=Ekspòtasyon an poko fini').count() > 0;
  console.log('BACK #1: still in editor =', p.url().split('#')[1] === edUrl, '| warning shown =', dlg, '| progress still visible =', await p.locator('[data-x=pct]').count() > 0);
  await p.click('.sheet [data-a=no]'); await sleep(800);       // "Anile" = keep exporting
  const pct1 = await p.locator('[data-x=pct]').innerText(); await sleep(1500); const pct2 = await p.locator('[data-x=pct]').innerText();
  console.log('chose KEEP: export continues', pct1, '->', pct2);
  await p.goBack(); await sleep(600);
  await p.click('.sheet [data-a=yes]');                          // "Sispann" = stop and leave
  await p.waitForSelector('[data-ep]', { timeout: 20000 }); await sleep(800);
  const st = await p.evaluate(async () => {
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('exports', { create: true });
    const names = []; for await (const [n] of d.entries()) names.push(n); return names; });
  console.log('chose STOP: now on series screen =', p.url().includes('/series/'), '| leftover export files =', st.length, '| stray "done" sheet =', await p.locator('text=Videyo a pare').count());
  console.log('PAGE ERRORS:', errs.filter(e => !/willReadFrequently/.test(e)).join(' | ') || 'none');
  await b.close();
})().catch(e => { console.error('FAILED', e); process.exit(1); });
