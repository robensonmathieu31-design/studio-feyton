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
import { audioState, fillAudio } from './audio-fill.js';

const FPS = 30;
const SR = 48000; // output audio sample rate
const CHUNK = 1;  // seconds processed per step (keeps audio and video interleaved)
const MAX_RETRIES = 2; // new tries with safer settings when the encoder fails mid-export

// Give the screen a moment to update and react to taps (Cancel button).
// MessageChannel is used instead of setTimeout because Chrome slows timers down
// to once per second (or less) when the app is in the background.
const yieldChannel = new MessageChannel();
const yieldQueue = [];
yieldChannel.port1.onmessage = () => yieldQueue.shift()?.();
export function yieldToUI() {
  return new Promise(r => { yieldQueue.push(r); yieldChannel.port2.postMessage(0); });
}

// True when the error came from the video/audio encoder (and not from Cancel,
// full storage or a damaged source video). Only these are worth a new try.
export function isEncoderFailure(e) {
  return !!(e && e.sfEncoder && e.name !== 'AbortError' && e.name !== 'QuotaExceededError');
}
async function enc(promise) {
  try { return await promise; } catch (e) {
    try { e.sfEncoder = true; } catch {}
    throw e;
  }
}

export function exportSize(aspect, quality) {
  const long = quality === 1080 ? 1920 : 1280;
  const short = quality === 1080 ? 1080 : 720;
  return aspect === '9:16' ? { width: short, height: long } : { width: long, height: short };
}

export async function checkSupport() {
  return typeof VideoEncoder !== 'undefined' && typeof AudioEncoder !== 'undefined'
    && !!(navigator.storage && navigator.storage.getDirectory);
}

// All video settings this phone says it can encode, best first.
// H.264 (avc) is the most compatible, so it comes first, even at a lower size.
async function videoCandidates(aspect, quality) {
  const tries = [];
  for (const q of quality === 1080 ? [1080, 720] : [720]) {
    for (const codec of ['avc', 'hevc', 'vp9', 'av1']) tries.push({ q, codec });
  }
  tries.sort((a, b) => (a.codec === 'avc' ? 0 : 1) - (b.codec === 'avc' ? 0 : 1));
  const ok = [];
  for (const tr of tries) {
    const size = exportSize(aspect, tr.q);
    const bitrate = videoBitrate(tr.q);
    try {
      if (await canEncodeVideo(tr.codec, { ...size, bitrate })) ok.push({ ...tr, ...size, bitrate });
    } catch {}
  }
  return ok;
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
 * opts: { aspect, quality, fit, exportId, mediaMap, onProgress(p, etaSec), onRetry(info), signal }
 * returns { file, codec, audioCodec, width, height, downgraded, retries }
 *
 * If the encoder fails in the middle (some phones say they support a size and
 * then fail), the export starts again automatically with safer settings
 * (720p first), up to MAX_RETRIES times.
 */
export async function exportTimeline(clips, opts) {
  const { aspect, quality } = opts;
  const total = totalDuration(clips);
  if (!clips.length || total <= 0) throw new Error('empty');

  let cands = await videoCandidates(aspect, quality);
  if (!cands.length) throw new Error('no-video-encoder');
  const audioCodec = await pickAudio();
  if (!audioCodec) throw new Error('no-audio-encoder');

  for (let attempt = 0; ; attempt++) {
    const v = cands[0];
    try {
      const r = await exportOnce(clips, opts, v, audioCodec);
      return { ...r, downgraded: v.q !== quality, retries: attempt };
    } catch (e) {
      if (!isEncoderFailure(e) || attempt >= MAX_RETRIES) throw e;
      console.warn('encoder failed, trying safer settings', v.codec, v.q, e);
      // Next try: never a bigger size than the one that failed.
      cands = cands.slice(1).filter(c => c.q <= v.q);
      if (!cands.length) throw e;
      opts.onRetry && opts.onRetry({ attempt: attempt + 1, codec: cands[0].codec, quality: cands[0].q });
    }
  }
}

async function exportOnce(clips, opts, v, audioCodec) {
  const { fit, exportId, mediaMap, onProgress, signal } = opts;
  const total = totalDuration(clips);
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
    await enc(audioSource.add(buf));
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
    await enc(output.start());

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
        const aState = audioState(at ? new AudioBufferSink(at).buffers(clip.in, clip.out) : null, clip.in);
        // Make sure the clip's audio starts exactly where its video starts.
        const aStartTarget = Math.round(start * SR);
        while (samplesWritten < aStartTarget) { const p = pushSample(0, 0); if (p) await p; }

        for (let chunkEnd = start + CHUNK; ; chunkEnd += CHUNK) {
          checkAbort();
          const isLast = chunkEnd >= end - 1e-9;
          const ce = Math.min(chunkEnd, end);

          // --- audio up to ce ---
          const aTarget = isLast ? aEndTarget : Math.round(ce * SR);
          await fillAudio(aState, clip, aTarget, pushSample, () => samplesWritten);
          while (samplesWritten < aTarget) { const p = pushSample(0, 0); if (p) await p; } // silence if no/short audio

          // --- video up to ce ---
          const fTarget = isLast ? fEnd : Math.round(ce * FPS);
          while (frameIdx < fTarget) {
            const r = await vIter.next();
            const wc = r.done ? null : r.value;
            if (wc) ctx.drawImage(wc.canvas, 0, 0, W, H);
            else if (frameIdx === fStart) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); }
            await enc(videoSource.add(frameIdx / FPS, 1 / FPS));
            frameIdx++;
          }
          // Let the screen breathe: update progress, react to the Cancel button.
          await yieldToUI();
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
    await enc(output.finalize());
    await writer.close();
  } catch (e) {
    try { await output?.cancel(); } catch {}
    await writer?.abort();
    await files.remove('exports', exportId + '.mp4');
    throw e;
  }

  const file = await files.get('exports', exportId + '.mp4');
  return { file, codec: v.codec, audioCodec, width: W, height: H };
}
