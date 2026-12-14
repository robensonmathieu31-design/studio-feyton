// The editor screen: preview, timeline, tools, import and export.
// The code is split in parts: editor-timeline.js, editor-media.js, editor-settings.js,
// editor-export.js. Their methods are added to the Editor class below.
import { t } from './i18n.js';
import { db, uid, files, askPersist, storageInfo } from './store.js';
import { importFile, forgetURL } from './media.js';
import * as TL from './timeline.js';
import { migrateEpisode, mainClips, withMainClips } from './schema.js';
import { Player } from './player.js';
import { lockEpisode } from './lock.js';
import { exportTimeline } from './exporter.js';
import { TimelineMethods } from './editor-timeline.js';
import { MediaMethods } from './editor-media.js';
import { SettingsMethods } from './editor-settings.js';
import { ExportMethods, removeExport } from './editor-export.js';
import { esc, icon, ICON_PLAY, ICON_PAUSE, toast, sheet, confirmDialog, choiceGroup, aspectChoices, wireChoices, groupValue, fmtBytes, showHelp, setBusy } from './ui.js';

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
    // Only one tab at a time may change an episode (see lock.js).
    this.lock = await lockEpisode(this.epId, () => {
      if (this.root.isConnected && this.lockedByOther) toast(t('lockFreed'), 10000);
    });
    this.lockedByOther = !this.lock.ok;
    this.readOnly = mig.tooNew || this.lockedByOther;
    if (mig.changed && !this.readOnly) await db.put('episodes', this.ep);
    this.clips = mig.tooNew ? (this.ep.timeline?.clips || []) : mainClips(this.ep.timeline);
    this.clips = this.clips.filter(c => this.media[c.mediaId]);
    this.build();
    if (this.readOnly) this.showReadOnly();
    if (mig.tooNew) toast(t('tooNewProject'), 8000);
    else if (this.lockedByOther) toast(t('lockedProject'), 10000);
  }

  // Read-only: shown next to the title instead of "saved".
  showReadOnly() {
    this.$.save.textContent = '🔒 ' + t('readOnly');
    this.$.save.classList.remove('ok');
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
    this.lock?.release();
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
    if (this.readOnly) return this.showReadOnly();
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

}

// Add the methods of the other editor parts to the Editor class.
for (const part of [TimelineMethods, MediaMethods, SettingsMethods, ExportMethods]) {
  for (const name of Object.getOwnPropertyNames(part.prototype)) {
    if (name !== 'constructor') Object.defineProperty(Editor.prototype, name, Object.getOwnPropertyDescriptor(part.prototype, name));
  }
}

export { removeExport };
