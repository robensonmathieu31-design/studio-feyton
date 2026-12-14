# Test fixtures: stored episode records, one per data version

These are episode records exactly as the app stores them in IndexedDB ("episodes" store).
Every future app version must open all of them without losing anything
(see tests/unit/fixtures.test.mjs). Never edit a fixture after it is added: add a new one.

| File | What it is |
|---|---|
| stage1-episode.json | Stage 1 (before timeline version 2): only `timeline.clips` |
| v2-episode.json | Version 2, as saved by commits adb579c … 8d965c0 |
| v2-music.json | Version 2 with a clip on the music track (a1) and fields this version does not know |
| v2-damaged.json | Version 2 with broken data (bad clip, duplicate ids, wrong order) |
| v9-episode.json | A timeline from a future app version (must open read-only, never rewritten) |
