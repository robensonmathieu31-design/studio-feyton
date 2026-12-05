// Preview player: reads the timeline instructions and shows the result live.
// It uses two hidden <video> elements (A and B): while one plays the current
// clip, the other is prepared at the start of the next clip, so the switch is smooth.
import { clipAt, layout, totalDuration } from './timeline.js';
import { mediaURL } from './media.js';

export function drawFit(ctx, src, sw, sh, W, H, fit) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  if (!sw || !sh) return;
  const s = fit === 'cover' ? Math.max(W / sw, H / sh) : Math.min(W / sw, H / sh);
  const dw = sw * s, dh = sh * s;
  ctx.drawImage(src, (W - dw) / 2, (H - dh) / 2, dw, dh);
}

export class Player {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.els = [this._makeVideo(), this._makeVideo()];
    this.cur = 0; // index of active element
    this.clips = [];
    this.fit = 'contain';
    this.time = 0;
    this.playing = false;
    this.listeners = { time: [], state: [] };
    this._seekToken = 0;
    this._loop = this._loop.bind(this);
  }

  _makeVideo() {
    const v = document.createElement('video');
    v.playsInline = true;
    v.preload = 'auto';
    v.muted = false;
    v.setAttribute('playsinline', '');
    v.style.display = 'none';
    document.body.appendChild(v);
    return v;
  }

  on(ev, fn) { this.listeners[ev].push(fn); }
  _emit(ev, v) { for (const fn of this.listeners[ev]) fn(v); }

  get duration() { return totalDuration(this.clips); }

  setClips(clips) {
    this.clips = clips;
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    this.time = Math.min(this.time, this.duration);
    this.seek(this.time);
  }
  setFit(fit) { this.fit = fit; this.redraw(); }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(2, Math.round(r.width * dpr)), h = Math.max(2, Math.round(r.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this.redraw();
  }

  redraw() {
    const el = this.els[this.cur];
    const { width: W, height: H } = this.canvas;
    if (!this.clips.length || !el.videoWidth) {
      this.ctx.fillStyle = '#000'; this.ctx.fillRect(0, 0, W, H);
      return;
    }
    drawFit(this.ctx, el, el.videoWidth, el.videoHeight, W, H, this.fit);
  }

  async _load(el, mediaId) {
    if (el.dataset.mid === mediaId && el.readyState >= 1) return;
    el.dataset.mid = mediaId;
    el.src = await mediaURL(mediaId);
    await new Promise((res) => {
      if (el.readyState >= 1) return res();
      const done = () => { el.removeEventListener('loadedmetadata', done); el.removeEventListener('error', done); res(); };
      el.addEventListener('loadedmetadata', done);
      el.addEventListener('error', done);
    });
  }

  _seekEl(el, t) {
    return new Promise((res) => {
      if (Math.abs(el.currentTime - t) < 0.001 && el.readyState >= 2) return res();
      const done = () => { el.removeEventListener('seeked', done); clearTimeout(to); res(); };
      const to = setTimeout(done, 3000);
      el.addEventListener('seeked', done);
      el.currentTime = t;
    });
  }

  // Show the frame at timeline time t (coalesces fast scrubbing).
  async seek(t) {
    this.time = Math.max(0, Math.min(t, this.duration));
    if (this.playing) { this.pause(); }
    const token = ++this._seekToken;
    if (this._seeking) { this._pending = true; return; }
    this._seeking = true;
    try {
      do {
        this._pending = false;
        const hit = clipAt(this.clips, this.time);
        if (!hit) { this.redraw(); break; }
        const el = this.els[this.cur];
        await this._load(el, hit.clip.mediaId);
        await this._seekEl(el, Math.min(hit.local, hit.clip.out - 0.001));
        this.redraw();
      } while (this._pending);
    } finally {
      this._seeking = false;
    }
    if (token === this._seekToken) this._emit('time', this.time);
  }

  // Show a frame of a source video directly (used while trimming).
  async peek(mediaId, local) {
    const el = this.els[this.cur];
    if (this._peeking) { this._peekNext = [mediaId, local]; return; }
    this._peeking = true;
    try {
      let job = [mediaId, local];
      while (job) {
        this._peekNext = null;
        await this._load(el, job[0]);
        await this._seekEl(el, job[1]);
        this.redraw();
        job = this._peekNext;
      }
    } finally { this._peeking = false; }
  }

  async play() {
    if (this.playing || !this.clips.length) return;
    if (this.time >= this.duration - 0.05) this.time = 0;
    const hit = clipAt(this.clips, this.time);
    this.playing = true;
    this._emit('state', true);
    const el = this.els[this.cur];
    this._active = { index: hit.index, start: hit.start, clip: hit.clip };
    try {
      await this._load(el, hit.clip.mediaId);
      await this._seekEl(el, hit.local);
      if (!this.playing) return;
      await el.play();
    } catch (e) {
      console.warn('play failed', e);
      this.pause();
      return;
    }
    this._prepareNext();
    requestAnimationFrame(this._loop);
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    for (const el of this.els) el.pause();
    this._emit('state', false);
    this._emit('time', this.time);
  }

  toggle() { this.playing ? this.pause() : this.play(); }

  async _prepareNext() {
    const a = this._active;
    const next = this.clips[a.index + 1];
    if (!next) return;
    const other = this.els[1 - this.cur];
    this._nextReady = false;
    await this._load(other, next.mediaId);
    await this._seekEl(other, next.in);
    this._nextReady = true;
  }

  _loop() {
    if (!this.playing) return;
    if (this._switching) { requestAnimationFrame(this._loop); return; }
    const el = this.els[this.cur];
    const a = this._active;
    const c = a.clip;
    const reachedEnd = el.currentTime >= c.out - 0.02 || el.ended;
    if (reachedEnd) {
      const next = this.clips[a.index + 1];
      if (!next) {
        this.time = this.duration;
        this.redraw();
        this.pause();
        return;
      }
      // Switch to the other video element, which is already waiting at next.in
      el.pause();
      this.cur = 1 - this.cur;
      const L = layout(this.clips);
      this._active = { index: a.index + 1, start: L[a.index + 1].start, clip: next };
      const nel = this.els[this.cur];
      this._switching = true;
      const go = async () => {
        try {
        if (!this._nextReady || nel.dataset.mid !== next.mediaId) {
          await this._load(nel, next.mediaId);
          await this._seekEl(nel, next.in);
        }
        if (this.playing) { try { await nel.play(); } catch {} }
        } finally { this._switching = false; }
        this._prepareNext();
      };
      go();
      requestAnimationFrame(this._loop);
      return;
    }
    this.time = a.start + Math.max(0, el.currentTime - c.in);
    this.redraw();
    this._emit('time', this.time);
    requestAnimationFrame(this._loop);
  }
}
