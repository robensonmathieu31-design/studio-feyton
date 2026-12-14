// Editor screen, part: export, download, share, watch.
// Methods are added to the Editor class (see editor.js); `this` is the editor.
import { t } from './i18n.js';
import { db, uid, files, askPersist, storageInfo } from './store.js';
import { importFile, forgetURL } from './media.js';
import * as TL from './timeline.js';
import { migrateEpisode, mainClips, withMainClips } from './schema.js';
import { Player } from './player.js';
import { exportTimeline } from './exporter.js';
import { esc, icon, ICON_PLAY, ICON_PAUSE, toast, sheet, confirmDialog, choiceGroup, aspectChoices, wireChoices, groupValue, fmtBytes, showHelp, setBusy } from './ui.js';

export class ExportMethods {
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
