// Custom dual subtitle overlay with live style application, vertical drag positioning,
// non-overlapping vertical collision avoidance, AI chunk dotted-underline rendering,
// extended hover auto-pause zone, Opt+Hover word promotion, Shift+Hover chunk removal,
// and primary subtitle left-click 1-shot replay.

import { DEFAULT_RHYTHM, SHADOW_MAP, WEIGHT_MAP } from '../storage/settings.js';
import { mapChunksToTokens } from '../core/chunk-engine.js';
import { estimateWordTimings, findActiveWordBeatIndex } from '../core/prosody.js';
import { t } from '../core/i18n.js';

const MIN_SUBTITLE_GAP_PX = 10;
const TOP_SAFE_MARGIN_PX = 12;
const HOVER_ZONE_PAUSE_MS = 160;
const HOVER_DWELL_MS = 250;
const HOVER_SWITCH_MS = 80;
const HOVER_LEAVE_GRACE_MS = 150;

/**
 * Pure helper: given viewport height and measured rects of the lower & upper subtitle
 * layers, returns the required CSS `bottom` (in px) for the upper layer if they overlap
 * or are closer than `minGapPx`, or `null` if no adjustment is needed.
 */
export function computeNonOverlappingUpperBottomPx({
  viewportHeight,
  lowerTop,
  upperBottom,
  upperHeight,
  minGapPx = MIN_SUBTITLE_GAP_PX,
  topMarginPx = TOP_SAFE_MARGIN_PX,
}) {
  if (
    !Number.isFinite(viewportHeight) ||
    viewportHeight <= 0 ||
    !Number.isFinite(lowerTop) ||
    !Number.isFinite(upperBottom) ||
    !Number.isFinite(upperHeight)
  ) {
    return null;
  }

  const gap = lowerTop - upperBottom;
  if (gap >= minGapPx) {
    return null;
  }

  const neededBottomPx = Math.round(viewportHeight - lowerTop + minGapPx);
  const maxBottomPx = Math.max(0, Math.round(viewportHeight - upperHeight - topMarginPx));
  return Math.max(0, Math.min(maxBottomPx, neededBottomPx));
}

export class SubtitleOverlay {
  constructor({
    root,
    popup = null,
    onChangeVerticalPos,
    getCueChunks = null,
    onHoverPause = null,
    onHoverResume = null,
    onLookupWord = null,
    onPromoteWord = null,
    onRemoveChunk = null,
    onClearChunkCacheItem = null,
    onReplayCue = null,
  }) {
    this._onChangeVerticalPos = onChangeVerticalPos;
    this._popup = popup;
    this._getCueChunks = getCueChunks;
    this._onHoverPause = onHoverPause;
    this._onHoverResume = onHoverResume;
    this._onLookupWord = onLookupWord;
    this._onPromoteWord = onPromoteWord;
    this._onRemoveChunk = onRemoveChunk;
    this._onClearChunkCacheItem = onClearChunkCacheItem;
    this._onReplayCue = onReplayCue;

    this._dragSlot = null;
    this._isDragging = false;
    this._settings = null;
    this._activeCues = { primary: null, secondary: null };
    this._renderedPrimaryChunks = [];
    this._renderedTokens = [];
    this._renderedTokenEls = [];
    this._renderedPrimarySignature = '';

    // Rhythm & prosody state (primary layer)
    this._primaryIsEnglish = true;
    this._isRepeatReplay = false;
    this._lastPlaybackTime = 0;
    this._rhythmTimings = [];
    this._activeBeatTimingIdx = -1;
    this._activeBeatEl = null;
    this._rhythmVarsSig = '';
    this._nonRhythmSettingsSig = '';

    // Chunk hover / modifier state
    this._pointerInZone = false;
    this._hoverZonePaused = false;
    this._hoverPauseTimer = null;
    this._dwellTimer = null;
    this._pendingChunkIdx = -1;
    this._dismissTimer = null;
    this._hoveredWordEl = null;
    this._activeChunkIdx = -1;
    this._activeWordMode = false; // true while Opt+Hover popup is showing
    this._activeWordInsideChunkIdx = -1;
    this._lookupSeq = 0;
    this._pendingChunkRefresh = false;
    this._suppressHoverDuringReplay = false;
    this._replayClickAt = 0;
    this._wasReplayActive = false;

    this._container = document.createElement('div');
    this._container.className = 'dlp-overlay-container';

    this._layers = {
      primary: this._createLayer('primary', t('slotPrimary', undefined, 'Primary')),
      secondary: this._createLayer('secondary', t('slotSecondary', undefined, 'Secondary')),
    };

    this._bindPrimaryChunkInteractions();

    this._container.appendChild(this._layers.secondary.el);
    this._container.appendChild(this._layers.primary.el);
    root.appendChild(this._container);

    this._boundKeyDown = this._onWindowKeyDown.bind(this);
    this._boundKeyUp = this._onWindowKeyUp.bind(this);
    window.addEventListener('keydown', this._boundKeyDown, true);
    window.addEventListener('keyup', this._boundKeyUp, true);
  }

  _isChunkInteractive() {
    return Boolean(
      this._settings &&
        this._settings.enabled !== false &&
        this._settings.chunkEnabled &&
        !this._dragSlot &&
        !this._settings.primary?.hidden &&
        this._activeCues.primary
    );
  }

  _getRhythmSettings() {
    return this._settings?.rhythm || DEFAULT_RHYTHM;
  }

  _isRhythmEnabled() {
    return Boolean(
      this._settings &&
        this._settings.enabled !== false &&
        this._getRhythmSettings().enabled &&
        !this._dragSlot &&
        this._settings.primary?.language !== 'none' &&
        !this._settings.primary?.hidden &&
        this._primaryIsEnglish
    );
  }

  _isRhythmVisualActive() {
    if (!this._isRhythmEnabled()) return false;
    const mode = this._getRhythmSettings().mode;
    return mode !== 'repeat_only' || this._isRepeatReplay;
  }

