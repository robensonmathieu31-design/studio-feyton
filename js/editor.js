// The editor screen: preview, timeline, tools, import and export.
import { t } from './i18n.js';
import { db, uid, files, askPersist, storageInfo } from './store.js';
import { importFile, forgetURL } from './media.js';
import * as TL from './timeline.js';
import { migrateEpisode, mainClips, withMainClips } from './schema.js';
import { Player } from './player.js';
import { exportTimeline } from './exporter.js';
import { esc, icon, ICON_PLAY, ICON_PAUSE, toast, sheet, confirmDialog, choiceGroup, aspectChoices, wireChoices, groupValue, fmtBytes, showHelp, setBusy } from './ui.js';

const TRACK_H = 64;
const MIN_PPS = 1, MAX_PPS = 300;

export class Editor {
  constructor(root, epId) {
    this.root = root;
    this.epId = epId;
    this.history = new TL.History();
    this.sel = null;
    this.pps = 0;
    this.expectedScroll = -1;
    this._cleanups = [];
  }

  async init() {
    this.ep = await db.get('episodes', this.epId);
    if (!this.ep) { location.hash = '#/'; return; }
    this.series = await db.get('series', this.ep.seriesId);
    const media = await db.byIndex('media', 'episodeId', this.epId);
    this.media = Object.fromEntries(media.map(m => [m.id, m]));
    // Older projects (Stage 1) are upgraded to timeline version 2 when opened.
    // The upgrade keeps every clip and a backup of the old timeline (see schema.js).
    const mig = migrateEpisode(this.ep);
    this.readOnly = mig.tooNew;
    if (mig.changed) await db.put('episodes', this.ep);
    this.clips = this.readOnly ? (this.ep.timeline?.clips || []) : mainClips(this.ep.timeline);
    this.clips = this.clips.filter(c => this.media[c.mediaId]);
    this.build();
    if (this.readOnly) toast(t('tooNewProject'), 8000);
  }

  // ---------- layout ----------
  build() {
    const ep = this.ep;
    this.root.innerHTML = `
    <header class="bar">
      <button class="icon-btn" data-act="back" aria-label="back">${icon('back')}</button>
      <h1>${esc(this.series?.name || '')}<span class="sub">${esc(t('season'))} ${ep.season} · ${esc(t('episodeShort'))} ${ep.number}${ep.title ? ' · ' + esc(ep.title) : ''} <span class="save-state ok" data-el="save">✓</span></span></h1>
      <button class="icon-btn" data-act="undo" aria-label="${esc(t('undo'))}">${icon('undo')}</button>
      <button class="icon-btn" data-act="redo" aria-label="${esc(t('redo'))}">${icon('redo')}</button>
      <button class="btn primary small" data-act="export">${esc(t('export'))}</button>
    </header>
    <div class="editor">
      <div class="preview-wrap" data-el="pwrap">
        <canvas class="preview" data-el="canvas"></canvas>
        <div class="preview-empty" data-el="pempty">${icon('film').replace('<svg', '<svg style="width:48px;height:48px;stroke:#8d95ab;fill:none;stroke-width:1.5"')}
          <div>${esc(t('emptyTimeline'))}</div>
          <button class="btn primary" data-act="import">${icon('import')}${esc(t('importVideo'))}</button></div>
      </div>
      <div class="transport">
        <div class="tc" data-el="tc"><b>0:00.0</b> / 0:00</div>
        <button class="play" data-act="play" aria-label="${esc(t('play'))}">${ICON_PLAY}</button>
        <div class="aspect-toggle">
          <button data-aspect="16:9">16:9</button><button data-aspect="9:16">9:16</button>
        </div>
      </div>
      <div class="tl" data-el="tl">
        <canvas class="tl-ruler" data-el="ruler"></canvas>
        <div class="tl-scroll" data-el="scroll"><div class="tl-inner" data-el="inner"><div class="track" data-el="track"></div></div></div>
        <div class="playhead"></div>
        <div class="tl-hint" data-el="hint"></div>
      </div>
      <nav class="tools" data-el="tools"></nav>
    </div>
    <input type="file" accept="video/*" multiple hidden data-el="file">`;

    const $ = (n) => this.root.querySelector(`[data-el="${n}"]`);
    this.$ = { save: $('save'), pwrap: $('pwrap'), canvas: $('canvas'), pempty: $('pempty'), tc: $('tc'), tl: $('tl'), ruler: $('ruler'),
      scroll: $('scroll'), inner: $('inner'), track: $('track'), hint: $('hint'), tools: $('tools'), file: $('file') };
    this.$play = this.root.querySelector('[data-act=play]');

    this.player = new Player(this.$.canvas);
    this.player.setFit(ep.fit || 'contain');
    this.player.on('time', (tm) => { this.updateTC(tm); if (this.player.playing) this.setScroll(tm); });
    this.player.on('state', (p) => { this.$play.innerHTML = p ? ICON_PAUSE : ICON_PLAY; this.$play.setAttribute('aria-label', t(p ? 'pause' : 'play')); });

    // buttons
    this.root.querySelector('[data-act=back]').onclick = () => { location.hash = '#/series/' + ep.seriesId; };
    this.root.querySelector('[data-act=undo]').onclick = () => this.undo();
    this.root.querySelector('[data-act=redo]').onclick = () => this.redo();
    this.root.querySelector('[data-act=export]').onclick = () => this.openExport();
    this.root.querySelectorAll('[data-act=import]').forEach(b => b.onclick = () => this.pickFiles());
    this.$play.onclick = () => this.player.toggle();
    this.root.querySelectorAll('[data-aspect]').forEach(b => b.onclick = () => this.setAspect(b.dataset.aspect));
    this.$.file.onchange = () => { const f = [...this.$.file.files]; this.$.file.value = ''; if (f.length) this.importFiles(f); };

    this.wireTimeline();
    const onResize = () => this.relayout();
    window.addEventListener('resize', onResize);
    this._cleanups.push(() => window.removeEventListener('resize', onResize));
    const flush = () => this.saveNow();
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', flush);
    this._cleanups.push(() => { window.removeEventListener('pagehide', flush); document.removeEventListener('visibilitychange', flush); });

    this.applyAspect();
    this.fitZoom();
    this.player.setClips(this.clips);
    this.renderAll();
    requestAnimationFrame(() => this.relayout());
  }

