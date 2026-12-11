// Step 1 reliability tests (pre-Stage 2):
//  A. encoder fails in the middle of a 1080p export -> automatic new try in 720p
//  B. export keeps going while the app is in the background; notice on return
//  C. storage: free the app's copy after download; storage screen; nothing else removed
// Run: node step1.js   (app served at APP_URL, default http://localhost:8080)
const { chromium, devices } = require('playwright');
const path = require('path');
const M = (process.env.MEDIA_DIR || path.join(__dirname, 'test-media')) + '/';
const APP = process.env.APP_URL || 'http://localhost:8080';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, info = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  (' + info + ')' : ''}`); };

// Makes the phone's video encoder fail after 45 frames whenever it is set up for
// 1080p, like some Android phones that accept a size and then fail mid-export.
const FAIL_1080 = () => {
  const Real = window.VideoEncoder;
  window.__sfEncoderFailures = 0;
  window.VideoEncoder = class extends Real {
    constructor(init) { super(init); this._err = init.error; this._n = 0; this._big = false; }
    configure(c) { this._big = Math.min(c.width, c.height) >= 1080; return super.configure(c); }
    encode(frame, opts) {
      if (this._big && ++this._n === 45) {
        window.__sfEncoderFailures++;
        try { super.close(); } catch {}
        this._err(new DOMException('Simulated hardware encoder failure', 'EncodingError'));
        return;
      }
      return super.encode(frame, opts);
    }
  };
};

async function newEpisode(p, name) {
  await p.goto(APP + '/');
  await p.click('.fab'); await p.fill('input[name=name]', name); await p.click('form button[type=submit]');
  await p.waitForSelector('text=Nouvo epizòd'); await p.click('.fab'); await p.click('form button[type=submit]');
  await p.waitForSelector('[data-el=tools]');
}
async function importFiles(p, list) {
  const n0 = await p.locator('.clip').count();
  await p.setInputFiles('input[type=file]', list.map(f => M + f));
  await p.waitForFunction((n) => document.querySelectorAll('.clip').length === n, n0 + list.length, { timeout: 60000 });
  await sleep(500);
}
const opfs = (p) => p.evaluate(async () => {
  const root = await navigator.storage.getDirectory(); const out = {};
  for (const f of ['media', 'exports']) { const d = await root.getDirectoryHandle(f, { create: true }); out[f] = []; for await (const [n] of d.entries()) out[f].push(n); }
  const db = await new Promise(r => { const q = indexedDB.open('studio-feyton'); q.onsuccess = () => r(q.result); });
  const all = (s) => new Promise(r => { const q = db.transaction(s).objectStore(s).getAll(); q.onsuccess = () => r(q.result); });
  out.exportRecs = await all('exports'); out.mediaRecs = (await all('media')).length;
  return out;
});

