// ZIP files for backups (.feyton), written and read piece by piece so that a video is
// never loaded whole into memory.
// - "Stored" entries only (no compression: videos are already compressed).
// - ZIP64 when a file or the archive passes 4 GB (or when asked, for tests).
// - Every file gets a CRC-32 (ZIP standard) and a SHA-256 for each 8 MB piece; the
//   backup manifest keeps these, so a restore can prove every byte is unchanged.
// Works in the browser and in Node 20+ (unit tests): uses Blob and crypto.subtle only.

export const HASH_CHUNK = 8 * 1024 * 1024;

// ---------- CRC-32 (slicing-by-8, fast enough for several GB on a phone) ----------
const CRC = (() => {
  const t = new Uint32Array(8 * 256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  for (let n = 0; n < 256; n++) for (let s = 1; s < 8; s++) t[s * 256 + n] = (t[(s - 1) * 256 + n] >>> 8) ^ t[t[(s - 1) * 256 + n] & 0xff];
  return t;
})();

// crc: value returned by the previous call (0 to start). Returns an unsigned number.
export function crc32(u8, crc = 0) {
  let c = ~crc >>> 0, i = 0;
  const n = u8.length, T = CRC;
  for (; i + 8 <= n; i += 8) {
    const a = (u8[i] | (u8[i + 1] << 8) | (u8[i + 2] << 16) | (u8[i + 3] << 24)) ^ c;
    const b = u8[i + 4] | (u8[i + 5] << 8) | (u8[i + 6] << 16) | (u8[i + 7] << 24);
    c = T[1792 + (a & 0xff)] ^ T[1536 + ((a >>> 8) & 0xff)] ^ T[1280 + ((a >>> 16) & 0xff)] ^ T[1024 + (a >>> 24)] ^
        T[768 + (b & 0xff)] ^ T[512 + ((b >>> 8) & 0xff)] ^ T[256 + ((b >>> 16) & 0xff)] ^ T[b >>> 24];
  }
  for (; i < n; i++) c = T[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
export async function sha256Hex(data) { return hex(await crypto.subtle.digest('SHA-256', data)); }

// SHA-256 of the list of piece hashes: one value that stands for the whole file.
export async function listHash(chunks) {
  return sha256Hex(new TextEncoder().encode(chunks.join('\n')));
}

const abortCheck = (signal) => { if (signal && signal.aborted) throw new DOMException('canceled', 'AbortError'); };

// Reads a Blob/File in 8 MB pieces. For each piece: onPiece(u8, offset). Returns the hashes.
// { size, crc32, chunks: [sha256 hex of each piece], sha256: listHash(chunks) }
export async function hashBlob(blob, { onPiece, onBytes, signal } = {}) {
  let crc = 0;
  const chunks = [];
  for (let off = 0; off < blob.size || (off === 0 && blob.size === 0); off += HASH_CHUNK) {
    abortCheck(signal);
    const u8 = new Uint8Array(await blob.slice(off, Math.min(blob.size, off + HASH_CHUNK)).arrayBuffer());
    if (blob.size && u8.length !== Math.min(HASH_CHUNK, blob.size - off)) throw new Error('read-short');
    crc = crc32(u8, crc);
    chunks.push(await sha256Hex(u8));
    if (onPiece) await onPiece(u8, off);
    onBytes && onBytes(u8.length);
    if (!blob.size) break;
  }
  return { size: blob.size, crc32: crc, chunks, sha256: await listHash(chunks) };
}

// Same hashes for bytes already in memory (the manifest).
export async function hashBytes(u8) { return hashBlob(new Blob([u8])); }

// True when two hash results describe the same bytes.
export function sameHashes(a, b) {
  return !!a && !!b && a.size === b.size && a.crc32 === b.crc32 && a.sha256 === b.sha256 &&
    Array.isArray(a.chunks) && Array.isArray(b.chunks) && a.chunks.length === b.chunks.length && a.chunks.every((h, i) => h === b.chunks[i]);
}

// ---------- Writer ----------
const MAX32 = 0xFFFFFFFF;
const enc = new TextEncoder();

function dosTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

// sink: { write(u8, position) → Promise }   (FileWriter in the app, a file in tests)
export class ZipWriter {
  constructor(sink, { forceZip64 = false, now = new Date() } = {}) {
    this.sink = sink; this.pos = 0; this.entries = []; this.force = forceZip64; this.dt = dosTime(now);
  }

  async _write(u8) { await this.sink.write(u8, this.pos); this.pos += u8.length; }

  _localHeader(nameBytes, size, crc, zip64) {
    const extra = zip64 ? 20 : 0;
    const b = new Uint8Array(30 + nameBytes.length + extra), v = new DataView(b.buffer);
    v.setUint32(0, 0x04034b50, true);
    v.setUint16(4, zip64 ? 45 : 20, true);
    v.setUint16(6, 0x0800, true); // names in UTF-8
    v.setUint16(8, 0, true); // stored
    v.setUint16(10, this.dt.time, true); v.setUint16(12, this.dt.date, true);
    v.setUint32(14, crc, true);
    v.setUint32(18, zip64 ? MAX32 : size, true);
    v.setUint32(22, zip64 ? MAX32 : size, true);
    v.setUint16(26, nameBytes.length, true);
    v.setUint16(28, extra, true);
    b.set(nameBytes, 30);
    if (zip64) {
      const o = 30 + nameBytes.length;
      v.setUint16(o, 1, true); v.setUint16(o + 2, 16, true);
      v.setBigUint64(o + 4, BigInt(size), true); v.setBigUint64(o + 12, BigInt(size), true);
    }
    return b;
  }

  // Adds a file read piece by piece from a Blob. Returns its hashes.
  async addBlob(name, blob, { onBytes, signal } = {}) {
    const nameBytes = enc.encode(name);
    const size = blob.size;
    const zip64 = this.force || size >= MAX32;
    const headerAt = this.pos;
    await this._write(this._localHeader(nameBytes, size, 0, zip64));
    const dataAt = this.pos;
    const h = await hashBlob(blob, {
      signal, onBytes,
      onPiece: async (u8, off) => { await this.sink.write(u8, dataAt + off); },
    });
    this.pos = dataAt + size;
    // The CRC is known only now: write it into the header.
    const c = new Uint8Array(4); new DataView(c.buffer).setUint32(0, h.crc32, true);
    await this.sink.write(c, headerAt + 14);
    this.entries.push({ nameBytes, size, crc: h.crc32, offset: headerAt, zip64 });
    return h;
  }

  async addBytes(name, u8) { return this.addBlob(name, new Blob([u8])); }

  async finish() {
    const cdStart = this.pos;
    for (const e of this.entries) {
      const big = this.force || e.zip64 || e.offset >= MAX32;
      const extra = big ? 28 : 0;
      const b = new Uint8Array(46 + e.nameBytes.length + extra), v = new DataView(b.buffer);
      v.setUint32(0, 0x02014b50, true);
      v.setUint16(4, (3 << 8) | 45, true); // made by: Unix, ZIP 4.5
      v.setUint16(6, big ? 45 : 20, true);
      v.setUint16(8, 0x0800, true);
      v.setUint16(10, 0, true);
      v.setUint16(12, this.dt.time, true); v.setUint16(14, this.dt.date, true);
      v.setUint32(16, e.crc, true);
      v.setUint32(20, big ? MAX32 : e.size, true);
      v.setUint32(24, big ? MAX32 : e.size, true);
      v.setUint16(28, e.nameBytes.length, true);
      v.setUint16(30, extra, true);
      v.setUint32(38, (0o100644 << 16) >>> 0, true); // regular file, rw-r--r--
      v.setUint32(42, big ? MAX32 : e.offset, true);
      b.set(e.nameBytes, 46);
      if (big) {
        const o = 46 + e.nameBytes.length;
        v.setUint16(o, 1, true); v.setUint16(o + 2, 24, true);
        v.setBigUint64(o + 4, BigInt(e.size), true); v.setBigUint64(o + 12, BigInt(e.size), true);
        v.setBigUint64(o + 20, BigInt(e.offset), true);
      }
      await this._write(b);
    }
    const cdSize = this.pos - cdStart, n = this.entries.length;
    const z64 = this.force || this.entries.some(e => e.zip64) || cdStart >= MAX32 || cdSize >= MAX32 || n >= 0xFFFF;
    if (z64) {
      const at = this.pos;
      const r = new Uint8Array(56 + 20), v = new DataView(r.buffer);
      v.setUint32(0, 0x06064b50, true);
      v.setBigUint64(4, 44n, true);
      v.setUint16(12, 45, true); v.setUint16(14, 45, true);
      v.setBigUint64(24, BigInt(n), true); v.setBigUint64(32, BigInt(n), true);
      v.setBigUint64(40, BigInt(cdSize), true); v.setBigUint64(48, BigInt(cdStart), true);
      v.setUint32(56, 0x07064b50, true);
      v.setBigUint64(64, BigInt(at), true);
      v.setUint32(72, 1, true);
      await this._write(r);
    }
    const e = new Uint8Array(22), v = new DataView(e.buffer);
    v.setUint32(0, 0x06054b50, true);
    v.setUint16(8, z64 ? 0xFFFF : n, true); v.setUint16(10, z64 ? 0xFFFF : n, true);
    v.setUint32(12, z64 ? MAX32 : cdSize, true); v.setUint32(16, z64 ? MAX32 : cdStart, true);
    await this._write(e);
    return this.pos;
  }
}

// ---------- Reader ----------
export class ZipError extends Error { constructor(code) { super(code); this.code = code; } }

const u8At = async (blob, at, len) => {
  if (at < 0 || at + len > blob.size) throw new ZipError('damaged');
  return new Uint8Array(await blob.slice(at, at + len).arrayBuffer());
};

// Opens a ZIP from a Blob/File. Returns Map(name → entry) with { name, size, crc, method, offset }.
export async function readZip(blob) {
  if (blob.size < 22) throw new ZipError('notZip');
  const tailLen = Math.min(blob.size, 22 + 65535);
  const tail = await u8At(blob, blob.size - tailLen, tailLen);
  const tv = new DataView(tail.buffer);
  let p = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tv.getUint32(i, true) === 0x06054b50) { p = i; break; }
  if (p < 0) throw new ZipError('notZip');
  const eocdAt = blob.size - tailLen + p;
  let n = tv.getUint16(p + 10, true), cdSize = tv.getUint32(p + 12, true), cdStart = tv.getUint32(p + 16, true);
  if (n === 0xFFFF || cdSize === MAX32 || cdStart === MAX32) {
    const loc = await u8At(blob, eocdAt - 20, 20), lv = new DataView(loc.buffer);
    if (lv.getUint32(0, true) !== 0x07064b50) throw new ZipError('damaged');
    const z = await u8At(blob, Number(lv.getBigUint64(8, true)), 56), zv = new DataView(z.buffer);
    if (zv.getUint32(0, true) !== 0x06064b50) throw new ZipError('damaged');
    n = Number(zv.getBigUint64(32, true)); cdSize = Number(zv.getBigUint64(40, true)); cdStart = Number(zv.getBigUint64(48, true));
  }
  if (cdStart + cdSize > blob.size) throw new ZipError('damaged');
  const cd = await u8At(blob, cdStart, cdSize), v = new DataView(cd.buffer);
  const dec = new TextDecoder();
  const out = new Map();
  let o = 0;
  for (let k = 0; k < n; k++) {
    if (o + 46 > cd.length || v.getUint32(o, true) !== 0x02014b50) throw new ZipError('damaged');
    const method = v.getUint16(o + 10, true), crc = v.getUint32(o + 16, true);
    let csize = v.getUint32(o + 20, true), size = v.getUint32(o + 24, true);
    const nl = v.getUint16(o + 28, true), xl = v.getUint16(o + 30, true), cl = v.getUint16(o + 32, true);
    let offset = v.getUint32(o + 42, true);
    if (o + 46 + nl + xl + cl > cd.length) throw new ZipError('damaged');
    const name = dec.decode(cd.subarray(o + 46, o + 46 + nl));
    // ZIP64 extra field: values that were 0xFFFFFFFF, in this order
    for (let x = o + 46 + nl; x + 4 <= o + 46 + nl + xl;) {
      const id = v.getUint16(x, true), len = v.getUint16(x + 2, true);
      if (id === 1) {
        let q = x + 4;
        if (size === MAX32) { size = Number(v.getBigUint64(q, true)); q += 8; }
        if (csize === MAX32) { csize = Number(v.getBigUint64(q, true)); q += 8; }
        if (offset === MAX32) { offset = Number(v.getBigUint64(q, true)); q += 8; }
      }
      x += 4 + len;
    }
    if (out.has(name)) throw new ZipError('damaged');
    out.set(name, { name, size, csize, crc, method, offset });
    o += 46 + nl + xl + cl;
  }
  return out;
}

// The bytes of one stored entry, as a Blob slice (nothing is read yet).
export async function entryBlob(blob, entry) {
  if (entry.method !== 0 || entry.csize !== entry.size) throw new ZipError('unsupported');
  const h = await u8At(blob, entry.offset, 30), v = new DataView(h.buffer);
  if (v.getUint32(0, true) !== 0x04034b50) throw new ZipError('damaged');
  const start = entry.offset + 30 + v.getUint16(26, true) + v.getUint16(28, true);
  if (start + entry.size > blob.size) throw new ZipError('damaged');
  return blob.slice(start, start + entry.size);
}
