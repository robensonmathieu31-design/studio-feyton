// The timeline "brain". It never touches video files: it only keeps a list of
// instructions (which video, from which second to which second). This is what
// makes editing non-destructive.
//
// clip = { id, mediaId, in, out }   (in/out = seconds inside the source video)
// Stage 1: one video track, clips play one after the other (no gaps).
import { uid } from './store.js';

export const MIN_CLIP = 0.2; // shortest allowed clip, in seconds

export function clipDur(c) { return c.out - c.in; }

export function totalDuration(clips) {
  return clips.reduce((s, c) => s + clipDur(c), 0);
}

// Start time of each clip on the timeline.
export function layout(clips) {
  let t = 0;
  return clips.map(c => { const start = t; t += clipDur(c); return { clip: c, start, end: t }; });
}

// Which clip is at timeline time `time`?
export function clipAt(clips, time) {
  const L = layout(clips);
  for (let i = 0; i < L.length; i++) {
    if (time < L[i].end - 1e-6) return { index: i, ...L[i], local: L[i].clip.in + (time - L[i].start) };
  }
  if (L.length) { const i = L.length - 1; return { index: i, ...L[i], local: L[i].clip.out, atEnd: true }; }
  return null;
}

export function newClip(media) {
  return { id: uid(), mediaId: media.id, in: 0, out: media.duration };
}

// ----- Editing operations (each returns a new array; originals untouched) -----
export function split(clips, time) {
  const hit = clipAt(clips, time);
  if (!hit || hit.atEnd) return { error: 'playheadOutside' };
  const c = hit.clip;
  const cut = hit.local;
  if (cut - c.in < MIN_CLIP / 2 || c.out - cut < MIN_CLIP / 2) return { error: 'tooCloseToEdge' };
  const a = { ...c, out: cut };
  const b = { ...c, id: uid(), in: cut };
  const out = clips.slice();
  out.splice(hit.index, 1, a, b);
  return { clips: out, selectId: b.id };
}

export function remove(clips, id) {
  return clips.filter(c => c.id !== id);
}

export function duplicate(clips, id) {
  const i = clips.findIndex(c => c.id === id);
  if (i < 0) return { clips };
  const copy = { ...clips[i], id: uid() };
  const out = clips.slice();
  out.splice(i + 1, 0, copy);
  return { clips: out, selectId: copy.id };
}

export function move(clips, id, dir) {
  const i = clips.findIndex(c => c.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= clips.length) return clips;
  const out = clips.slice();
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

// Join the selected clip with the next one if they are the same video and continuous.
export function join(clips, id) {
  const i = clips.findIndex(c => c.id === id);
  const tryPair = (a, b) => a && b && a.mediaId === b.mediaId && Math.abs(a.out - b.in) < 0.05;
  let k = -1;
  if (tryPair(clips[i], clips[i + 1])) k = i;
  else if (tryPair(clips[i - 1], clips[i])) k = i - 1;
  if (k < 0) return { error: 'cannotJoin' };
  const merged = { ...clips[k], out: clips[k + 1].out };
  const out = clips.slice();
  out.splice(k, 2, merged);
  return { clips: out, selectId: merged.id };
}

export function trim(clips, id, side, newValue, mediaDuration) {
  return clips.map(c => {
    if (c.id !== id) return c;
    if (side === 'in') return { ...c, in: Math.max(0, Math.min(newValue, c.out - MIN_CLIP)) };
    return { ...c, out: Math.min(mediaDuration, Math.max(newValue, c.in + MIN_CLIP)) };
  });
}

// ----- Undo / redo -----
export class History {
  constructor(limit = 100) { this.past = []; this.future = []; this.limit = limit; }
  push(state) {
    this.past.push(JSON.stringify(state));
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }
  undo(current) {
    if (!this.past.length) return null;
    this.future.push(JSON.stringify(current));
    return JSON.parse(this.past.pop());
  }
  redo(current) {
    if (!this.future.length) return null;
    this.past.push(JSON.stringify(current));
    return JSON.parse(this.future.pop());
  }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
}

export function fmtTime(sec, withFrames = false) {
  sec = Math.max(0, sec || 0);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const pad = n => String(n).padStart(2, '0');
  let str = (h ? h + ':' + pad(m) : m) + ':' + pad(s);
  if (withFrames) str += '.' + Math.floor((sec % 1) * 10);
  return str;
}