  async destroy() {
    this.player?.pause();
    await this.saveNow();
    for (const fn of this._cleanups) fn();
    for (const el of this.player?.els || []) { el.removeAttribute('src'); el.load(); el.remove(); }
    for (const id in this.media) forgetURL(id);
  }

  // ---------- preview sizing ----------
  applyAspect() {
    this.root.querySelectorAll('[data-aspect]').forEach(b => b.classList.toggle('on', b.dataset.aspect === this.ep.aspect));
    this.relayout();
  }
  relayout() {
    const w = this.$.pwrap.clientWidth - 16, h = this.$.pwrap.clientHeight - 16;
    if (w <= 0 || h <= 0) return;
    const ar = this.ep.aspect === '9:16' ? 9 / 16 : 16 / 9;
    let cw = w, ch = w / ar;
    if (ch > h) { ch = h; cw = h * ar; }
    this.$.canvas.style.width = Math.floor(cw) + 'px';
    this.$.canvas.style.height = Math.floor(ch) + 'px';
    this.player.resize();
    this.renderTimeline();
    this.setScroll(this.player.time);
  }
  async setAspect(a) {
    if (this.ep.aspect === a) return;
    this.ep.aspect = a;
    this.applyAspect();
    this.scheduleSave();
  }

  // ---------- render ----------
  renderAll() {
    this.renderTimeline();
    this.renderTools();
    this.updateUndo();
    this.updateTC(this.player.time);
    this.$.pempty.style.display = this.clips.length ? 'none' : '';
  }

  updateTC(tm) {
    this.$.tc.innerHTML = `<b>${TL.fmtTime(tm, true)}</b> / ${TL.fmtTime(this.player.duration)}`;
  }
  updateUndo() {
    this.root.querySelector('[data-act=undo]').disabled = !this.history.canUndo;
    this.root.querySelector('[data-act=redo]').disabled = !this.history.canRedo;
  }

  get viewW() { return this.$.scroll.clientWidth || window.innerWidth; }

  fitZoom() {
    const total = TL.totalDuration(this.clips);
    this.pps = total > 0 ? Math.max(MIN_PPS, Math.min(60, (this.viewW * 1.5) / total)) : 40;
  }

