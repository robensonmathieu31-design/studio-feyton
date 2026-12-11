# STUDIO FEYTON — Technical review before Stage 2

Date: 11 December 2026 · Base: commit `303d9c3` (end of Stage 1) · Reviewer: Claude (the original developer, reviewing its own code)

Every finding is labelled:

- **CONFIRMED BUG**: reproduced by a test, or certain from reading the code.
- **RISK**: plausible problem, not reproduced. It may depend on the phone.
- **DESIGN**: architecture that has to change for Stage 2. It is not a bug today.

All tests ran in Chromium 158 (headless, set up to act like a Pixel 7) on a Linux machine without a GPU. **Nothing in this review has been checked on a real Android phone yet.**

---

## Summary

| # | Finding | Type | Action |
|---|---|---|---|
| 1 | Back button during export or import hides the progress, lets a second export start, and the "done" sheet appears on another screen | CONFIRMED BUG | **Fixed in this commit** |
| 2 | Killing the app during export or import leaves an invisible file in storage forever (up to GBs) | CONFIRMED BUG | **Fixed in this commit** |
| 3 | Export set-up failure (encoder refuses the settings) leaves an empty file and a running worker | CONFIRMED BUG (code reading) | **Fixed in this commit** |
| 4 | Screen wake lock not re-requested after the app returns to the foreground during export | CONFIRMED BUG (code + spec) | **Fixed in this commit** |
| 5 | Cancelling an export printed an error in the console | CONFIRMED (cosmetic) | **Fixed in this commit** |
| 6 | Preview pauses at every cut: about 75 ms on average, up to 177 ms; playback falls behind real time | CONFIRMED BUG (measured) | Plan, needs approval (new preview engine) |
| 7 | Timeline model is one magnetic list of clips; no track id, no absolute position | DESIGN | Plan, needs approval (schema v2 + migration) |
| 8 | Export yields with `setTimeout(0)`; hidden tabs throttle timers (1 s, then 1 min) | RISK | Plan (small fix, needs approval) |
| 9 | Long export is lost entirely if interrupted; no resume | RISK | Plan (segmented export) |
| 10 | Encoder may say "supported" and still fail on some Android phones | RISK | Plan (automatic retry at 720p) |
| 11 | Overlapping decoded audio buffers would shift audio inside a clip | RISK | Plan (overlap trimming) |
| 12 | Old exports stay in app storage (1.8 GB per 30-min export) until deleted by hand | RISK (storage growth) | Plan (offer removal after download) |
| 13 | Some Kreyòl labels are unclear | Wording | Proposals below, need a native speaker's approval |

**Verified as working (no bug):** export cancellation cleans up, offline start, audio/video sync across clips (tone tests and the 30-min export), clips whose video starts later than their audio (black frames, audio intact).

---

## 1. Timeline architecture → multiple tracks

### Current state

- `timeline.js` stores `ep.timeline = { clips: [ {id, mediaId, in, out} ] }` (`editor.js:462`).
- Each clip's position is **implied** by its order: `layout()` (`timeline.js:18`) adds up durations. There are no gaps and no overlaps.
- The preview (`player.js`), the export (`exporter.js`, `layout(clips)`) and the editor all assume a single list.
- Media records have no `kind`, so everything is assumed to be video. Imported files without a video track are rejected (`media.js` `probe`).

This is the right shape for one magnetic main track, but it cannot place music under a scene, a voice-over at 12.5 s, or an overlay.

### Proposed schema v2

```js
ep.schemaVersion = 2
ep.timeline = {
  version: 2,
  tracks: [
    { id: 'V1', kind: 'video', role: 'main',    magnetic: true,  muted: false, clips: [...] },
    { id: 'A1', kind: 'audio', role: 'music',   magnetic: false, muted: false, clips: [] },
    { id: 'A2', kind: 'audio', role: 'voice',   magnetic: false, muted: false, clips: [] },
    // Stage 2+: { id: 'V2', kind: 'video', role: 'overlay', ... }, { id: 'A3', role: 'sfx', ... }
  ],
}
clip = { id, mediaId, start, in, out, volume: 1, fadeIn: 0, fadeOut: 0 }
//        start = absolute position on the timeline, in seconds (NEW)
```

Rules:

- **Main track (V1) stays magnetic:** after every edit, `normalize()` recomputes `start` as the running sum of durations. Split, trim, delete and reorder therefore behave exactly as in Stage 1.
- **Other tracks are free:** clips keep their `start`. Overlaps within a track are not allowed (an edit that would overlap is refused or pushed).
- Duration = the latest `start + (out − in)` over all tracks.
- Track ids are short stable strings. Clip ids stay as they are, so undo history and selection keep working.

