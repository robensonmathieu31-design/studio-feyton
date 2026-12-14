// Unit tests: ZIP writer/reader and hashes used by .feyton backups (Part 3A, 3A-6).
// The archives are also checked with Python's zipfile module (an independent reader).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, openSync, writeSync, closeSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import zlib from 'node:zlib';
import { ZipWriter, readZip, entryBlob, hashBlob, crc32, sameHashes, HASH_CHUNK, ZipError } from '../../js/zip.js';

const dir = mkdtempSync(join(tmpdir(), 'sfzip-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));

function fileSink(path) {
  const fd = openSync(path, 'w');
  return { write: async (u8, at) => { writeSync(fd, u8, 0, u8.length, at); }, close: () => closeSync(fd) };
}

async function makeZip(path, files, opts) {
  const sink = fileSink(path);
  const zw = new ZipWriter(sink, opts);
  const hashes = {};
  for (const [name, data] of files) hashes[name] = await zw.addBlob(name, new Blob([data]));
  await zw.finish();
  sink.close();
  return hashes;
}

// Independent check with Python: every entry readable, CRC correct, same bytes.
function pythonCheck(path, files) {
  const script = `
import sys, zipfile, hashlib, json
z = zipfile.ZipFile(sys.argv[1])
bad = z.testzip()
print(json.dumps({"bad": bad, "files": {i.filename: [i.file_size, hashlib.sha256(z.read(i.filename)).hexdigest(), i.compress_type] for i in z.infolist()}}))`;
  const r = JSON.parse(execFileSync('python3', ['-I', '-c', script, path]).toString());
  assert.equal(r.bad, null, 'python: all CRCs correct');
  for (const [name, data] of files) {
    assert.ok(r.files[name], 'python sees ' + name);
    assert.equal(r.files[name][0], data.length);
    assert.equal(r.files[name][1], createHash('sha256').update(data).digest('hex'));
    assert.equal(r.files[name][2], 0, 'stored, not compressed');
  }
  assert.equal(Object.keys(r.files).length, files.length);
}

const sample = () => [
  ['media/abc123', randomBytes(HASH_CHUNK * 2 + 12345)], // crosses two 8 MB pieces
  ['media/empty', Buffer.alloc(0)],
  ['exports/vidéo-ès.mp4', randomBytes(1000)],          // accents in the name
  ['feyton.json', Buffer.from(JSON.stringify({ hello: 'Ayiti' }))],
];

test('crc32 equals zlib crc32 (all lengths 0..70, and 1 MB)', () => {
  for (let n = 0; n <= 70; n++) { const b = randomBytes(n); assert.equal(crc32(b), zlib.crc32(b)); }
  const big = randomBytes(1 << 20);
  assert.equal(crc32(big), zlib.crc32(big));
  // in pieces
  assert.equal(crc32(big.subarray(500)), zlib.crc32(big.subarray(500)));
  assert.equal(crc32(big.subarray(77), crc32(big.subarray(0, 77))), zlib.crc32(big));
});

test('hashBlob: piece hashes are SHA-256 of each 8 MB piece', async () => {
  const data = randomBytes(HASH_CHUNK + 5);
  const h = await hashBlob(new Blob([data]));
  assert.equal(h.size, data.length);
  assert.equal(h.chunks.length, 2);
  assert.equal(h.chunks[0], createHash('sha256').update(data.subarray(0, HASH_CHUNK)).digest('hex'));
  assert.equal(h.chunks[1], createHash('sha256').update(data.subarray(HASH_CHUNK)).digest('hex'));
  assert.equal(h.crc32, zlib.crc32(data));
  const e = await hashBlob(new Blob([]));
  assert.equal(e.size, 0); assert.equal(e.chunks.length, 1);
});

for (const forceZip64 of [false, true]) {
  test(`write + read back + Python check (${forceZip64 ? 'ZIP64 forced' : 'normal ZIP'})`, async () => {
    const files = sample();
    const path = join(dir, forceZip64 ? 'z64.zip' : 'z32.zip');
    const hashes = await makeZip(path, files, { forceZip64 });
    pythonCheck(path, files);
    const blob = new Blob([readFileSync(path)]);
    const entries = await readZip(blob);
    assert.deepEqual([...entries.keys()], files.map(f => f[0]));
    for (const [name, data] of files) {
      const e = entries.get(name);
      assert.equal(e.size, data.length);
      assert.equal(e.crc, zlib.crc32(data));
      const back = await hashBlob(await entryBlob(blob, e));
      assert.ok(sameHashes(back, hashes[name]), 'same hashes after reading back: ' + name);
      const bytes = Buffer.from(await (await entryBlob(blob, e)).arrayBuffer());
      assert.ok(bytes.equals(data), 'same bytes: ' + name);
    }
    if (forceZip64) {
      // ZIP64 end records are present
      const raw = readFileSync(path);
      assert.ok(raw.includes(Buffer.from([0x50, 0x4b, 0x06, 0x06])) && raw.includes(Buffer.from([0x50, 0x4b, 0x06, 0x07])));
    }
  });
}

test('one changed byte inside a file is detected by the hashes', async () => {
  const files = sample();
  const path = join(dir, 'flip.zip');
  const hashes = await makeZip(path, files);
  const raw = readFileSync(path);
  const entries0 = await readZip(new Blob([raw]));
  const e = entries0.get('media/abc123');
  const pos = e.offset + 30 + Buffer.byteLength('media/abc123') + HASH_CHUNK + 100; // in the second piece
  raw[pos] ^= 0x01;
  const blob = new Blob([raw]);
  const back = await hashBlob(await entryBlob(blob, (await readZip(blob)).get('media/abc123')));
  assert.equal(sameHashes(back, hashes['media/abc123']), false);
  assert.equal(back.chunks[0], hashes['media/abc123'].chunks[0], 'first piece still fine');
  assert.notEqual(back.chunks[1], hashes['media/abc123'].chunks[1], 'second piece detected');
  assert.notEqual(back.crc32, e.crc);
});

test('cut, empty or non-ZIP files are refused with a clear code', async () => {
  const files = sample();
  const path = join(dir, 'cut.zip');
  await makeZip(path, files);
  const raw = readFileSync(path);
  for (const [label, bytes, codes] of [
    ['truncated end', raw.subarray(0, raw.length - 10), ['notZip', 'damaged']],
    ['truncated half', raw.subarray(0, raw.length >> 1), ['notZip', 'damaged']],
    ['empty', Buffer.alloc(0), ['notZip']],
    ['random', randomBytes(5000), ['notZip', 'damaged']],
    ['text', Buffer.from('bonjou'.repeat(100)), ['notZip']],
  ]) {
    await assert.rejects(readZip(new Blob([bytes])), (e) => e instanceof ZipError && codes.includes(e.code), label);
  }
});

test('archive made by another tool (Python, compressed) is read; compressed entries are refused', async () => {
  const path = join(dir, 'py.zip');
  execFileSync('python3', ['-I', '-c', `
import zipfile, sys
with zipfile.ZipFile(sys.argv[1], 'w') as z:
    z.writestr(zipfile.ZipInfo('a.txt'), b'hello')
    z.writestr('b.txt', b'x' * 1000, compress_type=zipfile.ZIP_DEFLATED)`, path]);
  const blob = new Blob([readFileSync(path)]);
  const entries = await readZip(blob);
  assert.equal(Buffer.from(await (await entryBlob(blob, entries.get('a.txt'))).arrayBuffer()).toString(), 'hello');
  await assert.rejects(entryBlob(blob, entries.get('b.txt')), (e) => e.code === 'unsupported');
});