  _isRhythmPulseActive() {
    if (!this._isRhythmVisualActive()) return false;
    const mode = this._getRhythmSettings().mode;
    return mode === 'always' || this._isRepeatReplay;
  }

  _isReplayClickable() {
    return Boolean(
      this._settings &&
        this._settings.enabled !== false &&
        !this._dragSlot &&
        !this._settings.primary?.hidden &&
        this._activeCues.primary
    );
  }

  _syncRhythmHoverPauseClass() {
    const layer = this._layers?.primary;
    if (!layer) return;
    layer.el.classList.toggle(
      'is-rhythm-hover-paused',
      Boolean(!this._suppressHoverDuringReplay && (this._pointerInZone || this._hoverZonePaused))
    );
  }

  _clearActiveBeat() {
    if (this._activeBeatEl) {
      this._activeBeatEl.classList.remove('is-active-beat');
      this._activeBeatEl = null;
    }
    this._activeBeatTimingIdx = -1;
  }

  _applyRhythmCssVars(layer) {
    const r = this._getRhythmSettings();
    const scale = Number(r.pulseScale ?? DEFAULT_RHYTHM.pulseScale);
    const unstressedPct = Number(r.unstressedOpacity ?? 62);
    const boxPct = Number(r.boxOpacity ?? 26);
    const sig = `${scale}|${unstressedPct}|${boxPct}`;
    if (sig === this._rhythmVarsSig) return;
    this._rhythmVarsSig = sig;

    const scaleSecondary = 1 + (scale - 1) * 0.55;
    const unstressedOpacity = Math.max(0.5, Math.min(1, unstressedPct / 100));
    const boxAlpha = Math.max(0.1, Math.min(0.5, boxPct / 100));
    const boxAlphaSecondary = Math.max(0.08, boxAlpha * 0.62);

    layer.el.style.setProperty('--dlp-rhythm-scale', scale.toFixed(3));
    layer.el.style.setProperty('--dlp-rhythm-scale-secondary', scaleSecondary.toFixed(4));
    layer.el.style.setProperty('--dlp-rhythm-unstressed-opacity', unstressedOpacity.toFixed(2));
    layer.el.style.setProperty('--dlp-rhythm-box-alpha', boxAlpha.toFixed(2));
    layer.el.style.setProperty('--dlp-rhythm-box-alpha-secondary', boxAlphaSecondary.toFixed(2));
  }

  _syncRhythmLayerState() {
    const layer = this._layers?.primary;
    if (!layer || !this._settings) return;
    const visualActive = this._isRhythmVisualActive();
    const pulseActive = this._isRhythmPulseActive();
    const chunkInteractive = this._isChunkInteractive();

    layer.el.classList.toggle('is-rhythm-active', visualActive);
    layer.el.classList.toggle('is-rhythm-pulse', pulseActive);
    layer.el.classList.toggle(
      'is-rhythm-clickable',
      !chunkInteractive && visualActive && Boolean(this._activeCues.primary) && !this._dragSlot
    );
    this._applyRhythmCssVars(layer);
    this._syncRhythmHoverPauseClass();
    if (!visualActive) {
      this._clearActiveBeat();
    }
  }

  _createLayer(slot, label) {
    const el = document.createElement('div');
    el.className = `dlp-sub-layer dlp-sub-${slot} is-hidden`;

    const badge = document.createElement('div');
    badge.className = 'dlp-drag-badge';
    badge.textContent = t('overlayDragBadge', [label], `${label} position drag`);

    const textEl = document.createElement('div');
    textEl.className = 'dlp-sub-text is-multi';

    el.appendChild(badge);
    el.appendChild(textEl);

    let dragging = false;
    let grabOffsetPx = 0;

    const updateFromClientY = (clientY) => {
      const h = window.innerHeight || document.documentElement.clientHeight || 1;
      const targetBottomY = clientY + grabOffsetPx;
      const pct = Math.round(((h - targetBottomY) / h) * 100);
      const clamped = Math.min(90, Math.max(0, pct));
      el.style.bottom = `${clamped}%`;
      badge.textContent = t('overlayDragBadgePos', [label, String(clamped)], `${label} position · ${clamped}%`);
      this._onChangeVerticalPos(slot, clamped);
    };

    el.addEventListener('pointerdown', (e) => {
      if (this._dragSlot !== slot) return;
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      this._isDragging = true;
      const rect = el.getBoundingClientRect();
      grabOffsetPx = rect.bottom - e.clientY;
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      updateFromClientY(e.clientY);
    });

    el.addEventListener('pointermove', (e) => {
      if (!dragging || this._dragSlot !== slot) return;
      e.preventDefault();
      e.stopPropagation();
      updateFromClientY(e.clientY);
    });

    const endDrag = (e) => {
      if (!dragging) return;
      e.stopPropagation();
      dragging = false;
      this._isDragging = false;
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      this._resolveVerticalOverlap();
    };

    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
    el.addEventListener('click', (e) => {
      if (this._dragSlot === slot) {
        e.preventDefault();
        e.stopPropagation();
      }
    });

    return { el, badge, textEl, label };
  }