### Migration without breaking Stage 1 projects

1. A pure function `migrateEpisode(ep)` in `timeline.js`, called in `Editor.init()` before anything else:
   - if `ep.timeline.version` is missing → build `V1` from the old clips (with `start` = running sum), add empty `A1`/`A2`, and keep the original as `ep.timelineV1Backup`;
   - if it is already 2 → return it unchanged (idempotent).
2. Written back on the next save. **No IndexedDB version bump** and no new object stores, so there is no `onupgradeneeded` risk. The migration is per record, and lazy.
3. Media records get `kind: 'video'` when the field is missing; audio-only imports get `kind: 'audio'`.
4. The library screen keeps reading `ep.duration` and `ep.thumb`, which are unchanged.
5. **Tests before any UI work:** a Node unit-test file (`tests/unit/timeline.test.mjs`, no browser) with fixtures for real Stage 1 records → migrate → check the clip order, `in`/`out` and total duration are identical; plus tests for every edit operation on v2. The existing e2e test must pass unchanged.
6. Known limitation: once a project is saved as v2, an older (Stage 1) copy of the app cannot open it. Because the service worker fetches network-first, installed apps update themselves, so in practice this only matters if someone stays offline on an old version.

---

## 2. Preview player: pauses and sync

### Measured (CONFIRMED)

The test timeline had 18 clips (16 cuts of 0.6 s, then two longer clips). Playing for 13 s of real time reached only 11.8 s of timeline: about **75 ms lost per cut on average**, with a **longest frozen picture of 160–177 ms**. Playback never jumped backwards and never got stuck.

### Causes (from the code)

1. The end of a clip is detected only on `requestAnimationFrame` (`player.js:185`), so up to 1 frame late, and only within 20 ms of the out-point.
2. The switch then **awaits `nel.play()`** (`player.js:207`), and starting playback costs tens of milliseconds, more on phones.
3. `_prepareNext()` (`player.js:168`) can mark an element "ready" for an outdated clip if the user edits or seeks during a switch (RISK, not reproduced). Neighbouring clips from the same source make this worse.
4. Audio comes from the `<video>` elements themselves. For Stage 2 (music, voice-over) this cannot stay in sync: separate media elements drift, and starting them cannot be scheduled precisely.

### Options

- **A. Patch the two-element player:** use `requestVideoFrameCallback` to predict the boundary and start the next element slightly early. This reduces, but does not remove, the pauses, and it does nothing for Stage 2 audio mixing. Not recommended as the long-term path.
- **B. New preview engine (recommended):** reuse the export's decoding path for preview.
  - **Clock:** `AudioContext.currentTime` is the master clock.
  - **Audio:** every audio source (clip sound, music, voice-over) is decoded with Mediabunny `AudioBufferSink` and scheduled as `AudioBufferSourceNode`s at exact times, through a `GainNode` per clip/track (volume, fades, mute). This gives sample-accurate cuts and the mixing that Stage 2 needs.
  - **Video:** Mediabunny `CanvasSink` iterators at **preview resolution** (not 1080p). The next clip's iterator opens ~1 s before the cut, so the first frame is already decoded. A frame is drawn when its time ≤ the clock.
  - **Benefit:** "what you see is what you export": preview and export share the same timing code.
  - **Risk:** CPU/battery on low-end phones. Mitigations: decode at canvas size, only one video decoder active plus one opening, fallback to the current player behind a setting for one release.
  - **Acceptance test:** the 18-cut test must reach ≥ 17.8 s of 18 s (≤ 1 frame lost per cut), with no frozen picture over 50 ms in the headless test, then be confirmed on the real phone.

---

## 3. Export engine

### Audio synchronization: verified, with two risks

- Audio sample counts are anchored to the timeline for every clip (`round(start × 48000)` … `round(end × 48000)`), so error **cannot build up** from one clip to the next. Verified: 440/880/660 Hz test tones at the expected times, silent clips stay silent, a clip whose video starts 0.5 s after its audio exports correctly, and the 30-min export has audio and video both at exactly 1800.000 s.
- RISK 11: if a decoder ever returned *overlapping* buffers (the next buffer starting before the previous one ended), the overlap would be appended, shifting audio later **within that clip** (by the overlap). It can never spread past the clip end. Fix: trim the overlap the same way gaps are filled (`exporter.js:219`).
- Quality: resampling is linear (`exporter.js:193`), used only for 44.1 kHz and other non-48 kHz sources. Acceptable for dialogue; a better filter is planned with the Stage 2 mixer.
- Channels: sources with more than 2 channels use only the first two; mono is duplicated.
- Performance / Stage 2: audio is pushed one sample at a time through a function call (`exporter.js:97`), about 86 million calls for 30 min. Stage 2 needs block mixing anyway (sum the tracks per 1 s block with gains and fades), which will also make this faster.

