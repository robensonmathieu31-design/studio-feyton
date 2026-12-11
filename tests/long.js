const { chromium, devices } = require('playwright');
require('fs').mkdirSync(require('path').join(__dirname, 'test-output'), { recursive: true });
const M = (process.env.MEDIA_DIR || require('path').join(__dirname, 'test-media')) + '/';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
(async () => {
  require('fs').rmSync(require('path').join(__dirname, 'test-output', 'chrome-profile'), { recursive: true, force: true });
  const ctx = await chromium.launchPersistentContext(require('path').join(__dirname, 'test-output', 'chrome-profile'), { ...devices['Pixel 7'], deviceScaleFactor: 1, acceptDownloads: true, args: ['--enable-precise-memory-info'] });
  const b = ctx;
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('crash', () => console.log('PAGE CRASHED')); ctx.on('close', () => console.log('BROWSER DISCONNECTED')); p.on('console', m => { if (m.type()==='error') console.log('CONSOLE', m.text().slice(0,500)); }); p.on('pageerror', e => console.log('pageerror', e.message));
  await p.goto('' + (process.env.APP_URL || 'http://localhost:8080') + '/');
  await p.click('.fab'); await p.fill('input[name=name]', 'Long'); await p.click('form button[type=submit]');
  await p.waitForSelector('text=Nouvo epizòd'); await p.click('.fab'); await p.click('form button[type=submit]');
  await p.waitForSelector('[data-el=tools]');
  let t0 = Date.now();
  await p.setInputFiles('input[type=file]', [M + 'long30min.mp4']);
  await p.waitForFunction(() => document.querySelectorAll('.clip').length === 1, null, { timeout: 300000 });
  console.log('import 30min took', (Date.now() - t0) / 1000, 's', await p.locator('[data-el=tc]').innerText());
  await p.click('[data-act=export]');
  t0 = Date.now();
  await p.click('.sheet [data-a=start]');
  let maxHeap = 0;
  const cdp = await ctx.newCDPSession(p);
  cdp.on('Debugger.paused', (ev) => { console.log('PAUSED STACK:\n' + ev.callFrames.slice(0, 12).map(f => f.functionName + ' @ ' + f.url.split('/').pop() + ':' + f.location.lineNumber + ':' + f.location.columnNumber).join('\n')); cdp.send('Debugger.resume'); });
  let lastLog = Date.now();
  const watchdog = setInterval(() => { if (Date.now() - lastLog > 45000) { console.log('NO PROGRESS -> pausing'); p.evaluate(()=>1).then(()=>console.log('page responsive')).catch(e=>console.log('eval err',e.message)); lastLog = Date.now(); } }, 5000);
  while (true) {
    const done = await p.locator('text=Videyo a pare').count();
    const heap = await p.evaluate(() => performance.memory.usedJSHeapSize / 1e6);
    maxHeap = Math.max(maxHeap, heap);
    const pct = await p.locator('[data-x=pct]').innerText().catch(() => '');
    lastLog = Date.now();
    if (pct.includes('⚠')) { console.log('ERRTEXT', await p.locator('[data-x=eta]').innerText()); break; }
    console.log(((Date.now() - t0) / 1000).toFixed(0) + 's', pct, 'heap MB', heap.toFixed(0));
    if (done) break;
    if (Date.now() - t0 > 3000e3) { console.log('timeout'); break; }
    await sleep(20000);
  }
  clearInterval(watchdog);
  console.log('export took', (Date.now() - t0) / 1000, 's; max heap MB', maxHeap.toFixed(0));
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('.sheet [data-a=dl]')]);
  await dl.saveAs(require('path').join(__dirname, 'test-output', 'out-long.mp4'));
  await b.close();
})().catch(e => { console.error('FAILED', e); process.exit(1); });
