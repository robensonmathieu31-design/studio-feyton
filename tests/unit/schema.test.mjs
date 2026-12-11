// Unit tests: upgrade of Stage 1 projects to timeline version 2 (run: node --test tests/unit/*.test.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import { migrateTimeline, migrateEpisode, normalize, mainClips, withMainClips, emptyTimeline, TIMELINE_VERSION } from '../../js/schema.js';

// An episode exactly as Stage 1 saves it.
const stage1Episode = () => ({
  id: 'ep1', seriesId: 's1', season: 1, number: 1, title: 'Sekrè a', aspect: '16:9', fit: 'contain',
  timeline: { clips: [
    { id: 'a', mediaId: 'm1', in: 2.33, out: 5.01 },
    { id: 'b', mediaId: 'm2', in: 0, out: 8 },
    { id: 'c', mediaId: 'm1', in: 0, out: 6 },
  ] },
  duration: 16.68, createdAt: 1, updatedAt: 2,
});

test('Stage 1 episode: same clips, same order, same in/out after upgrade', () => {
  const ep = stage1Episode();
  const orig = JSON.parse(JSON.stringify(ep.timeline.clips));
  const r = migrateEpisode(ep);
  assert.equal(r.changed, true);
  assert.equal(ep.timeline.version, TIMELINE_VERSION);
  assert.deepEqual(mainClips(ep.timeline), orig);
  assert.deepEqual(ep.timeline.clips, orig, 'Stage 1 copy is the same edit');
});

test('absolute positions are the Stage 1 play order', () => {
  const ep = stage1Episode();
  migrateEpisode(ep);
  const starts = ep.timeline.tracks[0].clips.map(c => +c.start.toFixed(6));
  assert.deepEqual(starts, [0, 2.68, 10.68]);
});

test('tracks: main video track first, plus empty music and voice tracks', () => {
  const ep = stage1Episode();
  migrateEpisode(ep);
  assert.deepEqual(ep.timeline.tracks.map(t => [t.id, t.kind, !!t.main, t.clips.length]),
    [['v1', 'video', true, 3], ['a1', 'audio', false, 0], ['a2', 'audio', false, 0]]);
});

test('backup of the Stage 1 timeline is kept, unchanged, and only once', () => {
  const ep = stage1Episode();
  const orig = JSON.parse(JSON.stringify(ep.timeline));
  migrateEpisode(ep);
  assert.deepEqual(ep.timelineV1Backup, orig);
  // Second upgrade (e.g. an old app copy saved Stage 1 data again): backup is not replaced.
  ep.timeline = { clips: [{ id: 'z', mediaId: 'm9', in: 0, out: 1 }] };
  migrateEpisode(ep);
  assert.deepEqual(ep.timelineV1Backup, orig);
  assert.deepEqual(mainClips(ep.timeline).map(c => c.id), ['z']);
});

test('other episode fields are not touched', () => {
  const ep = stage1Episode();
  const before = { ...ep }; delete before.timeline;
  migrateEpisode(ep);
  const after = { ...ep }; delete after.timeline; delete after.timelineV1Backup;
  assert.deepEqual(after, before);
});

test('upgrading twice changes nothing (idempotent)', () => {
  const ep = stage1Episode();
  migrateEpisode(ep);
  const once = JSON.stringify(ep);
  const r = migrateEpisode(ep);
  assert.equal(r.changed, false);
  assert.equal(JSON.stringify(ep), once);
});

test('empty and missing timelines become an empty version 2 timeline', () => {
  for (const tl of [undefined, null, {}, { clips: [] }, { clips: 'oops' }]) {
    const r = migrateTimeline(tl);
    assert.equal(r.timeline.version, 2);
    assert.equal(mainClips(r.timeline).length, 0);
  }
});

test('broken clips are dropped and counted, good ones kept', () => {
  const r = migrateTimeline({ clips: [
    { id: 'ok', mediaId: 'm1', in: 0, out: 3 },
    { id: 'nan', mediaId: 'm1', in: NaN, out: 3 },
    { id: 'rev', mediaId: 'm1', in: 4, out: 2 },
    null,
    { id: 'nomedia', in: 0, out: 1 },
  ] });
  assert.equal(r.dropped, 4);
  assert.deepEqual(mainClips(r.timeline).map(c => c.id), ['ok']);
});

test('duplicate clip ids are made unique (selection works)', () => {
  const r = migrateTimeline({ clips: [{ id: 'x', mediaId: 'm', in: 0, out: 1 }, { id: 'x', mediaId: 'm', in: 1, out: 2 }] });
  const ids = mainClips(r.timeline).map(c => c.id);
  assert.equal(new Set(ids).size, 2);
  assert.equal(ids[0], 'x');
});

test('timeline from a newer app version is left exactly as it is', () => {
  const future = { version: 3, tracks: [{ id: 'q', kind: 'video', clips: [] }], whatever: 1 };
  const ep = { id: 'e', timeline: future };
  const r = migrateEpisode(ep);
  assert.equal(r.tooNew, true);
  assert.equal(ep.timeline, future);
  assert.equal(ep.timelineV1Backup, undefined);
});

test('normalize repairs a damaged version 2 timeline', () => {
  const tl = { version: 2, tracks: [
    { id: 'a1', kind: 'audio', clips: [{ id: 'm', mediaId: 'x', in: 0, out: 2, start: -5 }] },
    { id: 'v1', kind: 'video', main: true, clips: [{ id: 'c1', mediaId: 'm1', in: 0, out: 2, start: 99 }, { id: 'c2', mediaId: 'm1', in: 2, out: 3, start: 0 }] },
  ] };
  const { timeline } = normalize(tl);
  assert.equal(timeline.tracks[0].id, 'v1', 'main track first');
  assert.deepEqual(timeline.tracks[0].clips.map(c => c.start), [0, 2], 'main track packed, order kept');
  assert.equal(timeline.tracks[1].clips[0].start, 0, 'bad start fixed');
  assert.deepEqual(timeline.clips.map(c => c.id), ['c1', 'c2']);
});

test('version 2 without a main track gets one', () => {
  const { timeline } = normalize({ version: 2, tracks: [] });
  assert.equal(timeline.tracks[0].main, true);
});

test('withMainClips: edits replace the main track, other tracks kept', () => {
  const tl = emptyTimeline();
  tl.tracks[1].clips.push({ id: 'music', mediaId: 'mm', in: 0, out: 30, start: 4 });
  const next = withMainClips(tl, [{ id: 'a', mediaId: 'm', in: 1, out: 3 }, { id: 'b', mediaId: 'm', in: 5, out: 6 }]);
  assert.deepEqual(next.tracks[0].clips.map(c => [c.id, c.start]), [['a', 0], ['b', 2]]);
  assert.deepEqual(next.tracks[1].clips, tl.tracks[1].clips);
  assert.deepEqual(next.clips, [{ id: 'a', mediaId: 'm', in: 1, out: 3 }, { id: 'b', mediaId: 'm', in: 5, out: 6 }]);
  assert.equal(tl.tracks[0].clips.length, 0, 'original not modified');
});

test('a Stage 1 app reading the upgraded data sees the same edit', () => {
  const ep = stage1Episode();
  const orig = JSON.parse(JSON.stringify(ep.timeline.clips));
  migrateEpisode(ep);
  const stored = JSON.parse(JSON.stringify(ep)); // as IndexedDB returns it
  // Stage 1 editor code: this.clips = (ep.timeline?.clips || [])
  assert.deepEqual(stored.timeline?.clips || [], orig);
});
