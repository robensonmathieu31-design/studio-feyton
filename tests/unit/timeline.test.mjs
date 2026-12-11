// Unit tests: timeline editing operations (Stage 1 behaviour that must not change).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as TL from '../../js/timeline.js';

const base = () => [
  { id: 'a', mediaId: 'm1', in: 0, out: 10 },
  { id: 'b', mediaId: 'm2', in: 0, out: 8 },
  { id: 'c', mediaId: 'm3', in: 0, out: 6 },
];
const ids = (cl) => cl.map(c => c.id);

test('layout and total duration', () => {
  const L = TL.layout(base());
  assert.deepEqual(L.map(x => [x.start, x.end]), [[0, 10], [10, 18], [18, 24]]);
  assert.equal(TL.totalDuration(base()), 24);
});

test('clipAt finds the clip and the moment inside the source', () => {
  const h = TL.clipAt(base(), 12.5);
  assert.equal(h.clip.id, 'b'); assert.equal(h.local, 2.5);
  assert.equal(TL.clipAt(base(), 24).atEnd, true);
  assert.equal(TL.clipAt([], 1), null);
});

test('split cuts one clip in two at the playhead', () => {
  const r = TL.split(base(), 5);
  assert.equal(r.clips.length, 4);
  assert.deepEqual([r.clips[0].in, r.clips[0].out, r.clips[1].in, r.clips[1].out], [0, 5, 5, 10]);
  assert.equal(r.selectId, r.clips[1].id);
  assert.equal(TL.totalDuration(r.clips), 24, 'nothing lost');
});

test('split refuses too close to an edge, and outside the timeline', () => {
  assert.equal(TL.split(base(), 0.05).error, 'tooCloseToEdge');
  assert.equal(TL.split(base(), 30).error, 'playheadOutside');
});

test('remove, duplicate, move', () => {
  assert.deepEqual(ids(TL.remove(base(), 'b')), ['a', 'c']);
  const d = TL.duplicate(base(), 'a');
  assert.equal(d.clips.length, 4); assert.equal(d.clips[1].mediaId, 'm1'); assert.notEqual(d.clips[1].id, 'a');
  assert.deepEqual(ids(TL.move(base(), 'b', -1)), ['b', 'a', 'c']);
  assert.deepEqual(ids(TL.move(base(), 'c', 1)), ['a', 'b', 'c'], 'cannot move past the end');
});

test('join puts back two pieces of the same video', () => {
  const s = TL.split(base(), 4).clips;
  const j = TL.join(s, s[0].id);
  assert.equal(j.clips.length, 3);
  assert.deepEqual([j.clips[0].in, j.clips[0].out], [0, 10]);
  assert.equal(TL.join(base(), 'a').error, 'cannotJoin');
});

test('trim keeps at least MIN_CLIP and stays inside the source', () => {
  const t1 = TL.trim(base(), 'a', 'in', 9.95, 10);
  assert.ok(Math.abs(t1[0].in - (10 - TL.MIN_CLIP)) < 1e-9);
  const t2 = TL.trim(base(), 'a', 'out', 50, 10);
  assert.equal(t2[0].out, 10);
  const t3 = TL.trim(base(), 'a', 'in', -3, 10);
  assert.equal(t3[0].in, 0);
});

test('operations never modify the original list', () => {
  const orig = base(); const copy = JSON.stringify(orig);
  TL.split(orig, 5); TL.remove(orig, 'a'); TL.duplicate(orig, 'a'); TL.move(orig, 'a', 1); TL.trim(orig, 'a', 'in', 2, 10); TL.join(orig, 'a');
  assert.equal(JSON.stringify(orig), copy);
});

test('undo / redo', () => {
  const h = new TL.History();
  let cur = base();
  h.push(cur); cur = TL.remove(cur, 'a');
  assert.equal(h.canUndo, true);
  cur = h.undo(cur); assert.deepEqual(ids(cur), ['a', 'b', 'c']);
  cur = h.redo(cur); assert.deepEqual(ids(cur), ['b', 'c']);
  assert.equal(h.redo(cur), null);
});

test('fmtTime', () => {
  assert.equal(TL.fmtTime(0), '0:00');
  assert.equal(TL.fmtTime(65.4, true), '1:05.4');
  assert.equal(TL.fmtTime(3725), '1:02:05');
});