  _bindPrimaryChunkInteractions() {
    const pLayer = this._layers.primary;

    // Block Netflix player from toggling play/pause anywhere inside the active primary
    // subtitle hitbox (including ::after hover cushion) and cancel pending hover timers on press.
    for (const ev of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick']) {
      pLayer.el.addEventListener(ev, (e) => {
        if (!this._isReplayClickable()) return;
        e.stopPropagation();
        if (ev === 'pointerdown' && e.button === 0 && !e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
          this._cancelHoverPauseTimer();
          this._cancelDwellTimer();
        }
      });
    }

    // Extended hover cushion auto-pause when entering primary subtitle zone
    pLayer.el.addEventListener('pointerenter', () => {
      if (!this._isChunkInteractive()) return;
      this._pointerInZone = true;
      this._syncRhythmHoverPauseClass();
      this._cancelDismissTimer();
      if (!this._suppressHoverDuringReplay) {
        this._scheduleHoverZonePause();
      }
    });

    pLayer.el.addEventListener('pointerleave', () => {
      this._pointerInZone = false;
      this._suppressHoverDuringReplay = false;
      this._syncRhythmHoverPauseClass();
      this._hoveredWordEl = null;
      this._cancelHoverPauseTimer();
      this._cancelDwellTimer();
      this._scheduleDismiss();
    });

    pLayer.textEl.addEventListener('pointerover', (e) => {
      if (!this._isChunkInteractive()) return;
      const tokEl = e.target && typeof e.target.closest === 'function'
        ? e.target.closest('.dlp-tok')
        : null;
      if (!tokEl) return;

      this._pointerInZone = true;
      this._cancelDismissTimer();
      if (!this._suppressHoverDuringReplay) {
        this._scheduleHoverZonePause();
      }

      if (tokEl.dataset.word) {
        this._hoveredWordEl = tokEl;
      }

      // Ctrl + Hover (strictly Ctrl without Alt/Meta/Shift) -> clear chunk/word cache item for re-analysis
      if (e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
        this._handleCtrlClearChunkCache(tokEl);
        return;
      }

      // Shift + Hover (strictly Shift without Alt/Ctrl/Meta) -> remove chunk immediately
      if (e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
        const chunkIdx = Number(tokEl.dataset.chunkIdx);
        if (Number.isInteger(chunkIdx) && chunkIdx >= 0) {
          this._handleShiftRemoveChunk(chunkIdx);
        }
        return;
      }

      // Suppress normal chunk hover/pause while a click-triggered 1-shot replay is active
      if (this._suppressHoverDuringReplay && !e.altKey) {
        return;
      }

      // Opt(Alt) + Hover -> contextual single-word lookup & instant chunk promotion
      if (e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        if (tokEl.dataset.word) {
          this._handleAltWordHover(tokEl);
        }
        return;
      }

      // Standard hover -> react ONLY on chunk members (250ms dwell on fresh entry, 80ms fast switch)
      const chunkIdx = Number(tokEl.dataset.chunkIdx);
      if (Number.isInteger(chunkIdx) && chunkIdx >= 0) {
        this._scheduleChunkHover(chunkIdx);
      } else if (!this._popup || !this._popup.isPointerInside()) {
        this._cancelDwellTimer();
        this._clearHoverHighlight();
        if (this._popup) this._popup.hide();
        this._activeChunkIdx = -1;
        this._activeWordMode = false;
        this._activeWordInsideChunkIdx = -1;
      }
    });

    // Recover chunk hover smoothly if pointer stays on the same token after 1-shot replay ends
    // or after a DOM rebuild (e.g., toggling Rhythm ON/OFF while cursor rests over a chunk).
    pLayer.textEl.addEventListener('pointermove', (e) => {
      if (
        this._suppressHoverDuringReplay ||
        !this._isChunkInteractive() ||
        this._activeChunkIdx >= 0 ||
        this._activeWordMode ||
        this._dwellTimer
      ) {
        return;
      }
      if (e.altKey || e.shiftKey || e.ctrlKey || e.metaKey) return;
      const tokEl = e.target && typeof e.target.closest === 'function'
        ? e.target.closest('.dlp-tok')
        : null;
      if (!tokEl) return;
      this._pointerInZone = true;
      if (tokEl.dataset.word) {
        this._hoveredWordEl = tokEl;
      }
      const chunkIdx = Number(tokEl.dataset.chunkIdx);
      if (Number.isInteger(chunkIdx) && chunkIdx >= 0) {
        this._scheduleChunkHover(chunkIdx);
      }
    });

    // Left-click anywhere on primary layer (including ::after hover cushion) -> 1-shot cue replay
    pLayer.el.addEventListener('click', (e) => {
      if (!this._isReplayClickable()) return;
      if (e.button !== 0 || e.altKey || e.shiftKey || e.ctrlKey || e.metaKey) return;
      const sel = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null;
      if (sel && sel.toString().trim().length > 0) return;
      e.preventDefault();
      e.stopPropagation();

      const cue = this._activeCues.primary;
      if (!cue) return;
      this._suppressHoverDuringReplay = true;
      this._replayClickAt = Date.now();
      this.dismissHover({ resume: false });
      this._syncRhythmHoverPauseClass();
      if (this._onReplayCue) {
        this._onReplayCue(cue);
      }
    });
  }

  onPopupPointerEnter() {
    this._cancelDismissTimer();
  }

  onPopupPointerLeave() {
    if (!this._pointerInZone) {
      this._scheduleDismiss();
    }
  }

  _onWindowKeyDown(e) {
    if (!this._isChunkInteractive() || !this._pointerInZone || !this._hoveredWordEl) return;

    // Pressing Alt while cursor is already resting over a word
    if (e.key === 'Alt' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      if (this._hoveredWordEl.isConnected && this._hoveredWordEl.dataset.word) {
        this._handleAltWordHover(this._hoveredWordEl);
      }
      return;
    }

    // Pressing Control while cursor is already resting over a word/chunk
    if (e.key === 'Control' && !e.altKey && !e.metaKey && !e.shiftKey) {
      if (this._hoveredWordEl.isConnected) {
        this._handleCtrlClearChunkCache(this._hoveredWordEl);
      }
      return;
    }

    // Pressing Shift while cursor is already resting over a chunk
    if (e.key === 'Shift' && !e.altKey && !e.ctrlKey && !e.metaKey) {
      if (this._hoveredWordEl.isConnected) {
        const chunkIdx = Number(this._hoveredWordEl.dataset.chunkIdx);
        if (Number.isInteger(chunkIdx) && chunkIdx >= 0) {
          this._handleShiftRemoveChunk(chunkIdx);
        }
      }
    }
  }

