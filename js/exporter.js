// Export engine: turns the timeline instructions into a real MP4 file.
// Works 100% on the phone using the browser's built-in video encoder (WebCodecs)
// and the Mediabunny library to read and write MP4 files.
// The result is written straight to private storage (not to memory), so long
// episodes do not crash the phone.
import {
  Input, BlobSource, ALL_FORMATS, CanvasSink, AudioBufferSink,
  Output, Mp4OutputFormat, StreamTarget, CanvasSource, AudioBufferSource,
  canEncodeVideo, canEncodeAudio, QUALITY_HIGH,
} from 'mediabunny';
import { layout, totalDuration } from './timeline.js';
import { files, FileWriter } from './store.js';

const FPS = 30;
const SR = 48000; // output audio sample rate
const CHUNK = 1;  // seconds processed per step (keeps audio and video interleaved)

export function exportSize(aspect, quality) {
  const long = quality === 1080 ? 1920 : 1280;
  const short = quality === 1080 ? 1080 : 720;
  return aspect === '9:16' ? { width: short, height: long } : { width: long, height: short };
}

export async function checkSupport() {
  return typeof VideoEncoder !== 'undefined' && typeof AudioEncoder !== 'undefined'
    && !!(navigator.storage && navigator.storage.getDirectory);
}

// Pick the best codec this phone can encode. H.264 (avc) is the most compatible.
async function pickVideo(aspect, quality) {
  const tries = [];
  for (const q of quality === 1080 ? [1080, 720] : [720]) {
    for (const codec of ['avc', 'hevc', 'vp9', 'av1']) tries.push({ q, codec });
  }
  // Prefer avc at a lower size over a less compatible codec at the higher size.
  tries.sort((a, b) => (a.codec === 'avc' ? 0 : 1) - (b.codec === 'avc' ? 0 : 1));
  for (const tr of tries) {
    const size = exportSize(aspect, tr.q);
    const bitrate = videoBitrate(tr.q);
    try {
      if (await canEncodeVideo(tr.codec, { ...size, bitrate })) return { ...tr, ...size, bitrate };
    } catch {}
  }
  return null;
}

function videoBitrate(q) { return q === 1080 ? 8_000_000 : 4_000_000; }

async function pickAudio() {
  if (await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: SR, bitrate: 160_000 })) return 'aac';
  // Some phones cannot encode AAC: load a built-in AAC encoder instead.
  try {
    const { registerAacEncoder } = await import('../vendor/mediabunny-aac-encoder.min.mjs');
    registerAacEncoder();
    if (await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: SR, bitrate: 160_000 })) return 'aac';
  } catch (e) { console.warn('aac extension failed', e); }
  if (await canEncodeAudio('opus', { numberOfChannels: 2, sampleRate: SR })) return 'opus';
  return null;
}

/**
 * opts: { aspect, quality, fit, exportId, mediaMap, onProgress(p, etaSec), signal }
 * returns { file, codec, audioCodec, width, height, downgraded }
 */
