// [단축키] Tab — Customizable subtitle seek (3) + subtitle sync nudge (4) hotkeys
// with event.code recording, duplicate conflict prevention across all 7 keys, and reset.

import { DEFAULT_HOTKEYS, formatKeyCode } from '../storage/settings.js';
import { t } from '../core/i18n.js';

function getActionGroups() {
  return [
    {
      heading: t('hkGroupNav', undefined, 'Subtitle Navigation'),
      items: [
        { key: 'previous', label: t('hkPrevious', undefined, 'Previous Subtitle') },
        { key: 'repeat', label: t('hkRepeat', undefined, 'Repeat Subtitle') },
        { key: 'next', label: t('hkNext', undefined, 'Next Subtitle') },
      ],
    },
    {
      heading: t('hkGroupBookmarks', undefined, 'Subtitle Bookmarks'),
      items: [
        { key: 'toggleBookmark', label: t('hkToggleBookmark', undefined, 'Toggle Current Bookmark') },
        { key: 'toggleBookmarkFilter', label: t('hkToggleBookmarkFilter', undefined, 'Bookmark Filter On/Off') },
      ],
    },
    {
      heading: t('hkGroupChunk', undefined, 'AI Chunk'),
      items: [
        { key: 'toggleChunk', label: t('hkToggleChunk', undefined, 'AI Chunk Mode On/Off') },
      ],
    },
    {
      heading: t('hkGroupRhythm', undefined, 'Rhythm'),
      items: [
        { key: 'toggleRhythm', label: t('hkToggleRhythm', undefined, 'Rhythm Mode On/Off') },
      ],
    },
    {
      heading: t('hkGroupHide', undefined, 'Hide Subtitles'),
      items: [
        { key: 'togglePrimaryHide', label: t('hkTogglePrimaryHide', undefined, 'Hide Primary On/Off') },
        { key: 'toggleSecondaryHide', label: t('hkToggleSecondaryHide', undefined, 'Hide Secondary On/Off') },
      ],
    },
    {
      heading: t('hkGroupPosition', undefined, 'Subtitle Position'),
      items: [
        { key: 'moveSubtitlesUp', label: t('hkMoveUp', undefined, 'Move Subtitles Up (+2%)') },
        { key: 'moveSubtitlesDown', label: t('hkMoveDown', undefined, 'Move Subtitles Down (-2%)') },
      ],
    },
    {
      heading: t('hkGroupSync', undefined, 'Global Subtitle Sync'),
      items: [
        { key: 'syncBack01', label: t('hkSyncBack01', undefined, 'Sync -0.1s (Earlier)') },
        { key: 'syncForward01', label: t('hkSyncForward01', undefined, 'Sync +0.1s (Later)') },
        { key: 'syncBack001', label: t('hkSyncBack001', undefined, 'Sync -0.01s (Fine Earlier)') },
        { key: 'syncForward001', label: t('hkSyncForward001', undefined, 'Sync +0.01s (Fine Later)') },
        { key: 'syncReset', label: t('hkSyncReset', undefined, 'Reset Sync (Original)') },
      ],
    },
  ];
}

const IGNORED_MODIFIER_CODES = new Set([
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'CapsLock',
  'NumLock',
  'ScrollLock',
]);

export class HotkeysTab {
  constructor({ hotkeysManager, onUpdateHotkey, onResetHotkey }) {
    this._hotkeysManager = hotkeysManager;
    this._onUpdateHotkey = onUpdateHotkey;
    this._onResetHotkey = onResetHotkey;

    this._recordingAction = null;
    this._currentHotkeys = DEFAULT_HOTKEYS;
    this._actionGroups = getActionGroups();
    this._allActions = this._actionGroups.flatMap((g) => g.items);
    this._cards = {};
    this._boundRecordKeyDown = this._onRecordKeyDown.bind(this);

    this.el = document.createElement('div');
    this.el.className = 'dlp-panel';
    this.el.setAttribute('role', 'tabpanel');

    const scroll = document.createElement('div');
    scroll.className = 'dlp-scroll';

    const list = document.createElement('div');
    list.className = 'dlp-section-list';

    for (const group of this._actionGroups) {
      const heading = document.createElement('div');
      heading.className = 'dlp-section-heading';
      heading.textContent = group.heading;
      list.appendChild(heading);

      for (const meta of group.items) {
        const card = this._buildCard(meta);
        this._cards[meta.key] = card;
        list.appendChild(card.root);
      }
    }

    const tip = document.createElement('div');
    tip.className = 'dlp-tip-box';

    const p1 = document.createElement('p');
    p1.className = 'dlp-tip-p';
    const strong = document.createElement('strong');
    strong.textContent = `${t('hkTipImeTitle', undefined, 'IME-Independent')}: `;
    const line1 = document.createTextNode(t('hkTipImeBefore', undefined, 'Works by physical key ('));
    const code1 = document.createElement('code');
    code1.textContent = 'event.code';
    const line2 = document.createTextNode(t('hkTipImeAfter', undefined, ') regardless of keyboard layout or IME.'));
    p1.append(strong, line1, code1, line2);

    const p2 = document.createElement('p');
    p2.className = 'dlp-tip-p';
    const line3 = document.createTextNode(t('hkTipNativeBefore', undefined, 'Only intercepts enabled shortcuts; Netflix defaults like '));
    const codeSpace = document.createElement('code');
    codeSpace.textContent = 'Space';
    const sep1 = document.createTextNode('·');
    const codeArrows = document.createElement('code');
    codeArrows.textContent = '←/→';
    const sep2 = document.createTextNode('·');
    const codeF = document.createElement('code');
    codeF.textContent = 'F';
    const sep3 = document.createTextNode('·');
    const codeM = document.createElement('code');
    codeM.textContent = 'M';
    const line4 = document.createTextNode(t('hkTipNativeAfter', undefined, ' remain untouched.'));
    p2.append(line3, codeSpace, sep1, codeArrows, sep2, codeF, sep3, codeM, line4);

    tip.append(p1, p2);
    list.appendChild(tip);

    scroll.appendChild(list);
    this.el.appendChild(scroll);
  }

