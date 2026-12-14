// Part 3A test: full backup (.feyton) of several projects with several videos and a
// music track, then restore into an EMPTY phone and into a phone that already has the
// projects. Proves with SHA-256 that every media file, clip, track and project comes back
// unchanged, and that the originals are never touched.
// Run: node backup.js   (app served at APP_URL, default http://localhost:8080)
const { chromium, devices } = require('playwright');
const path = require('path');
const { execFileSync } = require('child_process');
const L = require('./lib3a');
const { check, summary } = L.checker();

(async () => {
  const errors = [];
  const ctxs = [];
  const mkPage = async () => {
    const { ctx, page: p } = await L.phone('backup-' + ctxs.length);
    ctxs.push(ctx);
    p.on('pageerror', e => errors.push(e.message));
    p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    return p;
  };

  // ---------- 1. Phone A: two series, several episodes and videos, a music track, an export ----------
  const p = await mkPage();
  await L.newSeries(p, 'Lakay Manman');
  const ep1 = await L.newEpisode(p, { title: 'Sekrè a', files: ['scene1.mp4', 'scene2.webm', 'scene3-noaudio.mp4'] });
  await L.splitAt(p, 0.2);
  await L.backToSeries(p);
  const ep2 = await L.newEpisode(p, { title: 'Lavi a', files: ['late-video.mp4', 'scene1.mp4'] });
  // a real export (720p) of episode 2
  await p.click('[data-act=export]');
  await p.click('.sheet [data-group=quality] [data-v="720"]');
  await p.click('.sheet [data-a=start]');
  await p.waitForSelector('text=Videyo a pare', { timeout: 300000 });
  await p.click('.sheet [data-a=close]');
  await L.newSeries(p, 'Fanmi Pòl');
  const ep3 = await L.newEpisode(p, { title: 'Vètikal', aspect: '9:16', files: ['scene2.webm'] });
  await L.backToSeries(p);
  const musicId = await L.addMusic(p, ep1);
  const s0 = await L.snapshot(p);
  check('setup: 2 series, 3 episodes, 7 media files (6 videos + 1 music), 1 export',
    s0.series.length === 2 && s0.episodes.length === 3 && s0.media.length === 7 && s0.exports.length === 1,
    `${s0.series.length}/${s0.episodes.length}/${s0.media.length}/${s0.exports.length}`);
  const e1 = s0.episodes.find(e => e.id === ep1);
  check('setup: episode 1 has 4 clips on the main track and 1 music clip', e1.timeline.tracks[0].clips.length === 4 && e1.timeline.tracks.find(t => t.id === 'a1').clips.length === 1);

  // ---------- 2. Backup (with exports) ----------
  const bkPath = path.join(L.OUT, 'backup-test.feyton');
  const r = await L.makeBackup(p, { includeExports: true, saveAs: bkPath });
  check('backup: says finished and verified', /verifye/.test(r.text), r.text.slice(0, 80));
  check('backup: file name STUDIO-FEYTON-sovgad-….feyton', /^STUDIO-FEYTON-sovgad-\d{4}-\d\d-\d\d-\d{4}\.feyton$/.test(r.name || ''), r.name);
  const s1 = await L.snapshot(p);
  check('backup: projects and files unchanged by the backup', L.sameData(s0, s1).length === 0, L.sameData(s0, s1).join(','));
  check('backup: listed in the app as verified', s1.backupList.length === 1 && s1.backupList[0].verified === true);

  // ---------- 3. Independent check of the file with Python ----------
  const py = JSON.parse(execFileSync('python3', ['-I', '-c', `
import sys, zipfile, hashlib, json
z = zipfile.ZipFile(sys.argv[1])
m = json.loads(z.read('feyton.json'))
print(json.dumps({"bad": z.testzip(), "names": z.namelist(), "sha": {i: hashlib.sha256(z.read(i)).hexdigest() for i in z.namelist() if i != 'feyton.json'},
  "counts": m["counts"], "format": m["format"], "files": [[f["path"], f["size"]] for f in m["files"]]}))`, bkPath]).toString());
  check('file: valid ZIP, every CRC correct (Python)', py.bad === null);
  check('file: format studio-feyton-backup, counts 2/3/7/1', py.format === 'studio-feyton-backup' && py.counts.series === 2 && py.counts.episodes === 3 && py.counts.media === 7 && py.counts.exports === 1, JSON.stringify(py.counts));
  const want = Object.fromEntries(Object.entries(s0.files).map(([k, v]) => [k, v.sha256]));
  const inZip = Object.fromEntries(Object.entries(py.sha).map(([k, v]) => [k, v]));
  check('file: every media and export file inside, byte for byte (SHA-256 of whole file)',
    Object.keys(want).length === Object.keys(inZip).length && Object.entries(want).every(([k, v]) => inZip[k] === v),
    `${Object.keys(inZip).length} files`);
  check('file: the music file is inside', !!inZip['media/' + musicId]);

  // ---------- 4. Restore into an EMPTY phone ----------
  const q = await mkPage();
  await q.goto(L.APP + '/#/');
  await q.waitForSelector('.fab');
  const rt = await L.restore(q, bkPath);
  check('restore (empty phone): finished with integrity verified', /Entegrite verifye: 8 fichye/.test(rt), rt.slice(0, 120));
  const s2 = await L.snapshot(q);
  check('restore: same number of series / episodes / media / exports', s2.series.length === 2 && s2.episodes.length === 3 && s2.media.length === 7 && s2.exports.length === 1);
  // map old id -> new id
  const map = {};
  for (const st of ['series', 'episodes', 'media', 'exports']) for (const rec of s2[st]) map[rec.restoredFrom] = rec.id;
  check('restore: every record has new ids (a copy, never the same ids)', ['series', 'episodes', 'media', 'exports'].every(st => s2[st].every(x => x.id !== x.restoredFrom)));
  let filesOk = 0;
  for (const m of s0.media) {
    const f0 = s0.files['media/' + m.id], f2 = s2.files['media/' + map[m.id]];
    if (f0 && f2 && f0.size === f2.size && f0.sha256 === f2.sha256) filesOk++;
  }
  check('restore: every media file identical (SHA-256), music included', filesOk === s0.media.length, `${filesOk}/${s0.media.length}`);
  const x0 = s0.exports[0], x2 = s2.exports[0];
  check('restore: exported video identical (SHA-256)', s0.files['exports/' + x0.id + '.mp4'].sha256 === s2.files['exports/' + x2.id + '.mp4'].sha256);
  // records: identical except ids, links, and the restore marks; mediaIds mapped
  const strip = (o, drop) => { const c = JSON.parse(JSON.stringify(o)); for (const k of drop) delete c[k]; return c; };
  const remap = (o) => JSON.parse(JSON.stringify(o), (k, v) => (k === 'mediaId' && map[v] ? map[v] : v));
  let epOk = 0, tracksOk = 0, clipsTotal = 0;
  for (const e of s0.episodes) {
    const n = s2.episodes.find(x => x.restoredFrom === e.id);
    if (n && n.seriesId === map[e.seriesId] && L.stable(strip(remap(e), ['id', 'seriesId', 'updatedAt'])) === L.stable(strip(n, ['id', 'seriesId', 'restoredFrom', 'restoredAt', 'updatedAt']))) epOk++;
    if (n && L.stable(remap(e.timeline.tracks)) === L.stable(n.timeline.tracks)) tracksOk++;
    clipsTotal += n ? n.timeline.tracks.reduce((k, t) => k + t.clips.length, 0) : 0;
  }
  check('restore: every episode identical (title, format, timeline, backups…)', epOk === 3, `${epOk}/3`);
  check('restore: every track and clip identical (media ids mapped)', tracksOk === 3, `${tracksOk}/3 episodes, ${clipsTotal} clips`);
  const mu = s2.episodes.find(x => x.restoredFrom === ep1).timeline.tracks.find(t => t.id === 'a1').clips[0];
  check('restore: music clip points to the restored music file, same start/volume', mu && mu.mediaId === map[musicId] && mu.start === 2 && mu.volume === 0.7);
  check('restore: media records identical except ids', s0.media.every(m => { const n = s2.media.find(x => x.restoredFrom === m.id); return n && n.episodeId === map[m.episodeId] && L.stable(strip(m, ['id', 'episodeId'])) === L.stable(strip(n, ['id', 'episodeId', 'restoredFrom', 'restoredAt'])); }));
  check('restore: series names marked "(restore dd/mm)"', s2.series.every(x => / \(restore \d\d\/\d\d\)$/.test(x.name)), s2.series.map(x => x.name).join(' | '));

  // The restored episode works: opens with its clips, plays, exports.
  await q.goto(L.APP + '/#/ep/' + map[ep1]);
  await q.waitForSelector('.clip');
  await L.sleep(800);
  check('restored episode opens with its 4 clips', (await q.$$eval('.clip', x => x.length)) === 4);
  await q.click('[data-act=play]'); await L.sleep(1500); await q.click('[data-act=play]');
  const tc = await q.textContent('[data-el=tc]');
  check('restored episode plays', !/^0:00\.0/.test(tc.trim()), tc);
  await q.click('[data-act=export]');
  await q.click('.sheet [data-group=quality] [data-v="720"]');
  await q.click('.sheet [data-a=start]');
  await q.waitForSelector('text=Videyo a pare', { timeout: 300000 });
  const [dl] = await Promise.all([q.waitForEvent('download'), q.click('.sheet [data-a=dl]')]);
  const outMp4 = path.join(L.OUT, 'restored-export.mp4');
  await dl.saveAs(outMp4);
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name,width,height', '-of', 'json', outMp4]).toString());
  const dur = +probe.format.duration;
  check('restored episode exports a valid MP4 (H.264 + AAC, 1280x720, right length)',
    probe.streams.some(s => s.codec_name === 'h264' && s.width === 1280) && probe.streams.some(s => s.codec_name === 'aac') && Math.abs(dur - e1.duration) < 0.1, `${dur.toFixed(2)} s vs ${e1.duration.toFixed(2)} s`);

  // ---------- 5. Restore into phone A (projects already there) ----------
  const s3a = await L.snapshot(p);
  const rt2 = await L.restore(p, bkPath);
  check('restore (phone with projects): finished, verified', /Entegrite verifye/.test(rt2));
  const s3 = await L.snapshot(p);
  const orig = { ...s3, series: s3.series.filter(x => !x.restoredFrom), episodes: s3.episodes.filter(x => !x.restoredFrom), media: s3.media.filter(x => !x.restoredFrom), exports: s3.exports.filter(x => !x.restoredFrom) };
  const origFiles = Object.fromEntries(Object.entries(s3.files).filter(([k]) => k in s0.files));
  check('originals not touched: every record and file identical to before', L.sameData(s0, { ...orig, files: origFiles }).length === 0 && Object.keys(origFiles).length === Object.keys(s0.files).filter(k => !k.startsWith('backups/')).length, L.sameData(s0, { ...orig, files: origFiles }).join(','));
  check('a full copy was added next to them', s3.series.length === 4 && s3.episodes.length === 6 && s3.media.length === 14 && s3.exports.length === 2);
  check('backup list unchanged by restore', L.stable(s3.backupList) === L.stable(s3a.backupList));

  // ---------- 6. Settings screen basics ----------
  await L.openSettings(p);
  const about = await p.textContent('[data-x=about]');
  check('About shows app version, data version and "stays on this phone"', /STUDIO FEYTON 1\.1\.0/.test(about) && /timeline v2/.test(about) && /rete sou telefòn sa a/.test(about), about.replace(/\s+/g, ' ').slice(0, 140));
  await p.click('[data-lang=fr]');
  await p.waitForSelector('text=Sauvegarde et restauration');
  check('Settings in French', true);
  await p.click('[data-lang=ht]');

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  for (const c of ctxs) await c.close();
  process.exit(summary() ? 0 : 1);
})().catch(e => { console.error('FAILED', e); process.exit(2); });
