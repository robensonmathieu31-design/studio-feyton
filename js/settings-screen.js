// Settings screen: language, full backup / restore (.feyton), storage, about.
// The rest of the settings (theme, video, audio, timeline, performance, export) come
// in Step 10.
import { t } from './i18n.js';
import { storageInfo } from './store.js';
import { esc, icon, toast, sheet, confirmDialog, fmtBytes, setBusy } from './ui.js';
import { getSetting, setSetting } from './settings.js';
import { APP_VERSION, APP_STAGE } from './version.js';
import { TIMELINE_VERSION } from './schema.js';
import { checkSupport } from './exporter.js';
import {
  FORMAT_VERSION, BackupError, planBackup, runBackup, listBackups, backupFile, removeBackup,
  markBackupDownloaded, inspectBackup, restoreBackup,
} from './backup.js';

const fmtDate = (ms) => { const d = new Date(ms); return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); };

async function wakeLock() { try { return await navigator.wakeLock?.request('screen'); } catch { return null; } }

function errorText(e) {
  if (e && e.name === 'AbortError') return t('bkCanceled');
  if (e instanceof BackupError) {
    const base = t('bkErr_' + e.code);
    if (e.code === 'noSpace' && e.info && e.info.need) return `${base} (${fmtBytes(e.info.need)} / ${fmtBytes(e.info.free)})`;
    if (typeof e.info === 'string' && (e.code === 'readFailed' || e.code === 'damaged' || e.code === 'writeCheck')) return `${base} (${e.info})`;
    return base;
  }
  if (e && e.name === 'QuotaExceededError') return t('bkErr_noSpace');
  return t('bkErr_other') + ': ' + (e?.message || e);
}

export async function renderSettings($app, { go, langSwitch, wireLang, openStorage }) {
  const [supported, st] = await Promise.all([checkSupport(), storageInfo()]);
  const backups = listBackups().sort((a, b) => b.createdAt - a.createdAt);
  const yes = (b) => (b ? '✓' : '✗');
  $app.innerHTML = `
  <header class="bar">
    <button class="icon-btn" data-act="back" aria-label="back">${icon('back')}</button>
    <h1>${esc(t('settings'))}</h1>
    ${langSwitch()}
  </header>
  <main class="scroll-page settings">
    <div class="section-title">${esc(t('language'))}</div>
    <div class="list"><div class="li"><div class="meta"><b>${esc(t('setLanguage'))}</b>${esc(t('setLanguageHint'))}</div>${langSwitch()}</div></div>

    <div class="section-title">${esc(t('bkTitle'))}</div>
    <p class="muted">${esc(t('bkHint'))}</p>
    <label class="check"><input type="checkbox" data-x="exp" ${getSetting('backupExports') ? 'checked' : ''}> <span>${esc(t('bkIncludeExports'))}</span></label>
    <div class="list">
      <button class="btn primary block" data-a="backup">${icon('download')}${esc(t('bkCreate'))}</button>
      <button class="btn block" data-a="restore">${icon('import')}${esc(t('bkRestore'))}</button>
    </div>
    ${backups.length ? `<div class="section-title">${esc(t('bkInApp'))}</div><div class="list" data-x="blist">${backups.map(b => `
      <div class="li" data-bk="${esc(b.id)}"><div class="meta"><b>${esc(b.name)}</b>${fmtBytes(b.size)} · ${esc(fmtDate(b.createdAt))}
        · ${b.counts ? `${b.counts.episodes} ${esc(t('episodes'))}, ${b.counts.media} ${esc(t('bkMediaFiles'))}` : ''}
        <span class="ok-mark">· ✓ ${esc(t('bkVerified'))}</span>${b.downloadedAt ? `<span class="ok-mark"> · ✓ ${esc(t('downloaded'))}</span>` : ''}</div>
        <button class="icon-btn" data-dlb="${esc(b.id)}" aria-label="${esc(t('download'))}">${icon('download')}</button>
        <button class="icon-btn" data-rmb="${esc(b.id)}" aria-label="${esc(t('delete'))}">${icon('trash')}</button></div>`).join('')}</div>
      <p class="muted">${esc(t('bkInAppHint'))}</p>` : ''}

    <div class="section-title">${esc(t('storageTitle'))}</div>
    <div class="list"><button class="btn block" data-a="storage">${esc(t('storage'))}: ${fmtBytes(st.usage)}${st.quota ? ' / ' + fmtBytes(st.quota) : ''}</button></div>

    <div class="section-title">${esc(t('aboutTitle'))}</div>
    <div class="list"><div class="li"><div class="meta" data-x="about">
      <b>STUDIO FEYTON ${esc(APP_VERSION)}</b>${esc(APP_STAGE)}<br>
      ${esc(t('aboutData'))}: ${esc(t('aboutTimeline'))} v${TIMELINE_VERSION} · ${esc(t('aboutBackupFormat'))} v${FORMAT_VERSION}<br>
      ${esc(t('aboutExport'))} ${yes(supported)} · ${esc(t('aboutLocks'))} ${yes(!!navigator.locks)} · ${esc(t('aboutProtected'))} ${yes(st.persisted)}<br>
      ${esc(t('aboutLocal'))}</div></div></div>
  </main>
  <input type="file" hidden data-x="file">`;

  wireLang($app);
  $app.querySelector('[data-act=back]').onclick = () => go('#/');
  $app.querySelector('[data-x=exp]').onchange = (e) => setSetting('backupExports', !!e.target.checked);
  const $file = $app.querySelector('[data-x=file]');
  $file.onchange = () => { const f = $file.files[0]; $file.value = ''; if (f) startRestore(f, go); };
  // Listen on this screen's own <main> (recreated each time), never on #app itself:
  // #app stays, so a listener there would be added again at every visit.
  $app.querySelector('main').addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.a === 'backup') startBackup(go);
    else if (b.dataset.a === 'restore') $file.click();
    else if (b.dataset.a === 'storage') openStorage();
    else if (b.dataset.dlb) downloadBackup(b.dataset.dlb, go);
    else if (b.dataset.rmb) {
      const bk = listBackups().find(x => x.id === b.dataset.rmb);
      if (!bk) return;
      const msg = bk.downloadedAt ? t('bkRemoveConfirm') : t('bkRemoveNotDownloaded');
      if (!(await confirmDialog(msg, t('delete')))) return;
      await removeBackup(bk.id);
      toast(`${t('freed')}: ${fmtBytes(bk.size)}`);
      go('#/settings');
    }
  });
  return {};
}