(async () => {
  // The real background test (B1-B2) needs a browser that can be minimized (HEADED=1 on a desktop).
  const b = await chromium.launch({ headless: !process.env.HEADED, args: ['--autoplay-policy=no-user-gesture-required', '--disable-background-networking'] });
  const ctx = await b.newContext({ ...devices['Pixel 7'], deviceScaleFactor: 1, acceptDownloads: true });
  await ctx.addInitScript(FAIL_1080);
  const p = await ctx.newPage();
  const errs = [], warns = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); if (m.type() === 'warning') warns.push(m.text()); });

  // ---------- A. encoder failure -> 720p retry ----------
  await newEpisode(p, 'Step1');
  await importFiles(p, ['scene1.mp4', 'scene2.webm']);
  await p.click('[data-act=export]');
  await p.click('.sheet [data-group=quality] [data-v="1080"]');
  await p.click('.sheet [data-a=start]');
  let sawRetryText = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 120000) {
    const txt = await p.evaluate(() => document.querySelector('.sheet')?.innerText || '');
    if (/rekòmanse an 720p/.test(txt)) sawRetryText = true;
    if (/Videyo a pare/.test(txt)) break;
    if (/echwe/.test(txt)) break;
    await sleep(100);
  }
  const doneText = await p.evaluate(() => document.querySelector('.sheet')?.innerText || '');
  const failures = await p.evaluate(() => window.__sfEncoderFailures);
  let st = await opfs(p);
  const rec = st.exportRecs[0];
  check('A1 simulated 1080p encoder failure happened', failures === 1, 'failures=' + failures);
  check('A2 user saw "starting again in 720p" message', sawRetryText);
  check('A3 export finished after the new try', /Videyo a pare/.test(doneText));
  check('A4 result is 1280x720', rec && rec.width === 1280 && rec.height === 720, rec && rec.width + 'x' + rec.height);
  check('A5 done screen explains the new try', /refè l an 720p/.test(doneText));
  check('A6 only one export file, no leftover from the failed try', st.exports.length === 1 && st.exportRecs.length === 1, JSON.stringify(st.exports));

  // ---------- C. free the app's copy after download ----------
  const freeHidden0 = await p.locator('.sheet [data-x=free]').isHidden();
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('.sheet [data-a=dl]')]);
  await dl.path();
  await sleep(500);
  const freeVisible = await p.locator('.sheet [data-x=free]').isVisible();
  check('C1 free-space offer appears only after download', freeHidden0 && freeVisible);
  st = await opfs(p);
  check('C2 download is remembered', !!(st.exportRecs[0] && st.exportRecs[0].downloadedAt));
  await p.click('.sheet [data-a=free]');
  await p.click('.sheet:last-of-type [data-a=yes]');
  await sleep(800);
  st = await opfs(p);
  check('C3 app copy removed (file and record)', st.exports.length === 0 && st.exportRecs.length === 0);
  check('C4 imported videos untouched', st.media.length === 2 && st.mediaRecs === 2, st.media.length + ' files');
  const clipsAfter = await p.locator('.clip').count();
  check('C5 episode still has its clips', clipsAfter === 2);

  // ---------- B. background export ----------
  await importFiles(p, ['scene1.mp4', 'scene1.mp4']); // longer episode, so the export lasts long enough
  await p.click('[data-act=export]');
  await p.click('.sheet [data-group=quality] [data-v="720"]');
  await p.click('.sheet [data-a=start]');
  await p.waitForFunction(() => parseInt(document.querySelector('[data-x=pct]')?.innerText) >= 5, null, { timeout: 60000 });
  // Like pressing the phone's Home button: minimize the browser window (works in a headed browser with a window manager).
  const cdp = await ctx.newCDPSession(p);
  const setWin = async (windowState) => { try { const { windowId } = await cdp.send('Browser.getWindowForTarget'); await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState } }); } catch {} };
  await setWin('minimized');
  await sleep(500);
  const vis = await p.evaluate(() => document.visibilityState);
  if (vis !== 'hidden') {
    console.log('SKIP  B1-B2 real background test: this browser cannot hide the page here; must be checked on a real phone');
    // Simulated: tell the app it was hidden for 3.5 s, then visible again.
    const setVis = (v) => p.evaluate((v) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); }, v);
    await setVis('hidden'); await sleep(3500); await setVis('visible'); await sleep(300);
    const tt = await p.evaluate(() => document.getElementById('toast')?.innerText || '');
    check('B3 (simulated hide) notice shown when coming back', /kite aplikasyon an/.test(tt), tt.slice(0, 60));
    await p.evaluate(() => { delete document.visibilityState; });
  }
  const pct0 = await p.evaluate(() => parseInt(document.querySelector('[data-x=pct]')?.innerText) || 0);
  const exp0 = Date.now();
  await sleep(4000);
  const pct1 = await p.evaluate(() => parseInt(document.querySelector('[data-x=pct]')?.innerText) || (document.querySelector('.sheet')?.innerText.includes('Videyo a pare') ? 100 : 0));
  await setWin('normal'); await p.bringToFront();
  await sleep(800);
  const toastTxt = await p.evaluate(() => document.getElementById('toast')?.innerText || '');
  if (vis === 'hidden') {
    check('B1 app was really in the background', true, vis);
    check('B2 export kept progressing in the background', pct1 - pct0 >= 10, `${pct0}% -> ${pct1}% in ${Date.now() - exp0} ms`);
    check('B3 notice shown when coming back', /kite aplikasyon an/.test(toastTxt), toastTxt.slice(0, 60));
  }
  await p.waitForSelector('text=Videyo a pare', { timeout: 120000 });
  await p.click('.sheet [data-a=close]');

  // ---------- C (part 2). storage screen ----------
  // Mark the new export as downloaded through the exports list, then free it from the storage screen.
  await p.click('[data-act=export]');
  const [dl2] = await Promise.all([p.waitForEvent('download'), p.click('.sheet [data-dl]')]);
  await dl2.path();
  await sleep(500);
  const mark = await p.locator('.sheet [data-x=dlmark]').first().isVisible();
  check('C6 exports list shows "downloaded" mark', mark);
  await p.click('.sheet [data-a=close]');
  await p.goto(APP + '/#/');
  await p.waitForSelector('[data-act=storage]');
  const homeTxt = await p.locator('[data-act=storage]').innerText();
  check('C7 home shows protection status', /pwoteje/.test(homeTxt), homeTxt.replace(/\n/g, ' | '));
  await p.click('[data-act=storage]');
  const sheetTxt = await p.locator('.sheet').innerText();
  check('C8 storage screen lists imported and exported videos', /Videyo enpòte/.test(sheetTxt) && /Videyo ekspòte\s*\n?\s*1 ·/.test(sheetTxt), sheetTxt.replace(/\n/g, ' | ').slice(0, 160));
  await p.click('.sheet [data-a=free]');
  await p.click('.sheet:last-of-type [data-a=yes]');
  await sleep(800);
  st = await opfs(p);
  check('C9 storage screen freed downloaded exports only', st.exports.length === 0 && st.media.length === 4 && st.mediaRecs === 4, st.media.length + ' imported files kept');

  check('no page errors', errs.length === 0, errs.join(' | '));
  console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
  await b.close();
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch(e => { console.error('FAILED', e); process.exit(1); });
