# STUDIO FEYTON

A video editing studio for Haitian drama series (*feyton*), made to run on an **Android phone in Google Chrome**.
Interface in **Kreyòl ayisyen** and **Français**.

## Stage 1 — what works now

- **Library:** Series → Season → Episode
- **Import videos** from the phone gallery. The app keeps a private copy, so the originals are never changed.
- **Live preview** in 16:9 or 9:16
- **Timeline:** scroll to move the white playhead, pinch or use the buttons to zoom
- **Split**, **trim** (drag the red handles), **delete**, **duplicate**, **reorder** and **join** clips
- **Undo / Redo**
- **Automatic saving**: close the app and your work is still there
- **MP4 export**: 16:9 (1280×720 or 1920×1080) or 9:16 (720×1280 or 1080×1920), H.264 video + AAC audio
- **Download, share or watch** exported videos
- **Installable** on the home screen, and works offline

## How it is built (simple version)

| Part | File | Job |
|---|---|---|
| Screens | `js/app.js`, `js/editor.js`, `js/ui.js` | What you see and tap |
| Words | `js/i18n.js` | Kreyòl and French text |
| Storage | `js/store.js` | Saves projects (IndexedDB) and video copies (private file storage) |
| Timeline brain | `js/timeline.js` | The list of instructions (which video, from which second to which second) |
| Timeline format | `js/schema.js` | Timeline version 2 (tracks, positions) and the safe upgrade of Stage 1 projects |
| Preview | `js/player.js` | Plays the instructions live |
| Import | `js/media.js` | Copies videos, reads their info, makes small preview pictures |
| Export | `js/exporter.js`, `js/audio-fill.js` | Builds the final MP4 with the phone's video encoder (WebCodecs) and [Mediabunny](https://mediabunny.dev) |
| Offline | `sw.js`, `manifest.webmanifest` | Home-screen install and offline use |

There is no server. Everything happens on the phone.

## Libraries

- `vendor/mediabunny.min.mjs`: Mediabunny 1.66.5 (MPL-2.0), reads and writes MP4
- `vendor/mediabunny-aac-encoder.min.mjs`: AAC audio encoder, used only on phones that lack one

## Run it on a computer (for developers)

```
python3 -m http.server 8080
# open http://localhost:8080
```

## Tests (for developers)

Needs Node 18+, Playwright with Chromium, ffmpeg and Python 3.

```
cd tests
bash make-test-media.sh          # makes the small test videos (once)
node --test unit/*.test.mjs      # unit tests (timeline, upgrade, export audio)
bash run-all.sh                  # every browser test (except the 30-minute one)
node upgrade.js                  # Stage 1 project -> new version -> older copy -> new version
bash make-test-media.sh --long && node long.js   # 30-minute 1080p export (about 10 minutes)
```

Things these tests cannot check (they need a real Android phone): leaving the app during an
export, real phone encoders, HDR/HEVC phone videos, storage limits on the phone.
