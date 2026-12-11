// App update test (service worker): a phone that has the old version installed gets the
// new version, keeps its projects, and still opens offline afterwards.
// Old version from git (OLD_REF, default 5d53bf3), normal web server with normal
// browser caching (like a real website).  Run: node sw-update.js
const { chromium, devices } = require('playwright');
const { spawn, execSync } = require('child_process');
const fs = require('fs'), path = require('path');
const OUT = process.env.OUT_DIR || path.join(__dirname, 'test-output');
const OLD_REF = process.env.OLD_REF || '5d53bf3';
const PORT = +(process.env.SW_PORT || 8094);
const APP = `http://localhost:${PORT}`;
const NEW_DIR = path.join(__dirname, '..');
const OLD_DIR = path.join(OUT, 'old-app-sw');
const PROF = path.join(OUT, 'sw-profile');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, info = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  (' + info + ')' : ''}`); };
const version = (dir) => fs.readFileSync(path.join(dir, 'sw.js'), 'utf8').match(/VERSION = '([^']+)'/)[1];
let server = null;
async function serve(dir) {
  if (server) { server.kill(); await new Promise(r => server.once('exit', r)); }
  server = spawn('python3', ['-m', 'http.server', String(PORT), '--directory', dir], { stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await fetch(APP + '/'); return; } catch { await sleep(100); } }
  throw new Error('server did not start');
}
const keys = (p) => p.evaluate(async () => (await caches.keys()).join(','));
// (page.waitForFunction does not wait for async checks, so poll here.)
async function waitKeys(p, want, ms = 60000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(250)) if (await keys(p).catch(() => '') === want) return true;
  return false;
}
// Is the page running the new code? (schema.js exists only in the new version)
const runsNew = (p) => p.evaluate(() => performance.getEntriesByType('resource').some(e => e.name.endsWith('/js/schema.js')));

(async () => {
  fs.rmSync(PROF, { recursive: true, force: true });
  fs.rmSync(OLD_DIR, { recursive: true, force: true }); fs.mkdirSync(OLD_DIR, { recursive: true });
  execSync(`git -C "${NEW_DIR}" archive ${OLD_REF} | tar -x -C "${OLD_DIR}"`);
  const oldV = version(OLD_DIR), newV = version(NEW_DIR);
  const launch = () => chromium.launchPersistentContext(PROF, { ...devices['Pixel 7'], deviceScaleFactor: 1 });
  const errs = [];
  const watch = (p) => { p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); }); };

  // Old version installed, with one series.
  await serve(OLD_DIR);
  let ctx = await launch(); let p = ctx.pages()[0]; watch(p);
  await p.goto(APP + '/'); await p.waitForSelector('.fab');
  await p.click('.fab'); await p.fill('input[name=name]', 'Lakay Manman'); await p.click('form button[type=submit]');
  await p.waitForSelector('text=Nouvo epizòd');
  await p.goto(APP + '/'); await p.evaluate(() => navigator.serviceWorker.ready);
  check('1 old version installed', await waitKeys(p, oldV), oldV);
  await ctx.close();

  // The website now has the new version.
  await serve(NEW_DIR);
  ctx = await launch(); p = ctx.pages()[0]; watch(p);
  await p.goto(APP + '/'); await p.waitForSelector('.fab');
  // First opening: the new version installs itself in the background.
  const ok = await waitKeys(p, newV);
  check('2 new version installs and replaces the old offline copy', ok, await keys(p));
  // Second opening: new code.
  await p.goto(APP + '/'); await p.waitForSelector('.fab'); await sleep(500);
  check('3 next opening runs the new code', await runsNew(p));
  check('4 projects kept', (await p.locator('[data-series]').count()) === 1);
  // Offline with the new version.
  await ctx.setOffline(true);
  let off = false;
  try { await p.reload({ timeout: 15000 }); await p.waitForSelector('[data-series]', { timeout: 10000 }); off = await runsNew(p); } catch {}
  check('5 opens offline, new version', off);
  // Offline: the offline copy must be the complete new version (not a mix).
  const complete = await p.evaluate(async (v) => {
    const c = await caches.open(v); const r = await c.match('js/editor.js');
    return !!r && (await r.text()).includes('schema.js');
  }, newV);
  check('6 offline copy is the new version', complete);
  await ctx.setOffline(false);
  await ctx.close();
  server.kill();
  check('no page errors', errs.length === 0, errs.join(' | '));
  console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch(e => { console.error('FAILED', e); server && server.kill(); process.exit(1); });
