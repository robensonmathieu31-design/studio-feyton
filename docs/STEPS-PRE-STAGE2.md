# Pre-Stage 2 work: step reports

Approved plan: Step 1 (reliability), Step 2 (timeline schema v2), Step 3 (new preview
engine behind a setting, old preview kept). Each step has its own commit.

## Step 1: export reliability and storage (commit 5d53bf3)

| Change | Where |
|---|---|
| Export yields to the screen with MessageChannel (Chrome slows timers in the background) | `js/exporter.js` `yieldToUI` |
| Notice when coming back after leaving the app during an export | `js/editor.js` |
| Encoder fails mid-export: automatic new try (720p first, never larger), max 2, failed file removed | `js/exporter.js` |
| Overlapping decoded audio buffers trimmed (no drift inside a clip) | `js/audio-fill.js` |
| Downloads remembered; offer to remove the app's copy after download (never automatic) | `js/editor.js` |
| Storage screen: sizes, protection status, "protect data", "remove downloaded exports" | `js/app.js`, `js/store.js` |

Tests: unit (8, audio), `step1.js` 17/17 (simulated 1080p encoder failure, free space, storage
screen, simulated hide), all earlier tests pass, 30-minute 1080p export: 591 s, exactly
1800.000 s, 54,000 frames, 84,376 audio packets, peak JS memory 121 MB (before: 571 s, 119 MB).

Not testable here (needs the phone): the real background behaviour (the test browser cannot be
put in the background in this environment), real phone encoder failures.

## Step 2: timeline schema v2 (commit adb579c)

- `js/schema.js`: tracks (`v1` main video, `a1` music, `a2` voice), clips with absolute `start`.
  Main track stays magnetic, so editing is unchanged.
- Upgrade when an episode is opened; Stage 1 timeline kept in `timelineV1Backup`; the Stage 1
  view (`clips`) is still saved so an older app copy opens the same edit; a timeline from a newer
  version is opened read-only. No IndexedDB version change.
- Service worker: fresh files at install, revalidation on every request (risk reduction for
  updates; not a confirmed bug).

Tests: unit 32/32 (14 upgrade, 10 timeline editing, 8 audio); `upgrade.js` 21/21 (project made
with the real Stage 1 code, opened in the new version, edited and exported, opened again in the
older copy, then the new one); `sw-update.js` 7/7; all earlier tests pass.

## Step 3: new preview engine: NOT started (waiting for phone tests)

Done now (safe, no app change): `tests/preview-accept.js`, the acceptance test for the future
engine. Baseline of the current preview (desktop test browser, 18 clips over 18 s):

| Criterion | Target | Current preview |
|---|---|---|
| A. timeline time after 18.0 s of real time | ≥ 17.8 s | 16.8 s (FAIL) |
| B. longest freeze beyond the normal 0.1 s step | ≤ 50 ms | 77–91 ms (FAIL) |
| C. backward jumps | 0 | 0 (PASS) |

What can be done safely BEFORE phone testing: the acceptance test above, and (if approved)
a prototype engine behind a setting that is OFF by default, measured with the same test on the
desktop browser. What NEEDS the phone: whether the pauses are as bad (or worse) there, decoding
speed of real phone videos (1080p/4K, HEVC, HDR), memory, sound smoothness, battery/heat; the
decision to make the new engine the default.

## Phone test checklist (Android Chrome)

1. Open the app, install it on the home screen, open it from the icon.
2. Import 2–3 real phone videos (one long, one recorded vertically).
3. Split one clip 10 times close together; press play: note if the picture pauses at cuts.
4. Export 1080p 16:9 of a 2–5 minute edit; note the time and whether it finished.
5. During an export, press Home for 30 seconds, then come back: does it continue? Message shown?
6. Download the video; check it plays in the Gallery; then use "Efase kopi aplikasyon an".
7. Home screen: tap the storage line; note "pwoteje / pa pwoteje"; try "Pwoteje done yo".
8. Turn on airplane mode; open the app; your project must open.