### Storage handling

- Large files are written by `opfs-worker.js` through `FileSystemSyncAccessHandle`. Verified with a 1.84 GB export, JS heap peak 112 MB.
- **CONFIRMED BUG 2 (fixed):** the file is written first and its database record only at the end. A test that killed the browser at 30% left an 8 MB file with no record, invisible in the app and never removed. Imports have the same gap (between copy and record). **Fix:** `cleanupOrphans()` runs 3 s after start-up and removes files in `media/` and `exports/` that have no record and have not changed for 10 minutes (a file still open for writing cannot be removed anyway). Verified: the orphan was removed, every real file was kept, and the episode still opens.
- **CONFIRMED BUG 3 (fixed):** creating the writer, the encoder tracks and `output.start()` happened **outside** the `try`. A set-up failure left an empty file and a running worker. They are now inside the `try`, so cleanup runs.
- RISK 12: finished exports stay in app storage. Proposal: after download or share, offer "remove the copy from STUDIO FEYTON", and show storage use per episode.

### Cancellation

- Verified: cancel at 20% → the partial file is deleted, no record is created, and the sheet closes with a toast. Cancel is checked once per second of video and between clips.
- **CONFIRMED BUG 1 (fixed):** the Android back button left the editor during an export. The export kept running without UI, a second export could be started, and the "done" sheet later appeared on the series screen. Imports had the same problem: a destroyed editor kept importing, and could save over a newly opened editor of the same episode. **Fix:** a navigation guard (`app.js`) with a shared busy state (`ui.js` `setBusy`).
  - During an export, back shows *"Ekspòtasyon an poko fini… Ou vle sispann li?"*. "Anile" keeps exporting; "Sispann ekspòtasyon an" cancels it cleanly, then leaves the editor.
  - During an import, back shows "please wait".
  - A `beforeunload` prompt protects against closing or reloading.
  - Verified by test: the editor stays open, the export continues when the user keeps it, a clean stop leaves no files, and no stray sheet appears.
- **CONFIRMED (cosmetic, fixed):** cancelling no longer logs an error.
- Import still cannot be cancelled (RISK/UX); proposed for Stage 2 polish.

---

## 4. Android Chrome, OPFS and long exports

| Topic | Finding | Type |
|---|---|---|
| Minimum Chrome | WebCodecs, import maps, OPFS and sync access handles in workers need a recent Chrome; treat **Chrome 109+ on Android** as the minimum. The app already warns when WebCodecs/OPFS are missing. | Info |
| Wake lock | Android releases the lock whenever the page is hidden; the app never asked again. **Fixed:** re-requested on `visibilitychange` while exporting. | CONFIRMED (fixed) |
| Background throttling | If the app is hidden during export, Chrome clamps `setTimeout` (1 s, then about 1 per minute after 5 min). The export yields once per second of video with `setTimeout(0)` (`exporter.js:163`), so a hidden export could become extremely slow, and Android may also freeze or kill the tab. **Proposal:** yield with `MessageChannel` (not timer-throttled); show "export paused" when the page becomes hidden. | RISK |
| Interrupted long export | All work is lost if the tab is killed at 90%. **Proposal (later stage):** export in ~2-minute segments to temporary files, then join them without re-encoding (Mediabunny can copy encoded packets). An interruption then costs at most one segment, and the export can resume. | RISK |
| Encoder support | `isConfigSupported` can report H.264 1080×1920 as supported on phones that then fail at run time. **Proposal:** on an encoder error, retry automatically at 720p and show a note. | RISK |
| Storage eviction | OPFS is "best effort" unless `navigator.storage.persist()` is granted (requested after the first import; Chrome decides, and installed PWAs usually get it). **Proposal:** show the persistence status in the library and remind users to download finished episodes. | RISK |
| Quota | Chrome allows an origin a large share of free disk; `estimate()` is approximate. A space check exists before export (estimate). | Info |
| Phone recordings | HEVC, rotation, variable frame rate and **HDR / 10-bit** video from recent phones are untested. HDR drawn into a canvas may look washed out. | RISK — test first on the real phone |
| Uninstall / clear data | Removing the app or clearing site data deletes projects and exports in OPFS. | Info, document it for users |

---

## 5. Kreyòl wording review

