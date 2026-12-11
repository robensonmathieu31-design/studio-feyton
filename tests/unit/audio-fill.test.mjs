// Unit tests for the export audio helper (run: node --test tests/unit/)
import test from 'node:test';
import assert from 'node:assert/strict';
import { audioState, fillAudio, OUT_RATE } from '../../js/audio-fill.js';

// A fake decoded buffer whose samples are their own source time (in seconds),
// so the output tells us exactly which source moment was used.
function buf(timestamp, length, sr = OUT_RATE) {
  const d = new Float32Array(length);
  for (let i = 0; i < length; i++) d[i] = timestamp + i / sr;
  return { buffer: { sampleRate: sr, length, numberOfChannels: 1, getChannelData: () => d }, timestamp };
}
async function* iter(list) { for (const b of list) yield b; }
async function run(list, clip, target) {
  const out = [];
  const st = audioState(iter(list), clip.in);
  await fillAudio(st, clip, target, (l) => { out.push(l); }, () => out.length);
  return out;
}
const near = (a, b, eps = 1e-4) => Math.abs(a - b) < eps;

test('contiguous buffers give a continuous time line', async () => {
  const clip = { in: 0, out: 1 };
  const out = await run([buf(0, 24000), buf(0.5, 24000)], clip, 47999);
  assert.equal(out.length, 47999);
  for (let i = 1; i < out.length; i++) assert.ok(near(out[i] - out[i - 1], 1 / OUT_RATE), 'jump at ' + i);
});

test('overlapping buffer: the repeated part is skipped (no drift)', async () => {
  const clip = { in: 0, out: 1 };
  // Second buffer starts 0.1 s too early (repeats 0.4..0.5).
  const out = await run([buf(0, 24000), buf(0.4, 28800)], clip, 47000);
  for (let i = 1; i < out.length; i++) assert.ok(near(out[i] - out[i - 1], 1 / OUT_RATE), 'jump at ' + i + ': ' + out[i - 1] + ' -> ' + out[i]);
  // Sample n must be source time n/48000 (in sync with the picture).
  assert.ok(near(out[40000], 40000 / OUT_RATE));
});

test('buffer fully inside the previous one is ignored', async () => {
  const clip = { in: 0, out: 1 };
  const out = await run([buf(0, 24000), buf(0.1, 4800), buf(0.5, 24000)], clip, 47000);
  for (let i = 1; i < out.length; i++) assert.ok(near(out[i] - out[i - 1], 1 / OUT_RATE), 'jump at ' + i);
});

test('hole between buffers is filled with silence, then time continues', async () => {
  const clip = { in: 0, out: 1 };
  const out = await run([buf(0, 24000), buf(0.6, 19200)], clip, 47000);
  // 0.5..0.6 s is silence (zeros), after that source time matches output time.
  assert.equal(out[26000], 0);
  assert.ok(near(out[30000], 30000 / OUT_RATE, 2e-4));
});

test('1-sample rounding overlap is not treated as an overlap', async () => {
  const clip = { in: 0, out: 1 };
  const out = await run([buf(0, 24000), buf(0.5 - 1 / OUT_RATE, 24001)], clip, 47000);
  assert.equal(out.length, 47000);
});

test('clip in/out points cut the source', async () => {
  const clip = { in: 0.25, out: 0.75 };
  const out = await run([buf(0, 24000), buf(0.5, 24000)], clip, 23999);
  assert.ok(near(out[0], 0.25));
  assert.ok(near(out[23998], 0.25 + 23998 / OUT_RATE));
});

test('44.1 kHz source is resampled to 48 kHz at the right speed', async () => {
  const clip = { in: 0, out: 1 };
  const out = await run([buf(0, 44100, 44100)], clip, 47000);
  assert.ok(near(out[24000], 0.5, 1e-3));
});

test('no audio track: writes nothing (caller adds silence)', async () => {
  const st = audioState(null, 0);
  const out = [];
  await fillAudio(st, { in: 0, out: 1 }, 1000, (l) => { out.push(l); }, () => out.length);
  assert.equal(out.length, 0);
});
