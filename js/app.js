// STUDIO FEYTON — app start, screens for the library (series → episodes), and routing.
import { t, getLang, setLang } from './i18n.js';
import { db, uid, deleteEpisode, deleteSeries, storageInfo, storageBreakdown, askPersist, cleanupOrphans } from './store.js';
import { esc, icon, LOGO, toast, sheet, confirmDialog, formDialog, closeAllSheets, fmtBytes, showHelp, getBusy } from './ui.js';
import { fmtTime } from './timeline.js';
import { Editor, removeExport } from './editor.js';
import { emptyTimeline } from './schema.js';
import { checkSupport } from './exporter.js';
import { renderSettings } from './settings-screen.js';
import { cleanupBackupLeftovers } from './backup.js';
import { ifFilesFree } from './lock.js';

const $app = document.getElementById('app');
let current = null; // active screen object with optional destroy()
let deferredInstall = null;

window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; if (location.hash.length < 3) route(); });
window.addEventListener('appinstalled', () => { deferredInstall = null; });

// ---------- Router ----------
async function route() {
  closeAllSheets();
  if (current && current.destroy) await current.destroy();
  current = null;
  const parts = (location.hash.replace(/^#\/?/, '') || '').split('/');
  try {
    if (parts[0] === 'series' && parts[1]) current = await renderSeries(parts[1]);
    else if (parts[0] === 'ep' && parts[1]) { current = new Editor($app, parts[1]); await current.init(); }
    else if (parts[0] === 'settings') current = await renderSettings($app, { go, langSwitch, wireLang, openStorage });
    else current = await renderHome();
  } catch (e) {
    console.error(e);
    $app.innerHTML = `<div class="boot"><div class="boot-logo">STUDIO <b>FEYTON</b></div><p class="warn">${esc(e.message || e)}</p><a class="btn" href="#/">OK</a></div>`;
  }
}
// Navigation guard: Android's back button changes the address while an export or
// import may still be running. Stay on the page and ask first.
let lastHash = location.hash;
let restoring = false;
window.addEventListener('hashchange', async () => {
  if (restoring) { restoring = false; return; }
  const busy = getBusy();
  if (!busy) { lastHash = location.hash; route(); return; }
  const target = location.hash;
  restoring = true;
  location.hash = lastHash; // put the address back, keep the editor open
  if (!busy.cancel) { toast(busy.message, 4000); return; }
  if (await confirmDialog(busy.message, busy.cancelLabel)) {
    busy.cancel();
    await busy.finished;
    location.hash = target;
  }
});
window.addEventListener('beforeunload', (e) => { if (getBusy()) { e.preventDefault(); e.returnValue = ''; } });
export function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }

function langSwitch() {
  const l = getLang();
  return `<div class="lang" role="group" aria-label="${esc(t('language'))}">
    <button data-lang="ht" class="${l === 'ht' ? 'on' : ''}">KR</button>
    <button data-lang="fr" class="${l === 'fr' ? 'on' : ''}">FR</button></div>`;
}
function wireLang(root) {
  root.querySelectorAll('[data-lang]').forEach(b => b.onclick = () => { setLang(b.dataset.lang); route(); });
}

// ---------- Home: list of series ----------
async function renderHome() {
  const [series, episodes, supported, st] = await Promise.all([db.all('series'), db.all('episodes'), checkSupport(), storageInfo()]);
  series.sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
  const bySeries = {};
  for (const e of episodes) (bySeries[e.seriesId] ||= []).push(e);
  const standalone = matchMedia('(display-mode: standalone)').matches;

  $app.innerHTML = `
  <header class="bar">
    <div class="brand">${LOGO}<div><div class="name">STUDIO <b>FEYTON</b></div><span class="tag">${esc(t('appTagline'))}</span></div></div>
    ${langSwitch()}
    <button class="icon-btn" data-act="help" aria-label="${esc(t('help'))}">${icon('help')}</button>
    <button class="icon-btn" data-act="settings" aria-label="${esc(t('settings'))}">${icon('gear')}</button>
  </header>
  <main class="scroll-page">
    ${supported ? '' : `<div class="warn">${esc(t('browserUnsupported'))}</div>`}
    <div class="section-title">${esc(t('library'))}</div>
    ${series.length ? `<div class="cards">${series.map(s => {
      const eps = bySeries[s.id] || [];
      const withThumb = eps.filter(e => e.thumb).sort((a, b) => b.updatedAt - a.updatedAt)[0];
      return `<button class="card" data-series="${s.id}">
        <span class="thumb" style="${withThumb ? `background-image:url('${withThumb.thumb}')` : ''}">${withThumb ? '' : esc((s.name || '?').slice(0, 1).toUpperCase())}</span>
        <span class="meta"><span class="t1">${esc(s.name)}</span><span class="t2">${eps.length} ${esc(t('episodes'))}</span></span>
      </button>`;
    }).join('')}</div>`
    : `<div class="hero"><h2>${esc(t('noSeries'))}</h2><p>${esc(t('noSeriesHint'))}</p></div>`}
    ${standalone ? '' : `<div class="install">${icon('download').replace('<svg', '<svg style="width:28px;height:28px;flex:none;stroke:#5b80ff;fill:none;stroke-width:2"')}
      <div style="flex:1"><b style="color:#fff">${esc(t('installTitle'))}</b><br>${esc(t('installHint'))}</div>
      ${deferredInstall ? `<button class="btn blue small" data-act="install">${esc(t('install'))}</button>` : ''}</div>`}
    <button class="storage" data-act="storage">${esc(t('storage'))}: ${fmtBytes(st.usage)}${st.quota ? ' / ' + fmtBytes(st.quota) : ''}
      <span class="${st.persisted ? 'ok-mark' : 'warn-mark'}">${st.persisted ? '✓' : '⚠'} ${esc(t(st.persisted ? 'persistOn' : 'persistOff'))}</span></button>
  </main>
  <button class="fab" data-act="new">${icon('plus')}${esc(t('newSeries'))}</button>`;

  wireLang($app);
  $app.querySelector('[data-act=help]').onclick = showHelp;
  $app.querySelector('[data-act=settings]').onclick = () => go('#/settings');
  $app.querySelector('[data-act=storage]').onclick = openStorage;
  $app.querySelectorAll('[data-series]').forEach(b => b.onclick = () => go('#/series/' + b.dataset.series));
  const inst = $app.querySelector('[data-act=install]');
  if (inst) inst.onclick = async () => { deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; route(); };
  $app.querySelector('[data-act=new]').onclick = async () => {
    const v = await formDialog({ title: t('newSeries'), okLabel: t('create'), fields: [{ name: 'name', label: t('seriesName'), placeholder: t('seriesNamePh') }] });
    if (!v || !v.name) return;
    const s = { id: uid(), name: v.name, createdAt: Date.now(), updatedAt: Date.now() };
    await db.put('series', s);
    go('#/series/' + s.id);
  };
  return {};
}

// ---------- Series: list of episodes grouped by season ----------
async function renderSeries(id) {
  const s = await db.get('series', id);
  if (!s) { go('#/'); return {}; }
  const eps = await db.byIndex('episodes', 'seriesId', id);
  eps.sort((a, b) => a.season - b.season || a.number - b.number);
  const seasons = [...new Set(eps.map(e => e.season))];

  $app.innerHTML = `
  <header class="bar">
    <button class="icon-btn" data-act="back" aria-label="back">${icon('back')}</button>
    <h1>${esc(s.name)}<span class="sub">${eps.length} ${esc(t('episodes'))}</span></h1>
    ${langSwitch()}
    <button class="icon-btn" data-act="menu" aria-label="menu">${icon('more')}</button>
  </header>
  <main class="scroll-page">
    ${eps.length ? seasons.map(se => `<div class="section-title">${esc(t('season'))} ${se}</div><div class="cards">
      ${eps.filter(e => e.season === se).map(e => `<div class="card" style="padding-right:4px">
        <button style="display:flex;align-items:center;gap:14px;flex:1;text-align:left" data-ep="${e.id}">
          <span class="thumb ${e.aspect === '9:16' ? 'v' : ''}" style="${e.thumb ? `background-image:url('${e.thumb}')` : ''}">${e.thumb ? '' : e.number}</span>
          <span class="meta"><span class="t1">${esc(t('episodeShort'))} ${e.number}${e.title ? ' · ' + esc(e.title) : ''}</span>
          <span class="t2"><span class="chip">${e.aspect}</span> ${fmtTime(e.duration || 0)}</span></span>
        </button>
        <button class="icon-btn" data-epmenu="${e.id}" aria-label="menu">${icon('more')}</button>
      </div>`).join('')}</div>`).join('')
    : `<div class="hero"><h2>${esc(t('noEpisodes'))}</h2><p>${esc(t('noEpisodesHint'))}</p></div>`}
  </main>
  <button class="fab" data-act="new">${icon('plus')}${esc(t('newEpisode'))}</button>`;

  wireLang($app);
  $app.querySelector('[data-act=back]').onclick = () => go('#/');
  $app.querySelectorAll('[data-ep]').forEach(b => b.onclick = () => go('#/ep/' + b.dataset.ep));
  $app.querySelector('[data-act=menu]').onclick = () => itemMenu(async (a) => {
    if (a === 'rename') {
      const v = await formDialog({ title: t('rename'), fields: [{ name: 'name', label: t('seriesName'), value: s.name }] });
      if (v && v.name) { s.name = v.name; s.updatedAt = Date.now(); await db.put('series', s); route(); }
    } else if (a === 'delete') {
      if (await confirmDialog(t('confirmDeleteSeries'), t('delete'))) { await deleteSeries(s.id); go('#/'); }
    }
  });
  $app.querySelectorAll('[data-epmenu]').forEach(b => b.onclick = () => {
    const e = eps.find(x => x.id === b.dataset.epmenu);
    itemMenu(async (a) => {
      if (a === 'rename') {
        const v = await formDialog({ title: t('rename'), fields: [
          { name: 'season', label: t('season'), type: 'number', value: e.season },
          { name: 'number', label: t('episode'), type: 'number', value: e.number },
          { name: 'title', label: t('episodeTitle'), value: e.title }] });
        if (v) { Object.assign(e, v, { updatedAt: Date.now() }); await db.put('episodes', e); route(); }
      } else if (a === 'delete') {
        if (await confirmDialog(t('confirmDeleteEpisode'), t('delete'))) { await deleteEpisode(e.id); route(); toast('✓'); }
      }
    });
  });
  $app.querySelector('[data-act=new]').onclick = async () => {
    const lastSeason = eps.length ? eps[eps.length - 1].season : 1;
    const nextNum = eps.filter(e => e.season === lastSeason).reduce((m, e) => Math.max(m, e.number), 0) + 1;
    const v = await formDialog({ title: t('newEpisode'), okLabel: t('create'), fields: [
      { name: 'season', label: t('season'), type: 'number', value: lastSeason },
      { name: 'number', label: t('episode'), type: 'number', value: nextNum },
      { name: 'title', label: t('episodeTitle'), placeholder: t('episodeTitlePh') },
      { name: 'aspect', type: 'aspect', value: '16:9' }] });
    if (!v) return;
    const ep = { id: uid(), seriesId: id, season: v.season, number: v.number, title: v.title, aspect: v.aspect, fit: 'contain',
      timeline: emptyTimeline(), duration: 0, createdAt: Date.now(), updatedAt: Date.now() };
    await db.put('episodes', ep);
    s.updatedAt = Date.now(); await db.put('series', s);
    go('#/ep/' + ep.id);
  };
  return {};
}

function itemMenu(onPick) {
  const s = sheet(`<div class="list">
    <button class="btn block" data-a="rename">${esc(t('rename'))}</button>
    <button class="btn block" data-a="delete" style="color:var(--red2)">${esc(t('delete'))}</button>
    <button class="btn block" data-a="close">${esc(t('cancel'))}</button></div>`);
  s.el.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a) return;
    s.close();
    if (a !== 'close') onPick(a);
  });
}