  _buildCard({ key, label }) {
    const root = document.createElement('section');
    root.className = 'dlp-hotkey-card';

    const top = document.createElement('div');
    top.className = 'dlp-hotkey-top';

    const info = document.createElement('div');
    info.className = 'dlp-hotkey-info';

    const badge = document.createElement('div');
    badge.className = 'dlp-key-badge';

    const textCol = document.createElement('div');
    const nameEl = document.createElement('div');
    nameEl.className = 'dlp-hotkey-name';
    nameEl.textContent = label;
    const codeEl = document.createElement('div');
    codeEl.className = 'dlp-hotkey-code';
    textCol.append(nameEl, codeEl);

    info.append(badge, textCol);

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'dlp-switch';
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-label', t('hkToggleAria', [label], `Enable ${label} shortcut`));
    toggle.addEventListener('click', () => {
      const next = toggle.getAttribute('aria-checked') !== 'true';
      this._onUpdateHotkey(key, { enabled: next });
    });

    top.append(info, toggle);

    const errorEl = document.createElement('div');
    errorEl.className = 'dlp-hotkey-error';

    const actions = document.createElement('div');
    actions.className = 'dlp-hotkey-actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'dlp-btn';
    editBtn.textContent = t('hkBtnEdit', undefined, 'Edit');
    editBtn.addEventListener('click', () => {
      if (this._recordingAction === key) {
        this.cancelRecording();
      } else {
        this._startRecording(key);
      }
    });

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'dlp-btn';
    resetBtn.textContent = t('hkBtnReset', undefined, 'Reset');
    resetBtn.addEventListener('click', () => {
      this.cancelRecording();
      const defaultCode = DEFAULT_HOTKEYS[key].code;
      const conflict = this._findConflict(key, defaultCode);
      if (conflict) {
        this._showError(
          key,
          t(
            'hkErrDefaultConflict',
            [formatKeyCode(defaultCode), conflict],
            `Default key (${formatKeyCode(defaultCode)}) is already assigned to '${conflict}'.`
          )
        );
        return;
      }
      this._clearErrors();
      this._onResetHotkey(key);
    });

    actions.append(editBtn, resetBtn);
    root.append(top, errorEl, actions);

    return { root, badge, codeEl, toggle, errorEl, editBtn, resetBtn, label };
  }

  _findConflict(targetAction, code) {
    for (const meta of this._allActions) {
      if (meta.key === targetAction) continue;
      const entry = this._currentHotkeys[meta.key];
      if (entry && entry.code === code) {
        return meta.label;
      }
    }
    return null;
  }

  _showError(action, message) {
    this._clearErrors();
    const card = this._cards[action];
    if (!card) return;
    card.errorEl.textContent = message;
    card.errorEl.classList.add('is-visible');
  }

  _clearErrors() {
    for (const meta of this._allActions) {
      const card = this._cards[meta.key];
      card.errorEl.textContent = '';
      card.errorEl.classList.remove('is-visible');
    }
  }

  _startRecording(action) {
    this.cancelRecording();
    this._clearErrors();
    this._recordingAction = action;
    this._hotkeysManager.setRecording(true);
    window.addEventListener('keydown', this._boundRecordKeyDown, { capture: true });
    this._renderRecordingState();
  }

  cancelRecording() {
    if (!this._recordingAction) return;
    this._recordingAction = null;
    this._hotkeysManager.setRecording(false);
    window.removeEventListener('keydown', this._boundRecordKeyDown, { capture: true });
    this._renderRecordingState();
  }

  _onRecordKeyDown(event) {
    if (!this._recordingAction) return;
    event.preventDefault();
    event.stopImmediatePropagation();

    const code = event.code;
    if (!code) return;

    if (code === 'Escape') {
      this.cancelRecording();
      return;
    }

    if (IGNORED_MODIFIER_CODES.has(code)) {
      return;
    }

    const action = this._recordingAction;
    const conflict = this._findConflict(action, code);
    if (conflict) {
      this._showError(
        action,
        t(
          'hkErrDuplicate',
          [formatKeyCode(code), code, conflict],
          `Duplicate shortcut: '${formatKeyCode(code)}' (${code}) is already used by '${conflict}'.`
        )
      );
      return;
    }

    this.cancelRecording();
    this._clearErrors();
    this._onUpdateHotkey(action, { code });
  }

  _renderRecordingState() {
    for (const meta of this._allActions) {
      const card = this._cards[meta.key];
      const isRec = this._recordingAction === meta.key;
      card.root.classList.toggle('is-recording', isRec);
      card.editBtn.classList.toggle('is-active', isRec);
      card.editBtn.textContent = isRec
        ? t('hkBtnRecording', undefined, 'Press key (ESC)')
        : t('hkBtnEdit', undefined, 'Edit');
    }
  }

  sync({ settings }) {
    this._currentHotkeys = settings.hotkeys;
    for (const meta of this._allActions) {
      const entry = settings.hotkeys[meta.key] || DEFAULT_HOTKEYS[meta.key];
      const card = this._cards[meta.key];
      card.badge.textContent = formatKeyCode(entry.code);
      card.codeEl.textContent = entry.code;
      card.toggle.setAttribute('aria-checked', String(Boolean(entry.enabled)));
    }
    this._renderRecordingState();
  }

  destroy() {
    this.cancelRecording();
  }
}
