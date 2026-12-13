// [API] Tab — Fixed top 2-column segmented subtabs ([ • AI 싱크 | • AI 청크 ])
// with independent Gemini API key & model configs, external API key link,
// eye masking toggle, AI Chunk preprocessing/search-tab/cache controls, and guidance boxes.

import {
  CHUNK_CATEGORY_KEYS,
  CHUNK_MODELS,
  DEFAULT_CHUNK_FILTER,
  GEMINI_MODELS,
  sanitizeChunkFilter,
} from '../storage/settings.js';
import { t } from '../core/i18n.js';

const AI_STUDIO_KEY_URL = 'https://aistudio.google.com/apikey';

function formatDelta001(n) {
  const rounded = Math.round(Number(n || 0) * 100) / 100;
  const sign = rounded >= 0 ? '+' : '';
  return `${sign}${rounded.toFixed(2)}s`;
}

function createEyeIconSvg(visible) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  if (visible) {
    const paths = [
      'M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68',
      'M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61',
      'M9.88 9.88a3 3 0 1 0 4.24 4.24',
    ];
    for (const d of paths) {
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    const slash = document.createElementNS(ns, 'line');
    slash.setAttribute('x1', '2');
    slash.setAttribute('y1', '2');
    slash.setAttribute('x2', '22');
    slash.setAttribute('y2', '22');
    svg.appendChild(slash);
  } else {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z');
    svg.appendChild(p);
    const c = document.createElementNS(ns, 'circle');
    c.setAttribute('cx', '12');
    c.setAttribute('cy', '12');
    c.setAttribute('r', '3');
    svg.appendChild(c);
  }

  return svg;
}

function createExternalLinkIconSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6');
  const poly = document.createElementNS(ns, 'polyline');
  poly.setAttribute('points', '15 3 21 3 21 9');
  const line = document.createElementNS(ns, 'line');
  line.setAttribute('x1', '10');
  line.setAttribute('y1', '14');
  line.setAttribute('x2', '21');
  line.setAttribute('y2', '3');

  svg.append(p, poly, line);
  return svg;
}

function createKeyIssueLink() {
  const link = document.createElement('a');
  link.className = 'dlp-api-key-link';
  link.href = AI_STUDIO_KEY_URL;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  const text = document.createElement('span');
  text.textContent = t('apiGetKeyLink', [], 'Get API Key');
  link.append(text, createExternalLinkIconSvg());
  return link;
}

function createTipParagraph(title, body, { warn = false } = {}) {
  const p = document.createElement('p');
  p.className = warn ? 'dlp-tip-p dlp-tip-warn' : 'dlp-tip-p';
  const s = document.createElement('strong');
  s.textContent = `${title}: `;
  p.append(s, document.createTextNode(body));
  return p;
}

function createChevronIconSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'dlp-filter-chevron');
  const poly = document.createElementNS(ns, 'polyline');
  poly.setAttribute('points', '6 9 12 15 18 9');
  svg.appendChild(poly);
  return svg;
}

function getFilterPresetLabel(preset) {
  if (preset === 'all') return t('apiChunkFilterPresetAll', [], 'All');
  if (preset === 'immersion') return t('apiChunkFilterPresetImmersion', [], 'Immersion');
  if (preset === 'minimal') return t('apiChunkFilterPresetMinimal', [], 'Core Idioms');
  return t('apiChunkFilterPresetCustom', [], 'Custom');
}

