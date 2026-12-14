// Unit tests: every stored data version (tests/fixtures) opens without losing anything,
// and editing keeps fields this app version does not know (Part 3A, item 3A-1 / 3A-2).
// Run: node --test tests/unit/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { migrateEpisode, mainClips, withMainClips, TIMELINE_VERSION } from '../../js/schema.js';
import * as TL from '../../js/timeline.js';

const load = (name) => JSON.parse(readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8'));
const clone = (x) => JSON.parse(JSON.stringify(x));
const noStart = ({ start, ...rest }) => rest;

test('fixture stage1: every clip kept, same order and in/out, backup kept', () => {
  const ep = load('stage1-episode.json');
  const before = clone(ep);
  const r = migrateEpisode(ep);
  assert.equal(r.tooNew, false);
  assert.equal(r.dropped, 0);
  assert.deepEqual(mainClips(ep.timeline), before.timeline.clips);
  assert.deepEqual(ep.timelineV1Backup, before.timeline);
  for (const k of Object.keys(before)) if (k !== 'timeline') assert.deepEqual(ep[k], before[k], k);
});

test('fixture v2: opening changes nothing at all', () => {
  const ep = load('v2-episode.json');
  const before = clone(ep);
  const r = migrateEpisode(ep);
  assert.equal(r.changed, false);
  assert.deepEqual(ep, before);
});

test('fixture v2-music: music clip, unknown fields on episode/timeline/track/clip all kept when opened', () => {
  const ep = load('v2-music.json');
  const before = clone(ep);
  const r = migrateEpisode(ep);
  assert.equal(r.changed, false);
  assert.deepEqual(ep, before);
});

test('fixture v2-damaged: repaired, every valid clip kept, broken one counted', () => {
  const ep = load('v2-damaged.json');
  const r = migrateEpisode(ep);
  assert.equal(r.tooNew, false);
  assert.equal(r.dropped, 1);
  assert.equal(ep.timeline.tracks[0].main, true, 'main track first');
  const main = mainClips(ep.timeline);
  assert.equal(main.length, 2);
  assert.equal(new Set(main.map(c => c.id)).size, 2, 'unique ids');
  assert.deepEqual(ep.timeline.tracks[0].clips.map(c => c.start), [0, 4], 'positions packed');
  const music = ep.timeline.tracks.find(t => t.id === 'a1');
  assert.equal(music.clips.length, 1, 'music clip kept');
});

test('fixture v9 (future version): read-only, record not touched', () => {
  const ep = load('v9-episode.json');
  const before = clone(ep);
  const r = migrateEpisode(ep);
  assert.equal(r.tooNew, true);
  assert.deepEqual(ep, before);
  assert.ok(TIMELINE_VERSION < 9);
});

// The editor's way of working: take the main clips, run operations, save with withMainClips.
function edit(ep, fn) {
  const clips = fn(mainClips(ep.timeline));
  ep.timeline = withMainClips(ep.timeline, clips);
}

test('editing keeps unknown clip fields: split, trim, move, duplicate, join, delete, undo/redo', () => {
  const ep = load('v2-music.json');
  migrateEpisode(ep);
  const orig = clone(ep.timeline.tracks[0].clips.map(noStart));
  const a = orig[0], b = orig[1];
  const fieldsOf = (c) => { const { id, in: i, out, ...rest } = c; return rest; };
  const check = (label) => {
    for (const c of ep.timeline.tracks[0].clips) {
      const src = [a, b].find(o => o.mediaId === c.mediaId);
      assert.deepEqual(fieldsOf(noStart(c)), fieldsOf(src), label + ': fields of clip ' + c.id);
    }
  };
  // split clip a at 2 s
  edit(ep, (cl) => TL.split(cl, 2).clips); check('split');
  assert.equal(ep.timeline.tracks[0].clips.length, 3);
  // trim the second half
  edit(ep, (cl) => TL.trim(cl, cl[1].id, 'out', 3.5, 10)); check('trim');
  // move it right
  edit(ep, (cl) => TL.move(cl, cl[1].id, 1)); check('move');
  // duplicate clip b
  edit(ep, (cl) => TL.duplicate(cl, 'b').clips); check('duplicate');
  // undo / redo through History (JSON round trip, like the editor)
  const h = new TL.History();
  let cur = mainClips(ep.timeline);
  h.push({ clips: cur, sel: null });
  cur = TL.remove(cur, cur[0].id);
  const undone = h.undo({ clips: cur, sel: null }).clips;
  edit(ep, () => undone); check('undo');
  const redone = h.redo({ clips: undone, sel: null }).clips;
  edit(ep, () => redone); check('redo');
  // join two continuous pieces of the same video
  const ep2 = load('v2-music.json'); migrateEpisode(ep2);
  edit(ep2, (cl) => TL.split(cl, 2).clips);
  edit(ep2, (cl) => TL.join(cl, cl[0].id).clips);
  assert.deepEqual(noStart(ep2.timeline.tracks[0].clips[0]), a, 'join gives back the original clip');
  // delete
  edit(ep, (cl) => TL.remove(cl, cl[0].id)); check('delete');
});

test('editing never touches the music track, unknown track and timeline fields', () => {
  const ep = load('v2-music.json');
  migrateEpisode(ep);
  const before = clone(ep.timeline);
  edit(ep, (cl) => TL.split(cl, 1).clips);
  assert.deepEqual(ep.timeline.tracks[1], before.tracks[1], 'music track');
  assert.deepEqual(ep.timeline.tracks[2], before.tracks[2], 'voice track');
  assert.equal(ep.timeline.futureTimelineField.length, 3);
  assert.equal(ep.timeline.tracks[0].futureTrackField, 'x');
  assert.equal(ep.futureEpisodeField.keep, true);
});

test('Stage 1 copy ("clips") still has only the four Stage 1 fields', () => {
  const ep = load('v2-music.json');
  migrateEpisode(ep);
  edit(ep, (cl) => cl);
  for (const c of ep.timeline.clips) assert.deepEqual(Object.keys(c).sort(), ['id', 'in', 'mediaId', 'out']);
  assert.deepEqual(ep.timeline.clips.map(c => c.id), mainClips(ep.timeline).map(c => c.id));
});

test('mainClips gives no "start" (recalculated) but keeps every other field', () => {
  const ep = load('v2-music.json');
  const c = mainClips(ep.timeline)[0];
  assert.equal('start' in c, false);
  assert.equal(c.speed, 2);
  assert.deepEqual(c.effects, [{ type: 'blur', amount: 3 }]);
});
