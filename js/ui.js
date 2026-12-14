// Small UI helpers: icons, toasts, bottom sheets, dialogs.
import { t } from './i18n.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const P = {
  back: '<path d="M15 18l-6-6 6-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 000 12h3"/>',
  export: '<path d="M12 15V3M7 8l5-5 5 5"/><path d="M5 14v6h14v-6"/>',
  import: '<path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 17v3h16v-3"/>',
  media: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9l5 3-5 3z"/>',
  split: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4L8.1 15.9M14.5 14.5L20 20M8.1 8.1L12 12"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1"/>',
  left: '<path d="M15 18l-6-6 6-6"/><path d="M20 4v16" opacity=".5"/>',
  right: '<path d="M9 18l6-6-6-6"/><path d="M4 4v16" opacity=".5"/>',
  join: '<path d="M10 13a5 5 0 007 0l3-3a5 5 0 00-7-7l-1 1"/><path d="M14 11a5 5 0 00-7 0l-3 3a5 5 0 007 7l1-1"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  frame: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10v4M17 10v4"/>',
  help: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 015.8 1c0 2-3 3-3 3M12 17h.01"/>',
  zin: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3M8 11h6M11 8v6"/>',
  zout: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3M8 11h6"/>',
  more: '<circle cx="12" cy="5" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="12" cy="19" r="1.4"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/>',
  download: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
  watch: '<circle cx="12" cy="12" r="10"/><path d="M10 8l6 4-6 4z"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/>',
  film: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 3v18M17 3v18M3 8h4M3 16h4M17 8h4M17 16h4"/>',
};
export const icon = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true">${P[n] || ''}</svg>`;
export const ICON_PLAY = '<svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z"/></svg>';
export const ICON_PAUSE = '<svg viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>';
export const LOGO = `<svg viewBox="0 0 48 48" aria-hidden="true"><defs><clipPath id="lg"><rect width="48" height="48" rx="12"/></clipPath></defs><g clip-path="url(#lg)"><rect width="48" height="24" fill="#2b59ff"/><rect y="24" width="48" height="24" fill="#e5233d"/><g fill="#0a0c12" opacity=".35">${[4,14,24,34,44].map(x=>`<rect x="${x-2}" y="3" width="4" height="4" rx="1"/><rect x="${x-2}" y="41" width="4" height="4" rx="1"/>`).join('')}</g><path d="M19 15l14 9-14 9z" fill="#fff"/></g></svg>`;

// ---------- Busy state ----------
// While an export or import runs, leaving the editor would hide its progress
// (and could start a second export). The router checks this before navigating.
let busy = null;
export function setBusy(info) {
  let release;
  busy = { ...info, finished: new Promise(r => { release = r; }) };
  const mine = busy;
  return () => { if (busy === mine) busy = null; release(); };
}
export function getBusy() { return busy; }

let toastTimer;
export function toast(msg, ms = 2600) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

// Opens a bottom sheet. Returns { el, close }.
export function sheet(html, { locked = false, onClose } = {}) {
  const root = document.getElementById('modal-root');
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  root.appendChild(ov);
  const api = {
    el: ov.querySelector('.sheet'),
    locked,
    close() { if (!ov.isConnected) return; ov.remove(); onClose && onClose(); },
  };
  ov.addEventListener('click', (e) => { if (e.target === ov && !api.locked) api.close(); });
  return api;
}

export function closeAllSheets() { document.getElementById('modal-root').innerHTML = ''; }

export function confirmDialog(msg, okLabel, danger = true) {
  return new Promise((resolve) => {
    let answered = false;
    const s = sheet(`<p style="font-size:17px">${esc(msg)}</p>
      <div class="actions"><button class="btn" data-a="no">${esc(t('cancel'))}</button>
      <button class="btn ${danger ? 'primary' : 'blue'}" data-a="yes">${esc(okLabel || t('ok'))}</button></div>`,
      { onClose: () => { if (!answered) resolve(false); } });
    s.el.addEventListener('click', (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (!a) return;
      answered = true; resolve(a === 'yes'); s.close();
    });
  });
}