async function downloadBackup(id, go) {
  const bk = listBackups().find(x => x.id === id);
  let f;
  try { f = await backupFile(id); } catch { toast(t('bkErr_readFailed')); return false; }
  const url = URL.createObjectURL(f);
  const a = document.createElement('a');
  a.href = url; a.download = bk ? bk.name : 'STUDIO-FEYTON.feyton';
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 120000);
  markBackupDownloaded(id);
  toast(t('bkDownloadHint'), 7000);
  if (go && location.hash === '#/settings') setTimeout(() => go('#/settings'), 800);
  return true;
}

// Shared progress sheet for backup and restore.
function progressSheet(title) {
  const s = sheet(`<h2>${esc(title)}</h2>
    <div data-x="body"></div>
    <div data-x="run" hidden>
      <div class="big-pct" data-x="pct">0%</div>
      <div class="progress"><i data-x="bar"></i></div>
      <p class="muted center" data-x="phase"></p>
      <p class="center">${esc(t('bkKeepOpen'))}</p>
      <div class="actions"><button class="btn" data-a="cancel">${esc(t('cancel'))}</button></div>
    </div>`, { locked: true });
  const $ = (n) => s.el.querySelector(`[data-x=${n}]`);
  return {
    s, $,
    body(html) { $('run').hidden = true; $('body').hidden = false; $('body').innerHTML = html; },
    running() { $('body').hidden = true; $('run').hidden = false; },
    progress({ phase, done, total }) {
      const p = Math.min(1, done / total);
      $('pct').textContent = Math.floor(p * 100) + '%';
      $('bar').style.width = (p * 100) + '%';
      $('phase').textContent = `${t('bkPhase_' + phase)} · ${fmtBytes(done / 2)} / ${fmtBytes(total / 2)}`;
    },
  };
}

