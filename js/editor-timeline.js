// Editor screen, part: timeline drawing and touch (zoom, scroll, select, trim).
// Methods are added to the Editor class (see editor.js); `this` is the editor.
import { t } from './i18n.js';
import { db, uid, files, askPersist, storageInfo } from './store.js';
import { importFile, forgetURL } from './media.js';
import * as TL from './timeline.js';
import { migrateEpisode, mainClips, withMainClips } from './schema.js';
import { Player } from './player.js';
import { exportTimeline } from './exporter.js';
import { esc, icon, ICON_PLAY, ICON_PAUSE, toast, sheet, confirmDialog, choiceGroup, aspectChoices, wireChoices, groupValue, fmtBytes, showHelp, setBusy } from './ui.js';

const TRACK_H = 64;

export class TimelineMethods {
  renderTimeline(clipsOverride, dragInfo) {
    const clips = clipsOverride || this.clips;
    const W = this.viewW;
    const total = TL.totalDuration(clips);
    const pad = W / 2;
    this.$.inner.style.width = Math.ceil(total * this.pps + W) + 'px';
    const L = TL.layout(clips);
    this._layout = L;
    const base = dragInfo?.baseLayout;
    this.$.track.innerHTML = L.map(({ clip, start, end }, i) => {
      let left = pad + start * this.pps, width = (end - start) * this.pps;
      if (dragInfo && clip.id === dragInfo.id && dragInfo.side === 'in') {
        // While trimming the start, keep the clip's right edge still so the handle follows the finger.
        const b = base[i];
        left = pad + b.end * this.pps - width;
      }
      const sel = clip.id === this.sel;
      return `<div class="clip ${sel ? 'sel' : ''}" data-clip="${clip.id}" style="left:${left}px;width:${Math.max(2, width)}px">
        <div class="tiles"></div><span class="lbl">${TL.fmtTime(end - start, true)}</span>
        ${sel ? `<div class="handle l" data-h="in"></div><div class="handle r" data-h="out"></div>` : ''}</div>`;
    }).join('');
    this.$.hint.textContent = clips.length ? '' : t('emptyTimeline');
    this.drawRuler();
    this.paintTiles(true);
  }

  // Film-strip pictures: only for the part of the timeline that is on screen.
  paintTiles(force) {
    const W = this.viewW;
    const sl = this.$.scroll.scrollLeft;
    const visL = sl - W * 0.5, visR = sl + W * 1.5;
    for (const el of this.$.track.children) {
      const clip = this.clips.find(c => c.id === el.dataset.clip) || (this._dragClips || []).find(c => c.id === el.dataset.clip);
      if (!clip) continue;
      const m = this.media[clip.mediaId];
      const left = parseFloat(el.style.left), width = parseFloat(el.style.width);
      const tileW = Math.max(36, Math.min(114, Math.round(TRACK_H * (m.width / m.height || 16 / 9))));
      const from = Math.max(0, Math.floor((visL - left) / tileW)), to = Math.min(Math.ceil(width / tileW), Math.ceil((visR - left) / tileW));
      const key = `${from}-${to}-${clip.in.toFixed(3)}-${this.pps}`;
      const box = el.firstElementChild;
      if (!force && box.dataset.k === key) continue;
      box.dataset.k = key;
      let html = '';
      const thumbs = m.thumbs || [];
      for (let k = from; k < to; k++) {
        const tm = clip.in + ((k + 0.5) * tileW) / this.pps;
        const idx = Math.max(0, Math.min(thumbs.length - 1, Math.floor(tm / (m.thumbStep || 1))));
        const src = thumbs[idx];
        html += `<div class="tile" style="left:${k * tileW}px;width:${tileW}px;${src ? `background-image:url('${src}')` : ''}"></div>`;
      }
      box.innerHTML = html;
    }
  }

