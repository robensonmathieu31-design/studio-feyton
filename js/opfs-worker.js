// Background helper that writes big files (imports and exports) to private storage.
// It uses "sync access handles", Chrome's most reliable and fastest way to write
// large files (several GB) without filling up memory.
let handle = null, dirHandle = null, fileName = null;

self.onmessage = async (e) => {
  const { cmd, id } = e.data;
  try {
    if (cmd === 'open') {
      const root = await navigator.storage.getDirectory();
      dirHandle = await root.getDirectoryHandle(e.data.folder, { create: true });
      fileName = e.data.name;
      const fh = await dirHandle.getFileHandle(fileName, { create: true });
      handle = await fh.createSyncAccessHandle();
      handle.truncate(0);
    } else if (cmd === 'write') {
      const data = new Uint8Array(e.data.data);
      let written = 0;
      while (written < data.byteLength) {
        const n = handle.write(data.subarray(written), { at: e.data.at + written });
        if (!n) throw new Error('write returned 0 (disk full?)');
        written += n;
      }
    } else if (cmd === 'close') {
      handle.flush();
      handle.close();
      handle = null;
    } else if (cmd === 'abort') {
      if (handle) { try { handle.close(); } catch {} handle = null; }
      if (dirHandle && fileName) { try { await dirHandle.removeEntry(fileName); } catch {} }
    }
    self.postMessage({ id, ok: true });
  } catch (err) {
    self.postMessage({ id, ok: false, name: err.name, message: err.message || String(err) });
  }
};
