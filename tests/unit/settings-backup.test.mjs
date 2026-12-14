// Unit tests: settings (3A-4) and the backup helpers that find and rename media links (3A-7/8).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// A tiny localStorage for Node.
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const { getSetting, setSetting, allSettings } = await import('../../js/settings.js');
const { mediaRefs, remapMediaIds, backupFileName, listBackups } = await import('../../js/backup.js');

test('settings: default when nothing is stored', () => {
  store.clear();
  assert.equal(getSetting('backupExports'), false);
  assert.deepEqual(allSettings(), { backupExports: false });
});

test('settings: saved value is read back', () => {
  store.clear();
  assert.equal(setSetting('backupExports', true), true);
  assert.equal(getSetting('backupExports'), true);
});

test('settings: invalid values refused, damaged storage falls back to defaults', () => {
  store.clear();
  assert.equal(setSetting('backupExports', 'yes'), false);
  assert.equal(getSetting('backupExports'), false);
  store.set('sf.settings', '{not json');
  assert.equal(getSetting('backupExports'), false);
  store.set('sf.settings', JSON.stringify({ backupExports: 'x' }));
  assert.equal(getSetting('backupExports'), false);
  store.set('sf.settings', '[1,2]');
  assert.equal(getSetting('backupExports'), false);
  assert.throws(() => getSetting('nope'));
});

test('settings: the language key (sf.lang) is not touched', () => {
  store.clear();
  store.set('sf.lang', 'fr');
  setSetting('backupExports', true);
  assert.equal(store.get('sf.lang'), 'fr');
});

const load = (n) => JSON.parse(readFileSync(new URL('../fixtures/' + n, import.meta.url), 'utf8'));

test('mediaRefs finds media on every track, in backups and in unknown fields', () => {
  const ep = load('v2-music.json');
  ep.timelineV1Backup = { clips: [{ id: 'z', mediaId: 'old1', in: 0, out: 1 }] };
  ep.future = { deep: [{ mediaId: 'f1' }] };
  assert.deepEqual([...mediaRefs(ep)].sort(), ['f1', 'm1', 'm2', 'm9', 'old1']);
});

test('remapMediaIds changes every link and nothing else', () => {
  const ep = load('v2-music.json');
  const map = new Map([['m1', 'N1'], ['m2', 'N2'], ['m9', 'N9']]);
  const r = remapMediaIds(ep, map);
  assert.deepEqual([...mediaRefs(r)].sort(), ['N1', 'N2', 'N9']);
  const back = remapMediaIds(r, new Map([['N1', 'm1'], ['N2', 'm2'], ['N9', 'm9']]));
  assert.deepEqual(back, ep, 'mapping back gives the same record');
  assert.deepEqual(load('v2-music.json'), ep, 'original not modified');
});

test('backup file name', () => {
  assert.equal(backupFileName(new Date(2026, 11, 14, 9, 5)), 'STUDIO-FEYTON-sovgad-2026-12-14-0905.feyton');
});

test('backup list: damaged storage gives an empty list', () => {
  store.set('sf.backups', 'x'); assert.deepEqual(listBackups(), []);
  store.set('sf.backups', '{}'); assert.deepEqual(listBackups(), []);
  store.set('sf.backups', JSON.stringify([{ id: 'a' }, null, { x: 1 }])); assert.deepEqual(listBackups(), [{ id: 'a' }]);
});