  _onWindowKeyUp(e) {
    if (e.key !== 'Alt') return;
    if (!this._activeWordMode) return;
    if (this._popup && this._popup.isPointerInside()) return;

    // When releasing Alt over a word inside an existing chunk, restore parent chunk popup smoothly
    const parentIdx = this._activeWordInsideChunkIdx;
    this._activeWordMode = false;
    this._activeWordInsideChunkIdx = -1;

    if (parentIdx >= 0 && this._pointerInZone && this._renderedPrimaryChunks[parentIdx]) {
      this._activateChunkHover(parentIdx);
    }
  }

  _scheduleHoverZonePause() {
    if (this._hoverZonePaused || this._hoverPauseTimer || this._suppressHoverDuringReplay) return;
    this._hoverPauseTimer = setTimeout(() => {
      this._hoverPauseTimer = null;
      if (!this._pointerInZone || !this._isChunkInteractive() || this._suppressHoverDuringReplay) return;
      this._hoverZonePaused = true;
      this._syncRhythmHoverPauseClass();
      if (this._onHoverPause) this._onHoverPause();
    }, HOVER_ZONE_PAUSE_MS);
  }

  _cancelHoverPauseTimer() {
    if (this._hoverPauseTimer) {
      clearTimeout(this._hoverPauseTimer);
      this._hoverPauseTimer = null;
    }
  }

  _cancelDwellTimer() {
    if (this._dwellTimer) {
      clearTimeout(this._dwellTimer);
      this._dwellTimer = null;
    }
    this._pendingChunkIdx = -1;
  }

  _scheduleChunkHover(chunkIdx) {
    if (this._suppressHoverDuringReplay) return;
    if (!this._activeWordMode && this._activeChunkIdx === chunkIdx && this._popup?.isVisible()) {
      this._cancelDwellTimer();
      return;
    }
    if (this._pendingChunkIdx === chunkIdx && this._dwellTimer) {
      return;
    }
    this._cancelDwellTimer();
    this._pendingChunkIdx = chunkIdx;
    const delayMs = this._hoverZonePaused || this._popup?.isVisible() ? HOVER_SWITCH_MS : HOVER_DWELL_MS;
    this._dwellTimer = setTimeout(() => {
      this._dwellTimer = null;
      this._pendingChunkIdx = -1;
      if (!this._pointerInZone || !this._isChunkInteractive() || this._suppressHoverDuringReplay) return;
      this._cancelHoverPauseTimer();
      if (!this._hoverZonePaused) {
        this._hoverZonePaused = true;
        this._syncRhythmHoverPauseClass();
        if (this._onHoverPause) this._onHoverPause();
      }
      this._activateChunkHover(chunkIdx);
    }, delayMs);
  }

  _scheduleDismiss() {
    this._cancelDismissTimer();
    this._dismissTimer = setTimeout(() => {
      this._dismissTimer = null;
      if (this._pointerInZone) return;
      if (this._popup && this._popup.isPointerInside()) return;
      this.dismissHover({ resume: true });
    }, HOVER_LEAVE_GRACE_MS);
  }

  _cancelDismissTimer() {
    if (this._dismissTimer) {
      clearTimeout(this._dismissTimer);
      this._dismissTimer = null;
    }
  }

  dismissHover({ resume = false } = {}) {
    this._cancelHoverPauseTimer();
    this._cancelDwellTimer();
    this._cancelDismissTimer();
    this._cancelDwellTimer();
    this._lookupSeq += 1;
    this._clearHoverHighlight();
    this._activeChunkIdx = -1;
    this._activeWordMode = false;
    this._activeWordInsideChunkIdx = -1;
    if (this._popup) this._popup.hide();

    const wasPaused = this._hoverZonePaused;
    this._hoverZonePaused = false;
    this._syncRhythmHoverPauseClass();
    if (resume && wasPaused && this._onHoverResume) {
      this._onHoverResume();
    }

    if (this._pendingChunkRefresh) {
      this._pendingChunkRefresh = false;
      this._renderSlot('primary');
      this._resolveVerticalOverlap();
    }
  }

  _clearHoverHighlight() {
    const pText = this._layers.primary.textEl;
    for (const node of pText.querySelectorAll('.is-hover-active, .is-word-hover')) {
      node.classList.remove('is-hover-active', 'is-word-hover');
    }
  }