// Runs a long task with: busy guard (back button), screen kept on, cancel button.
async function runLong(ps, busyMsg, fn) {
  const ctrl = new AbortController();
  const unbusy = setBusy({ message: busyMsg, cancelLabel: t('cancel'), cancel: () => ctrl.abort() });
  ps.running();
  ps.$('run').querySelector('[data-a=cancel]').onclick = () => ctrl.abort();
  let lock = await wakeLock();
  const relock = async () => { if (document.visibilityState === 'visible') { lock?.release?.().catch(() => {}); lock = await wakeLock(); } };
  document.addEventListener('visibilitychange', relock);
  try { return await fn(ctrl.signal); }
  finally { document.removeEventListener('visibilitychange', relock); lock?.release?.().catch(() => {}); unbusy(); }
}

const closeBtn = (label = t('close')) => `<div class="actions"><button class="btn" data-a="close">${esc(label)}</button></div>`;
function onClose(ps, fn) { ps.s.el.addEventListener('click', (e) => { if (e.target.closest('[data-a=close]')) { ps.s.close(); fn && fn(); } }); }

// ---------- backup ----------
async function startBackup(go) {
  const ps = progressSheet(t('bkCreate'));
  ps.body(`<p class="muted">${esc(t('bkChecking'))}</p>`);
  onClose(ps, () => go('#/settings'));
  let plan;
  try { plan = await planBackup({ includeExports: getSetting('backupExports') }); }
  catch (e) { ps.body(`<p class="warn">${esc(errorText(e))}</p>${closeBtn()}`); return; }

  if (plan.problems.length) {
    ps.body(`<p class="warn">${esc(t('bkErr_incomplete'))}</p>
      <div class="list" data-x="problems">${plan.problems.map(p => `<div class="li"><div class="meta"><b>${esc(p.name)}</b>${esc(t('bkProblem_' + p.type))}${p.where ? ' · ' + esc(p.where) : ''}</div></div>`).join('')}</div>
      <p class="muted">${esc(t('bkIncompleteHint'))}</p>${closeBtn()}`);
    return;
  }
  if (!plan.counts.media && !plan.counts.series) { ps.body(`<p class="muted">${esc(t('bkNothing'))}</p>${closeBtn()}`); return; }
  const st = await storageInfo();
  const need = Math.ceil(plan.totalBytes * 1.1) + 1024 * 1024;
  const free = st.quota ? Math.max(0, st.quota - st.usage) : null;
  const enough = free == null || free >= need;
  const c = plan.counts;
  ps.body(`<div class="list">
      <div class="li"><div class="meta"><b>${esc(t('bkContents'))}</b>${c.series} ${esc(t('bkSeries'))} · ${c.episodes} ${esc(t('episodes'))} · ${c.media} ${esc(t('bkMediaFiles'))}${plan.includeExports ? ` · ${c.exports} ${esc(t('storageExports'))}` : ''}</div></div>
      <div class="li"><div class="meta"><b>${esc(t('bkSize'))}</b>${fmtBytes(plan.totalBytes)}${free != null ? ` · ${esc(t('storageFree'))}: ${fmtBytes(free)}` : ''}</div></div>
    </div>
    ${enough ? `<p class="muted">${esc(t('bkBeforeStart'))}</p>` : `<p class="warn" data-x="nospace">${esc(t('bkErr_noSpace'))} (${fmtBytes(need)} / ${fmtBytes(free)})</p>`}
    <div class="actions"><button class="btn" data-a="close">${esc(t('cancel'))}</button>
      ${enough ? `<button class="btn primary" data-a="go">${esc(t('bkStart'))}</button>` : ''}</div>`);
  const goBtn = ps.s.el.querySelector('[data-a=go]');
  if (!goBtn) return;
  goBtn.onclick = async () => {
    let rec;
    try {
      rec = await runLong(ps, t('bkBusy'), (signal) => runBackup(plan, { signal, onProgress: (p) => ps.progress(p) }));
    } catch (e) {
      if (e.name !== 'AbortError') console.error(e);
      ps.body(`<p class="${e.name === 'AbortError' ? 'muted' : 'warn'}" data-x="result">${esc(errorText(e))}</p><p class="muted">${esc(t('bkNothingChanged'))}</p>${closeBtn()}`);
      return;
    }
    ps.body(`<h3 class="ok-mark" data-x="result">✓ ${esc(t('bkDoneVerified'))}</h3>
      <p><b>${esc(rec.name)}</b><br><span class="muted">${fmtBytes(rec.size)} · ${rec.counts.series} ${esc(t('bkSeries'))} · ${rec.counts.episodes} ${esc(t('episodes'))} · ${rec.counts.media} ${esc(t('bkMediaFiles'))}</span></p>
      <p class="muted">${esc(t('bkVerifiedHint'))}</p>
      <div class="list">
        <button class="btn primary block" data-a="dl">${icon('download')}${esc(t('bkDownload'))}</button>
        <button class="btn block" data-a="close">${esc(t('close'))}</button>
      </div>
      <p class="muted">${esc(t('bkDownloadHint'))}</p>`);
    ps.s.el.querySelector('[data-a=dl]').onclick = () => downloadBackup(rec.id);
  };
}

