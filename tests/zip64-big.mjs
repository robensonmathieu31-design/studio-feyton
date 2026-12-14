// Heavy test (not in run-all): a real ZIP64 archive with a 4.3 GB file, written and read
// with the app's own zip.js, then checked with Python. Needs about 9 GB of free disk.
// Run: node zip64-big.mjs [folder]
import { openSync, writeSync, readSync, closeSync, ftruncateSync, rmSync, statSync, mkdirSync } from 'node:fs';

// Node's own openAsBlob() gets the size of files over 4 GB wrong (it keeps only 32 bits),
// so this test reads the file through a small Blob-like object (size + slice + arrayBuffer),
// which is all zip.js uses. In the browser, a real File is used.
class FileBlob {
  constructor(path, start = 0, end = statSync(path).size) { this.path = path; this.start = start; this.end = end; }
  get size() { return this.end - this.start; }
  slice(a = 0, b = this.size) { return new FileBlob(this.path, this.start + Math.max(0, a), this.start + Math.min(this.size, b)); }
  async arrayBuffer() {
    const buf = Buffer.alloc(this.size);
    const fd = openSync(this.path, 'r');
    try { let o = 0; while (o < buf.length) { const n = readSync(fd, buf, o, buf.length - o, this.start + o); if (!n) break; o += n; } } finally { closeSync(fd); }
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
  }
}
const openAsBlob = async (p) => new FileBlob(p);
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { ZipWriter, readZip, entryBlob, hashBlob, sameHashes } from '../js/zip.js';

const dir = process.argv[2] || join(process.cwd(), 'test-output', 'zip64');
mkdirSync(dir, { recursive: true });
const src = join(dir, 'big.bin'), out = join(dir, 'big.feyton');
const SIZE = 4_300_000_000;
// Source: 4.3 GB, mostly zeros, with marks every 512 MB so the content is not uniform.
let fd = openSync(src, 'w');
ftruncateSync(fd, SIZE);
const mark = (txt, at) => { const b = Buffer.from(txt); writeSync(fd, b, 0, b.length, at); };
for (let at = 0; at < SIZE; at += 512 << 20) mark('STUDIO FEYTON ' + at, at);
mark('END', SIZE - 3);
closeSync(fd);

const t0 = Date.now();
fd = openSync(out, 'w');
const zw = new ZipWriter({ write: async (u8, at) => { writeSync(fd, u8, 0, u8.length, at); } });
const small = await zw.addBlob('media/small', new Blob([Buffer.from('bonjou')]));
const big = await zw.addBlob('media/big', await openAsBlob(src));
const after = await zw.addBlob('media/after-4gb', new Blob([Buffer.from('apre 4 Go')])); // offset > 4 GB
await zw.finish();
closeSync(fd);
console.log('written', statSync(out).size, 'bytes in', (Date.now() - t0) / 1000, 's');

const blob = await openAsBlob(out);
const entries = await readZip(blob);
const back = await hashBlob(await entryBlob(blob, entries.get('media/big')));
const ok1 = sameHashes(back, big) && entries.get('media/big').size === SIZE;
const ok2 = Buffer.from(await (await entryBlob(blob, entries.get('media/after-4gb'))).arrayBuffer()).toString() === 'apre 4 Go';
const ok3 = entries.get('media/after-4gb').offset > 2 ** 32;
console.log(ok1 ? 'PASS' : 'FAIL', ' 4.3 GB file read back with the same hashes (zip.js)');
console.log(ok2 && ok3 ? 'PASS' : 'FAIL', ' file stored after the 4 GB mark is read correctly (offset', entries.get('media/after-4gb').offset, ')');
const py = execFileSync('python3', ['-I', '-c', `
import sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
print(z.testzip(), [(i.filename, i.file_size) for i in z.infolist()], z.read('media/after-4gb').decode())`, out]).toString().trim();
const ok4 = py.startsWith('None') && py.includes(String(SIZE)) && py.endsWith('apre 4 Go');
console.log(ok4 ? 'PASS' : 'FAIL', ' Python zipfile: all CRCs correct, sizes and contents right  (' + py.slice(0, 120) + ')');
rmSync(dir, { recursive: true, force: true });
process.exit(ok1 && ok2 && ok3 && ok4 ? 0 : 1);