  setZoom(pps) {
    const tm = this.player.time;
    this.pps = Math.max(MIN_PPS, Math.min(MAX_PPS, pps));
    this.renderTimeline();
    this.setScroll(tm);
  }

  setScroll(tm) {
    const target = Math.round(tm * this.pps);
    this.$.scroll.scrollLeft = target;
    this.expectedScroll = this.$.scroll.scrollLeft;
    this.drawRuler();
    this.paintTiles();
  }

  // Seek and move the timeline so the playhead is at time tm.
  goTo(tm) {
    this.player.seek(tm);
    this.setScroll(Math.max(0, Math.min(tm, this.player.duration)));
    this.updateTC(this.player.time);
  }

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

  select(id) {
    this.sel = id;
    this.renderTimeline();
    this.renderTools();
    if (id) this.$.hint.textContent = '';
  }

  // ---------- toolbar ----------
  renderTools() {
    const has = !!this.sel;
    const tool = (act, ic, label, cls = '') => `<button class="tool ${cls}" data-tool="${act}">${icon(ic)}<span>${esc(label)}</span></button>`;
    const sep = '<span class="tool sep"></span>';
    this.$.tools.innerHTML = has
      ? tool('split', 'split', t('split'), 'accent') + tool('delete', 'trash', t('del')) + tool('dup', 'copy', t('duplicate')) +
        tool('left', 'left', t('moveLeft')) + tool('right', 'right', t('moveRight')) + tool('join', 'join', t('join')) + sep +
        tool('zout', 'zout', t('zoomOut')) + tool('zin', 'zin', t('zoomIn')) + tool('deselect', 'close', t('close'))
      : tool('import', 'import', t('import'), 'accent') + tool('split', 'split', t('split')) + tool('media', 'media', t('media')) +
        tool('settings', 'frame', t('fit')) + sep + tool('zout', 'zout', t('zoomOut')) + tool('zin', 'zin', t('zoomIn')) + tool('help', 'help', t('help'));
    this.$.tools.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => this.tool(b.dataset.tool));
  }

  tool(a) {
    this.player.pause();
    const tm = this.player.time;
    switch (a) {
      case 'import': return this.pickFiles();
      case 'media': return this.openMedia();
      case 'settings': return this.openSettings();
      case 'help': return showHelp();
      case 'zin': return this.setZoom(this.pps * 1.6);
      case 'zout': return this.setZoom(this.pps / 1.6);
      case 'deselect': return this.select(null);
      case 'split': {
        if (!this.clips.length) return toast(t('emptyTimeline'));
        const r = TL.split(this.clips, tm);
        if (r.error) return toast(t(r.error));
        this.commit(r.clips, r.selectId);
        return;
      }
    }
    if (!this.sel) return toast(t('selectClipFirst'));
    const id = this.sel;
    if (a === 'delete') {
      const i = this.clips.findIndex(c => c.id === id);
      const next = TL.remove(this.clips, id);
      this.commit(next, null);
      const L = TL.layout(next);
      this.goTo(L[Math.min(i, L.length - 1)]?.start || 0);
    } else if (a === 'dup') {
      const r = TL.duplicate(this.clips, id);
      this.commit(r.clips, r.selectId);
    } else if (a === 'left' || a === 'right') {
      const next = TL.move(this.clips, id, a === 'left' ? -1 : 1);
      if (next === this.clips) return;
      this.commit(next, id);
      const L = TL.layout(this.clips).find(x => x.clip.id === id);
      this.goTo(L.start);
    } else if (a === 'join') {
      const r = TL.join(this.clips, id);
      if (r.error) return toast(t(r.error), 4500);
      this.commit(r.clips, r.selectId);
    }
  }

  // ---------- state changes ----------
  commit(newClips, selectId = this.sel, rerenderAll = true) {
    this.history.push({ clips: this.clips, sel: this.sel });
    this.clips = newClips;
    this.sel = selectId && newClips.some(c => c.id === selectId) ? selectId : null;
    this.afterChange();
  }
  afterChange() {
    const tm = this.player.time;
    this.player.setClips(this.clips);
    this.renderAll();
    this.setScroll(Math.min(tm, this.player.duration));
    this.scheduleSave();
  }
  undo() {
    const s = this.history.undo({ clips: this.clips, sel: this.sel });
    if (!s) return;
    this.clips = s.clips.filter(c => this.media[c.mediaId]); this.sel = s.sel;
    this.afterChange();
  }
  redo() {
    const s = this.history.redo({ clips: this.clips, sel: this.sel });
    if (!s) return;
    this.clips = s.clips.filter(c => this.media[c.mediaId]); this.sel = s.sel;
    this.afterChange();
  }

  scheduleSave() {
    this.$.save.textContent = t('saving');
    this.$.save.classList.remove('ok');
    clearTimeout(this._saveT);
    this._saveT = setTimeout(() => this.saveNow(), 400);
  }
  async saveNow() {
    clearTimeout(this._saveT);
    const ep = this.ep;
    // Made by a newer version of the app: never overwrite it.
    if (this.readOnly) return;
    ep.timeline = withMainClips(ep.timeline, this.clips);
    ep.duration = TL.totalDuration(this.clips);
    const first = this.clips[0] && this.media[this.clips[0].mediaId];
    ep.thumb = first?.thumbs?.find(Boolean) || null;
    ep.updatedAt = Date.now();
    await db.put('episodes', ep);
    if (this.$?.save?.isConnected) { this.$.save.textContent = '✓ ' + t('saved'); this.$.save.classList.add('ok'); }
  }

  // ---------- import ----------
  pickFiles() { this.$.file.click(); }

  async importFiles(list) {
    const s = sheet(`<h2>${esc(t('importVideo'))}</h2><p data-x="name"></p>
      <div class="progress"><i data-x="bar"></i></div><p class="muted" data-x="stage"></p>`, { locked: true });
    const $n = s.el.querySelector('[data-x=name]'), $b = s.el.querySelector('[data-x=bar]'), $s = s.el.querySelector('[data-x=stage]');
    const added = [];
    const unbusy = setBusy({ message: t('busyImport') });
    try {
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      $n.textContent = `${i + 1}/${list.length} · ${f.name} (${fmtBytes(f.size)})`;
      try {
        const m = await importFile(f, this.ep.id, (stage, p) => {
          $b.style.width = (stage === 'copy' ? p * 80 : stage === 'probe' ? 85 : 92) + '%';
          $s.textContent = stage === 'copy' ? `${t('importing')}… ${Math.round(p * 100)}%` : `${t('preparing')}…`;
        });
        this.media[m.id] = m;
        added.push(TL.newClip(m));
      } catch (e) {
        console.error(e);
        const msg = e.message === 'unsupported' ? t('notSupported') : e.message === 'quota' ? t('noSpace') : t('importFailed') + ': ' + (e.message || e);
        toast(`${f.name}: ${msg}`, 6000);
      }
    }
    } finally { unbusy(); }
    s.close();
    if (!added.length) return;
    const startAt = TL.totalDuration(this.clips);
    const first = !this.clips.length;
    this.commit([...this.clips, ...added], null);
    if (first) { this.fitZoom(); this.renderTimeline(); }
    this.goTo(startAt);
    toast('✓ ' + t('clipAdded'));
    askPersist();
  }

  // ---------- media bin ----------
  openMedia() {
    const list = Object.values(this.media).sort((a, b) => a.createdAt - b.createdAt);
    const s = sheet(`<h2>${esc(t('mediaBin'))}</h2>
      ${list.length ? `<div class="list">${list.map(m => `<div class="li"><img alt="" src="${m.thumbs?.find(Boolean) || ''}">
        <div class="meta"><b>${esc(m.name)}</b>${TL.fmtTime(m.duration)} · ${m.width}×${m.height} · ${fmtBytes(m.size)}</div>
        <button class="icon-btn" data-add="${m.id}" aria-label="${esc(t('addToTimeline'))}">${icon('plus')}</button>
        <button class="icon-btn" data-rm="${m.id}" aria-label="${esc(t('removeMedia'))}">${icon('trash')}</button></div>`).join('')}</div>`
      : `<p class="muted">${esc(t('noMedia'))}</p>`}
      <div class="actions"><button class="btn" data-a="close">${esc(t('close'))}</button><button class="btn primary" data-a="import">${esc(t('import'))}</button></div>`);
    s.el.addEventListener('click', async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.a === 'close') s.close();
      else if (b.dataset.a === 'import') { s.close(); this.pickFiles(); }
      else if (b.dataset.add) {
        const m = this.media[b.dataset.add];
        const at = TL.totalDuration(this.clips);
        this.commit([...this.clips, TL.newClip(m)], null);
        s.close(); this.goTo(at); toast('✓ ' + t('clipAdded'));
      } else if (b.dataset.rm) {
        const id = b.dataset.rm;
        const used = this.clips.some(c => c.mediaId === id);
        s.close();
        if (!(await confirmDialog(used ? t('mediaInUse') : t('removeMedia') + '?', t('removeMedia')))) return;
        if (used) { this.commit(this.clips.filter(c => c.mediaId !== id), null); this.history = new TL.History(); this.updateUndo(); }
        forgetURL(id);
        delete this.media[id];
        await files.remove('media', id);
        await db.del('media', id);
        this.player.setClips(this.clips);
        this.renderAll();
      }
    });
  }

  // ---------- settings (image fit) ----------
  openSettings() {
    const s = sheet(`<h2>${esc(t('settings'))}</h2>
      ${aspectChoices('aspect', this.ep.aspect)}
      ${choiceGroup('fit', t('fit'), [{ v: 'contain', label: t('fitContain') }, { v: 'cover', label: t('fitCover') }], this.ep.fit || 'contain')}
      <div class="actions"><button class="btn primary" data-a="ok">${esc(t('ok'))}</button></div>`);
    wireChoices(s.el, (g, v) => {
      if (g === 'aspect') this.setAspect(v);
      if (g === 'fit') { this.ep.fit = v; this.player.setFit(v); this.scheduleSave(); }
    });
    s.el.querySelector('[data-a=ok]').onclick = () => s.close();
  }

  // ---------- export ----------
  fileName(aspect) {
    const e = this.ep;
    const base = `${this.series?.name || 'Feyton'} S${e.season}E${String(e.number).padStart(2, '0')}${e.title ? ' ' + e.title : ''} ${aspect === '9:16' ? 'vertical' : 'HD'}`;
    // File names: plain letters only (accents can break downloads on some phones).
    return base.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9 ._-]+/g, '').replace(/\s+/g, ' ').trim() + '.mp4';
  }

  async openExport() {
    this.player.pause();
    await this.saveNow();
    if (!this.clips.length) return toast(t('nothingToExport'));
    const exps = (await db.byIndex('exports', 'episodeId', this.ep.id)).sort((a, b) => b.createdAt - a.createdAt);
    const s = sheet(`<h2>${esc(t('exportTitle'))}</h2>
      <div data-x="form">
        ${aspectChoices('aspect', this.ep.aspect)}
        ${choiceGroup('quality', t('quality'), [{ v: 720, label: t('q720') }, { v: 1080, label: t('q1080') }], 1080)}
        ${choiceGroup('fit', t('fit'), [{ v: 'contain', label: t('fitContain') }, { v: 'cover', label: t('fitCover') }], this.ep.fit || 'contain')}
        <p class="muted">${TL.fmtTime(TL.totalDuration(this.clips))} · ${this.clips.length} ${esc(t('clips'))}</p>
        <div class="actions"><button class="btn" data-a="close">${esc(t('cancel'))}</button><button class="btn primary" data-a="start">${icon('export')}${esc(t('startExport'))}</button></div>
        <div class="section-title">${esc(t('exportsList'))}</div>
        <div class="list" data-x="list">${exps.length ? exps.map(x => this.exportRow(x)).join('') : `<p class="muted">${esc(t('noExports'))}</p>`}</div>
      </div>
      <div data-x="run" hidden>
        <div class="big-pct" data-x="pct">0%</div>
        <div class="progress"><i data-x="bar"></i></div>
        <p class="muted center" data-x="eta">${esc(t('exporting'))}</p>
        <p class="center">${esc(t('exportKeepOpen'))}</p>
        <div class="actions"><button class="btn" data-a="cancel">${esc(t('cancel'))}</button></div>
      </div>`);
    wireChoices(s.el);
    const $ = (n) => s.el.querySelector(`[data-x=${n}]`);
    let ctrl = null;
    s.el.addEventListener('click', async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.a === 'close') s.close();
      else if (b.dataset.a === 'cancel') ctrl?.abort();
      else if (b.dataset.a === 'start') {
        const aspect = groupValue(s.el, 'aspect'), quality = +groupValue(s.el, 'quality'), fit = groupValue(s.el, 'fit');
        // Is there enough free space? (estimated size of the video + 10% margin)
        const dur = TL.totalDuration(this.clips);
        const need = dur * ((quality === 1080 ? 8e6 : 4e6) + 192e3) / 8 * 1.1;
        const st = await storageInfo();
        if (st.quota && st.quota - st.usage < need) {
          if (!(await confirmDialog(`${t('spaceWarn')} (${fmtBytes(need)} / ${fmtBytes(Math.max(0, st.quota - st.usage))})`, t('startExport'), false))) return;
        }
        $('form').hidden = true; $('run').hidden = false; s.locked = true;
        ctrl = new AbortController();
        const unbusy = setBusy({ message: t('busyExport'), cancelLabel: t('stopExport'), cancel: () => ctrl.abort() });
        // The screen lock is released by Android whenever the app is hidden; ask again when it is visible.
        let lock = await wakeLock();
        // Leaving the app can slow down or stop the export: tell the user when they come back.
        let hiddenAt = 0;
        const relock = async () => {
          if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
          if (hiddenAt && Date.now() - hiddenAt > 3000) toast(t('exportWasHidden'), 6000);
          hiddenAt = 0;
          lock?.release?.().catch(() => {}); lock = await wakeLock();
        };
        document.addEventListener('visibilitychange', relock);
        const id = uid();
        try {
          const r = await exportTimeline(this.clips, {
            aspect, quality, fit, exportId: id, mediaMap: this.media, signal: ctrl.signal,
            onProgress: (p, eta) => {
              $('pct').textContent = Math.floor(p * 100) + '%';
              $('bar').style.width = (p * 100) + '%';
              $('eta').textContent = eta != null ? `${t('timeLeft')}: ~${TL.fmtTime(eta)}` : t('exporting');
            },
            onRetry: ({ quality: q }) => {
              $('pct').textContent = '0%'; $('bar').style.width = '0%';
              $('eta').textContent = t('exportRetry', { q });
            },
          });
          const rec = { id, episodeId: this.ep.id, name: this.fileName(aspect), aspect, width: r.width, height: r.height, codec: r.codec + '/' + r.audioCodec,
            size: r.file.size, duration: TL.totalDuration(this.clips), createdAt: Date.now() };
          await db.put('exports', rec);
          s.close();
          this.exportDone(rec, r.downgraded, r.retries ? Math.min(r.width, r.height) : 0);
        } catch (err) {
          if (err.name !== 'AbortError') console.error(err);
          s.locked = false;
          if (err.name === 'AbortError') { toast(t('exportCanceled')); s.close(); }
          else { $('eta').textContent = t('exportFailed') + ': ' + (err.name === 'QuotaExceededError' ? t('noSpace') : (err.message || err)); $('pct').textContent = '⚠'; b.closest('.sheet').querySelector('[data-a=cancel]').textContent = t('close'); b.closest('.sheet').querySelector('[data-a=cancel]').onclick = () => s.close(); }
        } finally {
          document.removeEventListener('visibilitychange', relock);
          lock?.release?.().catch(() => {});
          unbusy();
        }
      } else if (b.dataset.dl) { await downloadExport(await db.get('exports', b.dataset.dl)); b.closest('.li')?.querySelector('[data-x=dlmark]')?.removeAttribute('hidden'); }
      else if (b.dataset.sh) { shareExport(await db.get('exports', b.dataset.sh)); }
      else if (b.dataset.watch) { watchExport(b.dataset.watch); }
      else if (b.dataset.rmx) {
        await removeExport(b.dataset.rmx);
        b.closest('.li').remove();
      }
    });
  }

  exportRow(x) {
    return `<div class="li"><div class="meta"><b>${esc(x.name)}</b>${x.width}×${x.height} · ${TL.fmtTime(x.duration)} · ${fmtBytes(x.size)}<span data-x="dlmark" class="ok-mark"${x.downloadedAt ? '' : ' hidden'}> · ✓ ${esc(t('downloaded'))}</span></div>
      <button class="icon-btn" data-watch="${x.id}" aria-label="${esc(t('watch'))}">${icon('watch')}</button>
      <button class="icon-btn" data-dl="${x.id}" aria-label="${esc(t('download'))}">${icon('download')}</button>
      <button class="icon-btn" data-rmx="${x.id}" aria-label="${esc(t('delete'))}">${icon('trash')}</button></div>`;
  }

  exportDone(rec, downgraded, retriedAt = 0) {
    const canShare = !!navigator.canShare;
    const s = sheet(`<h2>✓ ${esc(t('exportDone'))}</h2>
      <p><b>${esc(rec.name)}</b><br><span class="muted">${rec.width}×${rec.height} · ${TL.fmtTime(rec.duration)} · ${fmtBytes(rec.size)} · ${esc(t('codecNote'))}: ${esc(rec.codec)}</span></p>
      ${retriedAt ? `<p class="warn">${esc(t('retriedNote', { q: retriedAt }))}</p>` : downgraded ? `<p class="warn">${esc(t('lowerQualityUsed'))}</p>` : ''}
      <div class="list">
        <button class="btn primary block" data-a="dl">${icon('download')}${esc(t('download'))}</button>
        ${canShare ? `<button class="btn block" data-a="sh">${icon('share')}${esc(t('share'))}</button>` : ''}
        <button class="btn block" data-a="watch">${icon('watch')}${esc(t('watch'))}</button>
        <button class="btn block" data-a="close">${esc(t('close'))}</button>
      </div>
      <p class="muted" style="margin-top:12px">${esc(t('downloadHint'))}</p>
      <div data-x="free" hidden>
        <p class="muted">${esc(t('freeCopyHint', { size: fmtBytes(rec.size) }))}</p>
        <button class="btn block" data-a="free">${icon('trash')}${esc(t('freeCopy'))}</button>
      </div>`);
    // After a download or share, offer to remove the app's own copy (it can be large).
    // Never automatic: the phone may still be copying the file to Downloads.
    const offerFree = () => { s.el.querySelector('[data-x=free]').hidden = false; };
    s.el.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'dl') { if (await downloadExport(rec)) offerFree(); }
      else if (a === 'sh') { if (await shareExport(rec)) offerFree(); }
      else if (a === 'watch') watchExport(rec.id);
      else if (a === 'close') s.close();
      else if (a === 'free') {
        if (!(await confirmDialog(t('freeCopyConfirm'), t('freeCopy')))) return;
        await removeExport(rec.id);
        toast(`${t('freed')}: ${fmtBytes(rec.size)}`);
        s.close();
      }
    });
  }
}