// ---------- restore ----------
async function startRestore(file, go) {
  const ps = progressSheet(t('bkRestore'));
  onClose(ps, () => go('#/settings'));
  ps.body(`<p class="muted">${esc(t('bkReading'))} ${esc(file.name)} (${fmtBytes(file.size)})</p>`);
  let info;
  try { info = await inspectBackup(file); }
  catch (e) {
    if (!(e instanceof BackupError)) console.error(e);
    ps.body(`<p class="warn" data-x="result">${esc(errorText(e))}</p><p class="muted">${esc(t('bkNothingChanged'))}</p>${closeBtn()}`);
    return;
  }
  const m = info.manifest, c = m.counts || {};
  const st = await storageInfo();
  const need = Math.ceil(info.totalBytes * 1.1);
  const free = st.quota ? Math.max(0, st.quota - st.usage) : null;
  const enough = free == null || free >= need;
  ps.body(`<div class="list">
      <div class="li"><div class="meta"><b>${esc(file.name)}</b>${esc(t('bkMadeOn'))} ${esc(fmtDate(m.createdAt))} · STUDIO FEYTON ${esc(m.app?.version || '?')}</div></div>
      <div class="li"><div class="meta"><b>${esc(t('bkContents'))}</b>${m.data.series.map(s => esc(s.name)).join(', ')}<br>${c.series} ${esc(t('bkSeries'))} · ${c.episodes} ${esc(t('episodes'))} · ${c.media} ${esc(t('bkMediaFiles'))} · ${fmtBytes(info.totalBytes)}</div></div>
    </div>
    <p class="muted">${esc(t('bkRestoreAsCopy'))}</p>
    ${enough ? '' : `<p class="warn" data-x="nospace">${esc(t('bkErr_noSpace'))} (${fmtBytes(need)} / ${fmtBytes(free)})</p>`}
    <div class="actions"><button class="btn" data-a="close">${esc(t('cancel'))}</button>
      ${enough ? `<button class="btn primary" data-a="go">${esc(t('bkRestoreStart'))}</button>` : ''}</div>`);
  const goBtn = ps.s.el.querySelector('[data-a=go]');
  if (!goBtn) return;
  goBtn.onclick = async () => {
    let r;
    try {
      r = await runLong(ps, t('bkBusyRestore'), (signal) => restoreBackup(file, info, { signal, onProgress: (p) => ps.progress(p) }));
    } catch (e) {
      if (e.name !== 'AbortError' && !(e instanceof BackupError)) console.error(e);
      ps.body(`<p class="${e.name === 'AbortError' ? 'muted' : 'warn'}" data-x="result">${esc(errorText(e))}</p><p class="muted">${esc(t('bkNothingChanged'))}</p>${closeBtn()}`);
      return;
    }
    ps.body(`<h3 class="ok-mark" data-x="result">✓ ${esc(t('bkRestoreDone'))}</h3>
      <p>${r.series} ${esc(t('bkSeries'))} · ${r.episodes} ${esc(t('episodes'))} · ${r.media} ${esc(t('bkMediaFiles'))}${r.exports ? ` · ${r.exports} ${esc(t('storageExports'))}` : ''}</p>
      <p class="ok-mark" data-x="integrity">✓ ${esc(t('bkIntegrity', { n: r.files, size: fmtBytes(r.bytes) }))}</p>
      <p class="muted">${r.seriesNames.map(esc).join('<br>')}</p>
      <div class="actions"><button class="btn primary" data-a="home">${esc(t('bkSeeProjects'))}</button></div>`);
    ps.s.el.querySelector('[data-a=home]').onclick = () => { ps.s.close(); go('#/'); };
  };
}