// fields: [{name, label, type:'text'|'number'|'aspect', value, placeholder, min}]
export function formDialog({ title, fields, okLabel }) {
  return new Promise((resolve) => {
    let done = false;
    const body = fields.map(f => {
      if (f.type === 'aspect') return aspectChoices(f.name, f.value);
      return `<label class="field"><span>${esc(f.label)}</span><input name="${f.name}" type="${f.type || 'text'}" ${f.type === 'number' ? 'inputmode="numeric" min="' + (f.min ?? 1) + '"' : ''} value="${esc(f.value ?? '')}" placeholder="${esc(f.placeholder || '')}" autocomplete="off"></label>`;
    });
    // Put two number fields side by side
    let html = '', i = 0;
    while (i < fields.length) {
      if (fields[i].type === 'number' && fields[i + 1]?.type === 'number') { html += `<div class="row2">${body[i]}${body[i + 1]}</div>`; i += 2; }
      else { html += body[i]; i++; }
    }
    const s = sheet(`<form><h2>${esc(title)}</h2>${html}
      <div class="actions"><button type="button" class="btn" data-a="no">${esc(t('cancel'))}</button>
      <button type="submit" class="btn primary">${esc(okLabel || t('save'))}</button></div></form>`,
      { onClose: () => { if (!done) resolve(null); } });
    wireChoices(s.el);
    const form = s.el.querySelector('form');
    const first = form.querySelector('input[type=text]');
    if (first) setTimeout(() => first.focus(), 250);
    s.el.querySelector('[data-a=no]').onclick = () => s.close();
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const out = {};
      for (const f of fields) {
        if (f.type === 'aspect') out[f.name] = form.querySelector(`[data-group="${f.name}"] .on`).dataset.v;
        else {
          const v = form.elements[f.name].value.trim();
          out[f.name] = f.type === 'number' ? Math.max(f.min ?? 1, parseInt(v, 10) || (f.min ?? 1)) : v;
        }
      }
      done = true; resolve(out); s.close();
    });
  });
}

export function aspectChoices(name, value) {
  const opt = (v, label, w, h) => `<button type="button" class="choice ${value === v ? 'on' : ''}" data-v="${v}">
     <span class="shape" style="width:${w}px;height:${h}px"></span><span>${esc(label)}</span></button>`;
  return `<div class="field"><span>${esc(t('format'))}</span><div class="choices" data-group="${name}">
    ${opt('16:9', t('landscape'), 40, 23)}${opt('9:16', t('portrait'), 20, 36)}</div></div>`;
}

export function choiceGroup(name, label, options, value) {
  return `<div class="field"><span>${esc(label)}</span><div class="choices" data-group="${name}">
    ${options.map(o => `<button type="button" class="choice ${String(value) === String(o.v) ? 'on' : ''}" data-v="${o.v}"><span>${esc(o.label)}</span></button>`).join('')}
  </div></div>`;
}

export function wireChoices(root, onChange) {
  root.querySelectorAll('[data-group]').forEach(g => {
    g.addEventListener('click', (e) => {
      const b = e.target.closest('.choice');
      if (!b) return;
      g.querySelectorAll('.choice').forEach(x => x.classList.toggle('on', x === b));
      onChange && onChange(g.dataset.group, b.dataset.v);
    });
  });
}
export const groupValue = (root, name) => root.querySelector(`[data-group="${name}"] .on`)?.dataset.v;

export function fmtBytes(n) {
  if (n > 1e9) return (n / 1e9).toFixed(2) + ' GB';
  if (n > 1e6) return (n / 1e6).toFixed(1) + ' MB';
  return Math.round(n / 1e3) + ' KB';
}

export function showHelp() {
  const s = sheet(`<div class="help"><h2>${esc(t('helpTitle'))}</h2><ol>${t('helpSteps').map(x => `<li>${x}</li>`).join('')}</ol>
    <div class="actions"><button class="btn primary">${esc(t('ok'))}</button></div></div>`);
  s.el.querySelector('.btn').onclick = () => s.close();
}