  _getChunkGroupRect(chunkIdx) {
    const spans = Array.from(
      this._layers.primary.textEl.querySelectorAll(`.dlp-tok[data-chunk-idx="${chunkIdx}"]`)
    );
    if (spans.length === 0) return null;
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const s of spans) {
      const r = s.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (r.left < left) left = r.left;
      if (r.top < top) top = r.top;
      if (r.right > right) right = r.right;
      if (r.bottom > bottom) bottom = r.bottom;
    }
    if (!Number.isFinite(left)) return null;
    return {
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top,
    };
  }

  _activateChunkHover(chunkIdx) {
    const chunk = this._renderedPrimaryChunks[chunkIdx];
    if (!chunk) return;
    if (!this._activeWordMode && this._activeChunkIdx === chunkIdx && this._popup?.isVisible()) {
      return;
    }

    this._cancelDwellTimer();
    this._lookupSeq += 1;
    this._activeWordMode = false;
    this._activeWordInsideChunkIdx = -1;
    this._activeChunkIdx = chunkIdx;
    this._clearHoverHighlight();

    const spans = this._layers.primary.textEl.querySelectorAll(
      `.dlp-tok[data-chunk-idx="${chunkIdx}"]`
    );
    for (const s of spans) {
      s.classList.add('is-hover-active');
    }

    const rect = this._getChunkGroupRect(chunkIdx);
    if (rect && this._popup) {
      this._popup.showChunk(chunk, rect);
    }
  }

  async _handleAltWordHover(tokEl) {
    const cue = this._activeCues.primary;
    if (!cue || !tokEl || !tokEl.dataset.word) return;

    const word = tokEl.dataset.word;
    const wordIdx = Number(tokEl.dataset.wordIdx);
    const parentChunkIdx = Number(tokEl.dataset.chunkIdx);
    const isInsideChunk = Number.isInteger(parentChunkIdx) && parentChunkIdx >= 0;

    // Immediately pause on Opt+Hover even before zone/dwell timer
    this._cancelHoverPauseTimer();
    this._cancelDwellTimer();
    if (!this._hoverZonePaused) {
      this._hoverZonePaused = true;
      this._syncRhythmHoverPauseClass();
      if (this._onHoverPause) this._onHoverPause();
    }

    const seq = ++this._lookupSeq;
    this._activeWordMode = true;
    this._activeWordInsideChunkIdx = isInsideChunk ? parentChunkIdx : -1;
    this._activeChunkIdx = -1;
    this._clearHoverHighlight();
    tokEl.classList.add('is-word-hover');

    const anchorRect = tokEl.getBoundingClientRect();
    if (this._popup) {
      this._popup.showLoading(word, anchorRect);
    }

    if (!this._onLookupWord) return;
    const res = await this._onLookupWord({
      cue,
      word,
      wordIdx,
      isInsideChunk,
    });

    if (seq !== this._lookupSeq) return;
    if (this._activeCues.primary?.id !== cue.id) return;

    if (!res || !res.ok) {
      if (this._popup) {
        this._popup.showError(word, res?.error || t('errWordFail', undefined, 'Failed to look up word meaning.'), anchorRect);
      }
      return;
    }

    // If word is inside an existing chunk: show contextual word meaning ONLY without altering parent chunk
    if (isInsideChunk) {
      if (this._popup) {
        this._popup.showChunk(
          {
            surface: word,
            baseForm: res.baseForm,
            meaningEn: res.meaningEn,
            subChunks: [],
          },
          anchorRect
        );
      }
      return;
    }

    // Non-chunk word: promote to user chunk & immediately re-render dotted underline in-place
    if (this._onPromoteWord) {
      const promoted = await this._onPromoteWord({
        cue,
        word,
        wordIdx,
        lookupResult: { baseForm: res.baseForm, meaningEn: res.meaningEn },
      });
      if (seq !== this._lookupSeq || this._activeCues.primary?.id !== cue.id) return;

      if (promoted && promoted.promoted && promoted.chunk) {
        this._activeWordMode = false;
        this._activeWordInsideChunkIdx = -1;
        this.refreshChunks({ force: true, highlightChunk: promoted.chunk });
        return;
      }
    }

    if (this._popup) {
      this._popup.showChunk(
        {
          surface: word,
          baseForm: res.baseForm,
          meaningEn: res.meaningEn,
          subChunks: [],
        },
        anchorRect
      );
    }
  }

  async _handleShiftRemoveChunk(chunkIdx) {
    const cue = this._activeCues.primary;
    const chunk = this._renderedPrimaryChunks[chunkIdx];
    if (!cue || !chunk) return;

    this._cancelDwellTimer();
    this._lookupSeq += 1;
    this._clearHoverHighlight();
    this._activeChunkIdx = -1;
    this._activeWordMode = false;
    this._activeWordInsideChunkIdx = -1;
    if (this._popup) this._popup.hide();

    // Keep paused while cursor stays on subtitle so user can remove multiple chunks effortlessly
    if (!this._hoverZonePaused) {
      this._hoverZonePaused = true;
      if (this._onHoverPause) this._onHoverPause();
    }

    if (this._onRemoveChunk) {
      await this._onRemoveChunk({ cue, chunk });
    }
    this.refreshChunks({ force: true });
  }

  async _handleCtrlClearChunkCache(tokEl) {
    const cue = this._activeCues.primary;
    if (!cue || !tokEl) return;

    const chunkIdx = Number(tokEl.dataset.chunkIdx);
    const chunk =
      Number.isInteger(chunkIdx) && chunkIdx >= 0
        ? this._renderedPrimaryChunks[chunkIdx] || null
        : null;
    const word = tokEl.dataset.word || '';
    if (!chunk && !word) return;

    this._cancelDwellTimer();
    this._lookupSeq += 1;
    this._clearHoverHighlight();
    this._activeChunkIdx = -1;
    this._activeWordMode = false;
    this._activeWordInsideChunkIdx = -1;
    if (this._popup) this._popup.hide();

    // Keep paused while cursor stays on subtitle so user can immediately Alt+hover to re-analyze
    if (!this._hoverZonePaused) {
      this._hoverZonePaused = true;
      if (this._onHoverPause) this._onHoverPause();
    }

    if (this._onClearChunkCacheItem) {
      await this._onClearChunkCacheItem({ cue, chunk, word });
    }
    this.refreshChunks({ force: true });
  }

  /**
   * Re-render primary subtitle chunks when background batch completes or user edits chunks.
   * - force: false -> defer while pointer is hovering/viewing popup (`_pendingChunkRefresh = true`)
   * - force: true  -> immediate in-place refresh (used for Opt promote / Shift remove)
   */
  refreshChunks({ force = false, highlightChunk = null } = {}) {
    const isHoverActive =
      this._pointerInZone || (this._popup && this._popup.isVisible());

    if (!force && isHoverActive) {
      this._pendingChunkRefresh = true;
      return;
    }

    this._pendingChunkRefresh = false;
    this._renderedPrimarySignature = '';
    this._renderSlot('primary');
    this._resolveVerticalOverlap();

    if (highlightChunk) {
      const targetSurface = String(highlightChunk.surface || '').toLowerCase();
      const idx = this._renderedPrimaryChunks.findIndex(
        (c) => c && String(c.surface || '').toLowerCase() === targetSurface
      );
      if (idx >= 0) {
        this._activateChunkHover(idx);
      }
    }
  }

  setDragMode(slot) {
    this._dragSlot = slot === 'primary' || slot === 'secondary' ? slot : null;
    if (this._dragSlot) {
      this._suppressHoverDuringReplay = false;
      this.dismissHover({ resume: false });
    }
    this._renderSlot('primary');
    this._renderSlot('secondary');
    this._resolveVerticalOverlap();
  }

  getDragMode() {
    return this._dragSlot;
  }

  _computeNonRhythmSettingsSig(settings) {
    if (!settings) return '';
    const p = settings.primary || {};
    const sec = settings.secondary || {};
    const cf = settings.chunkFilter?.categories || {};
    const rEnabled = Boolean(settings.rhythm?.enabled);
    return [
      settings.enabled !== false ? 1 : 0,
      settings.chunkEnabled ? 1 : 0,
      rEnabled ? 1 : 0,
      p.hidden ? 1 : 0,
      p.language || '',
      p.verticalPos,
      p.scale,
      p.color,
      p.weightLevel,
      p.shadowLevel,
      p.bgOpacity,
      p.lineWrap,
      sec.hidden ? 1 : 0,
      sec.language || '',
      sec.verticalPos,
      sec.scale,
      sec.color,
      sec.weightLevel,
      sec.shadowLevel,
      sec.bgOpacity,
      sec.lineWrap,
      cf.idiom_phrasal ? 1 : 0,
      cf.spoken_expr ? 1 : 0,
      cf.cultural_icon ? 1 : 0,
      cf.advanced_vocab ? 1 : 0,
    ].join('|');
  }

  updateSettings(settings, { forceLayout = false } = {}) {
    const prevChunkEnabled = Boolean(this._settings?.chunkEnabled);
    const prevPrimaryHidden = Boolean(this._settings?.primary?.hidden);
    this._settings = settings;
    if (prevChunkEnabled && !settings?.chunkEnabled) {
      this.dismissHover({ resume: false });
    } else if (!prevPrimaryHidden && settings?.primary?.hidden && this._dragSlot !== 'primary') {
      this._pointerInZone = false;
      this._hoveredWordEl = null;
      this.dismissHover({ resume: true });
    }
    const nextSig = this._computeNonRhythmSettingsSig(settings);
    if (!forceLayout && this._nonRhythmSettingsSig && nextSig === this._nonRhythmSettingsSig) {
      // Fast path: only rhythm slider/mode changed — zero DOM rebuild, zero secondary render, zero getBoundingClientRect
      this._syncRhythmLayerState();
      this._updateActiveBeatAtTime(this._lastPlaybackTime);
      return;
    }
    this._nonRhythmSettingsSig = nextSig;
    this._renderSlot('primary');
    this._renderSlot('secondary');
    this._resolveVerticalOverlap();
  }

  updateCues({ primaryCue, secondaryCue, primaryIsEnglish }) {
    const prevPrimary = this._activeCues.primary;
    const prevEnglish = this._primaryIsEnglish;
    if (typeof primaryIsEnglish === 'boolean') {
      this._primaryIsEnglish = primaryIsEnglish;
    }

    const pChanged =
      (prevPrimary?.id || null) !== (primaryCue?.id || null) ||
      (prevPrimary?.text || '') !== (primaryCue?.text || '') ||
      prevEnglish !== this._primaryIsEnglish;
    const pTimingChanged =
      !pChanged &&
      Boolean(prevPrimary) &&
      Boolean(primaryCue) &&
      (Math.abs(Number(prevPrimary.start) - Number(primaryCue.start)) > 0.005 ||
        Math.abs(Number(prevPrimary.end) - Number(primaryCue.end)) > 0.005);
    const sChanged =
      (this._activeCues.secondary?.id || null) !== (secondaryCue?.id || null) ||
      (this._activeCues.secondary?.text || '') !== (secondaryCue?.text || '');

    this._activeCues.primary = primaryCue || null;
    this._activeCues.secondary = secondaryCue || null;

    if (pChanged) {
      this._suppressHoverDuringReplay = false;
      this._cancelDwellTimer();
      this._hoveredWordEl = null;
      this._activeChunkIdx = -1;
      this._activeWordMode = false;
      this._activeWordInsideChunkIdx = -1;
      this._lookupSeq += 1;
      this._pendingChunkRefresh = false;
      if (this._popup) this._popup.hide();
      this._renderSlot('primary');
    } else if (pTimingChanged && this._isRhythmEnabled() && this._renderedTokens.length > 0) {
      this._rhythmTimings = estimateWordTimings(primaryCue, this._renderedTokens, {
        useChunkPromotion: Boolean(this._settings?.chunkEnabled),
      });
      this._clearActiveBeat();
      this._updateActiveBeatAtTime(this._lastPlaybackTime);
    }
    if (sChanged) this._renderSlot('secondary');
    if (pChanged || sChanged) this._resolveVerticalOverlap();
  }

  _updateActiveBeatAtTime(currentTime) {
    if (!this._isRhythmVisualActive() || this._rhythmTimings.length === 0) {
      this._clearActiveBeat();
      return;
    }
    // Negative timingOffset shifts beats earlier (matching subtitle sync conventions),
    // which is equivalent to evaluating word timestamps at (currentTime - offset).
    const offset = Number(this._getRhythmSettings().timingOffset) || 0;
    const nextIdx = findActiveWordBeatIndex(
      this._rhythmTimings,
      currentTime - offset,
      this._activeBeatTimingIdx
    );
    if (nextIdx === this._activeBeatTimingIdx) {
      return;
    }
    if (this._activeBeatEl) {
      this._activeBeatEl.classList.remove('is-active-beat');
      this._activeBeatEl = null;
    }
    this._activeBeatTimingIdx = nextIdx;
    if (nextIdx >= 0) {
      const entry = this._rhythmTimings[nextIdx];
      if (entry && entry.stress !== 'unstressed') {
        const el = this._renderedTokenEls[entry.tokenIndex] || null;
        if (el) {
          el.classList.add('is-active-beat');
          this._activeBeatEl = el;
        }
      }
    }
  }

  updateRhythmTime(currentTime, { isRepeatReplay = false, isReplayActive = false } = {}) {
    this._lastPlaybackTime = Number(currentTime) || 0;
    const replayNow = Boolean(isReplayActive);
    if (this._suppressHoverDuringReplay) {
      if (
        (this._wasReplayActive && !replayNow) ||
        (!replayNow && Date.now() - this._replayClickAt > 250)
      ) {
        this._suppressHoverDuringReplay = false;
        this._syncRhythmHoverPauseClass();
      }
    }
    this._wasReplayActive = replayNow;
    const nextRepeat = Boolean(isRepeatReplay);
    if (nextRepeat !== this._isRepeatReplay) {
      this._isRepeatReplay = nextRepeat;
      this._syncRhythmLayerState();
    }
    this._updateActiveBeatAtTime(this._lastPlaybackTime);
  }

  _resolveVerticalOverlap() {
    if (!this._settings || this._isDragging) return;

    const pLayer = this._layers.primary;
    const sLayer = this._layers.secondary;
    const pCfg = this._settings.primary;
    const sCfg = this._settings.secondary;

    const pVisible = !pLayer.el.classList.contains('is-hidden');
    const sVisible = !sLayer.el.classList.contains('is-hidden');

    if (!pVisible || !sVisible) {
      pLayer.el.style.bottom = `${pCfg.verticalPos}%`;
      sLayer.el.style.bottom = `${sCfg.verticalPos}%`;
      return;
    }

    const primaryIsLower = Number(pCfg.verticalPos) <= Number(sCfg.verticalPos);
    const lower = primaryIsLower ? pLayer : sLayer;
    const upper = primaryIsLower ? sLayer : pLayer;
    const lowerCfg = primaryIsLower ? pCfg : sCfg;
    const upperCfg = primaryIsLower ? sCfg : pCfg;

    lower.el.style.bottom = `${lowerCfg.verticalPos}%`;

    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    const lowerRect = lower.el.getBoundingClientRect();
    const upperRect = upper.el.getBoundingClientRect();
    if (vh <= 0 || lowerRect.height <= 0 || upperRect.height <= 0) {
      upper.el.style.bottom = `${upperCfg.verticalPos}%`;
      return;
    }

    const baselineUpperBottom = vh * (1 - Number(upperCfg.verticalPos) / 100);
    const adjustedBottomPx = computeNonOverlappingUpperBottomPx({
      viewportHeight: vh,
      lowerTop: lowerRect.top,
      upperBottom: baselineUpperBottom,
      upperHeight: upperRect.height,
    });

    if (adjustedBottomPx !== null) {
      upper.el.style.bottom = `${adjustedBottomPx}px`;
    } else {
      upper.el.style.bottom = `${upperCfg.verticalPos}%`;
    }
  }

  _renderSlot(slot) {
    if (!this._settings) return;
    const cfg = this._settings[slot];
    const layer = this._layers[slot];
    const cue = this._activeCues[slot];
    const isDraggable = this._dragSlot === slot;

    layer.el.classList.toggle('is-draggable', isDraggable);
    layer.badge.textContent = t(
      'overlayDragBadgeFull',
      [layer.label, String(cfg.verticalPos)],
      `${layer.label} position · ${cfg.verticalPos}% (Drag up/down)`
    );

    if (cfg.hidden && !isDraggable) {
      layer.el.classList.add('is-hidden');
      layer.el.classList.remove(
        'is-chunk-interactive',
        'is-replay-clickable',
        'is-rhythm-clickable',
        'is-rhythm-active',
        'is-rhythm-pulse'
      );
      if (slot === 'primary') {
        this._renderedPrimarySignature = '';
        this._renderedPrimaryChunks = [];
        this._renderedTokens = [];
        this._renderedTokenEls = [];
        this._rhythmTimings = [];
        this._clearActiveBeat();
        if (
          this._pointerInZone ||
          this._hoverZonePaused ||
          this._activeChunkIdx >= 0 ||
          this._activeWordMode ||
          (this._popup && this._popup.isVisible())
        ) {
          this._pointerInZone = false;
          this._hoveredWordEl = null;
          this.dismissHover({ resume: true });
        }
      }
      return;
    }

    const displayText = cue
      ? cue.text
      : isDraggable
        ? t('overlayPreviewText', [layer.label], `${layer.label} position preview subtitle`)
        : '';

    if (!displayText) {
      layer.el.classList.add('is-hidden');
      layer.el.classList.remove(
        'is-chunk-interactive',
        'is-replay-clickable',
        'is-rhythm-clickable',
        'is-rhythm-active',
        'is-rhythm-pulse'
      );
      if (slot === 'primary') {
        this._renderedPrimarySignature = '';
        this._renderedPrimaryChunks = [];
        this._renderedTokens = [];
        this._renderedTokenEls = [];
        this._rhythmTimings = [];
        this._clearActiveBeat();
      }
      return;
    }

    layer.el.classList.remove('is-hidden');

    const formatted =
      cfg.lineWrap === 'single' ? displayText.replace(/\n+/g, ' ') : displayText;

    const enableChunkMarkup =
      slot === 'primary' &&
      Boolean(this._settings.chunkEnabled) &&
      !isDraggable &&
      Boolean(cue);
    const enableRhythmMarkup =
      slot === 'primary' &&
      this._isRhythmEnabled() &&
      !isDraggable &&
      Boolean(cue);
    const useTokenized = enableChunkMarkup || enableRhythmMarkup;

    const enableReplayClick = slot === 'primary' && !isDraggable && Boolean(cue);
    layer.el.classList.toggle('is-chunk-interactive', enableChunkMarkup);
    layer.el.classList.toggle('is-replay-clickable', enableReplayClick);
    if (slot === 'primary') {
      this._syncRhythmLayerState();
    }

    if (useTokenized) {
      const chunks =
        enableChunkMarkup && typeof this._getCueChunks === 'function'
          ? this._getCueChunks(cue.id) || []
          : [];
      const chunkKey = chunks.map((c) => `${c.surface}:${c.baseForm || ''}`).join('\x1f');
      const cueStartKey = Number.isFinite(cue?.start) ? Number(cue.start).toFixed(3) : '';
      const cueEndKey = Number.isFinite(cue?.end) ? Number(cue.end).toFixed(3) : '';
      const sig = `${cue.id || ''}|${formatted}|${enableChunkMarkup ? 1 : 0}|${enableRhythmMarkup ? 1 : 0}|${chunkKey}|${enableRhythmMarkup ? `${cueStartKey}:${cueEndKey}` : ''}`;

      if (sig !== this._renderedPrimarySignature) {
        this._renderedPrimarySignature = sig;
        this._clearActiveBeat();
        this._renderedPrimaryChunks = chunks;

        const tokens = mapChunksToTokens(formatted, chunks);
        const timings = enableRhythmMarkup
          ? estimateWordTimings(cue, tokens, { useChunkPromotion: enableChunkMarkup })
          : [];
        const stressByTokenIdx = new Map();
        for (const item of timings) {
          stressByTokenIdx.set(item.tokenIndex, item.stress);
        }

        this._renderedTokens = tokens;
        this._renderedTokenEls = new Array(tokens.length).fill(null);
        this._rhythmTimings = timings;

        layer.textEl.textContent = '';
        this._hoveredWordEl = null;
        const frag = document.createDocumentFragment();
        for (let ti = 0; ti < tokens.length; ti++) {
          const tok = tokens[ti];
          if (tok.isWord || tok.isChunkMember) {
            const span = document.createElement('span');
            const classes = ['dlp-tok'];
            if (tok.isChunkMember) {
              classes.push('is-chunk-member');
              if (tok.chunkIndex >= 0) {
                const prev = ti > 0 ? tokens[ti - 1] : null;
                const next = ti + 1 < tokens.length ? tokens[ti + 1] : null;
                if (prev && prev.isChunkMember && prev.chunkIndex === tok.chunkIndex && !prev.text.includes('\n')) {
                  classes.push('is-chunk-join-left');
                }
                if (next && next.isChunkMember && next.chunkIndex === tok.chunkIndex && !next.text.includes('\n')) {
                  classes.push('is-chunk-join-right');
                }
              }
            }
            if (enableRhythmMarkup && tok.isWord) {
              classes.push('is-rhythm-word');
              const stress = stressByTokenIdx.get(ti) || 'secondary';
              classes.push(`is-stress-${stress}`);
            }
            span.className = classes.join(' ');
            span.textContent = tok.text;
            if (tok.isWord) {
              span.dataset.word = tok.text;
              span.dataset.wordIdx = String(tok.wordIdx);
            }
            if (tok.isChunkMember && tok.chunkIndex >= 0) {
              span.dataset.chunkIdx = String(tok.chunkIndex);
            }
            this._renderedTokenEls[ti] = span;
            frag.appendChild(span);
          } else {
            frag.appendChild(document.createTextNode(tok.text));
          }
        }
        layer.textEl.appendChild(frag);
        // Restore active chunk highlight across DOM rebuilds (e.g. toggling Rhythm ON/OFF while hovering)
        if (!this._activeWordMode && this._activeChunkIdx >= 0 && this._popup?.isVisible()) {
          if (this._renderedPrimaryChunks[this._activeChunkIdx]) {
            const spans = layer.textEl.querySelectorAll(
              `.dlp-tok[data-chunk-idx="${this._activeChunkIdx}"]`
            );
            for (const s of spans) {
              s.classList.add('is-hover-active');
            }
          } else {
            this._activeChunkIdx = -1;
            this._popup.hide();
          }
        }
        if (enableRhythmMarkup) {
          this._updateActiveBeatAtTime(this._lastPlaybackTime);
        }
      }
    } else {
      if (slot === 'primary') {
        this._renderedPrimarySignature = '';
        this._renderedPrimaryChunks = [];
        this._renderedTokens = [];
        this._renderedTokenEls = [];
        this._rhythmTimings = [];
        this._clearActiveBeat();
      }
      layer.textEl.textContent = formatted;
    }

    layer.textEl.classList.toggle('is-single', cfg.lineWrap === 'single');
    layer.textEl.classList.toggle('is-multi', cfg.lineWrap !== 'single');

    const basePx = Math.max(18, Math.min(34, Math.round(window.innerWidth * 0.022)));
    const fontPx = Math.round(basePx * cfg.scale * 10) / 10;
    const weight = WEIGHT_MAP[cfg.weightLevel] || 500;
    const shadow = SHADOW_MAP[cfg.shadowLevel] ?? SHADOW_MAP[2];
    const alpha = Math.max(0, Math.min(1, cfg.bgOpacity / 100));

    layer.textEl.style.fontSize = `${fontPx}px`;
    layer.textEl.style.color = cfg.color;
    layer.textEl.style.fontWeight = String(weight);
    layer.textEl.style.textShadow = shadow;
    layer.textEl.style.backgroundColor = alpha > 0 ? `rgba(10, 12, 14, ${alpha})` : 'transparent';
    layer.textEl.style.padding = alpha > 0 ? '4px 12px' : '0 4px';
  }

  destroy() {
    this.dismissHover({ resume: false });
    window.removeEventListener('keydown', this._boundKeyDown, true);
    window.removeEventListener('keyup', this._boundKeyUp, true);
  }
}
