// [자막] Tab — Primary cue list with optional inline secondary text,
// status badge with dynamic (AI) marker, 0.01s AI start/end delta readout,
// per-cue manual sync alignment button, smart auto-scroll, and click-to-seek.

import { cueIndexAt, formatTimestampPrecise } from '../core/subtitles.js';
import { mapChunksToTokens } from '../core/chunk-engine.js';
import { t } from '../core/i18n.js';
import { computeBookmarkClipRange, cueBookmarkKey } from '../storage/bookmarks.js';

const MANUAL_SCROLL_COOLDOWN_MS = 4500;

/**
 * Pure sequential notice stack state model (exported for direct unit testing).
 * Preserves chronological arrival order (`_noticeOrder`), supports per-item `×` dismiss,
 * auto-dismiss timers (`autoDismissMs` / `expiresAt`), and enforces the
 * `_lastNoticeRenderSig = null` invariant so closing the very last notice always re-renders.
 */
export class NoticeStackModel {
  constructor() {
    this._noticeOrder = [];
    this._dismissedSigs = new Map(); // key -> signature dismissed by user or expired
    this._lastNoticeRenderSig = null;
    this._autoTimers = new Map(); // key -> timerId
  }

  reconcile(activeNotices = [], { nowMs = Date.now(), onAutoDismiss = null } = {}) {
    const activeByKey = new Map();
    for (const item of activeNotices) {
      if (!item || !item.key || !item.text) continue;
      if (item.expiresAt && item.expiresAt <= nowMs) continue;
      const sig = String(item.signature || item.text);
      if (this._dismissedSigs.get(item.key) === sig) continue;
      activeByKey.set(item.key, { ...item, signature: sig });
    }

    // Clear stale dismissed signatures once an underlying notice disappears or changes
    for (const [key, dismissedSig] of this._dismissedSigs.entries()) {
      const raw = activeNotices.find((n) => n && n.key === key);
      if (!raw || String(raw.signature || raw.text) !== dismissedSig) {
        this._dismissedSigs.delete(key);
      }
    }

    // Remove keys that are no longer active from order & clear their timers
    this._noticeOrder = this._noticeOrder.filter((key) => {
      if (activeByKey.has(key)) return true;
      this._clearTimer(key);
      return false;
    });

    // Append newly active keys in chronological order
    for (const key of activeByKey.keys()) {
      if (!this._noticeOrder.includes(key)) {
        this._noticeOrder.push(key);
      }
    }

    const ordered = this._noticeOrder
      .map((key) => activeByKey.get(key))
      .filter(Boolean);

    // Schedule auto-dismiss timers for transient notices
    for (const item of ordered) {
      const remainingMs = item.expiresAt
        ? Math.max(0, item.expiresAt - nowMs)
        : Number(item.autoDismissMs || 0);
      if (remainingMs > 0 && !this._autoTimers.has(item.key)) {
        const timerId = setTimeout(() => {
          this._autoTimers.delete(item.key);
          this.dismiss(item.key, item.signature);
          if (onAutoDismiss) onAutoDismiss(item.key);
        }, remainingMs);
        this._autoTimers.set(item.key, timerId);
      }
    }

    const renderSig = ordered
      .map(
        (n) =>
          `${n.key}:${n.variant || 'info'}:${n.dotCls || ''}:${n.signature}:${n.actionLabel || ''}:${n.toggleAction ? `${n.toggleAction.label}=${n.toggleAction.active ? '1' : '0'}` : ''}`
      )
      .join('\n');

    const changed = renderSig !== this._lastNoticeRenderSig;
    if (changed) {
      this._lastNoticeRenderSig = renderSig;
    }

    return { changed, items: ordered, renderSig };
  }

  dismiss(key, signature) {
    if (!key) return;
    this._clearTimer(key);
    this._dismissedSigs.set(key, String(signature || ''));
    this._noticeOrder = this._noticeOrder.filter((k) => k !== key);
    // CRITICAL INVARIANT: reset to null (NEVER '') so closing the last remaining notice always re-renders!
    this._lastNoticeRenderSig = null;
  }

  _clearTimer(key) {
    const id = this._autoTimers.get(key);
    if (id) {
      clearTimeout(id);
      this._autoTimers.delete(key);
    }
  }

  clearTimers() {
    for (const id of this._autoTimers.values()) {
      clearTimeout(id);
    }
    this._autoTimers.clear();
  }
}

function formatDelta001(offset) {
  const rounded = Math.round((Number(offset) || 0) * 100) / 100;
  const sign = rounded >= 0 ? '+' : '';
  return `${sign}${rounded.toFixed(2)}s`;
}

function formatAlignmentBadge(primary, aiSyncEnabled, aiSyncState) {
  const isAiApplied = Boolean(aiSyncEnabled && aiSyncState?.active);
  const aiSuffix = isAiApplied ? ' (AI)' : '';

  if (!primary || !primary.track) {
    return { text: `${t('subTrackWaiting', undefined, 'Waiting for subtitle track')}${aiSuffix}`, cls: '' };
  }
  const rawLabel = primary.track.label || primary.track.language;
  const label = String(rawLabel).replace(/\s*[\[(]CC[\])]/gi, '').trim() || primary.track.language;

  if (aiSyncEnabled && (aiSyncState?.status === 'capturing' || aiSyncState?.status === 'analyzing')) {
    return { text: t('subAlignAiAnalyzing', [label], `${label} · AI analyzing (AI)`), cls: 'is-loading' };
  }
  if (primary.status === 'loading') {
    const progress =
      primary.totalSegments > 0
        ? ` (${primary.loadedSegments}/${primary.totalSegments})`
        : '';
    return { text: `${t('subAlignLoading', [label, progress], `${label} · Loading${progress}`)}${aiSuffix}`, cls: 'is-loading' };
  }
  if (primary.status === 'error') {
    return { text: `${t('subAlignError', [label], `${label} · Load error`)}${aiSuffix}`, cls: '' };
  }
  if (primary.alignmentSource === 'native') {
    return { text: `${t('subAlignSynced', [label], `${label} · Synced`)}${aiSuffix}`, cls: 'is-ok' };
  }
  if (primary.alignmentSource === 'inherited') {
    return { text: `${t('subAlignInherited', [label], `${label} · Inherited sync`)}${aiSuffix}`, cls: 'is-ok' };
  }
  if (primary.alignmentSource === 'direct') {
    return { text: `${t('subAlignSynced', [label], `${label} · Synced`)}${aiSuffix}`, cls: 'is-ok' };
  }
  if (primary.alignmentSource === 'estimated') {
    return { text: `${t('subAlignEstimated', [label], `${label} · Estimated sync`)}${aiSuffix}`, cls: 'is-est' };
  }
  return { text: `${t('subAlignReady', [label], `${label} · Ready`)}${aiSuffix}`, cls: 'is-ok' };
}

function findNearestCueIndex(cues, time) {
  if (!Array.isArray(cues) || cues.length === 0) return -1;
  if (!Number.isFinite(time) || time <= cues[0].start) return 0;

  let lo = 0;
  let hi = cues.length - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].start <= time) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function findMatchingSecondaryText(secondaryCues, primaryCue) {
  if (!secondaryCues || secondaryCues.length === 0) return '';
  const mid = (primaryCue.start + primaryCue.end) / 2;
  let idx = cueIndexAt(secondaryCues, mid);
  if (idx === -1) {
    idx = cueIndexAt(secondaryCues, primaryCue.start + 0.05);
  }
  return idx >= 0 ? secondaryCues[idx].text : '';
}

function createSearchIconSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const circle = document.createElementNS(ns, 'circle');
  circle.setAttribute('cx', '11');
  circle.setAttribute('cy', '11');
  circle.setAttribute('r', '7');
  const line = document.createElementNS(ns, 'line');
  line.setAttribute('x1', '16.65');
  line.setAttribute('y1', '16.65');
  line.setAttribute('x2', '21');
  line.setAttribute('y2', '21');
  svg.append(circle, line);
  return svg;
}

function createSyncIconSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const paths = [
    'M21 12a9 9 0 0 0-15.36-6.36L3 8',
    'M3 3v5h5',
    'M3 12a9 9 0 0 0 15.36 6.36L21 16',
    'M16 16h5v5',
  ];
  for (const d of paths) {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

function createStarIconSvg(filled = false) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', filled ? 'currentColor' : 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const poly = document.createElementNS(ns, 'polygon');
  poly.setAttribute(
    'points',
    '12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2'
  );
  svg.appendChild(poly);
  return svg;
}

/**
 * Pure DOM (Trusted Types safe) renderer that composes display-only chunk dotted underlines
 * (`.dlp-cue-chunk`) and case-insensitive search highlights (`<mark>`) simultaneously.
 */
export function renderCuePrimaryText(el, text, chunks = null, queryLower = '', isCurrentRow = false) {
  const src = String(text || '');
  el.textContent = '';
  if (!src) return;

  const len = src.length;
  let hasChunk = false;
  let chunkMask = null;
  if (Array.isArray(chunks) && chunks.length > 0) {
    const tokens = mapChunksToTokens(src, chunks);
    chunkMask = new Uint8Array(len);
    let offset = 0;
    for (const tok of tokens) {
      const tLen = tok.text.length;
      if (tok.isChunkMember && tLen > 0) {
        const end = Math.min(len, offset + tLen);
        for (let i = offset; i < end; i++) {
          chunkMask[i] = 1;
        }
        hasChunk = true;
      }
      offset += tLen;
    }
  }

  let hasMark = false;
  let markMask = null;
  if (queryLower) {
    const lower = src.toLowerCase();
    const qLen = queryLower.length;
    let pos = lower.indexOf(queryLower, 0);
    if (pos !== -1) {
      markMask = new Uint8Array(len);
      hasMark = true;
      while (pos !== -1) {
        const end = Math.min(len, pos + qLen);
        for (let i = pos; i < end; i++) {
          markMask[i] = 1;
        }
        pos = lower.indexOf(queryLower, pos + qLen);
      }
    }
  }

  if (!hasChunk && !hasMark) {
    el.textContent = src;
    return;
  }

  const doc = el.ownerDocument || document;
  const frag = doc.createDocumentFragment();
  let runStart = 0;
  let curChunk = chunkMask ? chunkMask[0] : 0;
  let curMark = markMask ? markMask[0] : 0;

  const flushRun = (endIdx, isChunk, isMark) => {
    const slice = src.slice(runStart, endIdx);
    if (!slice) return;
    if (isChunk && isMark) {
      const span = doc.createElement('span');
      span.className = 'dlp-cue-chunk';
      const mark = doc.createElement('mark');
      mark.className = isCurrentRow ? 'dlp-search-mark is-current' : 'dlp-search-mark';
      mark.textContent = slice;
      span.appendChild(mark);
      frag.appendChild(span);
    } else if (isChunk) {
      const span = doc.createElement('span');
      span.className = 'dlp-cue-chunk';
      span.textContent = slice;
      frag.appendChild(span);
    } else if (isMark) {
      const mark = doc.createElement('mark');
      mark.className = isCurrentRow ? 'dlp-search-mark is-current' : 'dlp-search-mark';
      mark.textContent = slice;
      frag.appendChild(mark);
    } else {
      frag.appendChild(doc.createTextNode(slice));
    }
  };

  for (let i = 1; i < len; i++) {
    const nextChunk = chunkMask ? chunkMask[i] : 0;
    const nextMark = markMask ? markMask[i] : 0;
    if (nextChunk !== curChunk || nextMark !== curMark) {
      flushRun(i, curChunk === 1, curMark === 1);
      runStart = i;
      curChunk = nextChunk;
      curMark = nextMark;
    }
  }
  flushRun(len, curChunk === 1, curMark === 1);
  el.appendChild(frag);
}

/**
 * Pure DOM (Trusted Types safe) case-insensitive text highlighter using <mark> nodes.
 */
function renderHighlightedText(el, text, queryLower, isCurrentRow) {
  renderCuePrimaryText(el, text, null, queryLower, isCurrentRow);
}

