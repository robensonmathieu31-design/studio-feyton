// Preview acceptance test (for the future preview engine, Step 3).
// An 18-second timeline cut into 18 pieces is played; the new engine must pass:
//   A. after 18.0 s of real time, the preview has reached at least 17.8 s of the timeline
//   B. the picture/timecode never freezes for more than 50 ms
//   C. the timecode never jumps backwards
// The current (Stage 1) preview is expected to FAIL A and B: it pauses at every cut.
// Measured in a desktop test browser; the real decision needs a real Android phone too.
// Run: node preview-accept.js [engine]   (engine is ignored until a setting exists)
const { chromium, devices } = require('playwright');
const path = require('path');
const M = (process.env.MEDIA_DIR || path.join(__dirname, 'test-media')) + '/';
const APP = process.env.APP_URL || 'http://localhost:8080';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const scrollTo = (p, t) => p.evaluate((t) => { const s = document.querySelector('[data-el=scroll]'); const inner = document.querySelector('[data-el=inner]');
  const total = parseFloat(document.querySelector('[data-el=tc]').innerText.split('/')[1].split(':').reduce((a, b) => a * 60 + +b, 0));
  s.scrollLeft = (inner.scrollWidth - s.clientWidth) * (t / total); }, t);

(async () => {
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await b.newContext({ ...devices['Pixel 7'], deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto(APP + '/');
  await p.click('.fab'); await p.fill('input[name=name]', 'Preview'); await p.click('form button[type=submit]');
  await p.waitForSelector('text=Nouvo epizòd'); await p.click('.fab'); await p.click('form button[type=submit]');
  await p.waitForSelector('[data-el=tools]');
  await p.setInputFiles('input[type=file]', [M + 'scene1.mp4', M + 'scene2.webm']);
  await p.waitForFunction(() => document.querySelectorAll('.clip').length === 2, null, { timeout: 60000 }); await sleep(500);
  for (let t = 0.6; t < 9.6; t += 0.6) {
    await scrollTo(p, t); await sleep(250); await p.click('[data-tool=split]'); await sleep(150);
    if (await p.locator('[data-tool=deselect]').count()) await p.click('[data-tool=deselect]');
  }
  const nClips = await p.locator('.clip').count();
  await scrollTo(p, 0); await sleep(800);
  await p.click('[data-act=play]');
  const samples = await p.evaluate(async () => {
    const out = []; const t0 = performance.now();
    const read = () => { const [m, s] = document.querySelector('[data-el=tc] b').innerText.split(':'); return +m * 60 + +s; };
    while (performance.now() - t0 < 19000) { out.push([performance.now() - t0, read()]); await new Promise(r => requestAnimationFrame(r)); }
    return out;
  });
  // The timecode shows tenths of a second, so it normally changes every ~100 ms.
  // A "freeze" is time beyond that normal step without any change.
  let maxFreeze = 0, lastChange = samples[0][0], backwards = 0;
  for (let i = 1; i < samples.length; i++) {
    if (samples[i][1] < samples[i - 1][1] - 0.01) backwards++;
    if (samples[i][1] !== samples[i - 1][1]) lastChange = samples[i][0];
    else if (samples[i][1] < 17.9) maxFreeze = Math.max(maxFreeze, samples[i][0] - lastChange - 100);
  }
  const at18 = (samples.find(s => s[0] >= 18000) || samples[samples.length - 1])[1];
  const res = [
    ['A reached ≥ 17.8 s after 18.0 s', at18 >= 17.8, `${at18.toFixed(1)} s`],
    ['B no freeze longer than 50 ms', maxFreeze <= 50, `${Math.max(0, Math.round(maxFreeze))} ms beyond normal`],
    ['C no backward jumps', backwards === 0, String(backwards)],
  ];
  console.log(`clips: ${nClips}`);
  for (const [n, ok, info] of res) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  (${info})`);
  if (errs.length) console.log('PAGE ERRORS:', errs.join(' | '));
  await b.close();
  process.exit(res.every(r => r[1]) && !errs.length ? 0 : 1);
})().catch(e => { console.error('FAILED', e); process.exit(2); });
