# Step 3, Part 3A: protection and backup

Branch `etap-3`, started from `8d965c0` (restore point `restore/avan-etap-3`).
Approved scope: Part 3A only. No new preview engine, no schema v3, no change to `main` or
GitHub Pages. Part 3B waits for the phone test of 3A.

## What changed

| Item | Change | Files |
|---|---|---|
| 3A-1 | Stored-data fixtures for every version (Stage 1, v2, v2 with music and unknown fields, damaged v2, future v9). Never edited, only added to. | `tests/fixtures/` |
| 3A-2 | Editing keeps every clip field, including fields a newer version may add (only `start` is recalculated). The Stage 1 copy (`clips`) still has only id/mediaId/in/out. | `js/schema.js` |
| 3A-3 | One tab at a time may change an episode (Web Locks API). Other tabs open it read-only ("🔒 Lekti sèlman") and are told when the first tab leaves. Without Web Locks: old behaviour. | `js/lock.js`, `js/editor.js` |
| 3A-4 | Settings in `localStorage` (`sf.settings`), validated, defaults on any bad value. The language keeps `sf.lang`. | `js/settings.js` |
| 3A-5 | `editor.js` split into `editor.js` (core), `editor-timeline.js`, `editor-media.js`, `editor-settings.js`, `editor-export.js`. Every original line kept, no behaviour change. | `js/editor*.js` |
| 3A-6 | ZIP writer/reader (stored entries, ZIP64), CRC-32, SHA-256 per 8 MB piece. Reads and writes piece by piece (never a whole video in memory). | `js/zip.js` |
| 3A-7 | Full backup `.feyton`. | `js/backup.js` |
| 3A-8 | Verified restore, always as a new copy. | `js/backup.js` |
| 3A-9 | The media bin never removes media used on another track (music, voice) or while the episode is read-only. | `js/editor-media.js` |
| 3A-10 | Settings screen: language, backup/restore, storage, about. Gear button on the home screen. | `js/settings-screen.js`, `js/app.js` |
| 3A-11 | Offline cache `sf-v5` with all new files. | `sw.js` |

Not changed: `js/player.js`, `js/exporter.js`, `js/audio-fill.js`, `js/media.js`,
`js/opfs-worker.js`, `js/timeline.js`, `vendor/`, `manifest.webmanifest`, `icons/`, `index.html`.
Data versions not changed: timeline version 2, IndexedDB version 1.

## Why settings are not in IndexedDB

Opening an IndexedDB database with a lower version than the stored one fails
(`VersionError`). A new store would need version 2, and the app now on the phone (8d965c0)
opens version 1: it could no longer open any project. `localStorage` avoids that.

## The .feyton file

A ZIP with stored (not compressed) entries:

- `media/<id>`: every imported file, byte for byte
- `exports/<id>.mp4`: exported videos, only if "include exported videos" is ticked
- `feyton.json` (last): `format: "studio-feyton-backup"`, `formatVersion: 1`, app version, date,
  `schemaMax`, all records (`series`, `episodes` with timelines and their backups, `media`,
  `exports`), and for every file `size`, `crc32`, `chunks` (SHA-256 of each 8 MB piece) and
  `sha256` (SHA-256 of the list of piece hashes).

### Backup rules

1. Every media record must have its file, with the recorded size, and every `mediaId` in every
   episode (all tracks, backups, unknown fields) must point to a media record. Otherwise the
   backup is refused and the screen lists each problem; nothing is written.
2. Free space is checked first (size + 10 %).
3. The file is written inside the app (`backups/` folder), then read again completely: the
   structure, the manifest bytes and every piece hash. Only then is it called "verified" and
   listed. If anything differs, the file is removed.
4. The user downloads it to the phone (Downloads). After that, the app copy can be removed.
5. Cancel at any time: the unfinished file is removed. Unfinished files left by a closed app are
   removed at the next start (after 10 minutes).
6. Records are read once at the start (a snapshot); imported media files never change, so the
   backup is consistent. A file removed meanwhile makes the backup fail (never incomplete).

### Restore rules

1. The ZIP, the manifest (CRC), the format and versions are checked first. A backup from a newer
   app (`formatVersion` > 1, or any timeline version > 2) is refused.
2. Every file listed must be in the archive with the same size and CRC, and every link
   (episode → series, media → episode, clip → media) must resolve. The archive must not hold
   anything else.
3. Free space is checked (size + 10 %).
4. New ids for everything: a restore is always a copy, nothing is replaced. Series are named
   "… (restore dd/mm)". Records keep `restoredFrom` (old id) and `restoredAt`.
5. Each file is hashed while it is copied, then read back from the phone and hashed again.
6. The database records are written at the end, in ONE transaction (`putAllAtomic`).
7. Any error or cancel: every file written so far is removed; the database is not touched.
8. While restoring, a lock (`sf-files`) stops the start-up cleanup of another tab from removing
   files that have no record yet.

## Tests

| Test | What it proves | Result |
|---|---|---|
| unit (56) | fixtures, keep-fields (fails on the old code, as expected), ZIP vs Python and zlib, ZIP64, damage detection, settings, link mapping | 56/56 |
| `backup.js` | 2 series, 3 episodes, 6 videos + 1 music track, 1 export → backup → Python check → restore on an empty phone (every file SHA-256 identical, every episode/track/clip identical, plays, exports) → restore on the same phone (originals identical, copy added) | 30/30 |
| `restore-bad.js` | 8 bad files refused with nothing changed (changed byte, cut, random, other ZIP, newer format, newer timeline, wrong hash, missing file), cancel restore at 30 %, cancel backup at 20 %, no space, missing media file | 26/26 |
| `protect.js` | second tab read-only and not saved, told when free, music in use not removable, read-only tab cannot remove media, normal removal still works | 10/10 |
| `old-copy.js` | the app now on the phone (8d965c0) opens, edits and saves 3A data (restored copy, music track, backup files, settings) without loss; 3A opens it again | 10/10 |
| all earlier tests | e2e, step1 17/17, review, nav, orphan, upgrade 21/21, sw-update 7/7 | pass |

## Limits (known)

- Music cannot be added from the screen yet (Step 4). The tests put a music clip on the music
  track the way Step 4 will store it, to prove backup and restore keep it.
- A backup needs space for the copy inside the app until it is downloaded and that copy removed.
- Very large downloads (several GB) and the phone's file picker for `.feyton` files must be
  checked on the real phone.
- ZIP64: tested with forced ZIP64 on small files (unit tests) and with a real 4.3 GB file plus a
  file stored after the 4 GB mark (`tests/zip64-big.mjs`, checked by Python; not in run-all,
  needs ~9 GB of disk). A real 4 GB+ backup on a phone was not made.

## Other checks run for 3A

- 20-feature check of everything that worked before: 20/20.
- 1080p exports 16:9 (1920x1080) and 9:16 (1080x1920): H.264 High + AAC 48 kHz stereo, 24.000 s,
  720 frames, sound 440/880 Hz/silence where expected, picture and sound change together (0 ms).
- App served under `/studio-feyton/` like GitHub Pages: e2e, backup (30/30), protect (10/10),
  offline start: pass.
