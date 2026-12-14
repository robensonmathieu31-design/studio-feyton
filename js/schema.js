// Timeline data format (schema) and safe upgrade of older projects.
//
// Stage 1 format (version 1, no "version" field):
//   timeline = { clips: [{ id, mediaId, in, out }] }      one video track, clips one after the other
//
// Version 2 (prepared for Stage 2: several tracks, absolute positions):
//   timeline = {
//     version: 2,
//     tracks: [
//       { id: 'v1', kind: 'video', main: true, clips: [{ id, mediaId, in, out, start }] },
//       { id: 'a1', kind: 'audio', role: 'music', clips: [] },
//       { id: 'a2', kind: 'audio', role: 'voice', clips: [] },
//     ],
//     clips: [{ id, mediaId, in, out }],   // copy of the main track in the Stage 1 format (see below)
//   }
//   start = position on the timeline in seconds (absolute). On the main video track the
//   clips stay one after the other with no gaps ("magnetic"), so start is recalculated
//   after every edit; future audio tracks will use start freely.
//
// Safety rules:
// - The upgrade never removes a clip and never changes in/out points.
// - The Stage 1 timeline is kept unchanged in episode.timelineV1Backup.
// - "clips" (the Stage 1 view of the main track) is still saved, so if an older copy of
//   the app is opened (e.g. an old offline version), it still shows the same edit. If
//   that old copy saves the episode, it writes only "clips": the next upgrade simply
//   runs again from it.
// - A timeline from a NEWER app version is never rewritten (tooNew).

export const TIMELINE_VERSION = 2;
export const MAIN_TRACK = 'v1';

export function emptyTimeline() {
  return {
    version: TIMELINE_VERSION,
    tracks: [
      { id: MAIN_TRACK, kind: 'video', main: true, clips: [] },
      { id: 'a1', kind: 'audio', role: 'music', clips: [] },
      { id: 'a2', kind: 'audio', role: 'voice', clips: [] },
    ],
    clips: [],
  };
}

const num = (x) => typeof x === 'number' && Number.isFinite(x);

// A clip is usable if it points to a video and has a valid in < out.
function validClip(c) {
  return c && typeof c === 'object' && c.mediaId != null && num(c.in) && num(c.out) && c.out > c.in && c.in >= 0;
}

function v1Clip(c) { return { id: c.id, mediaId: c.mediaId, in: c.in, out: c.out }; }

// Main track: keep order, recalculate positions one after the other.
function packMain(clips) {
  let t = 0;
  return clips.map(c => { const out = { ...c, start: t }; t += c.out - c.in; return out; });
}

/**
 * Upgrade any stored timeline to version 2. Never throws.
 * Returns { timeline, migrated, from, tooNew, dropped }
 *   migrated: true when the stored data was not already version 2 (it must be saved)
 *   dropped:  number of broken clips (missing numbers, out <= in) that could not be kept
 */
export function migrateTimeline(stored) {
  if (stored && num(stored.version) && stored.version > TIMELINE_VERSION) {
    return { timeline: stored, migrated: false, from: stored.version, tooNew: true, dropped: 0 };
  }
  if (stored && stored.version === TIMELINE_VERSION && Array.isArray(stored.tracks)) {
    const n = normalize(stored);
    return { timeline: n.timeline, migrated: n.changed, from: 2, tooNew: false, dropped: n.dropped };
  }
  // Version 1 (Stage 1) or missing/damaged data.
  const list = stored && Array.isArray(stored.clips) ? stored.clips : [];
  const good = list.filter(validClip);
  const tl = emptyTimeline();
  const ids = new Set();
  tl.tracks[0].clips = packMain(good.map(c => {
    const v = v1Clip(c);
    if (v.id == null || ids.has(v.id)) v.id = 'm' + ids.size + '_' + Math.random().toString(36).slice(2, 8);
    ids.add(v.id);
    return v;
  }));
  tl.clips = tl.tracks[0].clips.map(v1Clip);
  return { timeline: tl, migrated: true, from: 1, tooNew: false, dropped: list.length - good.length };
}