async function wakeLock() {
  try { return await navigator.wakeLock?.request('screen'); } catch { return null; }
}

// Remembers that an exported video was downloaded or shared (used by "free space").
async function markDownloaded(rec) {
  try { const cur = await db.get('exports', rec.id); if (cur) { cur.downloadedAt = Date.now(); await db.put('exports', cur); } } catch {}
}

export async function removeExport(id) {
  await files.remove('exports', id + '.mp4');
  await db.del('exports', id);
}

// Returns true when the download was started.
async function downloadExport(rec) {
  let f;
  try { f = await files.get('exports', rec.id + '.mp4'); } catch { toast(t('exportFailed')); return false; }
  const url = URL.createObjectURL(f);
  const a = document.createElement('a');
  a.href = url; a.download = rec.name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 120000);
  toast(t('downloadHint'), 5000);
  await markDownloaded(rec);
  return true;
}

async function shareExport(rec) {
  try {
    const f = await files.get('exports', rec.id + '.mp4');
    const file = new File([f], rec.name, { type: 'video/mp4' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: rec.name }); await markDownloaded(rec); return true; }
    return await downloadExport(rec);
  } catch (e) { if (e.name !== 'AbortError') toast(String(e.message || e)); return false; }
}

async function watchExport(id) {
  const f = await files.get('exports', id + '.mp4');
  const url = URL.createObjectURL(f);
  const v = document.createElement('div');
  v.className = 'viewer';
  v.innerHTML = `<div class="bar"><button class="icon-btn" aria-label="close">${icon('close')}</button><h1>${esc(t('watch'))}</h1></div><video controls autoplay playsinline src="${url}"></video>`;
  document.body.appendChild(v);
  v.querySelector('button').onclick = () => { URL.revokeObjectURL(url); v.remove(); };
}
