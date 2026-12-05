// Importing videos: copy into private storage, read info, make small preview pictures.
import { Input, BlobSource, ALL_FORMATS, CanvasSink } from 'mediabunny';
import { db, files, uid } from './store.js';

const urlCache = new Map();

// A playable URL for a stored media file (cached so we create it only once).
export async function mediaURL(mediaId) {
  if (urlCache.has(mediaId)) return urlCache.get(mediaId);
  const f = await files.get('media', mediaId);
  const u = URL.createObjectURL(f);
  urlCache.set(mediaId, u);
  return u;
}
export function forgetURL(mediaId) {
  const u = urlCache.get(mediaId);
  if (u) { URL.revokeObjectURL(u); urlCache.delete(mediaId); }
}

// Read video info with Mediabunny (the same engine used for export,
// so if it can read the file here, it can export it later).
export async function probe(file) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const vt = await input.getPrimaryVideoTrack();
    if (!vt) throw new Error('no-video');
    if (!(await vt.canDecode())) throw new Error('no-decode:' + (vt.codec || '?'));
    const at = await input.getPrimaryAudioTrack();
    const hasAudio = !!(at && (await at.canDecode()));
    const duration = await input.computeDuration();
    return {
      duration,
      width: vt.displayWidth,
      height: vt.displayHeight,
      codec: vt.codec,
      hasAudio,
    };
  } finally {
    input.dispose?.();
  }
}

// Small preview pictures spread over the video, for the timeline film strip.
export async function makeThumbs(file, duration) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const thumbs = [];
  try {
    const vt = await input.getPrimaryVideoTrack();
    const count = Math.max(4, Math.min(30, Math.round(duration / 6)));
    const step = duration / count;
    const sink = new CanvasSink(vt, { height: 72, fit: 'contain', poolSize: 1 });
    const times = Array.from({ length: count }, (_, i) => Math.min(duration - 0.05, i * step + step / 2));
    for await (const wc of sink.canvasesAtTimestamps(times)) {
      if (!wc) { thumbs.push(null); continue; }
      const c = wc.canvas;
      if (c.convertToBlob) {
        const b = await c.convertToBlob({ type: 'image/jpeg', quality: 0.6 });
        thumbs.push(await blobToDataURL(b));
      } else {
        thumbs.push(c.toDataURL('image/jpeg', 0.6));
      }
    }
    return { thumbs, step };
  } catch (e) {
    console.warn('thumbs failed', e);
    return { thumbs, step: duration / Math.max(1, thumbs.length) };
  } finally {
    input.dispose?.();
  }
}

function blobToDataURL(b) {
  return new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });
}

// Full import of one file. onStage(stage, progress0to1)
export async function importFile(file, episodeId, onStage) {
  const id = uid();
  onStage('copy', 0);
  let stored;
  try {
    stored = await files.save('media', id, file, p => onStage('copy', p));
  } catch (e) {
    if (e && (e.name === 'QuotaExceededError')) throw new Error('quota');
    throw e;
  }
  onStage('probe', 0);
  let info;
  try {
    info = await probe(stored);
  } catch (e) {
    await files.remove('media', id);
    throw new Error('unsupported');
  }
  onStage('thumbs', 0);
  const { thumbs, step } = await makeThumbs(stored, info.duration);
  const rec = {
    id, episodeId,
    name: file.name || 'video',
    size: file.size,
    ...info,
    thumbs, thumbStep: step,
    createdAt: Date.now(),
  };
  await db.put('media', rec);
  return rec;
}
