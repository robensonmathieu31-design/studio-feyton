// Part 3A test: a damaged or wrong .feyton file is REFUSED and nothing changes
// (no project, no media, no left-behind file). Also: cancel in the middle of a backup or a
// restore, not enough space, and a backup refused when a media file is missing.
// Run: node restore-bad.js
const { chromium, devices } = require('playwright');
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const L = require('./lib3a');
const { check, summary } = L.checker();

const BIG_MB = +(process.env.BIG_MB || 300);

// Makes the bad copies of a good backup with Python (an independent ZIP tool).
function makeBadFiles(good) {
  const dir = path.join(L.OUT, 'bad');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('python3', ['-I', '-c', `
import sys, os, zipfile, json, shutil
good, d = sys.argv[1], sys.argv[2]
z = zipfile.ZipFile(good)
infos = z.infolist()
media = [i for i in infos if i.filename != 'feyton.json']
man = json.loads(z.read('feyton.json'))
def rebuild(name, manifest=None, skip=None):
    with zipfile.ZipFile(os.path.join(d, name), 'w', zipfile.ZIP_STORED, allowZip64=True) as o:
        for i in infos:
            if i.filename == skip: continue
            if i.filename == 'feyton.json':
                o.writestr('feyton.json', json.dumps(manifest if manifest is not None else man))
            else:
                with z.open(i) as src, o.open(i.filename, 'w', force_zip64=True) as dst:
                    shutil.copyfileobj(src, dst, 8 << 20)
# 1. one byte changed in the middle of the LAST media file (earlier files restore first)
last = max(media, key=lambda i: i.header_offset)
shutil.copy(good, os.path.join(d, 'flip.feyton'))
with open(good, 'rb') as f:
    f.seek(last.header_offset + 26); n, x = int.from_bytes(f.read(2), 'little'), int.from_bytes(f.read(2), 'little')
pos = last.header_offset + 30 + n + x + last.file_size // 2
with open(os.path.join(d, 'flip.feyton'), 'r+b') as f:
    f.seek(pos); b = f.read(1); f.seek(pos); f.write(bytes([b[0] ^ 1]))
# 2. cut in the middle
size = os.path.getsize(good)
with open(good, 'rb') as f, open(os.path.join(d, 'cut.feyton'), 'wb') as o: o.write(f.read(int(size * 0.6)))
# 3. random bytes, 4. a ZIP that is not a backup
with open(os.path.join(d, 'random.feyton'), 'wb') as o: o.write(os.urandom(1 << 20))
with zipfile.ZipFile(os.path.join(d, 'other.zip'), 'w') as o: o.writestr('a.txt', 'bonjou')
# 5. backup format from a newer app, 6. timeline from a newer app
m = json.loads(json.dumps(man)); m['formatVersion'] = 2; rebuild('newformat.feyton', m)
m = json.loads(json.dumps(man)); m['schemaMax'] = 9; m['data']['episodes'][0]['timeline']['version'] = 9; rebuild('newschema.feyton', m)
# 7. manifest hash of one file does not match its bytes
m = json.loads(json.dumps(man)); m['files'][0]['sha256'] = '0' * 64; rebuild('badsha.feyton', m)
# 8. a media file missing from the archive
rebuild('missing.feyton', None, skip=media[0].filename)
print('ok')`, good, dir]);
  return dir;
}

// Presses Cancel (inside the page, without delay) as soon as the progress reaches pct %.
const cancelAt = (p, pct) => p.evaluate((pct) => new Promise((resolve) => {
  const iv = setInterval(() => {
    const v = parseInt(document.querySelector('.sheet [data-x=pct]')?.textContent);
    if (v >= pct) { clearInterval(iv); document.querySelector('.sheet [data-a=cancel]').click(); resolve(v); }
  }, 2);
}), pct);