// ---------- Start ----------
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(e => console.warn('sw', e));
}
route();
// Free space taken by unfinished imports/exports from an earlier session.
// Skipped while a backup restore is writing files in another tab (see lock.js).
setTimeout(() => { ifFilesFree(() => cleanupOrphans()); cleanupBackupLeftovers(); }, 3000);

// ---------- Storage screen: what uses space, protection, free space ----------
async function openStorage() {
  const b = await storageBreakdown();
  const s = sheet(`<h2>${esc(t('storageTitle'))}</h2>
    <div class="list">
      <div class="li"><div class="meta"><b>${esc(t('storageMedia'))}</b>${b.mediaCount} · ${fmtBytes(b.mediaBytes)}</div></div>
      <div class="li"><div class="meta"><b>${esc(t('storageExports'))}</b>${b.exportCount} · ${fmtBytes(b.exportBytes)}</div></div>
      ${b.quota ? `<div class="li"><div class="meta"><b>${esc(t('storageFree'))}</b>${fmtBytes(Math.max(0, b.quota - b.usage))}</div></div>` : ''}
    </div>
    <p class="${b.persisted ? 'muted' : 'warn'}" data-x="persist">${esc(t(b.persisted ? 'persistOn' : 'persistOff'))}</p>
    <div class="list">
      ${b.persisted ? '' : `<button class="btn blue block" data-a="persist">${esc(t('persistAsk'))}</button>`}
      <button class="btn block" data-a="free" ${b.downloadedIds.length ? '' : 'disabled'}>${icon('trash')}${esc(t('removeDownloaded'))}${b.downloadedIds.length ? ` (${fmtBytes(b.downloadedBytes)})` : ''}</button>
      <button class="btn block" data-a="close">${esc(t('close'))}</button>
    </div>`);
  s.el.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'close') s.close();
    else if (a === 'persist') {
      if (await askPersist()) { s.close(); route(); }
      else toast(t('persistAskFail'), 6000);
    } else if (a === 'free') {
      if (!b.downloadedIds.length) return toast(t('nothingToFree'));
      if (!(await confirmDialog(t('removeDownloadedConfirm', { n: b.downloadedIds.length, size: fmtBytes(b.downloadedBytes) }), t('delete')))) return;
      for (const id of b.downloadedIds) await removeExport(id);
      toast(`${t('freed')}: ${fmtBytes(b.downloadedBytes)}`);
      s.close(); route();
    }
  });
}
