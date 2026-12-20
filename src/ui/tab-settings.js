// [설정] Tab — Primary & Secondary subtitle configuration cards
// with real-time overlay sync and chrome.storage.local persistence.

import { DEFAULT_RHYTHM, WEIGHT_MAP } from '../storage/settings.js';
import { t } from '../core/i18n.js';

const STYLE_SLOTS = ['primary', 'secondary', 'rhythm'];

function formatSignedSeconds(val) {
  const n = Number(val) || 0;
  if (Math.abs(n) < 0.005) return '0.00s';
  if (n < 0) {
    const dir = t('rhythmOffsetEarlier', undefined, 'Earlier');
    return `${n.toFixed(2)}s (${dir})`;
  }
  const dir = t('rhythmOffsetLater', undefined, 'Later');
  return `+${n.toFixed(2)}s (${dir})`;
}

function isForcedTrack(track) {
  return Boolean(track?.forced) || /--forced--/i.test(String(track?.label || ''));
}

function stripCcTag(label) {
  return String(label || '')
    .replace(/\s*[\[(]CC[\])]/gi, '')
    .trim();
}

function trackOptionLabel(track) {
  const cleanLabel = stripCcTag(track.label) || track.language;
  const parts = [cleanLabel];
  if (track.language && cleanLabel && !cleanLabel.toLowerCase().includes(track.language.toLowerCase())) {
    parts.push(`(${track.language})`);
  }
  if (isForcedTrack(track)) parts.push(t('styleTrackForcedTag', undefined, '[Forced]'));
  return parts.join(' ');
}

function trackPreferenceKey(track) {
  return `${track.language}|${track.label}|${track.forced ? 'F' : ''}`;
}