  drawRuler() {
    const c = this.$.ruler;
    const dpr = Math.min(2, devicePixelRatio || 1);
    const W = c.clientWidth, H = c.clientHeight;
    if (c.width !== W * dpr) { c.width = W * dpr; c.height = H * dpr; }
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const pps = this.pps;
    const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800];
    const step = steps.find(s => s * pps >= 64) || 3600;
    const t0 = (this.$.scroll.scrollLeft - W / 2) / pps;
    const t1 = t0 + W / pps;
    const total = TL.totalDuration(this.clips);
    ctx.font = '11px system-ui, sans-serif';
    ctx.textBaseline = 'top';
    for (let s = Math.max(0, Math.floor(t0 / step) * step); s <= Math.min(t1, total + step); s += step) {
      const x = (s - t0) * pps;
      ctx.fillStyle = '#4a5270';
      ctx.fillRect(Math.round(x), 14, 1, 10);
      ctx.fillStyle = '#8d95ab';
      ctx.fillText(TL.fmtTime(s), x + 3, 3);
      const half = x + (step / 2) * pps;
      ctx.fillStyle = '#2f3650';
      ctx.fillRect(Math.round(half), 19, 1, 5);
    }
  }

  // ---------- timeline touch ----------
  wireTimeline() {
    const sc = this.$.scroll;
    let raf = 0;
    sc.addEventListener('scroll', () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        this.drawRuler();
        this.paintTiles();
        if (Math.abs(sc.scrollLeft - this.expectedScroll) > 1.5) {
          // The user moved the timeline: show that moment.
          this.expectedScroll = sc.scrollLeft;
          const tm = Math.min(sc.scrollLeft / this.pps, this.player.duration);
          this.player.seek(tm);
          this.updateTC(tm);
        }
      });
    }, { passive: true });

    sc.addEventListener('pointerdown', (e) => {
      if (this.player.playing) this.player.pause();
      if (e.target.closest('.handle')) this.startTrim(e);
    });

    // Tap to select / deselect a clip
    let downX = 0, downY = 0;
    sc.addEventListener('pointerdown', (e) => { downX = e.clientX; downY = e.clientY; }, true);
    sc.addEventListener('click', (e) => {
      if (Math.abs(e.clientX - downX) > 8 || Math.abs(e.clientY - downY) > 8) return;
      if (e.target.closest('.handle')) return;
      const c = e.target.closest('[data-clip]');
      this.select(c ? (this.sel === c.dataset.clip ? null : c.dataset.clip) : null);
    });

    // Pinch to zoom (two fingers)
    let pinch = null;
    sc.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2) {
        const d = Math.abs(e.touches[0].clientX - e.touches[1].clientX) || 1;
        pinch = { d, pps: this.pps };
      }
    }, { passive: true });
    sc.addEventListener('touchmove', (e) => {
      if (pinch && e.touches.length === 2) {
        e.preventDefault();
        const d = Math.abs(e.touches[0].clientX - e.touches[1].clientX) || 1;
        this.setZoom(pinch.pps * (d / pinch.d));
      }
    }, { passive: false });
    sc.addEventListener('touchend', (e) => { if (e.touches.length < 2) pinch = null; });
  }

  startTrim(e) {
    e.preventDefault();
    e.stopPropagation();
    const h = e.target.closest('.handle');
    const side = h.dataset.h;
    const clip = this.clips.find(c => c.id === this.sel);
    if (!clip) return;
    const m = this.media[clip.mediaId];
    const orig = { ...clip };
    const x0 = e.clientX;
    const baseLayout = TL.layout(this.clips);
    // Listen on the whole window: the handle is redrawn while dragging.
    const pid = e.pointerId;
    let latest = this.clips;
    const move = (ev) => {
      if (ev.pointerId !== pid) return;
      const d = (ev.clientX - x0) / this.pps;
      const val = side === 'in' ? orig.in + d : orig.out + d;
      latest = TL.trim(this.clips, clip.id, side, val, m.duration);
      this._dragClips = latest;
      this.renderTimeline(latest, { id: clip.id, side, baseLayout });
      const nc = latest.find(c => c.id === clip.id);
      this.player.peek(clip.mediaId, side === 'in' ? nc.in : Math.max(nc.in, nc.out - 0.04));
      this.$.hint.textContent = '';
      this.$.tc.innerHTML = `<b>${TL.fmtTime(nc.out - nc.in, true)}</b> · ${esc(t('trim'))}`;
    };
    const up = (ev) => {
      if (ev.pointerId !== pid) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      this._dragClips = null;
      if (latest !== this.clips) {
        const idx = this.clips.findIndex(c => c.id === clip.id);
        this.commit(latest, clip.id, false);
        const L = TL.layout(this.clips)[idx];
        this.goTo(side === 'in' ? L.start : Math.max(L.start, L.end - 0.04));
      } else this.renderTimeline();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }
}