export class SubtitlesTab {
  constructor({
    onSeekCue,
    onPlayBookmarkClip,
    onSyncCue,
    onResetSync,
    onRunAiSync,
    onToggleSecondaryInList,
    onToggleStar,
    onClearAllStars,
    onToggleBookmarkFilter,
    onChangeListTextSize,
  }) {
    this._onSeekCue = onSeekCue;
    this._onPlayBookmarkClip = onPlayBookmarkClip;
    this._onSyncCue = onSyncCue;
    this._onResetSync = onResetSync;
    this._onRunAiSync = onRunAiSync;
    this._onToggleSecondaryInList = onToggleSecondaryInList;
    this._onToggleStar = onToggleStar;
    this._onClearAllStars = onClearAllStars;
    this._onToggleBookmarkFilter = onToggleBookmarkFilter;
    this._onChangeListTextSize = onChangeListTextSize;
    this._listTextSize = 2;

    this._cuesSignature = '';
    this._lastGeneration = -1;
    this._primaryCues = [];
    this._secondaryCues = [];
    this._showSecondary = true;
    this._rowEls = [];
    this._rowTexts = []; // { primaryEl, primaryText, secEl, secText }
    this._rowMeta = []; // { key, starBtn }
    this._activeIndex = -1;
    this._lastCurrentTime = 0;
    this._manualScrollUntil = 0;
    this._primaryStatus = '';

    // Instant initial-snap & 00:00 flash prevention state
    this._needsInitialScroll = true;
    this._justRebuiltCueList = false;
    this._pendingScroll = null;
    this._pendingScrollRafId = null;
    this._pendingScrollFrames = 0;
    this._initialRevealTimer = null;
    this._initialSnapAt = 0;
    this._lastScrollClientHeight = 0;
    this._resizeObserver = null;

    // Star bookmarking & filter state
    this._starredKeys = new Set();
    this._filterStarredOnly = false;
    this._emptyFilterEl = null;

    // Display-only chunk underline state (incremental updates via chunkRevision)
    this._chunkEnabled = false;
    this._chunkHighlights = {};
    this._lastChunkRevision = -1;
    this._lastChunkEnabled = false;

    // Subtitle find popup state (Cmd+F / Ctrl+F)
    this._findOpen = false;
    this._searchQuery = '';
    this._matchIndices = [];
    this._currentMatchPos = -1;

    // Unified sequential notice stack state
    this._noticeModel = new NoticeStackModel();
    this._latestActiveNotices = [];

    this.el = document.createElement('div');
    this.el.className = 'dlp-panel is-active';
    this.el.setAttribute('role', 'tabpanel');

    // Find popup bar directly under the [자막] tab
    this._findBar = document.createElement('div');
    this._findBar.className = 'dlp-find-bar';
    this._findBar.setAttribute('role', 'search');

    const findInputWrap = document.createElement('div');
    findInputWrap.className = 'dlp-find-input-wrap';

    this._findInput = document.createElement('input');
    this._findInput.type = 'text';
    this._findInput.className = 'dlp-find-input';
    this._findInput.placeholder = t('subFindPlaceholder', undefined, 'Search subtitles…');
    this._findInput.autocomplete = 'off';
    this._findInput.spellcheck = false;
    this._findInput.setAttribute('aria-label', t('subFindAria', undefined, 'Search subtitles'));

    this._findCountEl = document.createElement('span');
    this._findCountEl.className = 'dlp-find-count';
    this._findCountEl.textContent = '';

    findInputWrap.append(this._findInput, this._findCountEl);

    const findActions = document.createElement('div');
    findActions.className = 'dlp-find-actions';

    this._findPrevBtn = document.createElement('button');
    this._findPrevBtn.type = 'button';
    this._findPrevBtn.className = 'dlp-find-btn';
    this._findPrevBtn.textContent = '▲';
    this._findPrevBtn.title = t('subFindPrevTitle', undefined, 'Previous match (Shift+Enter)');
    this._findPrevBtn.setAttribute('aria-label', t('subFindPrevAria', undefined, 'Previous match'));
    this._findPrevBtn.addEventListener('click', () => this.stepSearch(-1));

    this._findNextBtn = document.createElement('button');
    this._findNextBtn.type = 'button';
    this._findNextBtn.className = 'dlp-find-btn';
    this._findNextBtn.textContent = '▼';
    this._findNextBtn.title = t('subFindNextTitle', undefined, 'Next match (Enter)');
    this._findNextBtn.setAttribute('aria-label', t('subFindNextAria', undefined, 'Next match'));
    this._findNextBtn.addEventListener('click', () => this.stepSearch(1));

    const findCloseBtn = document.createElement('button');
    findCloseBtn.type = 'button';
    findCloseBtn.className = 'dlp-find-btn dlp-find-close';
    findCloseBtn.textContent = '×';
    findCloseBtn.title = t('subFindCloseTitle', undefined, 'Close search (Esc)');
    findCloseBtn.setAttribute('aria-label', t('subFindCloseAria', undefined, 'Close search'));
    findCloseBtn.addEventListener('click', () => this.closeFind());

    findActions.append(this._findPrevBtn, this._findNextBtn, findCloseBtn);
    this._findBar.append(findInputWrap, findActions);

    this._findInput.addEventListener('input', () => {
      this._setSearchQuery(this._findInput.value, { scrollToFirst: true });
    });

    this._findInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.closeFind();
      } else if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        this.stepSearch(e.shiftKey ? -1 : 1);
      }
    });

    // Toolbar
    const toolbar = document.createElement('div');
    toolbar.className = 'dlp-sub-toolbar';

    // Top row: left status badge (+ (AI)) | right controls (AI badge + subtle Find trigger)
    const topRow = document.createElement('div');
    topRow.className = 'dlp-sub-toolbar-row';

    this._statusBadge = document.createElement('div');
    this._statusBadge.className = 'dlp-status-badge';
    this._statusDot = document.createElement('span');
    this._statusDot.className = 'dlp-status-dot';
    this._statusText = document.createElement('span');
    this._statusText.textContent = t('subTrackWaiting', undefined, 'Waiting for subtitle track');
    this._statusBadge.append(this._statusDot, this._statusText);

    const rightControls = document.createElement('div');
    rightControls.className = 'dlp-sub-toolbar-right';

    // 3-step Aa list text size slider (height: 26px) at the front of rightControls
    this._listSizeWrap = document.createElement('label');
    this._listSizeWrap.className = 'dlp-list-size-wrap';
    const sizeLabelEl = document.createElement('span');
    sizeLabelEl.className = 'dlp-list-size-label';
    sizeLabelEl.textContent = 'Aa';
    sizeLabelEl.setAttribute('aria-hidden', 'true');
    this._listSizeInput = document.createElement('input');
    this._listSizeInput.type = 'range';
    this._listSizeInput.className = 'dlp-list-size-range';
    this._listSizeInput.min = '1';
    this._listSizeInput.max = '3';
    this._listSizeInput.step = '1';
    this._listSizeInput.value = '2';
    this._listSizeInput.setAttribute(
      'aria-label',
      t('subListSizeAria', undefined, 'Subtitle list text size')
    );
    this._listSizeInput.addEventListener('input', () => {
      const nextSize = Math.max(1, Math.min(3, Math.round(Number(this._listSizeInput.value) || 2)));
      this._applyListTextSize(nextSize);
      if (this._onChangeListTextSize) {
        this._onChangeListTextSize(nextSize);
      }
    });
    this._listSizeWrap.append(sizeLabelEl, this._listSizeInput);

    this._aiDeltaBtn = document.createElement('button');
    this._aiDeltaBtn.type = 'button';
    this._aiDeltaBtn.className = 'dlp-ai-delta-badge';
    this._aiDeltaBtn.title = t('subAiRerunTitle', undefined, 'Click to re-run AI Auto-Sync here');
    this._aiDeltaBtn.style.display = 'none';
    this._aiDeltaBtn.addEventListener('click', () => {
      if (this._onRunAiSync) this._onRunAiSync();
    });

    this._findToggleBtn = document.createElement('button');
    this._findToggleBtn.type = 'button';
    this._findToggleBtn.className = 'dlp-find-trigger-btn';
    this._findToggleBtn.title = t('subFindBtnTitle', undefined, 'Search subtitles (⌘F / Ctrl+F)');
    this._findToggleBtn.setAttribute('aria-label', t('subFindAria', undefined, 'Search subtitles'));
    this._findToggleBtn.appendChild(createSearchIconSvg());
    this._findToggleBtn.addEventListener('click', () => {
      if (this._findOpen) {
        this.closeFind();
      } else {
        this.openFind();
      }
    });

    this._starFilterBtn = document.createElement('button');
    this._starFilterBtn.type = 'button';
    this._starFilterBtn.className = 'dlp-find-trigger-btn dlp-star-filter-btn';
    this._starFilterBtn.title = t('subStarFilterEmptyTitle', undefined, 'Show bookmarked subtitles only');
    this._starFilterBtn.setAttribute('aria-label', t('subStarFilterEmptyTitle', undefined, 'Show bookmarked subtitles only'));
    this._starFilterBtn.setAttribute('aria-pressed', 'false');
    this._starFilterBtn.appendChild(createStarIconSvg(false));
    this._starFilterBtn.addEventListener('click', (e) => {
      if (e.altKey) {
        e.preventDefault();
        if (this._starredKeys.size > 0) {
          const wasFiltered = this._filterStarredOnly;
          this._filterStarredOnly = false;
          if (this._onToggleBookmarkFilter) this._onToggleBookmarkFilter(false);
          if (this._onClearAllStars) {
            this._onClearAllStars();
          } else {
            this._starredKeys.clear();
            this._applyStarVisuals();
          }
          if (wasFiltered && !(this._findOpen && this._searchQuery)) {
            this._manualScrollUntil = 0;
            this.scrollToActive('auto', this._lastCurrentTime);
          }
        }
        return;
      }
      this._toggleStarFilter();
    });

    rightControls.append(
      this._listSizeWrap,
      this._aiDeltaBtn,
      this._findToggleBtn,
      this._starFilterBtn
    );
    topRow.append(this._statusBadge, rightControls);
    toolbar.append(topRow);

    // Unified sequential notice stack directly below toolbar divider
    this._noticeStackEl = document.createElement('div');
    this._noticeStackEl.className = 'dlp-notice-stack';
    this._noticeStackEl.setAttribute('aria-live', 'polite');

    // Scrollable list container
    this._scrollEl = document.createElement('div');
    this._scrollEl.className = 'dlp-scroll';

    const markManualScroll = () => {
      this._manualScrollUntil = Date.now() + MANUAL_SCROLL_COOLDOWN_MS;
    };
    this._scrollEl.addEventListener('wheel', markManualScroll, { passive: true });
    this._scrollEl.addEventListener('touchstart', markManualScroll, { passive: true });
    this._scrollEl.addEventListener('pointerdown', markManualScroll, { passive: true });

    this._listEl = document.createElement('div');
    this._listEl.className = 'dlp-cue-list dlp-list-size-2';
    this._scrollEl.appendChild(this._listEl);
    this._applyListTextSize(2);

    // Body wrapper keeps scroll list fixed in place while find bar & 24px soft fades float over edges
    const bodyWrap = document.createElement('div');
    bodyWrap.className = 'dlp-sub-body';
    bodyWrap.append(this._findBar, this._scrollEl);

    this.el.append(toolbar, this._noticeStackEl, bodyWrap);

    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => {
        const h = this._scrollEl.clientHeight;
        if (h <= 0) return;
        const prevH = this._lastScrollClientHeight;
        this._lastScrollClientHeight = h;

        if (this._pendingScroll) {
          this._flushPendingScroll();
          return;
        }

        if (
          prevH > 0 &&
          Math.abs(h - prevH) >= 8 &&
          !this._filterStarredOnly &&
          !(this._findOpen && this._searchQuery.length > 0) &&
          Date.now() > this._manualScrollUntil &&
          this._primaryCues.length > 0
        ) {
          const withinInitialWindow =
            this._initialSnapAt > 0 && Date.now() - this._initialSnapAt <= 1500;
          if (withinInitialWindow || this._isActiveRowNearViewport()) {
            this.scrollToActive('auto', this._lastCurrentTime);
          }
        }
      });
      this._resizeObserver.observe(this._scrollEl);
    }
  }

  destroy() {
    this._clearPendingScroll();
    this._revealAfterInitialScroll();
    if (this._resizeObserver) {
      try {
        this._resizeObserver.disconnect();
      } catch {
        // Ignore
      }
      this._resizeObserver = null;
    }
    this._noticeModel.clearTimers();
  }

  _dismissNotice(key, signature) {
    this._noticeModel.dismiss(key, signature);
    this._renderNoticeStack(this._latestActiveNotices);
  }

  _renderNoticeStack(activeNotices) {
    this._latestActiveNotices = activeNotices;
    const { changed, items } = this._noticeModel.reconcile(activeNotices, {
      onAutoDismiss: () => {
        this._renderNoticeStack(this._latestActiveNotices);
      },
    });
    if (!changed) return;

    this._noticeStackEl.textContent = '';
    this._noticeStackEl.classList.toggle('is-visible', items.length > 0);
    if (items.length === 0) return;

    const frag = document.createDocumentFragment();
    for (const item of items) {
      const row = document.createElement('div');
      row.className = `dlp-notice-row is-${item.variant || 'info'}`;

      const dotEl = document.createElement('span');
      dotEl.className = item.dotCls ? `dlp-notice-dot ${item.dotCls}` : 'dlp-notice-dot';
      dotEl.setAttribute('aria-hidden', 'true');

      const textEl = document.createElement('span');
      textEl.className = 'dlp-notice-text';
      textEl.textContent = item.text;
      textEl.title = item.text;
      row.append(dotEl, textEl);

      const rightWrap = document.createElement('div');
      rightWrap.className = 'dlp-notice-actions';

      if (typeof item.progressPct === 'number' && Number.isFinite(item.progressPct)) {
        const bar = document.createElement('div');
        bar.className = 'dlp-notice-progress';
        const fill = document.createElement('div');
        fill.className = 'dlp-notice-progress-fill';
        fill.style.width = `${Math.max(12, Math.min(100, Math.round(item.progressPct)))}%`;
        bar.appendChild(fill);
        rightWrap.appendChild(bar);
      }

      if (item.actionLabel && typeof item.onAction === 'function') {
        const actionBtn = document.createElement('button');
        actionBtn.type = 'button';
        actionBtn.className = 'dlp-sync-reset-btn';
        actionBtn.textContent = item.actionLabel;
        actionBtn.addEventListener('click', () => item.onAction());
        rightWrap.appendChild(actionBtn);
      }

      if (item.toggleAction && item.toggleAction.label && typeof item.toggleAction.onClick === 'function') {
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = item.toggleAction.active
          ? 'dlp-mini-toggle is-on'
          : 'dlp-mini-toggle';
        toggleBtn.setAttribute('aria-pressed', item.toggleAction.active ? 'true' : 'false');
        toggleBtn.textContent = item.toggleAction.label;
        toggleBtn.addEventListener('click', () => item.toggleAction.onClick());
        rightWrap.appendChild(toggleBtn);
      }

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'dlp-notice-close';
      closeBtn.textContent = '×';
      const dismissLabel = t('noticeDismissLabel', undefined, 'Dismiss notice');
      closeBtn.title = dismissLabel;
      closeBtn.setAttribute('aria-label', dismissLabel);
      closeBtn.addEventListener('click', () => {
        this._dismissNotice(item.key, item.signature);
      });
      rightWrap.appendChild(closeBtn);

      row.appendChild(rightWrap);
      frag.appendChild(row);
    }

    this._noticeStackEl.appendChild(frag);
  }

  isFindOpen() {
    return this._findOpen;
  }

  openFind() {
    this._findOpen = true;
    this._findBar.classList.add('is-open');
    this._findToggleBtn.classList.add('is-active');

    // If the user highlighted a word/phrase in the subtitle list before pressing Cmd+F, pre-fill it!
    const selText =
      typeof window !== 'undefined' && window.getSelection
        ? window.getSelection().toString().trim()
        : '';
    if (selText && selText.length <= 60 && !selText.includes('\n')) {
      this._findInput.value = selText;
      this._setSearchQuery(selText, { scrollToFirst: true });
    } else if (this._searchQuery) {
      this._applySearchMatches({ scrollToCurrent: false });
    } else {
      this._updateFindCounter();
    }

    requestAnimationFrame(() => {
      this._findInput.focus();
      this._findInput.select();
    });
  }

  closeFind() {
    if (!this._findOpen) return;
    this._findOpen = false;
    this._findBar.classList.remove('is-open');
    this._findToggleBtn.classList.remove('is-active');
    this._clearSearchHighlights();
    this._matchIndices = [];
    this._currentMatchPos = -1;
    this._updateFindCounter();
  }

  _setSearchQuery(rawQuery, { scrollToFirst = true } = {}) {
    this._searchQuery = String(rawQuery || '').trim();
    this._applySearchMatches({ scrollToCurrent: scrollToFirst, resetPos: true });
  }

  stepSearch(delta) {
    if (!this._findOpen || this._matchIndices.length === 0) return;
    const len = this._matchIndices.length;
    const nextPos =
      this._currentMatchPos < 0
        ? delta >= 0
          ? 0
          : len - 1
        : (this._currentMatchPos + delta + len) % len;
    this._setCurrentMatchPos(nextPos, true);
  }

  _getRowChunks(cueId) {
    if (!this._chunkEnabled || !cueId || !this._chunkHighlights) return null;
    const list = this._chunkHighlights[cueId];
    return Array.isArray(list) && list.length > 0 ? list : null;
  }

  _chunkSignature(chunks) {
    if (!Array.isArray(chunks) || chunks.length === 0) return '';
    return chunks.map((c) => `${c.surface || ''}|${c.baseForm || ''}`).join('\x1f');
  }

  _applyChunkUnderlines({ force = false } = {}) {
    const qLower = this._findOpen ? this._searchQuery.toLowerCase() : '';
    const matchSet = qLower ? new Set(this._matchIndices) : null;
    const currentRowIdx =
      qLower && this._currentMatchPos >= 0 ? this._matchIndices[this._currentMatchPos] : -1;

    for (let i = 0; i < this._rowTexts.length; i++) {
      const meta = this._rowTexts[i];
      if (!meta) continue;
      const chunks = this._getRowChunks(meta.cueId);
      const sig = this._chunkSignature(chunks);
      if (!force && sig === meta.appliedChunkSig) continue;
      meta.appliedChunkSig = sig;
      const rowQuery = matchSet && matchSet.has(i) ? qLower : '';
      renderCuePrimaryText(meta.primaryEl, meta.primaryText, chunks, rowQuery, i === currentRowIdx);
    }
  }

  _clearSearchHighlights() {
    for (let i = 0; i < this._rowEls.length; i++) {
      const row = this._rowEls[i];
      const meta = this._rowTexts[i];
      row.classList.remove('is-search-match', 'is-search-current');
      if (meta) {
        const chunks = this._getRowChunks(meta.cueId);
        meta.appliedChunkSig = this._chunkSignature(chunks);
        renderCuePrimaryText(meta.primaryEl, meta.primaryText, chunks, '', false);
        if (meta.secEl) meta.secEl.textContent = meta.secText;
      }
    }
  }

  _applySearchMatches({ scrollToCurrent = false, resetPos = false } = {}) {
    const qLower = this._findOpen ? this._searchQuery.toLowerCase() : '';
    if (!qLower) {
      this._clearSearchHighlights();
      this._matchIndices = [];
      this._currentMatchPos = -1;
      this._updateFindCounter();
      return;
    }

    const matches = [];
    for (let i = 0; i < this._rowTexts.length; i++) {
      if (this._rowEls[i] && this._rowEls[i].classList.contains('is-filtered-out')) continue;
      const meta = this._rowTexts[i];
      const hitPrimary = meta.primaryText.toLowerCase().includes(qLower);
      const hitSec = Boolean(meta.secText && meta.secText.toLowerCase().includes(qLower));
      if (hitPrimary || hitSec) {
        matches.push(i);
      }
    }

    this._matchIndices = matches;
    if (matches.length === 0) {
      this._currentMatchPos = -1;
      this._clearSearchHighlights();
      this._updateFindCounter();
      return;
    }

    if (resetPos || this._currentMatchPos < 0 || this._currentMatchPos >= matches.length) {
      // Start at the first match at or after the currently active cue (wraps to 0 if none after)
      const nearIdx = matches.findIndex((rowIdx) => rowIdx >= Math.max(0, this._activeIndex));
      this._currentMatchPos = nearIdx >= 0 ? nearIdx : 0;
    }

    this._renderSearchHighlights(qLower);
    this._updateFindCounter();

    if (scrollToCurrent && this._currentMatchPos >= 0) {
      this.scrollToIndex(this._matchIndices[this._currentMatchPos], 'smooth');
    }
  }

  _setCurrentMatchPos(pos, shouldScroll) {
    if (pos < 0 || pos >= this._matchIndices.length) return;
    const prevRowIdx =
      this._currentMatchPos >= 0 ? this._matchIndices[this._currentMatchPos] : -1;
    this._currentMatchPos = pos;
    const nextRowIdx = this._matchIndices[pos];
    const qLower = this._searchQuery.toLowerCase();

    if (prevRowIdx >= 0 && prevRowIdx !== nextRowIdx && this._rowEls[prevRowIdx]) {
      this._rowEls[prevRowIdx].classList.remove('is-search-current');
      const prevMeta = this._rowTexts[prevRowIdx];
      if (prevMeta) {
        renderCuePrimaryText(
          prevMeta.primaryEl,
          prevMeta.primaryText,
          this._getRowChunks(prevMeta.cueId),
          qLower,
          false
        );
        if (prevMeta.secEl) renderHighlightedText(prevMeta.secEl, prevMeta.secText, qLower, false);
      }
    }

    if (this._rowEls[nextRowIdx]) {
      this._rowEls[nextRowIdx].classList.add('is-search-current');
      const nextMeta = this._rowTexts[nextRowIdx];
      if (nextMeta) {
        renderCuePrimaryText(
          nextMeta.primaryEl,
          nextMeta.primaryText,
          this._getRowChunks(nextMeta.cueId),
          qLower,
          true
        );
        if (nextMeta.secEl) renderHighlightedText(nextMeta.secEl, nextMeta.secText, qLower, true);
      }
    }

    this._updateFindCounter();
    if (shouldScroll) {
      this.scrollToIndex(nextRowIdx, 'smooth');
    }
  }

  _renderSearchHighlights(qLower) {
    const matchSet = new Set(this._matchIndices);
    const currentRowIdx =
      this._currentMatchPos >= 0 ? this._matchIndices[this._currentMatchPos] : -1;

    for (let i = 0; i < this._rowEls.length; i++) {
      const row = this._rowEls[i];
      const meta = this._rowTexts[i];
      const isMatch = matchSet.has(i);
      const isCurrent = i === currentRowIdx;

      row.classList.toggle('is-search-match', isMatch);
      row.classList.toggle('is-search-current', isCurrent);

      if (meta) {
        const chunks = this._getRowChunks(meta.cueId);
        meta.appliedChunkSig = this._chunkSignature(chunks);
        if (isMatch) {
          renderCuePrimaryText(meta.primaryEl, meta.primaryText, chunks, qLower, isCurrent);
          if (meta.secEl) {
            renderHighlightedText(meta.secEl, meta.secText, qLower, isCurrent);
          }
        } else {
          renderCuePrimaryText(meta.primaryEl, meta.primaryText, chunks, '', false);
          if (meta.secEl) meta.secEl.textContent = meta.secText;
        }
      }
    }
  }

  _updateFindCounter() {
    if (!this._findOpen || !this._searchQuery) {
      this._findCountEl.textContent = '';
      this._findCountEl.classList.remove('is-empty');
      this._findPrevBtn.disabled = true;
      this._findNextBtn.disabled = true;
      return;
    }
    const total = this._matchIndices.length;
    if (total === 0) {
      this._findCountEl.textContent = '0 / 0';
      this._findCountEl.classList.add('is-empty');
      this._findPrevBtn.disabled = true;
      this._findNextBtn.disabled = true;
    } else {
      this._findCountEl.textContent = `${this._currentMatchPos + 1} / ${total}`;
      this._findCountEl.classList.remove('is-empty');
      this._findPrevBtn.disabled = false;
      this._findNextBtn.disabled = false;
    }
  }

  _toggleStarFilter() {
    this._filterStarredOnly = !this._filterStarredOnly;
    if (this._onToggleBookmarkFilter) {
      this._onToggleBookmarkFilter(this._filterStarredOnly);
    }
    this._applyStarVisuals();
    if (this._findOpen && this._searchQuery) {
      this._applySearchMatches({ scrollToCurrent: true, resetPos: true });
    } else if (!this._filterStarredOnly) {
      // 필터 해제 시 맨 위(00:00)에 머물지 않고 현재 재생 자막(공백이면 가장 가까운 자막)으로 첫 페인트 전 즉시 동기 복귀
      this._manualScrollUntil = 0;
      this.scrollToActive('auto', this._lastCurrentTime);
    } else {
      this._revealAfterInitialScroll();
      this._scrollEl.scrollTop = 0;
    }
  }

  _updateStarBtnIcon(btn, starred) {
    btn.classList.toggle('is-starred', starred);
    btn.setAttribute('aria-pressed', String(starred));
    const label = starred
      ? t('subStarRemove', undefined, 'Remove bookmark')
      : t('subStarAdd', undefined, 'Add bookmark');
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.textContent = '';
    btn.appendChild(createStarIconSvg(starred));
  }

  _applyStarVisuals() {
    let starredVisibleCount = 0;

    for (let i = 0; i < this._rowEls.length; i++) {
      const row = this._rowEls[i];
      const meta = this._rowMeta[i];
      if (!meta) continue;
      const starred = Boolean(meta.key && this._starredKeys.has(meta.key));
      if (starred) starredVisibleCount += 1;

      const wasStarred = meta.starBtn.classList.contains('is-starred');
      if (wasStarred !== starred) {
        this._updateStarBtnIcon(meta.starBtn, starred);
      }
      row.classList.toggle('is-starred', starred);
      row.classList.toggle('is-filtered-out', this._filterStarredOnly && !starred);
    }

    // Update top-right filter toggle button
    this._starFilterBtn.classList.toggle('is-active', this._filterStarredOnly);
    this._starFilterBtn.classList.toggle('has-stars', starredVisibleCount > 0);
    this._starFilterBtn.setAttribute('aria-pressed', String(this._filterStarredOnly));
    const clearHint =
      starredVisibleCount > 0 ? t('subStarClearHint', undefined, ' · ⌥+Click: Clear all') : '';
    const filterTitle = this._filterStarredOnly
      ? `${t('subStarFilterActiveTitle', [String(starredVisibleCount)], `Show all subtitles (${starredVisibleCount} bookmarked)`)}${clearHint}`
      : starredVisibleCount > 0
        ? `${t('subStarFilterCountTitle', [String(starredVisibleCount)], `Show bookmarked only (${starredVisibleCount})`)}${clearHint}`
        : t('subStarFilterEmptyTitle', undefined, 'Show bookmarked subtitles only');
    this._starFilterBtn.title = filterTitle;
    this._starFilterBtn.setAttribute('aria-label', filterTitle);
    this._starFilterBtn.textContent = '';
    this._starFilterBtn.appendChild(createStarIconSvg(this._filterStarredOnly));

    // Empty filtered list message
    if (this._emptyFilterEl) {
      const showEmptyFilter =
        this._filterStarredOnly && this._primaryCues.length > 0 && starredVisibleCount === 0;
      this._emptyFilterEl.style.display = showEmptyFilter ? 'block' : 'none';
    }
  }

  sync({
    adapterState,
    settings,
    aiNeedsSessionPermission = false,
    starredKeys = null,
    currentTime = null,
    bookmarkFilterActive = null,
    chunkState = null,
  }) {
    if (Number.isFinite(currentTime)) {
      this._lastCurrentTime = currentTime;
    }
    if (starredKeys instanceof Set) {
      this._starredKeys = starredKeys;
    }

    let filterChangedExternally = false;
    if (
      typeof adapterState.generation === 'number' &&
      this._lastGeneration !== -1 &&
      adapterState.generation !== this._lastGeneration
    ) {
      this._filterStarredOnly = false;
      this._needsInitialScroll = true;
      this._initialSnapAt = 0;
      this._clearPendingScroll();
    }
    if (typeof adapterState.generation === 'number') {
      this._lastGeneration = adapterState.generation;
    }
    if (
      typeof bookmarkFilterActive === 'boolean' &&
      bookmarkFilterActive !== this._filterStarredOnly
    ) {
      this._filterStarredOnly = bookmarkFilterActive;
      filterChangedExternally = true;
    }

    const primary = adapterState.primary;
    this._primaryStatus = primary?.status || '';
    const secondary = adapterState.secondary;
    const manualOffset = Number(adapterState.manualSyncOffset || 0);
    const aiSyncEnabled = Boolean(settings?.aiSync?.enabled);
    const aiSyncState = adapterState.aiSync || {};
    this._showSecondary = Boolean(settings.showSecondaryInList);

    const nextListTextSize = Math.max(
      1,
      Math.min(3, Math.round(Number(settings?.listTextSize ?? 2) || 2))
    );
    this._applyListTextSize(nextListTextSize);

    // Left status badge (+ dynamic "(AI)" suffix)
    const badge = formatAlignmentBadge(primary, aiSyncEnabled, aiSyncState);
    this._statusText.textContent = badge.text;
    this._statusDot.className = `dlp-status-dot ${badge.cls}`.trim();

    // Right 26px AI Sync / Delta / Retry toolbar button
    const showAiError = Boolean(aiSyncEnabled && aiSyncState.status === 'error' && aiSyncState.error);
    if (aiSyncEnabled) {
      this._aiDeltaBtn.style.display = 'inline-flex';
      this._aiDeltaBtn.classList.remove('is-synced', 'is-error');
      if (aiSyncState.status === 'capturing') {
        this._aiDeltaBtn.textContent = t('subAiBtnCapturing', undefined, 'Capturing…');
      } else if (aiSyncState.status === 'analyzing') {
        this._aiDeltaBtn.textContent = t('subAiBtnAnalyzing', undefined, 'Analyzing…');
      } else if (showAiError) {
        this._aiDeltaBtn.textContent = t('subAiBtnRetry', undefined, 'Retry');
        this._aiDeltaBtn.title = t('subAiRetryTitle', undefined, 'Click to retry AI Auto-Sync');
        this._aiDeltaBtn.classList.add('is-error');
      } else if (aiSyncState.active) {
        this._aiDeltaBtn.textContent = t('subAiBtnDelta', [formatDelta001(aiSyncState.startOffset)], `AI Sync ${formatDelta001(aiSyncState.startOffset)}`);
        this._aiDeltaBtn.title = t('subAiRerunTitle', undefined, 'Click to re-run AI Auto-Sync here');
        this._aiDeltaBtn.classList.add('is-synced');
      } else if (aiNeedsSessionPermission) {
        this._aiDeltaBtn.textContent = t('subAiBtnAllowOnce', undefined, 'Allow Audio · Run');
        this._aiDeltaBtn.title = t(
          'subAiAllowOnceTitle',
          undefined,
          'Grant tab audio once for this session so next episodes sync automatically'
        );
      } else {
        this._aiDeltaBtn.textContent = t('subAiBtnRun', undefined, 'Run AI Sync');
        this._aiDeltaBtn.title = t('subAiRunTitle', undefined, 'Click to run AI Auto-Sync here');
      }
    } else {
      this._aiDeltaBtn.style.display = 'none';
    }

    // Secondary subtitle availability
    const hasSecondary = Boolean(secondary && secondary.track && secondary.cues.length > 0);

    // Build unified sequential notice stack
    const activeNotices = [];

    if (hasSecondary) {
      activeNotices.push({
        key: 'secondary-list-option',
        variant: 'info',
        dotCls: this._showSecondary ? 'is-ok' : '',
        text: t('subListDisplayOptions', undefined, 'List Display'),
        signature: `sec:${secondary.track.language || secondary.track.label || 'active'}`,
        autoDismissMs: 0,
        toggleAction: {
          label: t('subShowSecondaryInline', undefined, 'Show Secondary'),
          active: this._showSecondary,
          onClick: () => {
            this._onToggleSecondaryInList(!this._showSecondary);
          },
        },
      });
    }

    if (aiSyncEnabled && (aiSyncState.status === 'capturing' || aiSyncState.status === 'analyzing')) {
      const msg =
        aiSyncState.message ||
        (aiSyncState.status === 'capturing'
          ? t('subNoticeAiCapturing', undefined, 'Capturing audio for AI Sync…')
          : t('subNoticeAiAnalyzing', undefined, 'Running AI Sync analysis…'));
      activeNotices.push({
        key: 'ai-sync-progress',
        variant: 'progress',
        text: msg,
        signature: `${aiSyncState.status}:${msg}`,
      });
    }

    if (showAiError) {
      activeNotices.push({
        key: 'ai-sync-error',
        variant: 'error',
        text: aiSyncState.error,
        signature: `err:${aiSyncState.error}`,
      });
    }

    if (Math.abs(manualOffset) >= 0.005) {
      const manualText = t('subNoticeManualSync', [formatDelta001(manualOffset)], `Manual sync ${formatDelta001(manualOffset)}`);
      activeNotices.push({
        key: 'manual-sync',
        variant: 'sync',
        text: manualText,
        signature: manualText,
        actionLabel: t('hkBtnReset', undefined, 'Reset'),
        onAction: () => {
          if (this._onResetSync) this._onResetSync();
        },
      });
    }

    if (settings?.chunkEnabled && chunkState?.progress?.active && chunkState.progress.message) {
      const total = Number(chunkState.progress.total || 0);
      const analyzed = Number(chunkState.progress.analyzed || 0);
      const pct = total > 0 ? Math.max(15, Math.min(95, Math.round((analyzed / total) * 100))) : 35;
      activeNotices.push({
        key: 'chunk-progress',
        variant: 'progress',
        text: chunkState.progress.message,
        signature: `${chunkState.progress.message}:${pct}`,
        progressPct: pct,
      });
    }

    if (settings?.chunkEnabled && chunkState?.notice && chunkState.notice.text) {
      const cn = chunkState.notice;
      activeNotices.push({
        key: 'chunk-notice',
        variant: cn.variant || 'warn',
        text: cn.text,
        signature: cn.id || cn.text,
        autoDismissMs: Number(cn.autoDismissMs || 0),
        expiresAt: Number(cn.expiresAt || 0),
      });
    }

    this._renderNoticeStack(activeNotices);

    const pCues = primary?.cues || [];
    const sCues = hasSecondary && this._showSecondary ? secondary.cues : [];

    const sig = [
      adapterState.generation,
      primary?.track?.id || '',
      primary?.alignmentSource || '',
      manualOffset.toFixed(3),
      aiSyncEnabled ? '1' : '0',
      aiSyncState.enabled ? '1' : '0',
      aiSyncState.active ? `${Number(aiSyncState.startOffset).toFixed(2)}:${Number(aiSyncState.endOffset).toFixed(2)}` : '0',
      pCues.length,
      pCues[0]?.id || '',
      pCues[0] ? Number(pCues[0].start).toFixed(3) : '',
      pCues[pCues.length - 1]?.id || '',
      pCues[pCues.length - 1] ? Number(pCues[pCues.length - 1].start).toFixed(3) : '',
      secondary?.track?.id || '',
      sCues.length,
      this._showSecondary ? '1' : '0',
    ].join('|');

    const nextChunkEnabled = Boolean(settings?.chunkEnabled);
    const nextChunkHighlights =
      chunkState && chunkState.highlights && typeof chunkState.highlights === 'object'
        ? chunkState.highlights
        : {};
    const nextChunkRevision =
      chunkState && typeof chunkState.revision === 'number' ? chunkState.revision : -1;

    const chunkVisualsChanged =
      nextChunkEnabled !== this._lastChunkEnabled ||
      nextChunkRevision !== this._lastChunkRevision ||
      nextChunkHighlights !== this._chunkHighlights;
    this._chunkEnabled = nextChunkEnabled;
    this._chunkHighlights = nextChunkHighlights;
    this._lastChunkEnabled = nextChunkEnabled;
    this._lastChunkRevision = nextChunkRevision;

    if (sig !== this._cuesSignature) {
      this._cuesSignature = sig;
      this._primaryCues = pCues;
      this._secondaryCues = sCues;
      this._renderCueList(primary);
    } else {
      this._applyStarVisuals();
      if (chunkVisualsChanged) {
        this._applyChunkUnderlines();
      }
      if (this._findOpen && this._searchQuery) {
        this._applySearchMatches({
          scrollToCurrent: filterChangedExternally,
          resetPos: filterChangedExternally,
        });
      }
    }

    if (filterChangedExternally && !(this._findOpen && this._searchQuery)) {
      if (this._filterStarredOnly) {
        this._revealAfterInitialScroll();
        this._scrollEl.scrollTop = 0;
      } else {
        this._manualScrollUntil = 0;
        this.scrollToActive('auto', this._lastCurrentTime);
      }
    }
  }

  _renderCueList(primary) {
    const prevScrollTop = this._scrollEl.scrollTop;
    this._listEl.textContent = '';
    this._rowEls = [];
    this._rowTexts = [];
    this._rowMeta = [];
    this._emptyFilterEl = null;
    this._activeIndex = -1;

    if (!this._primaryCues.length) {
      this._needsInitialScroll = true;
      this._revealAfterInitialScroll();
      const empty = document.createElement('div');
      empty.className = 'dlp-empty';
      if (primary?.status === 'loading') {
        empty.textContent = t('subEmptyLoading', undefined, 'Loading subtitles…');
      } else {
        empty.textContent = t(
          'subEmptyWaiting',
          undefined,
          'No primary subtitles detected yet.\nSubtitles will load automatically when playback starts.'
        );
      }
      this._listEl.appendChild(empty);
      if (this._findOpen && this._searchQuery) {
        this._applySearchMatches({ scrollToCurrent: false });
      }
      return;
    }

    this._justRebuiltCueList = true;
    if (this._needsInitialScroll && !this._filterStarredOnly) {
      this._beginInitialPositioning();
    }

    const frag = document.createDocumentFragment();
    for (let i = 0; i < this._primaryCues.length; i++) {
      const cue = this._primaryCues[i];
      const row = document.createElement('div');
      row.className = 'dlp-cue-row';
      row.dataset.index = String(i);

      const mainBtn = document.createElement('button');
      mainBtn.type = 'button';
      mainBtn.className = 'dlp-cue-main';

      const timeColEl = document.createElement('span');
      timeColEl.className = 'dlp-cue-time-col';

      const timeEl = document.createElement('span');
      timeEl.className = 'dlp-cue-time';
      timeEl.textContent = formatTimestampPrecise(cue.start);
      timeColEl.appendChild(timeEl);

      const baseStart = Number.isFinite(cue.baseStart) ? cue.baseStart : cue.start;
      if (Math.abs(cue.start - baseStart) >= 0.005) {
        const origTimeEl = document.createElement('span');
        origTimeEl.className = 'dlp-cue-time-orig';
        origTimeEl.textContent = formatTimestampPrecise(baseStart);
        origTimeEl.title = t('subOrigTimeTitle', undefined, 'Original timestamp');
        timeColEl.appendChild(origTimeEl);
      }

      const textsEl = document.createElement('span');
      textsEl.className = 'dlp-cue-texts';

      const primaryEl = document.createElement('span');
      primaryEl.className = 'dlp-cue-primary';
      const rowChunks = this._getRowChunks(cue.id);
      const rowChunkSig = this._chunkSignature(rowChunks);
      renderCuePrimaryText(primaryEl, cue.text, rowChunks, '', false);
      textsEl.appendChild(primaryEl);

      let secEl = null;
      let secText = '';
      if (this._secondaryCues.length > 0) {
        secText = findMatchingSecondaryText(this._secondaryCues, cue);
        if (secText) {
          secEl = document.createElement('span');
          secEl.className = 'dlp-cue-secondary';
          secEl.textContent = secText;
          textsEl.appendChild(secEl);
        }
      }

      mainBtn.append(timeColEl, textsEl);
      mainBtn.addEventListener('click', () => {
        const sel = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null;
        if (sel && sel.toString().trim().length > 0) return;
        this._manualScrollUntil = 0;
        this.setActiveIndex(i, true, cue.start);
        if (this._filterStarredOnly && this._onPlayBookmarkClip) {
          const clip = computeBookmarkClipRange(this._primaryCues, i, this._starredKeys);
          if (clip) {
            this._onPlayBookmarkClip(clip);
            return;
          }
        }
        this._onSeekCue(cue);
      });

      const actionsEl = document.createElement('div');
      actionsEl.className = 'dlp-cue-actions';

      const syncBtn = document.createElement('button');
      syncBtn.type = 'button';
      syncBtn.className = 'dlp-cue-sync-btn';
      syncBtn.title = t('subSyncCueTitle', undefined, 'Align all subtitles to the current playback time using this line');
      syncBtn.setAttribute('aria-label', t('subSyncCueAria', undefined, 'Align subtitles to this line'));
      syncBtn.appendChild(createSyncIconSvg());
      syncBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this._onSyncCue) this._onSyncCue(cue);
      });

      const bookmarkKey = cueBookmarkKey(cue);
      const isStarred = Boolean(bookmarkKey && this._starredKeys.has(bookmarkKey));
      const starBtn = document.createElement('button');
      starBtn.type = 'button';
      starBtn.className = 'dlp-cue-star-btn';
      this._updateStarBtnIcon(starBtn, isStarred);
      starBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!bookmarkKey) return;
        if (this._onToggleStar) {
          this._onToggleStar(bookmarkKey);
        } else {
          if (this._starredKeys.has(bookmarkKey)) this._starredKeys.delete(bookmarkKey);
          else this._starredKeys.add(bookmarkKey);
          this._applyStarVisuals();
        }
      });

      actionsEl.append(syncBtn, starBtn);
      row.append(mainBtn, actionsEl);
      this._rowEls.push(row);
      this._rowTexts.push({
        cueId: cue.id,
        primaryEl,
        primaryText: cue.text,
        secEl,
        secText,
        appliedChunkSig: rowChunkSig,
      });
      this._rowMeta.push({ key: bookmarkKey, starBtn });
      frag.appendChild(row);
    }

    const emptyFilter = document.createElement('div');
    emptyFilter.className = 'dlp-empty dlp-empty-filter';
    emptyFilter.textContent = t(
      'subEmptyBookmarks',
      undefined,
      'No bookmarked subtitles yet.\nClick the ☆ icon on any subtitle line to bookmark it.\nOption(Alt)+click the top ★ button to clear all.'
    );
    emptyFilter.style.display = 'none';
    this._emptyFilterEl = emptyFilter;
    frag.appendChild(emptyFilter);

    this._listEl.appendChild(frag);
    this._applyStarVisuals();
    if (!this._needsInitialScroll && prevScrollTop > 0) {
      this._scrollEl.scrollTop = prevScrollTop;
    }
    if (this._findOpen && this._searchQuery) {
      this._applySearchMatches({ scrollToCurrent: false });
    }
  }

  _beginInitialPositioning() {
    if (!this._listEl || this._filterStarredOnly) return;
    this._listEl.classList.add('is-initial-positioning');
    if (this._initialRevealTimer) {
      clearTimeout(this._initialRevealTimer);
    }
    this._initialRevealTimer = setTimeout(() => {
      this._initialRevealTimer = null;
      this._revealAfterInitialScroll();
    }, 120);
  }

  _revealAfterInitialScroll() {
    if (this._initialRevealTimer) {
      clearTimeout(this._initialRevealTimer);
      this._initialRevealTimer = null;
    }
    if (this._listEl) {
      this._listEl.classList.remove('is-initial-positioning');
    }
  }

  _isTargetTimeBeyondLoadedCues(time) {
    if (
      this._primaryStatus !== 'loading' ||
      !Number.isFinite(time) ||
      this._primaryCues.length === 0
    ) {
      return false;
    }
    const lastCue = this._primaryCues[this._primaryCues.length - 1];
    return Boolean(lastCue && Number.isFinite(lastCue.end) && lastCue.end + 1.0 < time);
  }

  _isActiveRowNearViewport() {
    const idx =
      this._activeIndex >= 0 && this._rowEls[this._activeIndex]
        ? this._activeIndex
        : findNearestCueIndex(this._primaryCues, this._lastCurrentTime);
    if (idx < 0 || !this._rowEls[idx]) return false;
    const row = this._rowEls[idx];
    if (row.classList.contains('is-filtered-out')) return false;
    const containerRect = this._scrollEl.getBoundingClientRect();
    if (containerRect.height <= 0) return false;
    const rowRect = row.getBoundingClientRect();
    const margin = containerRect.height * 0.75;
    return (
      rowRect.bottom >= containerRect.top - margin &&
      rowRect.top <= containerRect.bottom + margin
    );
  }

  _schedulePendingScroll(pending) {
    this._pendingScroll = pending;
    if (this._pendingScrollRafId !== null) return;
    this._pendingScrollFrames = 0;
    const step = () => {
      this._pendingScrollRafId = null;
      if (!this._pendingScroll) return;
      if (this._flushPendingScroll()) return;
      this._pendingScrollFrames += 1;
      if (this._pendingScrollFrames < 30 && typeof requestAnimationFrame === 'function') {
        this._pendingScrollRafId = requestAnimationFrame(step);
      } else {
        this._pendingScroll = null;
        this._revealAfterInitialScroll();
      }
    };
    if (typeof requestAnimationFrame === 'function') {
      this._pendingScrollRafId = requestAnimationFrame(step);
    }
  }

  _clearPendingScroll() {
    this._pendingScroll = null;
    this._pendingScrollFrames = 0;
    if (this._pendingScrollRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._pendingScrollRafId);
    }
    this._pendingScrollRafId = null;
  }

  _flushPendingScroll() {
    const pending = this._pendingScroll;
    if (!pending) return true;
    const ok =
      typeof pending.index === 'number' && pending.index >= 0
        ? this.scrollToIndex(pending.index, pending.behavior, { fromPending: true })
        : this.scrollToActive(pending.behavior, pending.fallbackTime, { fromPending: true });
    if (ok) {
      this._clearPendingScroll();
    }
    return ok;
  }

  _applyListTextSize(size) {
    const clamped = Math.max(1, Math.min(3, Math.round(Number(size) || 2)));
    this._listTextSize = clamped;
    if (this._listSizeInput && Number(this._listSizeInput.value) !== clamped) {
      this._listSizeInput.value = String(clamped);
    }
    if (this._listEl) {
      this._listEl.classList.remove('dlp-list-size-1', 'dlp-list-size-2', 'dlp-list-size-3');
      this._listEl.classList.add(`dlp-list-size-${clamped}`);
    }
    if (this._listSizeWrap) {
      const sizeName =
        clamped === 1
          ? t('subListSizeSmall', undefined, 'Small')
          : clamped === 3
            ? t('subListSizeLarge', undefined, 'Large')
            : t('subListSizeMedium', undefined, 'Default');
      this._listSizeWrap.title = t(
        'subListSizeTitle',
        [sizeName],
        `Subtitle list text size: ${sizeName}`
      );
    }
  }

  setActiveIndex(index, isDrawerOpen, currentTime = null) {
    if (Number.isFinite(currentTime)) {
      this._lastCurrentTime = currentTime;
    }
    const forceSnap = Boolean(
      this._needsInitialScroll || this._pendingScroll || this._justRebuiltCueList
    );
    if (index === this._activeIndex && !forceSnap) return;

    if (index !== this._activeIndex) {
      if (this._activeIndex >= 0 && this._rowEls[this._activeIndex]) {
        this._rowEls[this._activeIndex].classList.remove('is-active');
      }
      this._activeIndex = index;
      if (index >= 0 && this._rowEls[index]) {
        this._rowEls[index].classList.add('is-active');
      }
    }

    this._justRebuiltCueList = false;

    const pauseAutoScrollForFind = this._findOpen && this._searchQuery.length > 0;
    if (!isDrawerOpen || pauseAutoScrollForFind || this._primaryCues.length === 0) {
      if (!this._needsInitialScroll) this._revealAfterInitialScroll();
      return;
    }

    if (this._filterStarredOnly) {
      this._revealAfterInitialScroll();
      return;
    }

    if (forceSnap) {
      if (Date.now() > this._manualScrollUntil || this._needsInitialScroll) {
        this.scrollToActive('auto', this._lastCurrentTime);
      } else {
        this._revealAfterInitialScroll();
      }
      return;
    }

    if (index >= 0 && this._rowEls[index]) {
      const row = this._rowEls[index];
      const isVisibleRow = !row.classList.contains('is-filtered-out');
      if (isVisibleRow && Date.now() > this._manualScrollUntil) {
        this.scrollToActive('smooth');
      }
    }
  }

  scrollToIndex(index, behavior = 'smooth', { fromPending = false } = {}) {
    if (index < 0 || !this._rowEls[index]) return false;
    const row = this._rowEls[index];
    if (row.classList.contains('is-filtered-out')) return false;
    const containerRect = this._scrollEl.getBoundingClientRect();
    const containerHeight = containerRect.height || this._scrollEl.clientHeight;
    const rowRect = row.getBoundingClientRect();
    if (containerHeight <= 0 || rowRect.height <= 0) {
      if (this._needsInitialScroll && !this._filterStarredOnly) {
        this._beginInitialPositioning();
      }
      if (!fromPending) {
        this._schedulePendingScroll({ index, behavior: 'auto' });
      }
      return false;
    }

    const rowTopInScroll = this._scrollEl.scrollTop + (rowRect.top - containerRect.top);
    const targetTop = Math.max(
      0,
      rowTopInScroll - containerHeight / 2 + rowRect.height / 2
    );
    const distance = Math.abs(targetTop - this._scrollEl.scrollTop);
    // Avoid dizzying long smooth scrolls across many rows (e.g., after seek or panel reopen)
    const effectiveBehavior =
      behavior === 'smooth' && distance > containerHeight * 2 ? 'auto' : behavior;
    if (effectiveBehavior === 'auto') {
      // Synchronous scrollTop write before first paint eliminates 00:00 flash
      this._scrollEl.scrollTop = targetTop;
    } else {
      this._scrollEl.scrollTo({ top: targetTop, behavior: effectiveBehavior });
    }
    this._lastScrollClientHeight = this._scrollEl.clientHeight || containerHeight;
    if (!fromPending) {
      this._clearPendingScroll();
    }
    if (this._needsInitialScroll) {
      if (!this._isTargetTimeBeyondLoadedCues(this._lastCurrentTime)) {
        this._needsInitialScroll = false;
        this._initialSnapAt = Date.now();
      }
    }
    this._revealAfterInitialScroll();
    return true;
  }

  scrollToActive(behavior = 'smooth', fallbackTime = null, { fromPending = false } = {}) {
    if (this._activeIndex >= 0 && this._rowEls[this._activeIndex]) {
      return this.scrollToIndex(this._activeIndex, behavior, { fromPending });
    }
    const refTime = Number.isFinite(fallbackTime) ? fallbackTime : this._lastCurrentTime;
    if (Number.isFinite(refTime) && this._primaryCues.length > 0) {
      const nearest = findNearestCueIndex(this._primaryCues, refTime);
      if (nearest >= 0) {
        return this.scrollToIndex(nearest, behavior, { fromPending });
      }
    }
    return false;
  }
}
