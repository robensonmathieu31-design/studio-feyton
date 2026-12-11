// Audio helper for the export engine (no browser APIs needed, so it can be unit tested).
//
// Takes decoded source audio buffers one by one, keeps only the part inside the
// clip [in, out], fixes timing problems in the source, and writes 48 kHz stereo
// samples until the output reaches `target` samples.
//
// Timing problems handled:
// - a HOLE between two buffers (or audio that starts late): filled with silence;
// - an OVERLAP (a buffer that starts before the previous one ended, which some
//   phone decoders produce): the repeated part is skipped, so the sound of the
//   clip does not drift later and later.

export const OUT_RATE = 48000;
const GAP_MIN = 0.01;      // holes shorter than 10 ms are ignored (normal rounding)
const OVERLAP_MIN = 2;     // overlaps of 1 sample are rounding, not a real overlap

/**
 * Creates the state for one clip.
 * iter: async iterator of { buffer, timestamp } (Mediabunny AudioBufferSink.buffers), or null for no audio.
 */
export function audioState(iter, clipIn) {
  return { iter, pending: [new Float32Array(0), new Float32Array(0)], pendLen: 0, pos: 0, rate: OUT_RATE, expectT: clipIn, done: !iter };
}

/**
 * Pull decoded audio and write resampled stereo samples until written() reaches target.
 * push(l, r) writes one sample and may return a promise (then it is awaited).
 */
export async function fillAudio(st, clip, target, push, written) {
  while (written() < target) {
    // Resample what we have (linear interpolation; ratio = source rate / 48000)
    const ratio = st.rate / OUT_RATE;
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
    const sr = buffer.sampleRate;
    let s0 = Math.max(0, Math.round((clip.in - timestamp) * sr));
    const s1 = Math.min(buffer.length, Math.round((clip.out - timestamp) * sr));
    // Overlap with audio already used: skip the repeated samples.
    const overlap = Math.round((st.expectT - (timestamp + s0 / sr)) * sr);
    if (overlap >= OVERLAP_MIN) s0 += overlap;
    if (s1 <= s0) continue;
    st.rate = sr;
    const c0 = buffer.getChannelData(0);
    const c1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : c0;
    // If the source audio has a hole (or starts late), fill it with silence to stay in sync.
    const bufT = timestamp + s0 / sr;
    const gap = Math.max(0, Math.round((bufT - st.expectT) * sr));
    const fillGap = gap > sr * GAP_MIN ? gap : 0;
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
