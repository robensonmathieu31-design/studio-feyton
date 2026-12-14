// Editor screen, part: import of videos and the media bin.
// Methods are added to the Editor class (see editor.js); `this` is the editor.
import { t } from './i18n.js';
import { db, uid, files, askPersist, storageInfo } from './store.js';
import { importFile, forgetURL } from './media.js';
import * as TL from './timeline.js';
import { migrateEpisode, mainClips, withMainClips } from './schema.js';
import { Player } from './player.js';
import { exportTimeline } from './exporter.js';
import { esc, icon, ICON_PLAY, ICON_PAUSE, toast, sheet, confirmDialog, choiceGroup, aspectChoices, wireChoices, groupValue, fmtBytes, showHelp, setBusy } from './ui.js';

export class MediaMethods {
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
        // Read-only (newer project or open in another tab): never remove files.
        if (this.readOnly) { s.close(); return toast(t('readOnlyNoChange'), 6000); }
        // Used on another track (music, voice…): not removed, whatever the main track holds.
        const usedOther = (this.ep.timeline?.tracks || []).some(tr => !tr.main && (tr.clips || []).some(c => c.mediaId === id));
        if (usedOther) { s.close(); return toast(t('mediaInUseOther'), 7000); }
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
}
