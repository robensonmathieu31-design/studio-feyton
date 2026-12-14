// Editor screen, part: episode settings (picture fit, format).
// Methods are added to the Editor class (see editor.js); `this` is the editor.
import { t } from './i18n.js';
import { db, uid, files, askPersist, storageInfo } from './store.js';
import { importFile, forgetURL } from './media.js';
import * as TL from './timeline.js';
import { migrateEpisode, mainClips, withMainClips } from './schema.js';
import { Player } from './player.js';
import { exportTimeline } from './exporter.js';
import { esc, icon, ICON_PLAY, ICON_PAUSE, toast, sheet, confirmDialog, choiceGroup, aspectChoices, wireChoices, groupValue, fmtBytes, showHelp, setBusy } from './ui.js';

export class SettingsMethods {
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
}