export async function exportTimeline(clips, opts) {
  const { aspect, quality, fit, exportId, mediaMap, onProgress, signal } = opts;
  const total = totalDuration(clips);
  if (!clips.length || total <= 0) throw new Error('empty');

  const v = await pickVideo(aspect, quality);
  if (!v) throw new Error('no-video-encoder');
  const audioCodec = await pickAudio();
  if (!audioCodec) throw new Error('no-audio-encoder');
  const { width: W, height: H } = v;

  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext('2d', { alpha: false });

  const totalFrames = Math.round(total * FPS);
  let writer = null, output = null, videoSource, audioSource;

  const t0 = performance.now();
  let frameIdx = 0;
  let samplesWritten = 0;
  const outL = new Float32Array(SR), outR = new Float32Array(SR);
  let outPos = 0;

  const flushAudio = async () => {
    if (!outPos) return;
    const buf = new AudioBuffer({ length: outPos, numberOfChannels: 2, sampleRate: SR });
    buf.copyToChannel(outL.subarray(0, outPos), 0);
    buf.copyToChannel(outR.subarray(0, outPos), 1);
    outPos = 0;
    await audioSource.add(buf);
  };
  // Writes one stereo sample. Returns a promise only when a buffer is sent to the encoder.
  const pushSample = (l, r) => {
    outL[outPos] = l; outR[outPos] = r; outPos++; samplesWritten++;
    if (outPos === SR) return flushAudio();
  };

  const checkAbort = () => { if (signal && signal.aborted) throw new DOMException('canceled', 'AbortError'); };

  try {
    // Set-up is inside try, so a failure here (e.g. the encoder refuses the settings)
    // also removes the unfinished file and stops the storage worker.
    writer = await FileWriter.open('exports', exportId + '.mp4');
    output = new Output({
      format: new Mp4OutputFormat({ fastStart: 'reserve' }),
      target: new StreamTarget(writer.stream(), { chunked: true, chunkSize: 4 * 1024 * 1024 }),
    });
    videoSource = new CanvasSource(canvas, { codec: v.codec, bitrate: v.bitrate, keyFrameInterval: 2, latencyMode: 'quality' });
    output.addVideoTrack(videoSource, { frameRate: FPS, maximumPacketCount: Math.ceil(totalFrames * 1.05) + 120 });
    audioSource = new AudioBufferSource({ codec: audioCodec, bitrate: audioCodec === 'aac' ? 160_000 : 128_000 });
    output.addAudioTrack(audioSource, { maximumPacketCount: Math.ceil((total * SR) / 480 * 1.3) + 500 });
    await output.start();

    for (const { clip, start, end } of layout(clips)) {
      checkAbort();
      const media = mediaMap[clip.mediaId];
      const file = await files.get('media', clip.mediaId);
      const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
      try {
        const vt = await input.getPrimaryVideoTrack();
        const at = media.hasAudio ? await input.getPrimaryAudioTrack() : null;
        const sink = new CanvasSink(vt, { width: W, height: H, fit: fit === 'cover' ? 'cover' : 'contain', poolSize: 2 });

        // Video frames for this clip: global frame numbers [fStart, fEnd)
        const fStart = Math.round(start * FPS), fEnd = Math.round(end * FPS);
        const times = function* () {
          for (let f = fStart; f < fEnd; f++) yield Math.min(clip.out - 0.001, clip.in + (f / FPS - start) + 0.0005);
        };
        const vIter = sink.canvasesAtTimestamps(times());

        // Audio: decode source buffers, cut to [in, out], convert to 48 kHz stereo.
        const aEndTarget = Math.round(end * SR);
        const aState = { iter: at ? new AudioBufferSink(at).buffers(clip.in, clip.out) : null, pending: [new Float32Array(0), new Float32Array(0)], pendLen: 0, pos: 0, rate: SR, expectT: clip.in, done: !at };
        // Make sure the clip's audio starts exactly where its video starts.
        const aStartTarget = Math.round(start * SR);
        while (samplesWritten < aStartTarget) { const p = pushSample(0, 0); if (p) await p; }

        for (let chunkEnd = start + CHUNK; ; chunkEnd += CHUNK) {
          checkAbort();
          const isLast = chunkEnd >= end - 1e-9;
          const ce = Math.min(chunkEnd, end);

          // --- audio up to ce ---
          const aTarget = isLast ? aEndTarget : Math.round(ce * SR);
          await fillAudio(aState, clip, start, aTarget, pushSample, () => samplesWritten);
          while (samplesWritten < aTarget) { const p = pushSample(0, 0); if (p) await p; } // silence if no/short audio

          // --- video up to ce ---
          const fTarget = isLast ? fEnd : Math.round(ce * FPS);
          while (frameIdx < fTarget) {
            const r = await vIter.next();
            const wc = r.done ? null : r.value;
            if (wc) ctx.drawImage(wc.canvas, 0, 0, W, H);
            else if (frameIdx === fStart) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); }
            await videoSource.add(frameIdx / FPS, 1 / FPS);
            frameIdx++;
          }
          // Let the screen breathe: update progress, react to the Cancel button.
          await new Promise(r => setTimeout(r, 0));
          const p = frameIdx / totalFrames;
          const el = (performance.now() - t0) / 1000;
          onProgress && onProgress(p, p > 0.02 ? el / p - el : null);
          if (isLast) break;
        }
        await vIter.return?.();
        if (aState.iter) await aState.iter.return?.();
      } finally {
        input.dispose?.();
      }
    }
    await flushAudio();
    await output.finalize();
    await writer.close();
  } catch (e) {
    try { await output?.cancel(); } catch {}
    await writer?.abort();
    await files.remove('exports', exportId + '.mp4');
    throw e;
  }

  const file = await files.get('exports', exportId + '.mp4');
  return { file, codec: v.codec, audioCodec, width: W, height: H, downgraded: v.q !== quality };
}

// Pull decoded audio and write resampled stereo samples until `target` total samples.
async function fillAudio(st, clip, start, target, push, written) {
  while (written() < target) {
    // Resample what we have (linear interpolation; ratio = source rate / 48000)
    const ratio = st.rate / SR;
    const [L, R] = st.pending;
    while (written() < target && st.pos + 1 < st.pendLen) {
      const i = Math.floor(st.pos), f = st.pos - i;
      const l = L[i] + (L[i + 1] - L[i]) * f;
      const r = R[i] + (R[i + 1] - R[i]) * f;
      const p = push(l, r);
      if (p) await p;
      st.pos += ratio;
    }
    if (written() >= target) break;
    if (st.done) break;
    // Need more source audio.
    const r = await st.iter.next();
    if (r.done) { st.done = true; break; }
    const { buffer, timestamp } = r.value;
    st.rate = buffer.sampleRate;
    const sr = buffer.sampleRate;
    const s0 = Math.max(0, Math.round((clip.in - timestamp) * sr));
    const s1 = Math.min(buffer.length, Math.round((clip.out - timestamp) * sr));
    if (s1 <= s0) continue;
    const c0 = buffer.getChannelData(0);
    const c1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : c0;
    // If the source audio has a hole (or starts late), fill it with silence to stay in sync.
    const bufT = timestamp + s0 / sr;
    const gap = Math.max(0, Math.round((bufT - st.expectT) * sr));
    const fillGap = gap > sr * 0.01 ? gap : 0;
    st.expectT = timestamp + s1 / sr;
    // Drop consumed samples, keep the rest (incl. the last one, for interpolation).
    const drop = Math.max(0, Math.min(L.length, Math.floor(st.pos)));
    const keepL = L.subarray(drop), keepR = R.subarray(drop);
    st.pos -= drop;
    const n = keepL.length + fillGap + (s1 - s0);
    const nL = new Float32Array(n), nR = new Float32Array(n);
    nL.set(keepL); nR.set(keepR);
    nL.set(c0.subarray(s0, s1), keepL.length + fillGap);
    nR.set(c1.subarray(s0, s1), keepR.length + fillGap);
    st.pending = [nL, nR];
    st.pendLen = nL.length;
  }
}