(async () => {
  const errors = [];
  const { ctx, page: p } = await L.phone('bad-a');
  p.on('pageerror', e => errors.push(e.message));

  // ---------- set-up: one series, two videos, one big extra file ----------
  await L.newSeries(p, 'Tès Domaj');
  const ep = await L.newEpisode(p, { title: 'A', files: ['scene1.mp4', 'scene3-noaudio.mp4'] });
  await L.backToSeries(p);
  await p.evaluate(async ({ ep, mb }) => {
    const id = 'zzbig'; // sorts last: the biggest file is restored last
    const root = await navigator.storage.getDirectory();
    const d = await root.getDirectoryHandle('media', { create: true });
    const w = await (await d.getFileHandle(id, { create: true })).createWritable();
    const piece = new Uint8Array(8 << 20);
    const n = Math.round(mb / 8);
    for (let k = 0; k < n; k++) { for (let i = 0; i < piece.length; i += 65536) crypto.getRandomValues(piece.subarray(i, i + 65536)); await w.write(piece); }
    await w.close();
    const size = n * piece.length;
    const db = await new Promise(r => { const q = indexedDB.open('studio-feyton'); q.onsuccess = () => r(q.result); });
    await new Promise((r, j) => { const t = db.transaction('media', 'readwrite'); t.objectStore('media').put({ id, episodeId: ep, name: 'gwo-fichye.mp4', size, duration: 1, width: 0, height: 0, thumbs: [], createdAt: Date.now() }); t.oncomplete = r; t.onerror = () => j(t.error); });
    db.close();
  }, { ep, mb: BIG_MB });
  const good = path.join(L.OUT, 'good.feyton');
  const r = await L.makeBackup(p, { saveAs: good });
  if (!fs.existsSync(good)) { console.log(r.text); throw new Error('no backup made'); }
  check(`set-up: good backup made and verified (${(fs.statSync(good).size / 1e6).toFixed(0)} MB)`, /verifye/.test(r.text));
  const dir = makeBadFiles(good);
  const base = await L.snapshot(p);

  // ---------- refused files: nothing changes ----------
  const cases = [
    ['one changed byte in the last video (found while copying)', 'flip.feyton', /domaje/],
    ['file cut in the middle', 'cut.feyton', /domaje|se pa yon sovgad/],
    ['random bytes', 'random.feyton', /se pa yon sovgad/],
    ['a ZIP that is not a backup', 'other.zip', /se pa yon sovgad/],
    ['backup format from a newer app', 'newformat.feyton', /pi nouvo/],
    ['timeline from a newer app (v9)', 'newschema.feyton', /pi nouvo/],
    ['manifest hash does not match the bytes', 'badsha.feyton', /domaje/],
    ['a media file missing from the archive', 'missing.feyton', /domaje/],
  ];
  for (const [label, file, expect] of cases) {
    const text = await L.restore(p, path.join(dir, file));
    const after = await L.snapshot(p);
    const diffs = L.sameData(base, after, { files: ['media/', 'exports/', 'backups/'] });
    check(`refused: ${label}`, expect.test(text) && /Pa gen okenn pwojè oswa medya ki chanje/.test(text), text.replace(/\s+/g, ' ').slice(0, 110));
    check(`  → nothing changed, no file left behind`, diffs.length === 0, diffs.join(','));
  }

  // ---------- cancel a restore in the middle ----------
  await L.openSettings(p);
  await p.setInputFiles('input[type=file][data-x=file]', good);
  await p.waitForSelector('.sheet [data-a=go]');
  await p.click('.sheet [data-a=go]');
  const atR = await cancelAt(p, 30);
  await p.waitForSelector('.sheet [data-x=result]', { timeout: 60000 });
  let text = await p.textContent('.sheet');
  let after = await L.snapshot(p);
  check(`restore canceled at ${atR} %: says stopped, nothing changed`, /Ou kanpe l/.test(text) && L.sameData(base, after, { files: ['media/', 'exports/', 'backups/'] }).length === 0, L.sameData(base, after).join(','));

  // ---------- cancel a backup in the middle ----------
  await L.openSettings(p);
  await p.click('[data-a=backup]');
  await p.waitForSelector('.sheet [data-a=go]');
  await p.click('.sheet [data-a=go]');
  const atB = await cancelAt(p, 20);
  await p.waitForSelector('.sheet [data-x=result]', { timeout: 60000 });
  text = await p.textContent('.sheet');
  after = await L.snapshot(p);
  check(`backup canceled at ${atB} %: says stopped, no backup file left, list unchanged`, /Ou kanpe l/.test(text) && L.sameData(base, after, { files: ['media/', 'exports/', 'backups/'] }).length === 0 && L.stable(after.backupList) === L.stable(base.backupList));

  // ---------- not enough space (the phone says almost no space is left) ----------
  const { ctx: tight, page: t } = await L.phone('bad-tight', { init: () => {
    const real = navigator.storage.estimate.bind(navigator.storage);
    navigator.storage.estimate = async () => { const e = await real(); return { ...e, quota: (e.usage || 0) + 2 * 1024 * 1024 }; };
  } });
  t.on('pageerror', e => errors.push(e.message));
  await L.newSeries(t, 'Plas');
  await L.newEpisode(t, { title: 'B', files: ['scene1.mp4', 'scene3-noaudio.mp4'] });
  await L.backToSeries(t); // leaving the editor saves the episode one last time
  const tb = await L.snapshot(t);
  const bt = await L.makeBackup(t, {});
  check('no space: backup not started, clear message, no start button', /Pa gen ase plas/.test(bt.text) && !(await t.$('.sheet [data-a=go]')));
  const rtext = await L.restore(t, good);
  check('no space: restore not started, clear message', /Pa gen ase plas/.test(rtext) && !(await t.$('.sheet [data-a=go]')));
  const dNo = L.sameData(tb, await L.snapshot(t), { files: ['media/', 'exports/', 'backups/'] });
  check('no space: nothing changed', dNo.length === 0, dNo.join(','));
  await tight.close();

  // ---------- a media file is missing: the backup is refused ----------
  const before = await L.snapshot(p);
  const victim = before.media.find(m => m.name === 'scene3-noaudio.mp4');
  await p.evaluate(async (id) => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('media'); await d.removeEntry(id); }, victim.id);
  const bi = await L.makeBackup(p, {});
  const afterMissing = await L.snapshot(p);
  check('missing media file: backup refused and names the file', /PA FÈT/.test(bi.text) && /scene3-noaudio\.mp4/.test(bi.text) && !(await p.$('.sheet [data-a=go]')), bi.text.replace(/\s+/g, ' ').slice(0, 120));
  check('missing media file: no backup file written, list unchanged',
    Object.keys(afterMissing.files).filter(k => k.startsWith('backups/')).length === Object.keys(before.files).filter(k => k.startsWith('backups/')).length && L.stable(afterMissing.backupList) === L.stable(before.backupList));

  // ---------- after all that, the good backup still restores ----------
  const ok = await L.restore(p, good);
  check('good backup still restores completely afterwards', /Entegrite verifye: 3 fichye/.test(ok), ok.replace(/\s+/g, ' ').slice(0, 100));

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  await ctx.close();
  process.exit(summary() ? 0 : 1);
})().catch(e => { console.error('FAILED', e); process.exit(2); });