The interface text was written by the developer, **not by a native speaker**. These are proposals for the project owner to accept or correct. Nothing has been changed in this commit.

| Key | Current | Proposed | Why |
|---|---|---|---|
| `undo` | Retounen | **Defèt** | "Retounen" means "go back / return" (like the back button); "Defèt / Refè" is a clear pair for undo/redo |
| `moveLeft` / `moveRight` | Avan / Apre | **Mete avan / Mete apre** (or ◀ Deplase, Deplase ▶) | "Avan / Apre" alone does not say that the clip moves |
| `fit` | Plasman imaj | **Kad imaj** | Shorter, clearer for "framing" |
| `landscape` / `portrait` | Laj 16:9 / Wo 9:16 | **Orizontal 16:9 / Vètikal 9:16** | "Laj" (wide) and "Wo" (tall) are understandable but unusual for video formats |
| `zoomIn` / `zoomOut` | Pi pre / Pi lwen | **Zoume / Dezoume** (or keep) | Phone users often know "zoom"; native-speaker check needed |
| `storage` | Plas itilize | **Espas itilize** | Both are fine; "espas" matches the French |
| "liy tan an" (timeline) | liy tan an | keep, or **timeline** | Many Haitian CapCut users say "timeline"; native-speaker check needed |
| `duplicate` | Kopye | keep | Clear |
| `split` / `trim` / `join` | Koupe / Taye / Kole | keep | Clear and natural |

French: `undo` = "Annuler" and `cancel` = "Annuler" are the same word. This is standard in French software (Ctrl+Z = "Annuler"), and undo is shown as an icon, so it is left as is.

Unused keys (`trimHint`, `persistWarn`, `selected`) can be removed or put to use in the Stage 2 UI.

---

## 6. Changes made in this commit (confirmed bugs only)

| File | Change |
|---|---|
| `js/ui.js` | `setBusy()` / `getBusy()`: shared "export/import running" state |
| `js/app.js` | Navigation guard on `hashchange` (Android back), `beforeunload` prompt, start-up `cleanupOrphans()` |
| `js/editor.js` | Import and export register as busy; export can be stopped from the guard; wake lock re-requested when the app is visible again; no console error on cancel |
| `js/exporter.js` | Writer, tracks and `output.start()` moved inside `try` so failures clean up |
| `js/store.js` | `cleanupOrphans()` |
| `js/i18n.js` | 3 new messages (`busyExport`, `stopExport`, `busyImport`) in Kreyòl and French |
| `sw.js` | Cache version `sf-v2`, so installed apps fetch the update |

No feature was removed. The timeline data format is unchanged.

### Tests run after the changes

| Test | Result |
|---|---|
| Main e2e test (import, split, delete, undo/redo, trim, move, play, reload, export 16:9 720p + 9:16 1080p, language) | Pass: identical results to Stage 1; both MP4 files decode |
| Back button during export (keep / stop) | Pass |
| Kill during export → reopen → cleanup | Pass |
| Export cancel cleanup | Pass |
| Offline start | Pass |
| Late-starting video track | Pass |
| 18-cut playback measurement | Unchanged (75 ms per cut); fix needs approval (section 2) |
| 30-minute 1080p export (on-disk profile) | Pass: 571 s, 1920×1080, exactly 1800.000 s, 54,000 frames, JS heap peak 119 MB, file decodes to the end |

---

## 7. Proposed correction plan (waiting for approval)

**Step 1 — Small reliability fixes (low risk, about half a day)**
- `MessageChannel` yield in export; "export paused" notice when hidden (RISK 8).
- Automatic 720p retry when the encoder fails at run time (RISK 10).
- Trim overlapping audio buffers (RISK 11).
- Offer to remove the app's copy after download; show persistence status (RISK 12, eviction).
- Kreyòl wording changes **that the owner approves**.

**Step 2 — Timeline schema v2 + migration (no visible change yet)**
- `migrateEpisode()`, `normalize()`, track-aware edit operations, unit tests with Stage 1 fixtures.
- Editor and export read V1 from the v2 structure. The e2e test must pass unchanged.

**Step 3 — New preview engine (Web Audio clock + CanvasSink)**
- Behind a setting, with the current player as fallback; acceptance test from section 2; real-phone check.

**Step 4 — Stage 2 features on top**
- Audio tracks (music, sound effects), voice-over recording, volume and fades, mixing in preview and export (block mixer).

**Before Step 3: test Stage 1 on the real Android phone** (import real recordings including HDR/HEVC, a 30-min export, back button, offline install). Those results may change the priorities above.