/**
 * Repair a version 2 timeline: main track present and first, clips valid, positions packed,
 * unique ids, Stage 1 copy in step. Returns { timeline, changed, dropped }.
 */
export function normalize(tl) {
  const before = JSON.stringify(tl);
  let dropped = 0;
  const tracks = (tl.tracks || []).filter(t => t && typeof t === 'object').map(t => {
    const clips = Array.isArray(t.clips) ? t.clips : [];
    const good = clips.filter(validClip);
    dropped += clips.length - good.length;
    return { ...t, clips: good.map(c => ({ ...c })) };
  });
  // Unique track ids.
  const tids = new Set();
  for (const t of tracks) { if (!t.id || tids.has(t.id)) t.id = (t.kind === 'audio' ? 'a' : 'v') + (tids.size + 1) + '_' + tids.size; tids.add(t.id); }
  let main = tracks.find(t => t.main) || tracks.find(t => t.id === MAIN_TRACK && t.kind === 'video');
  if (!main) { main = { id: tids.has(MAIN_TRACK) ? MAIN_TRACK + '_main' : MAIN_TRACK, kind: 'video', main: true, clips: [] }; tracks.unshift(main); }
  for (const t of tracks) if (t !== main && t.main) delete t.main;
  main.main = true; main.kind = 'video';
  if (tracks[0] !== main) { tracks.splice(tracks.indexOf(main), 1); tracks.unshift(main); }
  // Main track keeps its stored order (the editing order), positions recalculated.
  main.clips = packMain(main.clips);
  // Other tracks: absolute positions; a missing/invalid start becomes 0.
  for (const t of tracks) if (t !== main) t.clips = t.clips.map(c => ({ ...c, start: num(c.start) && c.start >= 0 ? c.start : 0 }));
  // Unique clip ids across the whole timeline.
  const cids = new Set();
  for (const t of tracks) for (const c of t.clips) { if (c.id == null || cids.has(c.id)) c.id = 'c' + cids.size + '_' + Math.random().toString(36).slice(2, 8); cids.add(c.id); }
  const timeline = { ...tl, version: TIMELINE_VERSION, tracks, clips: main.clips.map(v1Clip) };
  return { timeline, changed: JSON.stringify(timeline) !== before, dropped };
}

export function mainTrack(tl) { return tl.tracks.find(t => t.main) || tl.tracks[0]; }

// The main track as a clip list for the editor: { id, mediaId, in, out } plus any other
// field a clip has (for example one added by a newer app version), so editing never
// loses data. Only "start" is left out: on the main track it is recalculated.
export function mainClips(tl) { return mainTrack(tl).clips.map(editClip); }

function editClip(c) { const { start, ...rest } = c; return rest; }

// New timeline with the main track replaced by `clips`; other tracks kept.
// Every field of every clip is kept (only "start" is recalculated); the Stage 1 copy
// ("clips") keeps only the four Stage 1 fields, as before.
export function withMainClips(tl, clips) {
  const main = mainTrack(tl);
  const packed = packMain(clips.filter(validClip).map(editClip));
  return {
    ...tl,
    version: TIMELINE_VERSION,
    tracks: tl.tracks.map(t => (t === main ? { ...t, clips: packed } : t)),
    clips: packed.map(v1Clip),
  };
}

/**
 * Upgrade an episode record in place (memory only; the caller saves it).
 * Keeps the Stage 1 timeline in timelineV1Backup the first time.
 * Returns { changed, tooNew, dropped }
 */
export function migrateEpisode(ep) {
  const r = migrateTimeline(ep.timeline);
  if (r.tooNew) return { changed: false, tooNew: true, dropped: 0 };
  if (r.from === 1 && ep.timeline && ep.timelineV1Backup === undefined) {
    ep.timelineV1Backup = JSON.parse(JSON.stringify(ep.timeline));
  }
  ep.timeline = r.timeline;
  return { changed: r.migrated, tooNew: false, dropped: r.dropped };
}