export class ApiTab {
  constructor({
    onSaveApiConfig,
    onTestConnection,
    onRunAiSync,
    onSaveChunkConfig,
    onUpdateChunkOptions,
    onSaveChunkFilter,
    onClearChunkCache,
    onContinueChunkAnalysis,
    onReanalyzeEpisode,
  }) {
    this._onSaveApiConfig = onSaveApiConfig;
    this._onTestConnection = onTestConnection;
    this._onRunAiSync = onRunAiSync;
    this._onSaveChunkConfig = onSaveChunkConfig;
    this._onUpdateChunkOptions = onUpdateChunkOptions;
    this._onSaveChunkFilter = onSaveChunkFilter;
    this._onClearChunkCache = onClearChunkCache;
    this._onContinueChunkAnalysis = onContinueChunkAnalysis;
    this._onReanalyzeEpisode = onReanalyzeEpisode;
    this._continuingChunk = false;
    this._reanalyzingChunk = false;
    this._filterAccordionOpen = false;
    this._filterPresetBtns = {};
    this._filterCatChecks = {};

    this._activeSubtab = 'sync';
    this._subtabs = {};
    this._panes = {};

    this._lastSavedKey = '';
    this._lastSavedModel = GEMINI_MODELS[0].id;
    this._lastSavedChunkKey = '';
    this._lastSavedChunkModel = CHUNK_MODELS[0].id;
    this._testingSync = false;
    this._testingChunk = false;
    this._runningSync = false;
    this._clearingCache = false;

    this.el = document.createElement('div');
    this.el.className = 'dlp-panel';
    this.el.setAttribute('role', 'tabpanel');

    // Fixed top 2-column segmented subtab bar ([ • AI 싱크 | • AI 청크 ])
    const subtabsWrap = document.createElement('div');
    subtabsWrap.className = 'dlp-style-subtabs';

    const segBar = document.createElement('div');
    segBar.className = 'dlp-style-seg';
    segBar.setAttribute('role', 'tablist');
    segBar.setAttribute('aria-label', t('apiSubtabAria', [], 'Select AI API settings category'));

    const subtabDefs = [
      { id: 'sync', label: t('headerAiSyncLabel', [], 'AI Sync') },
      { id: 'chunk', label: t('headerAiChunkLabel', [], 'AI Chunk') },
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

      const label = document.createElement('span');
      label.textContent = def.label;

      btn.append(dot, label);
      btn.addEventListener('click', () => this.selectSubtab(def.id));
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          const next = def.id === 'sync' ? 'chunk' : 'sync';
          this.selectSubtab(next);
          this._subtabs[next].btn.focus();
        }
      });

      this._subtabs[def.id] = { btn, dot };
      segBar.appendChild(btn);
    }

    subtabsWrap.appendChild(segBar);

    this._scrollEl = document.createElement('div');
    this._scrollEl.className = 'dlp-scroll';

    this._panes.sync = this._buildSyncPane();
    this._panes.chunk = this._buildChunkPane();

    this._scrollEl.append(this._panes.sync, this._panes.chunk);
    this.el.append(subtabsWrap, this._scrollEl);

    this.selectSubtab('sync');
  }

  selectSubtab(id) {
    const next = id === 'chunk' ? 'chunk' : 'sync';
    this._activeSubtab = next;

    for (const key of ['sync', 'chunk']) {
      const active = key === next;
      const tab = this._subtabs[key];
      if (tab) {
        tab.btn.classList.toggle('is-active', active);
        tab.btn.setAttribute('aria-selected', String(active));
      }
      if (this._panes[key]) {
        this._panes[key].style.display = active ? '' : 'none';
      }
    }

    if (this._scrollEl) {
      this._scrollEl.scrollTop = 0;
    }
  }

  _buildApiKeyField({ onToggleVisibility }) {
    const keyField = document.createElement('div');
    keyField.className = 'dlp-field';

    const keyLabelRow = document.createElement('div');
    keyLabelRow.className = 'dlp-field-row dlp-field-row-inline';
    const keyLabel = document.createElement('span');
    keyLabel.className = 'dlp-field-label';
    keyLabel.textContent = t('apiGeminiKeyLabel', [], 'Gemini API Key');
    const keyStateVal = document.createElement('span');
    keyStateVal.className = 'dlp-field-val';
    keyStateVal.textContent = t('apiKeyMissing', [], 'Not Set');
    const issueLink = createKeyIssueLink();
    keyLabelRow.append(keyLabel, keyStateVal, issueLink);

    const keyInputRow = document.createElement('div');
    keyInputRow.className = 'dlp-api-input-row';
    const keyInput = document.createElement('input');
    keyInput.type = 'password';
    keyInput.className = 'dlp-hex-input';
    keyInput.placeholder = 'AIzaSy...';
    keyInput.autocomplete = 'off';
    keyInput.spellcheck = false;

    const eyeBtn = document.createElement('button');
    eyeBtn.type = 'button';
    eyeBtn.className = 'dlp-btn dlp-icon-btn';
    const renderEyeBtn = (visible) => {
      eyeBtn.textContent = '';
      eyeBtn.appendChild(createEyeIconSvg(visible));
      const label = visible
        ? t('apiKeyHide', [], 'Hide API key')
        : t('apiKeyShow', [], 'Show API key');
      eyeBtn.title = label;
      eyeBtn.setAttribute('aria-label', label);
      eyeBtn.setAttribute('aria-pressed', String(visible));
      eyeBtn.classList.toggle('is-active', visible);
    };
    renderEyeBtn(false);
    eyeBtn.addEventListener('click', () => {
      const nextVisible = keyInput.type === 'password';
      keyInput.type = nextVisible ? 'text' : 'password';
      renderEyeBtn(nextVisible);
      if (onToggleVisibility) onToggleVisibility(nextVisible);
    });

    keyInputRow.append(keyInput, eyeBtn);
    keyField.append(keyLabelRow, keyInputRow);

    return { keyField, keyStateVal, keyInput, eyeBtn };
  }

  _buildSyncPane() {
    const list = document.createElement('div');
    list.className = 'dlp-section-list';

    // Card 1: AI 싱크 API 설정
    const apiCard = document.createElement('section');
    apiCard.className = 'dlp-card';

    const cardHeader = document.createElement('div');
    cardHeader.className = 'dlp-card-header';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'dlp-card-title';
    const titleText = document.createElement('span');
    titleText.textContent = t('apiSyncCardTitle', [], 'AI Sync API Settings');
    const tag = document.createElement('span');
    tag.className = 'dlp-card-tag';
    tag.textContent = 'AI SYNC';
    titleWrap.append(titleText, tag);
    cardHeader.appendChild(titleWrap);

    const keyParts = this._buildApiKeyField({});
    this._keyStateVal = keyParts.keyStateVal;
    this._keyInput = keyParts.keyInput;

    const modelField = document.createElement('div');
    modelField.className = 'dlp-field';
    const modelLabelRow = document.createElement('div');
    modelLabelRow.className = 'dlp-field-row';
    const modelLabel = document.createElement('span');
    modelLabel.className = 'dlp-field-label';
    modelLabel.textContent = t('apiModelSelectLabel', [], 'Model');
    modelLabelRow.appendChild(modelLabel);

    this._modelSelect = document.createElement('select');
    this._modelSelect.className = 'dlp-select';
    for (const m of GEMINI_MODELS) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.label;
      this._modelSelect.appendChild(opt);
    }

    this._modelDesc = document.createElement('div');
    this._modelDesc.className = 'dlp-api-desc';
    this._modelDesc.textContent = GEMINI_MODELS[0].description;

    this._modelSelect.addEventListener('change', () => {
      this._updateSyncModelDescription(this._modelSelect.value);
    });

    modelField.append(modelLabelRow, this._modelSelect, this._modelDesc);

    const btnRow = document.createElement('div');
    btnRow.className = 'dlp-hotkey-actions';

    this._saveBtn = document.createElement('button');
    this._saveBtn.type = 'button';
    this._saveBtn.className = 'dlp-btn dlp-btn-primary';
    this._saveBtn.textContent = t('apiSaveBtn', [], 'Save');
    this._saveBtn.addEventListener('click', () => this._handleSaveSync());

    this._testBtn = document.createElement('button');
    this._testBtn.type = 'button';
    this._testBtn.className = 'dlp-btn';
    this._testBtn.textContent = t('apiTestBtn', [], 'Test Connection');
    this._testBtn.addEventListener('click', () => this._handleTestSync());

    btnRow.append(this._saveBtn, this._testBtn);

    this._feedbackEl = document.createElement('div');
    this._feedbackEl.className = 'dlp-api-feedback';

    apiCard.append(cardHeader, keyParts.keyField, modelField, btnRow, this._feedbackEl);

    // Card 2: AI 자동 싱크 상태
    const syncCard = document.createElement('section');
    syncCard.className = 'dlp-card';

    const syncHeader = document.createElement('div');
    syncHeader.className = 'dlp-card-header';
    const syncTitle = document.createElement('div');
    syncTitle.className = 'dlp-card-title';
    syncTitle.textContent = t('apiSyncStatusTitle', [], 'AI Auto-Sync Status');
    syncHeader.appendChild(syncTitle);

    this._aiStatusSummary = document.createElement('div');
    this._aiStatusSummary.className = 'dlp-api-status-box';
    this._aiStatusSummary.textContent = t(
      'apiSyncStatusOff',
      [],
      'AI Auto-Sync Off (turn on the top AI switch to re-apply immediately)'
    );

    this._runNowBtn = document.createElement('button');
    this._runNowBtn.type = 'button';
    this._runNowBtn.className = 'dlp-btn dlp-btn-primary';
    this._runNowBtn.textContent = t('apiSyncRunNowBtn', [], 'Run AI Auto-Sync Now (0.01s precision)');
    this._runNowBtn.addEventListener('click', () => this._handleRunNow());

    syncCard.append(syncHeader, this._aiStatusSummary, this._runNowBtn);

    // Tip box
    const tip = document.createElement('div');
    tip.className = 'dlp-tip-box';
    tip.append(
      createTipParagraph(
        t('apiSyncTipHowTitle', [], 'How it works'),
        t('apiSyncTipHowBody', [], 'Samples 8.5s of live Netflix audio and aligns subtitle timing.')
      ),
      createTipParagraph(
        t('apiSyncTipSecTitle', [], 'Privacy'),
        t('apiSyncTipSecBody', [], 'Your API key is stored only in local browser storage.')
      )
    );

    list.append(apiCard, syncCard, tip);
    return list;
  }

  _buildChunkPane() {
    const list = document.createElement('div');
    list.className = 'dlp-section-list';

    // Card 1: AI 청크 API 설정
    const chunkCard = document.createElement('section');
    chunkCard.className = 'dlp-card';

    const header = document.createElement('div');
    header.className = 'dlp-card-header';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'dlp-card-title';
    const titleText = document.createElement('span');
    titleText.textContent = t('apiChunkCardTitle', [], 'AI Chunk API Settings');
    const tag = document.createElement('span');
    tag.className = 'dlp-card-tag';
    tag.textContent = 'AI CHUNK';
    titleWrap.append(titleText, tag);
    header.appendChild(titleWrap);

    const keyParts = this._buildApiKeyField({});
    this._chunkKeyStateVal = keyParts.keyStateVal;
    this._chunkKeyInput = keyParts.keyInput;

    const modelField = document.createElement('div');
    modelField.className = 'dlp-field';
    const modelLabelRow = document.createElement('div');
    modelLabelRow.className = 'dlp-field-row';
    const modelLabel = document.createElement('span');
    modelLabel.className = 'dlp-field-label';
    modelLabel.textContent = t('apiModelSelectLabel', [], 'Model');
    modelLabelRow.appendChild(modelLabel);

    this._chunkModelSelect = document.createElement('select');
    this._chunkModelSelect.className = 'dlp-select';
    for (const m of CHUNK_MODELS) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.label;
      this._chunkModelSelect.appendChild(opt);
    }

    this._chunkModelDesc = document.createElement('div');
    this._chunkModelDesc.className = 'dlp-api-desc';
    this._chunkModelDesc.textContent = CHUNK_MODELS[0].description;

    this._chunkModelSelect.addEventListener('change', () => {
      this._updateChunkModelDescription(this._chunkModelSelect.value);
    });

    modelField.append(modelLabelRow, this._chunkModelSelect, this._chunkModelDesc);

    const btnRow = document.createElement('div');
    btnRow.className = 'dlp-hotkey-actions';

    this._chunkSaveBtn = document.createElement('button');
    this._chunkSaveBtn.type = 'button';
    this._chunkSaveBtn.className = 'dlp-btn dlp-btn-primary';
    this._chunkSaveBtn.textContent = t('apiSaveBtn', [], 'Save');
    this._chunkSaveBtn.addEventListener('click', () => this._handleSaveChunk());

    this._chunkTestBtn = document.createElement('button');
    this._chunkTestBtn.type = 'button';
    this._chunkTestBtn.className = 'dlp-btn';
    this._chunkTestBtn.textContent = t('apiTestBtn', [], 'Test Connection');
    this._chunkTestBtn.addEventListener('click', () => this._handleTestChunk());

    btnRow.append(this._chunkSaveBtn, this._chunkTestBtn);

    this._chunkFeedbackEl = document.createElement('div');
    this._chunkFeedbackEl.className = 'dlp-api-feedback';

    chunkCard.append(header, keyParts.keyField, modelField, btnRow, this._chunkFeedbackEl);

    // Card 2: 사전 분석 & 검색 탭 옵션
    const optCard = document.createElement('section');
    optCard.className = 'dlp-card';

    const optHeader = document.createElement('div');
    optHeader.className = 'dlp-card-header';
    const optTitle = document.createElement('div');
    optTitle.className = 'dlp-card-title';
    optTitle.textContent = t('apiChunkOptionsTitle', [], 'Pre-Analysis & Search Tab Options');
    optHeader.appendChild(optTitle);

    // Checkbox 1: Auto-analyze new segments (OFF = true read-only cache mode)
    const checkRow = document.createElement('label');
    checkRow.className = 'dlp-check-row';
    this._autoPreprocessCheck = document.createElement('input');
    this._autoPreprocessCheck.type = 'checkbox';
    this._autoPreprocessCheck.checked = true;
    this._autoPreprocessCheck.addEventListener('change', () => {
      if (this._onUpdateChunkOptions) {
        this._onUpdateChunkOptions({ autoPreprocess: this._autoPreprocessCheck.checked });
      }
    });
    const checkLabel = document.createElement('span');
    checkLabel.textContent = t(
      'apiChunkAutoPreprocessLabel',
      [],
      'Auto-analyze new segments (off = cached only)'
    );
    checkRow.append(this._autoPreprocessCheck, checkLabel);

    // Checkbox 2: Ask whether to use saved chunks on rewatch
    const promptRow = document.createElement('label');
    promptRow.className = 'dlp-check-row';
    this._promptOnCachedCheck = document.createElement('input');
    this._promptOnCachedCheck.type = 'checkbox';
    this._promptOnCachedCheck.checked = true;
    this._promptOnCachedCheck.addEventListener('change', () => {
      if (this._onUpdateChunkOptions) {
        this._onUpdateChunkOptions({ promptOnCachedEpisode: this._promptOnCachedCheck.checked });
      }
    });
    const promptLabel = document.createElement('span');
    promptLabel.textContent = t(
      'apiChunkPromptOnCachedLabel',
      [],
      'Ask whether to use saved chunks on rewatch'
    );
    promptRow.append(this._promptOnCachedCheck, promptLabel);

    // 3 action buttons (placed ABOVE search tab mode): full-width primary + 2-column row
    const actionsStack = document.createElement('div');
    actionsStack.className = 'dlp-chunk-actions-stack';

    this._continueChunkBtn = document.createElement('button');
    this._continueChunkBtn.type = 'button';
    this._continueChunkBtn.className = 'dlp-btn dlp-btn-primary';
    this._continueChunkBtn.textContent = t('apiChunkContinueBtn', [], 'Continue Chunk Analysis');
    this._continueChunkBtn.addEventListener('click', () => this._handleContinueChunk());

    const actionRow = document.createElement('div');
    actionRow.className = 'dlp-hotkey-actions';

    this._reanalyzeBtn = document.createElement('button');
    this._reanalyzeBtn.type = 'button';
    this._reanalyzeBtn.className = 'dlp-btn';
    this._reanalyzeBtn.textContent = t('apiChunkReanalyzeBtn', [], 'Re-analyze Episode');
    this._reanalyzeBtn.addEventListener('click', () => this._handleReanalyzeEpisode());

    this._clearCacheBtn = document.createElement('button');
    this._clearCacheBtn.type = 'button';
    this._clearCacheBtn.className = 'dlp-btn';
    this._clearCacheBtn.textContent = t('apiChunkClearCacheBtn', [], 'Clear All Cache');
    this._clearCacheBtn.addEventListener('click', () => this._handleClearChunkCache());

    actionRow.append(this._reanalyzeBtn, this._clearCacheBtn);
    actionsStack.append(this._continueChunkBtn, actionRow);

    this._cacheFeedbackEl = document.createElement('div');
    this._cacheFeedbackEl.className = 'dlp-api-feedback';

    // Search tab mode 2-way segmented toggle (below action buttons)
    const tabModeField = document.createElement('div');
    tabModeField.className = 'dlp-field';
    const tabModeLabelRow = document.createElement('div');
    tabModeLabelRow.className = 'dlp-field-row';
    const tabModeLabel = document.createElement('span');
    tabModeLabel.className = 'dlp-field-label';
    tabModeLabel.textContent = t('apiChunkSearchTabModeLabel', [], 'Search Tab Behavior');
    tabModeLabelRow.appendChild(tabModeLabel);

    const seg = document.createElement('div');
    seg.className = 'dlp-segmented';
    this._tabReuseBtn = document.createElement('button');
    this._tabReuseBtn.type = 'button';
    this._tabReuseBtn.className = 'dlp-seg-btn is-active';
    this._tabReuseBtn.textContent = t('apiChunkTabReuse', [], 'Reuse 1 Dedicated Tab');
    this._tabReuseBtn.addEventListener('click', () => {
      if (this._onUpdateChunkOptions) this._onUpdateChunkOptions({ searchTabMode: 'reuse' });
    });

    this._tabNewBtn = document.createElement('button');
    this._tabNewBtn.type = 'button';
    this._tabNewBtn.className = 'dlp-seg-btn';
    this._tabNewBtn.textContent = t('apiChunkTabNew', [], 'Open New Tab Each Time');
    this._tabNewBtn.addEventListener('click', () => {
      if (this._onUpdateChunkOptions) this._onUpdateChunkOptions({ searchTabMode: 'new' });
    });

    seg.append(this._tabReuseBtn, this._tabNewBtn);
    tabModeField.append(tabModeLabelRow, seg);

    optCard.append(
      optHeader,
      checkRow,
      promptRow,
      actionsStack,
      this._cacheFeedbackEl,
      tabModeField
    );

    // Card 3: 청크 표시 필터 (independent card directly above guidance tip box)
    const filterCard = document.createElement('section');
    filterCard.className = 'dlp-card';

    const filterHeader = document.createElement('div');
    filterHeader.className = 'dlp-card-header';
    const filterTitle = document.createElement('div');
    filterTitle.className = 'dlp-card-title';
    filterTitle.textContent = t('apiChunkFilterTitle', [], 'Chunk Display Filter');
    this._filterPresetBadge = document.createElement('span');
    this._filterPresetBadge.className = 'dlp-card-tag dlp-filter-badge';
    this._filterPresetBadge.textContent = getFilterPresetLabel(DEFAULT_CHUNK_FILTER.preset);
    filterHeader.append(filterTitle, this._filterPresetBadge);

    const presetSeg = document.createElement('div');
    presetSeg.className = 'dlp-segmented dlp-segmented-3';
    const presetDefs = [
      { id: 'all', label: t('apiChunkFilterPresetAll', [], 'All') },
      { id: 'immersion', label: t('apiChunkFilterPresetImmersion', [], 'Immersion') },
      { id: 'minimal', label: t('apiChunkFilterPresetMinimal', [], 'Core Idioms') },
    ];
    for (const p of presetDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dlp-seg-btn';
      btn.textContent = p.label;
      btn.addEventListener('click', () => {
        if (this._onSaveChunkFilter) {
          this._onSaveChunkFilter({ preset: p.id });
        }
      });
      this._filterPresetBtns[p.id] = btn;
      presetSeg.appendChild(btn);
    }

    // Collapsible category details accordion (default collapsed)
    this._filterAccordionBtn = document.createElement('button');
    this._filterAccordionBtn.type = 'button';
    this._filterAccordionBtn.className = 'dlp-filter-accordion-btn';
    this._filterAccordionBtn.setAttribute('aria-expanded', 'false');

    const accLabel = document.createElement('span');
    accLabel.textContent = t('apiChunkFilterDetailToggle', [], 'Category Filter Details');
    const accRight = document.createElement('span');
    accRight.className = 'dlp-filter-accordion-right';
    this._filterCountEl = document.createElement('span');
    this._filterCountEl.className = 'dlp-filter-count';
    this._filterCountEl.textContent = '3/4';
    accRight.append(this._filterCountEl, createChevronIconSvg());
    this._filterAccordionBtn.append(accLabel, accRight);

    this._filterAccordionBody = document.createElement('div');
    this._filterAccordionBody.className = 'dlp-filter-accordion-body';

    this._filterAccordionBtn.addEventListener('click', () => {
      this._filterAccordionOpen = !this._filterAccordionOpen;
      this._filterAccordionBtn.classList.toggle('is-open', this._filterAccordionOpen);
      this._filterAccordionBtn.setAttribute('aria-expanded', String(this._filterAccordionOpen));
      this._filterAccordionBody.classList.toggle('is-open', this._filterAccordionOpen);
    });

    const catDefs = [
      {
        key: 'idiom_phrasal',
        title: t('apiChunkFilterCatIdiomTitle', [], 'Phrasal Verbs & Idioms'),
        desc: t('apiChunkFilterCatIdiomDesc', [], 'e.g. put up with, worth a shot, make sense'),
      },
      {
        key: 'spoken_expr',
        title: t('apiChunkFilterCatSpokenTitle', [], 'Spoken Expressions & Compounds'),
        desc: t('apiChunkFilterCatSpokenDesc', [], 'e.g. Fair enough, Beats me, frowny-face'),
      },
      {
        key: 'cultural_icon',
        title: t('apiChunkFilterCatCulturalTitle', [], 'Cultural Icons & Real People'),
        desc: t('apiChunkFilterCatCulturalDesc', [], 'e.g. Albert Einstein, Shakespeare'),
      },
      {
        key: 'advanced_vocab',
        title: t('apiChunkFilterCatVocabTitle', [], 'Advanced Vocabulary (B2+/C1)'),
        desc: t('apiChunkFilterCatVocabDesc', [], 'e.g. splintery, chandelier, grenade'),
      },
    ];

    for (const def of catDefs) {
      const row = document.createElement('label');
      row.className = 'dlp-check-row dlp-filter-check-row';
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = Boolean(DEFAULT_CHUNK_FILTER.categories[def.key]);
      chk.addEventListener('change', () => {
        if (this._onSaveChunkFilter) {
          this._onSaveChunkFilter({ categories: { [def.key]: chk.checked } });
        }
      });
      const textWrap = document.createElement('span');
      textWrap.className = 'dlp-filter-check-text';
      const titleSpan = document.createElement('span');
      titleSpan.className = 'dlp-filter-check-title';
      titleSpan.textContent = def.title;
      const descSpan = document.createElement('span');
      descSpan.className = 'dlp-checkbox-desc';
      descSpan.textContent = def.desc;
      textWrap.append(titleSpan, descSpan);
      row.append(chk, textWrap);
      this._filterCatChecks[def.key] = chk;
      this._filterAccordionBody.appendChild(row);
    }

    const filterHint = document.createElement('div');
    filterHint.className = 'dlp-api-desc';
    filterHint.textContent = t(
      'apiChunkFilterFreeHint',
      [],
      'Instant 0ms filter with zero API calls. Alt+hover user chunks are always kept.'
    );

    filterCard.append(
      filterHeader,
      presetSeg,
      this._filterAccordionBtn,
      this._filterAccordionBody,
      filterHint
    );

    // Bottom 4-paragraph guidance box
    const tip = document.createElement('div');
    tip.className = 'dlp-tip-box';
    tip.append(
      createTipParagraph(
        t('apiChunkTipHowTitle', [], 'How it works'),
        t('apiChunkTipHowBody', [], 'Analyzes a 2–3 min sliding window and caches results locally.')
      ),
      createTipParagraph(
        t('apiChunkTipHoverTitle', [], 'Hover Lookup Tips'),
        t(
          'apiChunkTipHoverBody',
          [],
          'Alt(Option)+hover looks up words; Shift+hover removes chunks; Ctrl+hover clears cache to re-analyze.'
        )
      ),
      createTipParagraph(
        t('apiChunkTipFallbackTitle', [], 'Isolated Key · Fallback'),
        t('apiChunkTipFallbackBody', [], 'Built-in local dictionary fallback without a key.')
      ),
      createTipParagraph(
        t('apiChunkTipCacheWarnTitle', [], 'Cache Clear Notice'),
        t('apiChunkTipCacheWarnBody', [], 'Clearing the cache re-runs Gemini API calls on rewatch.'),
        { warn: true }
      )
    );

    list.append(chunkCard, optCard, filterCard, tip);
    return list;
  }

  _updateSyncModelDescription(modelId) {
    const found = GEMINI_MODELS.find((m) => m.id === modelId);
    this._modelDesc.textContent = found ? found.description : '';
  }

  _updateChunkModelDescription(modelId) {
    const found = CHUNK_MODELS.find((m) => m.id === modelId);
    this._chunkModelDesc.textContent = found ? found.description : '';
  }

  showNotice(message, variant = 'info') {
    this.selectSubtab('sync');
    this._feedbackEl.textContent = message;
    this._feedbackEl.className = `dlp-api-feedback is-visible is-${variant}`;
  }

  showChunkNotice(message, variant = 'info') {
    this._chunkFeedbackEl.textContent = message;
    this._chunkFeedbackEl.className = `dlp-api-feedback is-visible is-${variant}`;
  }

  _showCacheFeedback(message, variant = 'info') {
    this._cacheFeedbackEl.textContent = message;
    this._cacheFeedbackEl.className = `dlp-api-feedback is-visible is-${variant}`;
  }

  async _handleSaveSync() {
    const apiKey = this._keyInput.value.trim();
    const model = this._modelSelect.value;
    await this._onSaveApiConfig({ apiKey, model });
    this._lastSavedKey = apiKey;
    this._lastSavedModel = model;
    this.showNotice(
      apiKey
        ? t('apiNoticeSyncSaved', [], 'AI Sync API key and model saved.')
        : t('apiNoticeKeyCleared', [], 'API key cleared.'),
      apiKey ? 'ok' : 'info'
    );
  }

  async _handleTestSync() {
    if (this._testingSync) return;
    const apiKey = this._keyInput.value.trim();
    const model = this._modelSelect.value;
    if (!apiKey) {
      this.showNotice(t('apiNoticeEnterKeyFirst', [], 'Please enter a Gemini API key first.'), 'error');
      return;
    }

    this._testingSync = true;
    this._testBtn.disabled = true;
    this._testBtn.textContent = t('apiTestingBtn', [], 'Testing…');
    this.showNotice(t('apiNoticeTestingModel', [model], `Checking connection to ${model}…`), 'info');

    try {
      const res = await this._onTestConnection({ apiKey, model });
      if (res && res.ok) {
        this.showNotice(
          t('apiNoticeTestSuccess', [res.model, String(res.latencyMs)], `Connected · ${res.model} (${res.latencyMs}ms)`),
          'ok'
        );
      } else {
        this.showNotice(res?.error || t('apiNoticeTestFail', [], 'Connection test failed.'), 'error');
      }
    } finally {
      this._testingSync = false;
      this._testBtn.disabled = false;
      this._testBtn.textContent = t('apiTestBtn', [], 'Test Connection');
    }
  }

  async _handleRunNow() {
    if (this._runningSync) return;
    const apiKey = this._keyInput.value.trim();
    const model = this._modelSelect.value;

    if (!apiKey) {
      this.showNotice(t('apiNoticeEnterAndSaveKey', [], 'Please enter and save your Gemini API key first.'), 'error');
      return;
    }

    if (apiKey !== this._lastSavedKey || model !== this._lastSavedModel) {
      this._onSaveApiConfig({ apiKey, model });
      this._lastSavedKey = apiKey;
      this._lastSavedModel = model;
    }

    this._runningSync = true;
    this._runNowBtn.disabled = true;
    this._runNowBtn.textContent = t('apiSyncRunningBtn', [], 'Running AI Sync…');
    try {
      const res = await this._onRunAiSync();
      if (res && res.ok) {
        this.showNotice(
          t(
            'apiNoticeSyncDone',
            [formatDelta001(res.startOffset), String(res.matchedCount)],
            `Sync complete · AI Sync ${formatDelta001(res.startOffset)} (${res.matchedCount} lines matched)`
          ),
          'ok'
        );
      } else if (res && res.error) {
        this.showNotice(res.error, 'error');
      }
    } finally {
      this._runningSync = false;
      this._runNowBtn.disabled = false;
      this._runNowBtn.textContent = t('apiSyncRunNowBtn', [], 'Run AI Auto-Sync Now (0.01s precision)');
    }
  }

  async _handleSaveChunk() {
    const apiKey = this._chunkKeyInput.value.trim();
    const model = this._chunkModelSelect.value;
    if (this._onSaveChunkConfig) {
      await this._onSaveChunkConfig({ apiKey, model });
    }
    this._lastSavedChunkKey = apiKey;
    this._lastSavedChunkModel = model;
    this.showChunkNotice(
      apiKey
        ? t('apiNoticeChunkSaved', [], 'AI Chunk API key and model saved.')
        : t('apiNoticeChunkKeyCleared', [], 'Chunk API key cleared (using local dictionary fallback).'),
      apiKey ? 'ok' : 'info'
    );
  }

  async _handleTestChunk() {
    if (this._testingChunk) return;
    const apiKey = this._chunkKeyInput.value.trim();
    const model = this._chunkModelSelect.value;
    if (!apiKey) {
      this.showChunkNotice(t('apiNoticeEnterKeyFirst', [], 'Please enter a Gemini API key first.'), 'error');
      return;
    }

    this._testingChunk = true;
    this._chunkTestBtn.disabled = true;
    this._chunkTestBtn.textContent = t('apiTestingBtn', [], 'Testing…');
    this.showChunkNotice(t('apiNoticeTestingModel', [model], `Checking connection to ${model}…`), 'info');

    try {
      const res = await this._onTestConnection({ apiKey, model });
      if (res && res.ok) {
        this.showChunkNotice(
          t('apiNoticeTestSuccess', [res.model, String(res.latencyMs)], `Connected · ${res.model} (${res.latencyMs}ms)`),
          'ok'
        );
      } else {
        this.showChunkNotice(res?.error || t('apiNoticeTestFail', [], 'Connection test failed.'), 'error');
      }
    } finally {
      this._testingChunk = false;
      this._chunkTestBtn.disabled = false;
      this._chunkTestBtn.textContent = t('apiTestBtn', [], 'Test Connection');
    }
  }

  async _handleContinueChunk() {
    if (this._continuingChunk) return;
    this._continuingChunk = true;
    this._continueChunkBtn.disabled = true;
    this._continueChunkBtn.textContent = t('apiChunkContinuingBtn', [], 'Starting…');
    try {
      const res = this._onContinueChunkAnalysis ? await this._onContinueChunkAnalysis() : null;
      if (res && res.ok) {
        this._showCacheFeedback(
          t(
            'apiNoticeContinueStarted',
            [],
            'Continuing AI chunk analysis for remaining segments while preserving cached chunks.'
          ),
          'ok'
        );
      } else {
        this._showCacheFeedback(
          t(
            'apiNoticeContinueFailed',
            [],
            'Could not start chunk analysis. Check that a Netflix episode is active with AI Chunk ON.'
          ),
          'error'
        );
      }
    } catch {
      this._showCacheFeedback(
        t('apiNoticeContinueFailed', [], 'Could not start chunk analysis.'),
        'error'
      );
    } finally {
      this._continuingChunk = false;
      this._continueChunkBtn.disabled = false;
      this._continueChunkBtn.textContent = t('apiChunkContinueBtn', [], 'Continue Chunk Analysis');
    }
  }

  async _handleReanalyzeEpisode() {
    if (this._reanalyzingChunk) return;
    this._reanalyzingChunk = true;
    this._reanalyzeBtn.disabled = true;
    this._reanalyzeBtn.textContent = t('apiChunkReanalyzingBtn', [], 'Preparing…');
    try {
      const res = this._onReanalyzeEpisode ? await this._onReanalyzeEpisode() : null;
      if (res && res.ok) {
        this._showCacheFeedback(
          t(
            'apiNoticeReanalyzeStarted',
            [],
            'Cleared current episode cache and started fresh chunk analysis.'
          ),
          'ok'
        );
      } else {
        this._showCacheFeedback(
          t(
            'apiNoticeReanalyzeFailed',
            [],
            'Could not re-analyze this episode. Check that a Netflix episode is active.'
          ),
          'error'
        );
      }
    } catch {
      this._showCacheFeedback(
        t('apiNoticeReanalyzeFailed', [], 'Could not re-analyze this episode.'),
        'error'
      );
    } finally {
      this._reanalyzingChunk = false;
      this._reanalyzeBtn.disabled = false;
      this._reanalyzeBtn.textContent = t('apiChunkReanalyzeBtn', [], 'Re-analyze Episode');
    }
  }

  async _handleClearChunkCache() {
    if (this._clearingCache) return;
    this._clearingCache = true;
    this._clearCacheBtn.disabled = true;
    this._clearCacheBtn.textContent = t('apiChunkClearingCacheBtn', [], 'Clearing…');
    try {
      if (this._onClearChunkCache) {
        await this._onClearChunkCache();
      }
      this._showCacheFeedback(
        t('apiNoticeCacheCleared', [], 'All saved chunk caches and active tab memory have been cleared.'),
        'ok'
      );
    } catch {
      this._showCacheFeedback(
        t('apiNoticeCacheClearError', [], 'An error occurred while clearing the chunk cache.'),
        'error'
      );
    } finally {
      this._clearingCache = false;
      this._clearCacheBtn.disabled = false;
      this._clearCacheBtn.textContent = t('apiChunkClearCacheBtn', [], 'Clear All Cache');
    }
  }

  _syncSubtabDots(settings) {
    const syncTab = this._subtabs.sync;
    const chunkTab = this._subtabs.chunk;
    const syncOn = Boolean(settings.aiSync?.enabled);
    const syncHasKey = Boolean(settings.aiSync?.apiKey);
    const chunkOn = Boolean(settings.chunkEnabled);
    const chunkHasKey = Boolean(settings.chunkApi?.apiKey);

    if (syncTab) {
      syncTab.dot.classList.toggle('is-on', syncOn && syncHasKey);
      syncTab.dot.classList.toggle('is-hidden', syncOn && !syncHasKey);
      syncTab.btn.title = syncOn
        ? syncHasKey
          ? t('apiSubtabSyncActive', [], 'AI Sync · Active')
          : t('apiSubtabSyncNoKey', [], 'AI Sync · No API Key')
        : t('apiSubtabSyncOff', [], 'AI Sync · Off');
    }

    if (chunkTab) {
      chunkTab.dot.classList.toggle('is-on', chunkOn && chunkHasKey);
      chunkTab.dot.classList.toggle('is-hidden', chunkOn && !chunkHasKey);
      chunkTab.btn.title = chunkOn
        ? chunkHasKey
          ? t('apiSubtabChunkActive', [], 'AI Chunk · Active')
          : t('apiSubtabChunkFallback', [], 'AI Chunk · Local Dict Fallback')
        : t('apiSubtabChunkOff', [], 'AI Chunk · Off');
    }
  }

  sync({ settings, adapterState }) {
    this._syncSubtabDots(settings);

    // Sync AI Sync fields
    const aiCfg = settings.aiSync || {};
    const savedKey = aiCfg.apiKey || '';
    const savedModel = aiCfg.model || GEMINI_MODELS[0].id;

    if (document.activeElement !== this._keyInput && savedKey !== this._lastSavedKey) {
      this._keyInput.value = savedKey;
      this._lastSavedKey = savedKey;
    }
    if (document.activeElement !== this._modelSelect && savedModel !== this._lastSavedModel) {
      this._modelSelect.value = savedModel;
      this._lastSavedModel = savedModel;
      this._updateSyncModelDescription(savedModel);
    }
    this._keyStateVal.textContent = savedKey
      ? t('apiKeySaved', [], 'Saved')
      : t('apiKeyMissing', [], 'Not Set');

    const aiState = adapterState?.aiSync || {};
    if (aiState.status === 'capturing') {
      this._aiStatusSummary.textContent = aiState.message || t('apiSyncStatusCapturing', [], 'Capturing audio sample (8.5s)…');
    } else if (aiState.status === 'analyzing') {
      this._aiStatusSummary.textContent = aiState.message || t('apiSyncStatusAnalyzing', [], 'Running Gemini audio alignment…');
    } else if (aiState.status === 'error' && aiState.error) {
      this._aiStatusSummary.textContent = t('apiSyncStatusError', [aiState.error], `Error: ${aiState.error}`);
    } else if (aiState.active && aiCfg.enabled) {
      this._aiStatusSummary.textContent =
        t(
          'apiSyncStatusApplied',
          [aiState.model || savedModel, formatDelta001(aiState.startOffset)],
          `Applied (${aiState.model || savedModel}) · AI Sync ${formatDelta001(aiState.startOffset)}`
        );
    } else if (!aiCfg.enabled) {
      this._aiStatusSummary.textContent = t(
        'apiSyncStatusOff',
        [],
        'AI Auto-Sync Off (turn on the top AI switch to re-apply immediately)'
      );
    } else {
      this._aiStatusSummary.textContent = t('apiSyncStatusIdle', [], 'Idle · Turn on the top AI Sync switch or click below to run.');
    }

    // Sync AI Chunk fields
    const chunkCfg = settings.chunkApi || {};
    const savedChunkKey = chunkCfg.apiKey || '';
    const savedChunkModel = chunkCfg.model || CHUNK_MODELS[0].id;

    if (document.activeElement !== this._chunkKeyInput && savedChunkKey !== this._lastSavedChunkKey) {
      this._chunkKeyInput.value = savedChunkKey;
      this._lastSavedChunkKey = savedChunkKey;
    }
    if (document.activeElement !== this._chunkModelSelect && savedChunkModel !== this._lastSavedChunkModel) {
      this._chunkModelSelect.value = savedChunkModel;
      this._lastSavedChunkModel = savedChunkModel;
      this._updateChunkModelDescription(savedChunkModel);
    }
    this._chunkKeyStateVal.textContent = savedChunkKey
      ? t('apiKeySaved', [], 'Saved')
      : t('apiKeyMissing', [], 'Not Set');

    this._autoPreprocessCheck.checked = chunkCfg.autoPreprocess !== false;
    this._promptOnCachedCheck.checked = chunkCfg.promptOnCachedEpisode !== false;
    const isReuse = chunkCfg.searchTabMode !== 'new';
    this._tabReuseBtn.classList.toggle('is-active', isReuse);
    this._tabNewBtn.classList.toggle('is-active', !isReuse);

    // Sync Chunk Display Filter card
    const chunkFilter = sanitizeChunkFilter(settings.chunkFilter);
    if (this._filterPresetBadge) {
      this._filterPresetBadge.textContent = getFilterPresetLabel(chunkFilter.preset);
      this._filterPresetBadge.classList.toggle('is-custom', chunkFilter.preset === 'custom');
    }
    for (const [presetId, btn] of Object.entries(this._filterPresetBtns)) {
      btn.classList.toggle('is-active', chunkFilter.preset === presetId);
    }
    let enabledCount = 0;
    for (const key of CHUNK_CATEGORY_KEYS) {
      const on = Boolean(chunkFilter.categories[key]);
      if (on) enabledCount += 1;
      if (this._filterCatChecks[key]) {
        this._filterCatChecks[key].checked = on;
      }
    }
    if (this._filterCountEl) {
      this._filterCountEl.textContent = `${enabledCount}/${CHUNK_CATEGORY_KEYS.length}`;
    }
  }
}