export class SettingsTab {
  constructor({ onUpdateTrack, onUpdateRhythm, onToggleDragMode }) {
    this._onUpdateTrack = onUpdateTrack;
    this._onUpdateRhythm = onUpdateRhythm;
    this._onToggleDragMode = onToggleDragMode;

    this._tracksSignature = '';
    this._activeSlot = 'primary';
    this._lastDragSlot = null;
    this._subtabs = {};
    this._cards = {};
    this._rhythmCard = null;

    this.el = document.createElement('div');
    this.el.className = 'dlp-panel';
    this.el.setAttribute('role', 'tabpanel');

    // Fixed top 3-column segmented subtab bar (주 자막 | 보조 자막 | 리듬)
    const subtabsWrap = document.createElement('div');
    subtabsWrap.className = 'dlp-style-subtabs';

    const segBar = document.createElement('div');
    segBar.className = 'dlp-style-seg is-3';
    segBar.setAttribute('role', 'tablist');
    segBar.setAttribute('aria-label', t('styleSubtabAria', undefined, 'Select subtitle track'));

    const subtabDefs = [
      { slot: 'primary', label: t('slotPrimary', undefined, 'Primary') },
      { slot: 'secondary', label: t('slotSecondary', undefined, 'Secondary') },
      { slot: 'rhythm', label: t('slotRhythm', undefined, 'Rhythm') },
    ];
    for (const def of subtabDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dlp-style-subtab';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', 'false');

      const dot = document.createElement('span');
      dot.className = 'dlp-style-subtab-dot';
      dot.setAttribute('aria-hidden', 'true');

      const text = document.createElement('span');
      text.textContent = def.label;

      btn.append(dot, text);
      btn.addEventListener('click', () => this._selectSlot(def.slot));
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          const idx = STYLE_SLOTS.indexOf(def.slot);
          const dir = e.key === 'ArrowRight' ? 1 : -1;
          const nextSlot = STYLE_SLOTS[(idx + dir + STYLE_SLOTS.length) % STYLE_SLOTS.length];
          this._selectSlot(nextSlot);
          this._subtabs[nextSlot].btn.focus();
        }
      });

      this._subtabs[def.slot] = { btn, dot };
      segBar.appendChild(btn);
    }

    subtabsWrap.appendChild(segBar);

    const scroll = document.createElement('div');
    scroll.className = 'dlp-scroll';
    this._scrollEl = scroll;

    const list = document.createElement('div');
    list.className = 'dlp-section-list';

    this._cards.primary = this._buildCard('primary', t('slotPrimary', undefined, 'Primary'), 'PRIMARY');
    this._cards.secondary = this._buildCard('secondary', t('slotSecondary', undefined, 'Secondary'), 'SECONDARY');
    this._rhythmCard = this._buildRhythmCard();

    list.append(this._cards.primary.root, this._cards.secondary.root, this._rhythmCard.root);
    scroll.appendChild(list);
    this.el.append(subtabsWrap, scroll);

    this._selectSlot('primary');
  }

  _selectSlot(slot) {
    const next = STYLE_SLOTS.includes(slot) ? slot : 'primary';
    this._activeSlot = next;

    for (const key of STYLE_SLOTS) {
      const isActive = key === next;
      const tab = this._subtabs[key];
      if (tab) {
        tab.btn.classList.toggle('is-active', isActive);
        tab.btn.setAttribute('aria-selected', String(isActive));
      }
      const card = key === 'rhythm' ? this._rhythmCard : this._cards[key];
      if (card) {
        card.root.style.display = isActive ? '' : 'none';
      }
    }

    if (this._scrollEl) {
      this._scrollEl.scrollTop = 0;
    }
  }

  _syncRhythmSubtabDot(cfg, primaryCfg) {
    const tab = this._subtabs.rhythm;
    if (!tab || !cfg) return;
    const isEnabled = Boolean(cfg.enabled);
    const primaryOff = !primaryCfg || primaryCfg.language === 'none';
    const primaryHidden = !primaryOff && Boolean(primaryCfg.hidden);
    const primaryVisible = !primaryOff && !primaryHidden;

    tab.dot.classList.toggle('is-on', isEnabled && primaryVisible);
    tab.dot.classList.toggle('is-hidden', isEnabled && primaryHidden);

    const label = t('slotRhythm', undefined, 'Rhythm');
    if (!isEnabled) {
      tab.btn.title = t('styleDotOff', [label], `${label} · Off`);
    } else if (primaryOff) {
      tab.btn.title = t('rhythmStatusPausedOff', [label], `${label} · Inactive (Primary off)`);
    } else if (primaryHidden) {
      tab.btn.title = t('rhythmStatusPausedHidden', [label], `${label} · Paused (Primary hidden)`);
    } else {
      tab.btn.title = t('styleDotVisible', [label], `${label} · Visible`);
    }
  }

  _syncSubtabDot(slot, cfg) {
    const tab = this._subtabs[slot];
    if (!tab || !cfg) return;
    const label =
      slot === 'primary'
        ? t('slotPrimary', undefined, 'Primary')
        : t('slotSecondary', undefined, 'Secondary');

    if (cfg.language === 'none') {
      tab.dot.classList.remove('is-on', 'is-hidden');
      tab.btn.title = t('styleDotOff', [label], `${label} · Off`);
    } else if (cfg.hidden) {
      tab.dot.classList.remove('is-on');
      tab.dot.classList.add('is-hidden');
      tab.btn.title = t('styleDotHidden', [label], `${label} · Hidden`);
    } else {
      tab.dot.classList.add('is-on');
      tab.dot.classList.remove('is-hidden');
      tab.btn.title = t('styleDotVisible', [label], `${label} · Visible`);
    }
  }

  _buildCard(slot, title, tag) {
    const root = document.createElement('section');
    root.className = 'dlp-card dlp-style-card';

    // Header: Title + "자막 가리기" On/Off Switch
    const header = document.createElement('div');
    header.className = 'dlp-card-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'dlp-card-title';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = title;
    const tagSpan = document.createElement('span');
    tagSpan.className = 'dlp-card-tag';
    tagSpan.textContent = tag;
    titleWrap.append(titleSpan, tagSpan);

    const hideTip = t(
      'footerHiddenBadgeTitle',
      undefined,
      'Hides on-screen overlay only · Transcript list & Seek still work'
    );
    const switchWrap = document.createElement('label');
    switchWrap.className = 'dlp-switch-wrap';
    switchWrap.title = hideTip;
    const switchLabel = document.createElement('span');
    switchLabel.className = 'dlp-switch-label';
    switchLabel.textContent = t('styleHideLabel', undefined, 'Hide');
    const hideSwitch = document.createElement('button');
    hideSwitch.type = 'button';
    hideSwitch.className = 'dlp-switch';
    hideSwitch.title = hideTip;
    hideSwitch.setAttribute('role', 'switch');
    hideSwitch.setAttribute('aria-checked', 'false');
    hideSwitch.setAttribute('aria-label', t('styleHideAria', [title], `Hide ${title}`));
    hideSwitch.addEventListener('click', () => {
      const next = hideSwitch.getAttribute('aria-checked') !== 'true';
      this._onUpdateTrack(slot, { hidden: next });
    });
    switchWrap.append(switchLabel, hideSwitch);
    header.append(titleWrap, switchWrap);

    // 1. Language selector
    const langField = this._createField(t('styleLangLabel', undefined, 'Subtitle Language'));
    const langSelect = document.createElement('select');
    langSelect.className = 'dlp-select';
    langSelect.addEventListener('change', () => {
      this._onUpdateTrack(slot, { language: langSelect.value });
    });
    langField.wrap.appendChild(langSelect);

    // 2. Vertical position slider + drag button
    const posField = this._createField(t('stylePosLabel', undefined, 'Vertical Position'), '10%');
    const posSlider = this._createRange(0, 90, 1);
    posSlider.addEventListener('input', () => {
      const val = Number(posSlider.value);
      posField.val.textContent = `${val}%`;
      this._onUpdateTrack(slot, { verticalPos: val });
    });
    const dragBtn = document.createElement('button');
    dragBtn.type = 'button';
    dragBtn.className = 'dlp-btn';
    dragBtn.textContent = t('styleDragBtn', undefined, 'Drag Position on Video');
    dragBtn.addEventListener('click', () => {
      this._onToggleDragMode(slot);
    });
    posField.wrap.append(posSlider, dragBtn);

    // 3. Scale slider (0.5x ~ 2.5x)
    const scaleField = this._createField(t('styleScaleLabel', undefined, 'Font Size'), '1.00×');
    const scaleSlider = this._createRange(0.5, 2.5, 0.05);
    scaleSlider.addEventListener('input', () => {
      const val = Number(scaleSlider.value);
      scaleField.val.textContent = `${val.toFixed(2)}×`;
      this._onUpdateTrack(slot, { scale: val });
    });
    scaleField.wrap.appendChild(scaleSlider);

    // 4. Color picker + HEX input
    const colorField = this._createField(t('styleColorLabel', undefined, 'Text Color'));
    const colorRow = document.createElement('div');
    colorRow.className = 'dlp-color-row';
    const colorPicker = document.createElement('input');
    colorPicker.type = 'color';
    colorPicker.className = 'dlp-color-picker';
    const hexInput = document.createElement('input');
    hexInput.type = 'text';
    hexInput.className = 'dlp-hex-input';
    hexInput.maxLength = 7;
    hexInput.placeholder = '#ffffff';
    colorPicker.addEventListener('input', () => {
      hexInput.value = colorPicker.value.toLowerCase();
      this._onUpdateTrack(slot, { color: colorPicker.value });
    });
    hexInput.addEventListener('input', () => {
      const v = hexInput.value.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(v)) {
        colorPicker.value = v.toLowerCase();
        this._onUpdateTrack(slot, { color: v });
      }
    });
    hexInput.addEventListener('blur', () => {
      const v = hexInput.value.trim();
      if (!/^#[0-9a-fA-F]{6}$/.test(v)) {
        hexInput.value = colorPicker.value;
      }
    });
    colorRow.append(colorPicker, hexInput);
    colorField.wrap.appendChild(colorRow);

    // 5. Font weight slider (1 ~ 5 -> 300..700)
    const weightField = this._createField(t('styleWeightLabel', undefined, 'Font Weight'), '3 (500)');
    const weightSlider = this._createRange(1, 5, 1);
    weightSlider.addEventListener('input', () => {
      const lvl = Number(weightSlider.value);
      weightField.val.textContent = `${lvl} (${WEIGHT_MAP[lvl] || 500})`;
      this._onUpdateTrack(slot, { weightLevel: lvl });
    });
    weightField.wrap.appendChild(weightSlider);

    // 6. Shadow intensity slider (0 ~ 5)
    const shadowField = this._createField(t('styleShadowLabel', undefined, 'Shadow Intensity'), '2');
    const shadowSlider = this._createRange(0, 5, 1);
    shadowSlider.addEventListener('input', () => {
      const lvl = Number(shadowSlider.value);
      shadowField.val.textContent =
        lvl === 0
          ? t('styleShadowOff', undefined, 'Off (0)')
          : t('styleShadowLevel', [String(lvl)], `Level ${lvl}`);
      this._onUpdateTrack(slot, { shadowLevel: lvl });
    });
    shadowField.wrap.appendChild(shadowSlider);

    // 7. Background opacity slider (0% ~ 100%)
    const bgField = this._createField(t('styleBgOpacityLabel', undefined, 'Background Opacity'), '0%');
    const bgSlider = this._createRange(0, 100, 1);
    bgSlider.addEventListener('input', () => {
      const val = Number(bgSlider.value);
      bgField.val.textContent = `${val}%`;
      this._onUpdateTrack(slot, { bgOpacity: val });
    });
    bgField.wrap.appendChild(bgSlider);

    // 8. Line wrap segmented toggle
    const wrapField = this._createField(t('styleLineWrapLabel', undefined, 'Line Wrap'));
    const seg = document.createElement('div');
    seg.className = 'dlp-segmented';
    const singleBtn = document.createElement('button');
    singleBtn.type = 'button';
    singleBtn.className = 'dlp-seg-btn';
    singleBtn.textContent = t('styleWrapSingle', undefined, 'Single Line');
    const multiBtn = document.createElement('button');
    multiBtn.type = 'button';
    multiBtn.className = 'dlp-seg-btn';
    multiBtn.textContent = t('styleWrapMulti', undefined, 'Multi Line');

    singleBtn.addEventListener('click', () => this._onUpdateTrack(slot, { lineWrap: 'single' }));
    multiBtn.addEventListener('click', () => this._onUpdateTrack(slot, { lineWrap: 'multi' }));
    seg.append(singleBtn, multiBtn);
    wrapField.wrap.appendChild(seg);

    root.append(
      header,
      langField.wrap,
      posField.wrap,
      scaleField.wrap,
      colorField.wrap,
      weightField.wrap,
      shadowField.wrap,
      bgField.wrap,
      wrapField.wrap
    );

    return {
      root,
      hideSwitch,
      langSelect,
      posSlider,
      posVal: posField.val,
      dragBtn,
      scaleSlider,
      scaleVal: scaleField.val,
      colorPicker,
      hexInput,
      weightSlider,
      weightVal: weightField.val,
      shadowSlider,
      shadowVal: shadowField.val,
      bgSlider,
      bgVal: bgField.val,
      singleBtn,
      multiBtn,
    };
  }

  _createField(labelText, initialVal = '') {
    const wrap = document.createElement('div');
    wrap.className = 'dlp-field';
    const row = document.createElement('div');
    row.className = 'dlp-field-row';
    const label = document.createElement('span');
    label.className = 'dlp-field-label';
    label.textContent = labelText;
    const val = document.createElement('span');
    val.className = 'dlp-field-val';
    val.textContent = initialVal;
    row.append(label, val);
    wrap.appendChild(row);
    return { wrap, val };
  }

  _buildRhythmCard() {
    const viewWrap = document.createElement('div');
    viewWrap.className = 'dlp-rhythm-view';

    const card = document.createElement('section');
    card.className = 'dlp-card dlp-style-card';

    // 1. Header: "리듬 RHYTHM" + Master ON/OFF switch
    const header = document.createElement('div');
    header.className = 'dlp-card-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'dlp-card-title';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = t('slotRhythm', undefined, 'Rhythm');
    const tagSpan = document.createElement('span');
    tagSpan.className = 'dlp-card-tag';
    tagSpan.textContent = t('rhythmHeaderTag', undefined, 'RHYTHM');
    titleWrap.append(titleSpan, tagSpan);

    const switchWrap = document.createElement('label');
    switchWrap.className = 'dlp-switch-wrap';
    const stateLabel = document.createElement('span');
    stateLabel.className = 'dlp-switch-label';
    stateLabel.textContent = 'OFF';
    const enabledSwitch = document.createElement('button');
    enabledSwitch.type = 'button';
    enabledSwitch.className = 'dlp-switch';
    enabledSwitch.setAttribute('role', 'switch');
    enabledSwitch.setAttribute('aria-checked', 'false');
    enabledSwitch.setAttribute(
      'aria-label',
      t('rhythmToggleAria', undefined, 'Toggle Rhythm & Stress Visualization')
    );
    enabledSwitch.addEventListener('click', () => {
      const next = enabledSwitch.getAttribute('aria-checked') !== 'true';
      if (this._onUpdateRhythm) this._onUpdateRhythm({ enabled: next });
    });
    switchWrap.append(stateLabel, enabledSwitch);
    header.append(titleWrap, switchWrap);

    const pausedNote = document.createElement('div');
    pausedNote.className = 'dlp-rhythm-paused-note';
    pausedNote.style.display = 'none';

    const controls = document.createElement('div');
    controls.className = 'dlp-rhythm-controls';

    // 2. Mode (3-way segmented): Always Pulse | Pulse on Repeat | Repeat Only
    const modeField = this._createField(t('rhythmModeLabel', undefined, 'Playback Mode'));
    const modeSeg = document.createElement('div');
    modeSeg.className = 'dlp-segmented dlp-segmented-3';
    const modeDefs = [
      { id: 'always', label: t('rhythmModeAlways', undefined, 'Always Pulse') },
      { id: 'repeat_pulse', label: t('rhythmModeRepeatPulse', undefined, 'Pulse on Repeat') },
      { id: 'repeat_only', label: t('rhythmModeRepeatOnly', undefined, 'Repeat Only') },
    ];
    const modeButtons = {};
    for (const def of modeDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dlp-seg-btn';
      btn.textContent = def.label;
      btn.addEventListener('click', () => {
        if (this._onUpdateRhythm) this._onUpdateRhythm({ mode: def.id });
      });
      modeButtons[def.id] = btn;
      modeSeg.appendChild(btn);
    }
    const modeHint = document.createElement('div');
    modeHint.className = 'dlp-rhythm-hint';
    modeField.wrap.append(modeSeg, modeHint);

    // 3. Pulse intensity slider (1.00x ~ 1.08x, step 0.01, default 1.05x)
    const pulseField = this._createField(
      t('rhythmPulseScaleLabel', undefined, 'Pulse Intensity'),
      '1.05×'
    );
    const pulseSlider = this._createRange(1.0, 1.08, 0.01);
    pulseSlider.addEventListener('input', () => {
      const val = Math.round(Number(pulseSlider.value) * 100) / 100;
      pulseField.val.textContent = `${val.toFixed(2)}×`;
      if (this._onUpdateRhythm) this._onUpdateRhythm({ pulseScale: val });
    });
    pulseField.wrap.appendChild(pulseSlider);

    // 4. Unstressed word opacity slider (50% ~ 100%, step 2%, default 62%)
    const unstressedField = this._createField(
      t('rhythmUnstressedOpacityLabel', undefined, 'Unstressed Word Opacity'),
      '62%'
    );
    const unstressedSlider = this._createRange(50, 100, 2);
    unstressedSlider.addEventListener('input', () => {
      const val = Math.round(Number(unstressedSlider.value));
      unstressedField.val.textContent = `${val}%`;
      if (this._onUpdateRhythm) this._onUpdateRhythm({ unstressedOpacity: val });
    });
    unstressedField.wrap.appendChild(unstressedSlider);

    // 5. Box highlight opacity slider (10% ~ 50%, step 1%, default 26%)
    const boxField = this._createField(
      t('rhythmBoxOpacityLabel', undefined, 'Box Highlight Opacity'),
      '26%'
    );
    const boxSlider = this._createRange(10, 50, 1);
    boxSlider.addEventListener('input', () => {
      const val = Math.round(Number(boxSlider.value));
      boxField.val.textContent = `${val}%`;
      if (this._onUpdateRhythm) this._onUpdateRhythm({ boxOpacity: val });
    });
    boxField.wrap.appendChild(boxSlider);

    // 6. Timing fine-offset slider (-0.50s ~ +0.50s, step 0.05s, default 0.00s)
    const offsetField = this._createField(
      t('rhythmTimingOffsetLabel', undefined, 'Timing Fine-Offset'),
      '0.00s'
    );
    const offsetSlider = this._createRange(-0.5, 0.5, 0.05);
    offsetSlider.addEventListener('input', () => {
      const val = Math.round(Number(offsetSlider.value) * 100) / 100 || 0;
      offsetField.val.textContent = formatSignedSeconds(val);
      if (this._onUpdateRhythm) this._onUpdateRhythm({ timingOffset: val });
    });
    offsetField.wrap.appendChild(offsetSlider);

    // 7. Reset rhythm parameters to defaults (keeps current ON/OFF toggle intact)
    const footer = document.createElement('div');
    footer.className = 'dlp-rhythm-footer';
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'dlp-btn dlp-rhythm-reset-btn';
    resetBtn.textContent = t('rhythmResetBtn', undefined, 'Reset to defaults');
    resetBtn.addEventListener('click', () => {
      if (this._onUpdateRhythm) {
        this._onUpdateRhythm({
          mode: DEFAULT_RHYTHM.mode,
          pulseScale: DEFAULT_RHYTHM.pulseScale,
          unstressedOpacity: DEFAULT_RHYTHM.unstressedOpacity,
          boxOpacity: DEFAULT_RHYTHM.boxOpacity,
          timingOffset: DEFAULT_RHYTHM.timingOffset,
        });
      }
    });
    footer.appendChild(resetBtn);

    controls.append(
      modeField.wrap,
      pulseField.wrap,
      unstressedField.wrap,
      boxField.wrap,
      offsetField.wrap,
      footer
    );

    card.append(header, controls);
    viewWrap.append(card, pausedNote);

    return {
      root: viewWrap,
      card,
      pausedNote,
      controls,
      stateLabel,
      enabledSwitch,
      modeButtons,
      modeHint,
      pulseSlider,
      pulseVal: pulseField.val,
      unstressedSlider,
      unstressedVal: unstressedField.val,
      boxSlider,
      boxVal: boxField.val,
      offsetSlider,
      offsetVal: offsetField.val,
      resetBtn,
    };
  }

  _syncRhythmCard(cfg, primaryCfg) {
    const c = this._rhythmCard;
    if (!c || !cfg) return;
    const isEnabled = Boolean(cfg.enabled);
    const primaryOff = !primaryCfg || primaryCfg.language === 'none';
    const primaryHidden = !primaryOff && Boolean(primaryCfg.hidden);
    const primaryVisible = !primaryOff && !primaryHidden;
    const blocked = !primaryVisible;

    c.enabledSwitch.setAttribute('aria-checked', String(isEnabled));
    c.stateLabel.textContent = isEnabled ? 'ON' : 'OFF';
    c.controls.classList.toggle('is-dimmed', !isEnabled || blocked);
    c.controls.classList.toggle('is-blocked', blocked);

    if (blocked) {
      c.pausedNote.style.display = '';
      c.pausedNote.textContent = primaryOff
        ? t(
            'rhythmPausedOffNote',
            undefined,
            'Primary subtitle is off. Rhythm will activate automatically when enabled.'
          )
        : t(
            'rhythmPausedHiddenNote',
            undefined,
            'Primary subtitle is hidden. Rhythm is paused and resumes when shown.'
          );
    } else {
      c.pausedNote.style.display = 'none';
    }

    const mode = cfg.mode || DEFAULT_RHYTHM.mode;
    for (const [id, btn] of Object.entries(c.modeButtons)) {
      btn.classList.toggle('is-active', id === mode);
      btn.disabled = blocked;
    }
    if (mode === 'always') {
      c.modeHint.textContent = t(
        'rhythmModeHintAlways',
        undefined,
        'Always highlights stressed words with a box and subtle pulse.'
      );
    } else if (mode === 'repeat_only') {
      c.modeHint.textContent = t(
        'rhythmModeHintRepeatOnly',
        undefined,
        'Hidden during normal playback; activates pulse only on subtitle step/repeat (, / .) or 1-shot replay.'
      );
    } else {
      c.modeHint.textContent = t(
        'rhythmModeHintRepeatPulse',
        undefined,
        'Glides cleanly during normal playback and pulses on subtitle step/repeat (, / .) or sentence click.'
      );
    }

    const pulseScale = Number(cfg.pulseScale ?? DEFAULT_RHYTHM.pulseScale);
    c.pulseSlider.value = String(pulseScale);
    c.pulseSlider.disabled = blocked;
    c.pulseVal.textContent = `${pulseScale.toFixed(2)}×`;

    const unstressedOpacity = Number(cfg.unstressedOpacity ?? DEFAULT_RHYTHM.unstressedOpacity);
    c.unstressedSlider.value = String(unstressedOpacity);
    c.unstressedSlider.disabled = blocked;
    c.unstressedVal.textContent = `${unstressedOpacity}%`;

    const boxOpacity = Number(cfg.boxOpacity ?? DEFAULT_RHYTHM.boxOpacity);
    c.boxSlider.value = String(boxOpacity);
    c.boxSlider.disabled = blocked;
    c.boxVal.textContent = `${boxOpacity}%`;

    const timingOffset = Number(cfg.timingOffset ?? DEFAULT_RHYTHM.timingOffset);
    c.offsetSlider.value = String(timingOffset);
    c.offsetSlider.disabled = blocked;
    c.offsetVal.textContent = formatSignedSeconds(timingOffset);

    const isDefault =
      mode === DEFAULT_RHYTHM.mode &&
      Math.abs(pulseScale - DEFAULT_RHYTHM.pulseScale) < 0.001 &&
      unstressedOpacity === DEFAULT_RHYTHM.unstressedOpacity &&
      boxOpacity === DEFAULT_RHYTHM.boxOpacity &&
      Math.abs(timingOffset - DEFAULT_RHYTHM.timingOffset) < 0.005;
    c.resetBtn.disabled = blocked || isDefault;
  }

  _createRange(min, max, step) {
    const input = document.createElement('input');
    input.type = 'range';
    input.className = 'dlp-range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    return input;
  }

  sync({ settings, adapterState, dragSlot }) {
    if ((dragSlot === 'primary' || dragSlot === 'secondary') && dragSlot !== this._lastDragSlot) {
      this._selectSlot(dragSlot);
    }
    this._lastDragSlot = dragSlot || null;

    const tracks = adapterState.tracks || [];
    const tracksSig = tracks.map((t) => `${t.id}:${t.language}:${t.label}`).join(',');

    if (tracksSig !== this._tracksSignature) {
      this._tracksSignature = tracksSig;
      this._populateLanguageOptions('primary', tracks);
      this._populateLanguageOptions('secondary', tracks);
    }

    this._syncCard('primary', settings.primary, adapterState.primary, dragSlot === 'primary');
    this._syncCard('secondary', settings.secondary, adapterState.secondary, dragSlot === 'secondary');
    this._syncRhythmCard(settings.rhythm || DEFAULT_RHYTHM, settings.primary);
    this._syncSubtabDot('primary', settings.primary);
    this._syncSubtabDot('secondary', settings.secondary);
    this._syncRhythmSubtabDot(settings.rhythm || DEFAULT_RHYTHM, settings.primary);
  }

  _populateLanguageOptions(slot, tracks) {
    const select = this._cards[slot].langSelect;
    select.textContent = '';

    const noneOpt = document.createElement('option');
    noneOpt.value = 'none';
    noneOpt.textContent = t('styleLangNone', undefined, 'Off');
    select.appendChild(noneOpt);

    if (tracks.length === 0) {
      const waitOpt = document.createElement('option');
      waitOpt.value = '';
      waitOpt.textContent = t('styleLangWaiting', undefined, 'No subtitle tracks detected (waiting)');
      select.appendChild(waitOpt);
      return;
    }

    const hasRegularTracks = tracks.some((tr) => !isForcedTrack(tr));
    const visibleTracks = hasRegularTracks ? tracks.filter((tr) => !isForcedTrack(tr)) : tracks;

    const seenKeys = new Set();
    for (const track of visibleTracks) {
      const key = trackPreferenceKey(track);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = trackOptionLabel(track);
      select.appendChild(opt);
    }
  }

  _syncCard(slot, cfg, adapterSlot, isDragging) {
    const c = this._cards[slot];

    c.hideSwitch.setAttribute('aria-checked', String(Boolean(cfg.hidden)));

    // Select matching option
    if (cfg.language === 'none') {
      c.langSelect.value = 'none';
    } else if (adapterSlot && adapterSlot.track) {
      const activeKey = trackPreferenceKey(adapterSlot.track);
      if (Array.from(c.langSelect.options).some((o) => o.value === activeKey)) {
        c.langSelect.value = activeKey;
      }
    } else if (Array.from(c.langSelect.options).some((o) => o.value === cfg.language)) {
      c.langSelect.value = cfg.language;
    }

    c.posSlider.value = String(cfg.verticalPos);
    c.posVal.textContent = `${cfg.verticalPos}%`;
    c.dragBtn.classList.toggle('is-active', isDragging);
    c.dragBtn.textContent = isDragging
      ? t('styleDragDoneBtn', undefined, 'Done Positioning')
      : t('styleDragBtn', undefined, 'Drag Position on Video');

    c.scaleSlider.value = String(cfg.scale);
    c.scaleVal.textContent = `${cfg.scale.toFixed(2)}×`;

    c.colorPicker.value = cfg.color;
    const rootNode = typeof c.hexInput.getRootNode === 'function' ? c.hexInput.getRootNode() : null;
    const activeEl = rootNode && 'activeElement' in rootNode ? rootNode.activeElement : document.activeElement;
    if (activeEl !== c.hexInput) {
      c.hexInput.value = cfg.color;
    }

    c.weightSlider.value = String(cfg.weightLevel);
    c.weightVal.textContent = `${cfg.weightLevel} (${WEIGHT_MAP[cfg.weightLevel] || 500})`;

    c.shadowSlider.value = String(cfg.shadowLevel);
    c.shadowVal.textContent =
      cfg.shadowLevel === 0
        ? t('styleShadowOff', undefined, 'Off (0)')
        : t('styleShadowLevel', [String(cfg.shadowLevel)], `Level ${cfg.shadowLevel}`);

    c.bgSlider.value = String(cfg.bgOpacity);
    c.bgVal.textContent = `${cfg.bgOpacity}%`;

    c.singleBtn.classList.toggle('is-active', cfg.lineWrap === 'single');
    c.multiBtn.classList.toggle('is-active', cfg.lineWrap !== 'single');
  }
}
