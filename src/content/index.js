// Main ISOLATED-world orchestrator wiring settings, subtitle adapter,
// content clock, hotkeys, in-page Shadow DOM overlay, and Chrome Side Panel messaging.

import { cueIndexAt } from '../core/subtitles.js';
import { targetCue } from '../core/playback.js';
import { t } from '../core/i18n.js';
import {
  CHUNK_MIN_BATCH_INTERVAL_MS,
  CHUNK_PRIORITY_TIMEOUT_MS,
  buildChunkHighlightsPayload,
  computeChunkSourceStats,
  filterChunksBySettings,
  isEnglishSubtitleTrack,
  mergeAiChunksWithUserChunks,
  planSlidingWindowBatch,
  promoteWordLookupToCueChunks,
  reconcileShiftedChunkCache,
  removeChunkFromCueChunks,
} from '../core/chunk-engine.js';
import { lookupFallbackChunks, lookupFallbackWord } from '../core/chunk-fallback-dict.js';
import { NetflixClock } from '../netflix/clock.js';
import { NetflixSubtitleAdapter } from '../netflix/adapter.js';
import { SettingsStore, formatKeyCode } from '../storage/settings.js';
import {
  extractEpisodeKey,
  loadEpisodeAiSync,
  removeEpisodeAiSync,
  saveEpisodeAiSync,
} from '../storage/ai-sync-cache.js';
import {
  buildChunkCacheKey,
  clearAllChunkCache,
  clearEpisodeChunkCache,
  loadEpisodeChunkCache,
  saveEpisodeChunkCache,
} from '../storage/chunk-cache.js';
import {
  BOOKMARKS_STORAGE_KEY,
  BOOKMARK_CLIP_STOP_TAIL_SEC,
  buildBookmarkClips,
  createBookmarkClipTracker,
  cueBookmarkKey,
  loadEpisodeBookmarks,
  resolveBookmarkSeekTarget,
  saveEpisodeBookmarks,
  shouldCancelBookmarkClipOnSeek,
  stepBookmarkClipTracker,
} from '../storage/bookmarks.js';
import { HotkeyManager } from './hotkeys.js';

const PLAYBACK_PATH_RE = /(?:^|\/)(?:play|watch)(?:\/|$)/i;
const SUBTITLE_REPLAY_STOP_TAIL_SEC = 0.025;
const CHUNK_API_DELAY_COOLDOWN_MS = 120000;
const CHUNK_SERVER_COOLDOWN_MS = 60000;
const WORD_LOOKUP_FAIL_COOLDOWN_MS = 15000;
const CHUNK_PROMPT_SETTLE_MS = 400;

/**
 * Stable, URL-independent subtitle track key for persistent chunk caching.
 * Never embeds ephemeral signed timedtext URLs (`track.id`), guaranteeing 100% cache hits
 * across reloads and new Netflix sessions.
 */
function getStableChunkTrackKey(track) {
  const lang = String(track?.language || '').trim().toLowerCase();
  if (lang === 'en' || lang.startsWith('en-') || lang.startsWith('en_') || lang === 'eng') {
    return 'en';
  }
  if (lang) {
    return lang.replace(/[^a-z0-9_-]/g, '').slice(0, 32) || 'primary';
  }
  const label = String(track?.label || '').trim().toLowerCase();
  if (/\benglish\b|영어/i.test(label)) {
    return 'en';
  }
  return 'primary';
}

function isPlaybackRoute() {
  return PLAYBACK_PATH_RE.test(location.pathname);
}

function log(...args) {
  console.info('[DLP]', ...args);
}

function safeRuntimeSend(message) {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      const p = chrome.runtime.sendMessage(message);
      if (p && typeof p.catch === 'function') {
        p.catch(() => {});
      }
    }
  } catch {
    // Side panel may be closed
  }
}

class NetflixLanguagePlayerApp {
  constructor() {
    this.settings = new SettingsStore();
    this.clock = new NetflixClock();
    this.adapter = new NetflixSubtitleAdapter({
      clock: this.clock,
      log,
    });
    this.hotkeys = new HotkeyManager({
      getHotkeys: () => this.settings.get().hotkeys,
      isActive: () => this.isPlaybackActive() && this.isEnabled(),
      onAction: (action) => this.handleHotkeyAction(action),
    });

    this.ui = null;
    this._lastEnabled = true;
    this._lastAiSyncEnabled = false;
    this._lastTrackLangSig = '';
    this._lastHiddenSig = '';
    this._anchoredCueId = null;
    this._anchoredCueStart = 0;
    this._anchoredCueEnd = 0;
    this._anchorSetAt = 0;
    this._anchorExpiry = 0;
    this._anchorSettled = false;
    this._clipPlaySeq = 0;
    this._activeClipStop = null;
    this._lastFinishedBookmarkClip = null;
    this._lastFinishedSubtitleReplay = null;
    this._rhythmRepeatCue = null;
    this._rhythmRepeatSetAt = 0;
    this._rhythmRepeatLanded = false;
    this._rhythmTrackSig = '';
    this._rhythmPrimaryIsEnglish = true;
    this._bookmarkFilterActive = false;
    this._starredKeys = new Set();
    this._lastPushedPrimaryIndex = -2;
    this._lastPushedPaused = null;
    this._lastPushedTimeAt = 0;
    this._lastHydratedGeneration = -1;
    this._rafId = 0;
    this._lastPathname = location.pathname;
    this._lastEpisodeKey = extractEpisodeKey(location.pathname);
    this._routeTimer = null;

    // AI Chunk sliding-window pipeline, rewatch prompt & hover interaction state
    this._chunkCache = new Map(); // cueId -> { source: 'ai' | 'fallback', chunks }
    this._chunkRevision = 0;
    this._lastPushedChunkCueSig = '';
    this._chunkHydratedKey = '';
    this._chunkHydratedCount = 0;
    this._chunkHydratingPromise = null;
    this._chunkPromptActiveKey = '';
    this._chunkPromptSettleTimer = null;
    this._chunkPromptPlayGuard = null;
    this._chunkPromptedKeys = new Set();
    this._chunkReadOnlyKeys = new Set();
    this._chunkContinueKeys = new Set();
    this._chunkRunSeq = 0;
    this._chunkInFlight = false;
    this._chunkLastBatchAt = 0;
    this._chunkPacingTimer = null;
    this._chunkQuotaStopped = false;
    this._chunkAuthError = false;
    this._chunkConsecutive429 = 0;
    this._chunkConsecutive5xx = 0;
    this._chunkServerCooldownUntil = 0;
    this._wordMeaningCache = new Map();
    this._wordMeaningInFlight = new Map();
    this._wordLookupFailedUntil = new Map();
    this._chunkProgress = { active: false, analyzed: 0, total: 0, message: '' };
    this._chunkNotice = null;
    this._chunkNoticeTimer = null;
    this._chunkApiDelayCooldownByEpisode = new Map();
    this._chunkMissingKeyNotified = false;
    this._lastChunkEnabled = false;
    this._lastChunkApiSig = '';
    this._lastChunkFilterSig = '';
    this._lastChunkCheckIdx = -2;
    this._hoverPausedByChunk = false;
  }

  isEnabled() {
    return this.settings.get().enabled !== false;
  }

  isPlaybackActive() {
    return isPlaybackRoute() && Boolean(this.clock.getVideo());
  }

  async init() {
    await this.settings.load();
    const initialSettings = this.settings.get();
    this._lastEnabled = this.isEnabled();
    this._lastAiSyncEnabled = Boolean(initialSettings.aiSync?.enabled);
    this._lastTrackLangSig = `${initialSettings.primary?.language || ''}|${initialSettings.secondary?.language || ''}`;
    this._lastHiddenSig = `${initialSettings.primary?.hidden ? '1' : '0'}|${initialSettings.secondary?.hidden ? '1' : '0'}`;
    this._lastChunkEnabled = Boolean(initialSettings.chunkEnabled);
    this._lastChunkApiSig = this._getChunkApiSignature(initialSettings);
    this._lastChunkFilterSig = this._getChunkFilterSignature(initialSettings);
    this.adapter.setNativeSuppression(this._lastEnabled);
    this.adapter.setAiSyncEnabled(this._lastAiSyncEnabled);
    this._syncPreferencesToAdapter();

    this.clock.start();
    this.adapter.start();
    this.hotkeys.attach(window);
    this._bindSidePanelMessages();

    // Clear rapid-step anchor & cancel active clip only on real user seeks or out-of-clip jumps
    this.clock.onUserSeek((seekEvent) => {
      const now = Date.now();
      const targetTime =
        seekEvent && typeof seekEvent.targetTime === 'number' ? seekEvent.targetTime : null;
      const isOwnTimelineSnap =
        Boolean(seekEvent && seekEvent.owner === 'timeline') &&
        Boolean(this._anchoredCueId) &&
        now - this._anchorSetAt <= 2500 &&
        targetTime !== null &&
        targetTime >= this._anchoredCueStart - 5.0 &&
        targetTime <= this._anchoredCueStart + 1.5;

      if (!isOwnTimelineSnap) {
        this._clearSeekAnchor();
        this._rhythmRepeatCue = null;
        this._rhythmRepeatLanded = false;
        if (this.ui && typeof this.ui.dismissHover === 'function') {
          this.ui.dismissHover({ resume: false });
        }
        this._hoverPausedByChunk = false;
      }
      if (this.settings.get().chunkEnabled && this.isPlaybackActive()) {
        this._abortChunkPipeline();
        this._lastChunkCheckIdx = -2;
        setTimeout(() => this._maybeRunChunkPipeline(), 120);
      }
      if (this._activeClipStop && shouldCancelBookmarkClipOnSeek(this._activeClipStop, seekEvent)) {
        this._cancelBookmarkClipPlayback();
        return;
      }
      if (this._lastFinishedBookmarkClip) {
        const finishedGuard = {
          start: this._lastFinishedBookmarkClip.start,
          stopAt: this._lastFinishedBookmarkClip.end + BOOKMARK_CLIP_STOP_TAIL_SEC,
        };
        if (shouldCancelBookmarkClipOnSeek(finishedGuard, seekEvent)) {
          this._lastFinishedBookmarkClip = null;
        }
      }
      if (this._lastFinishedSubtitleReplay) {
        const finishedGuard = {
          start: this._lastFinishedSubtitleReplay.start,
          stopAt: this._lastFinishedSubtitleReplay.end,
        };
        if (shouldCancelBookmarkClipOnSeek(finishedGuard, seekEvent)) {
          this._lastFinishedSubtitleReplay = null;
        }
      }
    });

    this.settings.subscribe((nextSettings) => {
      const nextEnabled = nextSettings.enabled !== false;
      const enabledChanged = nextEnabled !== this._lastEnabled;
      if (enabledChanged) {
        this._lastEnabled = nextEnabled;
        this.adapter.setNativeSuppression(nextEnabled);
        if (this.ui && this.isPlaybackActive() && typeof this.ui.showToast === 'function') {
          this.ui.showToast(nextEnabled ? 'Language Player ON' : 'Language Player OFF');
        }
        log(`Extension toggled ${nextEnabled ? 'ON' : 'OFF'}`);
      }

      const nextAiSyncEnabled = Boolean(nextSettings.aiSync?.enabled);
      const nextTrackLangSig = `${nextSettings.primary?.language || ''}|${nextSettings.secondary?.language || ''}`;
      const nextHiddenSig = `${nextSettings.primary?.hidden ? '1' : '0'}|${nextSettings.secondary?.hidden ? '1' : '0'}`;
      const aiSyncEnabledChanged = nextAiSyncEnabled !== this._lastAiSyncEnabled;
      const trackLangChanged = nextTrackLangSig !== this._lastTrackLangSig;
      const hiddenChanged = nextHiddenSig !== this._lastHiddenSig;
      this._lastAiSyncEnabled = nextAiSyncEnabled;
      this._lastTrackLangSig = nextTrackLangSig;
      this._lastHiddenSig = nextHiddenSig;

      const nextChunkEnabled = Boolean(nextSettings.chunkEnabled);
      const nextChunkApiSig = this._getChunkApiSignature(nextSettings);
      const nextChunkFilterSig = this._getChunkFilterSignature(nextSettings);
      const chunkToggled = nextChunkEnabled !== this._lastChunkEnabled;
      const chunkApiChanged = nextChunkApiSig !== this._lastChunkApiSig;
      const chunkFilterChanged = nextChunkFilterSig !== this._lastChunkFilterSig;
      this._lastChunkEnabled = nextChunkEnabled;
      this._lastChunkApiSig = nextChunkApiSig;
      this._lastChunkFilterSig = nextChunkFilterSig;

      if (chunkFilterChanged) {
        // 0ms client-side filter update — zero API calls, instant overlay + side panel sync
        this._chunkRevision += 1;
        if (this.ui && typeof this.ui.refreshChunks === 'function') {
          this.ui.refreshChunks({ force: true });
        }
      }

      if (chunkApiChanged) {
        this._chunkAuthError = false;
        this._chunkQuotaStopped = false;
        this._chunkConsecutive429 = 0;
        this._chunkConsecutive5xx = 0;
        this._chunkServerCooldownUntil = 0;
        this._chunkMissingKeyNotified = false;
        this._wordMeaningCache.clear();
        this._wordMeaningInFlight.clear();
        this._wordLookupFailedUntil.clear();
        this._clearChunkNotice({ onlyTransient: false });
        this._abortChunkPipeline();
        // Model-independent cache: keep persisted AI/user chunks intact, drop only local fallback entries
        let droppedFallback = false;
        for (const [cid, entry] of this._chunkCache.entries()) {
          if (entry && entry.source === 'fallback') {
            this._chunkCache.delete(cid);
            droppedFallback = true;
          }
        }
        if (droppedFallback) {
          this._chunkRevision += 1;
          if (this.ui && typeof this.ui.refreshChunks === 'function') {
            this.ui.refreshChunks({ force: false });
          }
        }
      }

      if (chunkToggled) {
        if (!nextChunkEnabled) {
          this._cancelChunkPromptSettle();
          this._dismissChunkCachePromptIfOpen();
          this._abortChunkPipeline();
          this._setChunkProgress({ active: false, analyzed: 0, total: 0, message: '' });
          if (this.ui && typeof this.ui.dismissHover === 'function') {
            this.ui.dismissHover({ resume: false });
          }
          this._hoverPausedByChunk = false;
        }
        if (this.ui && this.isPlaybackActive() && typeof this.ui.showToast === 'function') {
          this.ui.showToast(
            nextChunkEnabled
              ? t('toastChunkOn', undefined, 'AI Chunk Mode ON')
              : t('toastChunkOff', undefined, 'AI Chunk Mode OFF')
          );
        }
      }

      this.adapter.setAiSyncEnabled(nextAiSyncEnabled);
      if (trackLangChanged) {
        this._syncPreferencesToAdapter();
      }
      this._syncUi();
      if (nextChunkEnabled && (chunkToggled || chunkApiChanged)) {
        this._lastChunkCheckIdx = -2;
        this._maybeRunChunkPipeline({ force: true });
      }
      // Skip full cue-snapshot IPC to Side Panel on pure style/rhythm slider drags (zero drag jank)
      if (
        enabledChanged ||
        aiSyncEnabledChanged ||
        trackLangChanged ||
        hiddenChanged ||
        chunkToggled ||
        chunkApiChanged ||
        chunkFilterChanged
      ) {
        this._pushStateToSidePanel();
      }
    });

    this.adapter.subscribe((state) => {
      this._clearSeekAnchor();
      this._rhythmTrackSig = '';
      // Sync pathname immediately when cues arrive so a delayed _routeTimer tick never cancels a fresh modal
      const currentEpKey = extractEpisodeKey(location.pathname);
      const episodeChanged = currentEpKey !== this._lastEpisodeKey;
      if (location.pathname !== this._lastPathname) {
        this._lastPathname = location.pathname;
      }

      if (state.generation !== this._lastHydratedGeneration && isPlaybackRoute()) {
        this._lastHydratedGeneration = state.generation;
        this._cancelBookmarkClipPlayback();
        if (episodeChanged) {
          this._lastEpisodeKey = currentEpKey;
          this._resetChunkStateForEpisode({ episodeChanged: true });
        } else {
          // Same-episode generation bump: keep open rewatch modal & episode prompt state intact
          this._abortChunkPipeline();
        }
        this._restoreCachedAiSyncForCurrentRoute();
        this._loadBookmarksForCurrentRoute();
      } else if (episodeChanged && isPlaybackRoute()) {
        this._lastEpisodeKey = currentEpKey;
        this._resetChunkStateForEpisode({ episodeChanged: true });
      }

      this._syncUi();
      if (state.primary?.cues?.length > 0 && this._chunkCache.size > 0) {
        const migrated = reconcileShiftedChunkCache(state.primary.cues, this._chunkCache);
        if (migrated > 0) {
          this._chunkRevision += 1;
          this._persistCurrentChunkCache();
          if (this.ui && typeof this.ui.refreshChunks === 'function') {
            this.ui.refreshChunks({ force: false });
          }
        }
      }
      if (this.settings.get().chunkEnabled && state.primary?.cues?.length > 0) {
        this._maybeRunChunkPipeline();
      }
      this._pushStateToSidePanel();
    });

    this.clock.onVideoChange(() => {
      this._syncUi();
      if (this.settings.get().chunkEnabled && this.isPlaybackActive()) {
        this._maybeRunChunkPipeline();
      }
      this._pushStateToSidePanel();
    });

    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'local' || !changes[BOOKMARKS_STORAGE_KEY]) return;
        const epKey = extractEpisodeKey(location.pathname);
        if (!epKey) return;
        const map = changes[BOOKMARKS_STORAGE_KEY].newValue;
        const entry = map && typeof map === 'object' ? map[epKey] : null;
        this._starredKeys = new Set(
          entry && Array.isArray(entry.keys)
            ? entry.keys.filter((k) => typeof k === 'string' && k.length > 0)
            : []
        );
        if (this._starredKeys.size === 0 && this._bookmarkFilterActive) {
          this._bookmarkFilterActive = false;
          this._cancelBookmarkClipPlayback();
          this._pushStateToSidePanel();
        }
      });
    }

    await this._mountUiIfAvailable();
    await this._restoreCachedAiSyncForCurrentRoute();
    await this._loadBookmarksForCurrentRoute();

    this._routeTimer = setInterval(() => this._checkRoute(), 500);
    this._startTickLoop();

    // Push current state & re-trigger chunk pipeline whenever returning to this Netflix tab
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        this._pushStateToSidePanel();
        if (this.settings.get().chunkEnabled && this.isPlaybackActive()) {
          this._maybeRunChunkPipeline();
        }
      }
    });

    this._pushStateToSidePanel();
    log('Language Player for Netflix initialized');
  }

  _buildSidePanelSnapshot() {
    const adapterState = this.adapter.getState();
    const currentTime = this.clock.getTime();
    const primaryCues = adapterState.primary.cues || [];
    const primaryIndex = cueIndexAt(primaryCues, currentTime);
    const chunkEnabled = Boolean(this.settings.get().chunkEnabled);

    const activeChunkNotice =
      this._chunkNotice &&
      (!this._chunkNotice.expiresAt || this._chunkNotice.expiresAt > Date.now())
        ? this._chunkNotice
        : null;

    const chunkStats = chunkEnabled
      ? computeChunkSourceStats(primaryCues, this._chunkCache)
      : {
          aiCount: 0,
          localCount: 0,
          analyzedCount: 0,
          totalCues: primaryCues.length,
          aiPct: 0,
          localPct: 0,
        };

    const chunkHighlights = chunkEnabled
      ? buildChunkHighlightsPayload(primaryCues, this._chunkCache, this.settings.get().chunkFilter)
      : {};

    return {
      ok: true,
      pathname: location.pathname,
      playbackActive: this.isPlaybackActive(),
      paused: this.clock.isPaused(),
      currentTime,
      primaryIndex,
      dragSlot: this.ui ? this.ui.getDragMode() : null,
      bookmarkFilterActive: this._bookmarkFilterActive,
      chunkState: {
        progress: this._chunkProgress,
        notice: activeChunkNotice,
        cachedCount: this._chunkCache.size,
        stats: chunkStats,
        highlights: chunkHighlights,
        revision: this._chunkRevision,
      },
      chunkStats,
      chunkHighlights,
      chunkRevision: this._chunkRevision,
      adapterState,
    };
  }

  _pushStateToSidePanel() {
    const adapterState = this.adapter.getState();
    const primary = adapterState.primary;
    const primaryCues = primary?.cues || [];
    const chunkEnabled = Boolean(this.settings.get().chunkEnabled);
    if (chunkEnabled && this._chunkCache.size > 0 && primaryCues.length > 0) {
      const cueSig = `${adapterState.generation}|${primary?.track?.id || ''}|${primaryCues.length}|${primaryCues[0]?.id || ''}|${primaryCues[primaryCues.length - 1]?.id || ''}`;
      if (cueSig !== this._lastPushedChunkCueSig) {
        this._lastPushedChunkCueSig = cueSig;
        this._chunkRevision += 1;
      }
    }
    safeRuntimeSend({
      type: 'DLP_STATE_UPDATE',
      ...this._buildSidePanelSnapshot(),
    });
  }

  _bindSidePanelMessages() {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.onMessage) return;

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || typeof message !== 'object') return;
      const safeSendResponse = (payload) => {
        try {
          sendResponse(payload);
        } catch {
          // Sender or message channel may already be closed
        }
      };

      if (message.type === 'DLP_GET_STATE') {
        safeSendResponse(this._buildSidePanelSnapshot());
        return;
      }

      if (message.type === 'DLP_SEEK_CUE' && message.cue) {
        this.seekToCue(message.cue);
        safeSendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_PLAY_BOOKMARK_CLIP' && message.clip) {
        this.playBookmarkClip(message.clip);
        safeSendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_SET_BOOKMARK_FILTER') {
        const next = Boolean(message.active);
        if (this._bookmarkFilterActive !== next) {
          this._bookmarkFilterActive = next;
          this._clearSeekAnchor();
          if (!next) {
            this._rhythmRepeatCue = null;
            this._rhythmRepeatLanded = false;
            this._cancelBookmarkClipPlayback();
          }
          this._pushStateToSidePanel();
        }
        safeSendResponse({ ok: true, bookmarkFilterActive: this._bookmarkFilterActive });
        return;
      }

      if (message.type === 'DLP_HOTKEY_ACTION' && typeof message.action === 'string') {
        if (this.isPlaybackActive() && this.isEnabled()) {
          this.handleHotkeyAction(message.action);
        }
        safeSendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_TOGGLE_PLAY_PAUSE') {
        if (this.isPlaybackActive() && this.isEnabled()) {
          this.handleTogglePlayPause();
        }
        safeSendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_MODIFIER_KEY') {
        if (
          this.isPlaybackActive() &&
          this.isEnabled() &&
          this.ui &&
          typeof this.ui.handleExternalModifierKey === 'function'
        ) {
          this.ui.handleExternalModifierKey({
            phase: message.phase === 'up' ? 'up' : 'down',
            key: String(message.key || ''),
            altKey: Boolean(message.altKey),
            shiftKey: Boolean(message.shiftKey),
            ctrlKey: Boolean(message.ctrlKey),
            metaKey: Boolean(message.metaKey),
          });
        }
        safeSendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_SYNC_CUE' && message.cue) {
        this.syncToCue(message.cue);
        safeSendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_RESET_SYNC') {
        this.resetSync();
        safeSendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_TOGGLE_DRAG') {
        const slot = message.slot;
        if ((slot === 'primary' || slot === 'secondary') && this.settings.get()[slot]?.hidden) {
          const label =
            slot === 'primary'
              ? t('slotPrimary', undefined, 'Primary')
              : t('slotSecondary', undefined, 'Secondary');
          if (this.ui && typeof this.ui.showToast === 'function') {
            this.ui.showToast(
              t(
                'toastDragBlockedHidden',
                [label],
                `${label} is hidden and cannot be moved. Unhide subtitles first.`
              )
            );
          }
          const dragSlot = this.ui ? this.ui.getDragMode() : null;
          safeSendResponse({ ok: true, dragSlot });
          return;
        }
        const dragSlot = this.ui ? this.ui.toggleDragMode(slot) : null;
        this._pushStateToSidePanel();
        safeSendResponse({ ok: true, dragSlot });
        return;
      }

      if (message.type === 'DLP_SET_RECORDING') {
        this.hotkeys.setRecording(Boolean(message.recording));
        safeSendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_SHOW_TOAST' && typeof message.message === 'string') {
        if (this.ui && typeof this.ui.showToast === 'function') {
          this.ui.showToast(message.message);
        }
        safeSendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_REFOCUS_PLAYER') {
        this._focusVideoPlayer();
        safeSendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_GET_AI_CONTEXT') {
        safeSendResponse({
          ok: true,
          playbackActive: this.isPlaybackActive(),
          paused: this.clock.isPaused(),
          currentTime: this.clock.getTime(),
          baseCues: this.adapter.getBasePrimaryCues(),
        });
        return;
      }

      if (message.type === 'DLP_AI_SYNC_STATUS') {
        this.adapter.setAiSyncStatus({
          status: message.status,
          message: message.message || '',
          error: message.error || '',
        });
        if (message.status === 'error' && message.error && this.ui) {
          this.ui.showToast(t('toastAiSyncFail', [message.error], `AI Sync failed: ${message.error}`));
        }
        safeSendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_CONTINUE_CHUNK_ANALYSIS') {
        (async () => {
          try {
            const s = this.settings.get();
            const primary = this.adapter.getState().primary;
            if (
              !s.enabled ||
              !s.chunkEnabled ||
              !this.isPlaybackActive() ||
              !primary?.cues?.length ||
              !isEnglishSubtitleTrack(primary.track, primary.cues)
            ) {
              safeSendResponse({ ok: false });
              return;
            }
            const hydrateKey = this._getCurrentChunkHydrateKey();
            this._cancelChunkPromptSettle();
            this._dismissChunkCachePromptIfOpen();
            this._abortChunkPipeline();
            if (hydrateKey) {
              this._chunkReadOnlyKeys.delete(hydrateKey);
              this._chunkContinueKeys.add(hydrateKey);
              this._chunkPromptedKeys.add(hydrateKey);
            }
            this._chunkAuthError = false;
            this._chunkQuotaStopped = false;
            this._chunkConsecutive429 = 0;
            this._chunkConsecutive5xx = 0;
            this._chunkServerCooldownUntil = 0;
            this._chunkMissingKeyNotified = false;
            // Drop only local fallback entries so AI/user cache stays 100% intact
            for (const [cid, entry] of this._chunkCache.entries()) {
              if (entry && entry.source === 'fallback') {
                this._chunkCache.delete(cid);
              }
            }
            this._chunkRevision += 1;
            this._lastChunkCheckIdx = -2;
            this._clearChunkNotice({ onlyTransient: false });
            if (this.ui && typeof this.ui.refreshChunks === 'function') {
              this.ui.refreshChunks({ force: false });
            }
            this._pushStateToSidePanel();
            this._maybeRunChunkPipeline({ force: true, forceGenerate: true });
            safeSendResponse({ ok: true });
          } catch (err) {
            safeSendResponse({
              ok: false,
              error: String(err && err.message ? err.message : err),
            });
          }
        })();
        return true;
      }

      if (message.type === 'DLP_REANALYZE_CURRENT_EPISODE') {
        (async () => {
          try {
            const s = this.settings.get();
            const primary = this.adapter.getState().primary;
            if (
              !s.enabled ||
              !s.chunkEnabled ||
              !this.isPlaybackActive() ||
              !primary?.cues?.length ||
              !isEnglishSubtitleTrack(primary.track, primary.cues)
            ) {
              safeSendResponse({ ok: false });
              return;
            }
            const hydrateKey = this._getCurrentChunkHydrateKey();
            this._cancelChunkPromptSettle();
            this._dismissChunkCachePromptIfOpen();
            this._abortChunkPipeline();
            await clearEpisodeChunkCache(location.pathname);
            this._chunkCache.clear();
            this._chunkRevision += 1;
            this._lastPushedChunkCueSig = '';
            if (hydrateKey) {
              this._chunkHydratedKey = hydrateKey;
              this._chunkHydratedCount = 0;
              this._chunkReadOnlyKeys.delete(hydrateKey);
              this._chunkContinueKeys.add(hydrateKey);
              this._chunkPromptedKeys.add(hydrateKey);
            }
            this._chunkAuthError = false;
            this._chunkQuotaStopped = false;
            this._chunkConsecutive429 = 0;
            this._chunkConsecutive5xx = 0;
            this._chunkServerCooldownUntil = 0;
            this._chunkMissingKeyNotified = false;
            this._wordMeaningCache.clear();
            this._wordMeaningInFlight.clear();
            this._wordLookupFailedUntil.clear();
            this._lastChunkCheckIdx = -2;
            this._clearChunkNotice({ onlyTransient: false });
            this._setChunkProgress({ active: false, analyzed: 0, total: 0, message: '' });
            if (this.ui && typeof this.ui.refreshChunks === 'function') {
              this.ui.refreshChunks({ force: true });
            }
            this._pushStateToSidePanel();
            this._maybeRunChunkPipeline({ force: true, forceGenerate: true });
            safeSendResponse({ ok: true });
          } catch (err) {
            safeSendResponse({
              ok: false,
              error: String(err && err.message ? err.message : err),
            });
          }
        })();
        return true;
      }

      if (message.type === 'DLP_CLEAR_CHUNK_CACHE') {
        (async () => {
          try {
            this._cancelChunkPromptSettle();
            this._dismissChunkCachePromptIfOpen();
            this._abortChunkPipeline();
            await clearAllChunkCache();
            this._chunkCache.clear();
            this._chunkRevision += 1;
            this._lastPushedChunkCueSig = '';
            this._chunkHydratedKey = '';
            this._chunkHydratedCount = 0;
            this._chunkPromptedKeys.clear();
            this._chunkContinueKeys.clear();
            this._chunkQuotaStopped = false;
            this._chunkAuthError = false;
            this._chunkConsecutive429 = 0;
            this._chunkConsecutive5xx = 0;
            this._chunkServerCooldownUntil = 0;
            this._chunkMissingKeyNotified = false;
            this._wordMeaningCache.clear();
            this._wordMeaningInFlight.clear();
            this._wordLookupFailedUntil.clear();
            this._lastChunkCheckIdx = -2;
            this._clearChunkNotice({ onlyTransient: false });
            this._setChunkProgress({ active: false, analyzed: 0, total: 0, message: '' });
            if (this.ui && typeof this.ui.refreshChunks === 'function') {
              this.ui.refreshChunks({ force: true });
            }
            const s = this.settings.get();
            const hydrateKey = this._getCurrentChunkHydrateKey();
            const allowAutoRegen =
              s.chunkEnabled &&
              this.isPlaybackActive() &&
              s.chunkApi?.autoPreprocess !== false &&
              (!hydrateKey || !this._chunkReadOnlyKeys.has(hydrateKey));
            if (allowAutoRegen) {
              this._maybeRunChunkPipeline({ force: true });
            }
            this._pushStateToSidePanel();
            safeSendResponse({ ok: true });
          } catch (err) {
            safeSendResponse({
              ok: false,
              error: String(err && err.message ? err.message : err),
            });
          }
        })();
        return true;
      }

      if (message.type === 'DLP_APPLY_AI_SYNC') {
        try {
          const result = {
            startOffset: message.startOffset,
            endOffset: message.endOffset,
            matchedCount: message.matchedCount,
            model: message.model,
          };
          this.adapter.applyAiSyncResult(result, { forceEnable: true });
          saveEpisodeAiSync(location.pathname, result).catch(() => {});
          const sStr = this._formatOffset(message.startOffset || 0);
          if (this.ui) {
            this.ui.showToast(t('toastAiSyncDone', [sStr], `AI Auto-Sync complete · Saved (${sStr})`));
          }
          safeSendResponse({ ok: true });
        } catch (err) {
          safeSendResponse({
            ok: false,
            error: String(err && err.message ? err.message : err),
          });
        }
      }
    });
  }

  async _openSidePanel() {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'DLP_TOGGLE_SIDE_PANEL' });
      if (!res || !res.ok) {
        log('Side panel toggle rejected:', res?.error || 'unknown');
        if (this.ui) {
          const shortcut = typeof res?.shortcut === 'string' ? res.shortcut.trim() : '';
          this.ui.showToast(
            shortcut
              ? t('toastOpenSidePanelShortcut', [shortcut], `Open Side Panel with shortcut (${shortcut})`)
              : t(
                  'toastOpenSidePanelMenu',
                  undefined,
                  'Open via Chrome Side Panel menu or chrome://extensions/shortcuts'
                )
          );
        }
      }
    } catch (err) {
      const msg = String(err && err.message ? err.message : err);
      log('Side panel toggle error:', msg);
      if (this.ui) {
        const isInvalidated = /context invalidated/i.test(msg);
        this.ui.showToast(
          isInvalidated
            ? t('toastExtReloaded', undefined, 'Extension was reloaded. Please refresh this page.')
            : t(
                'toastOpenSidePanelFallback',
                undefined,
                'Open via Chrome Side Panel menu or extension shortcut'
              )
        );
      }
    }
  }

  async _mountUiIfAvailable() {
    try {
      const uiMod = await import('../ui/app-ui.js');
      if (uiMod && typeof uiMod.createAppUI === 'function') {
        this.ui = uiMod.createAppUI({
          settings: this.settings,
          onOpenSidePanel: () => this._openSidePanel(),
          onToggleChunk: (nextEnabled) => {
            this.settings.update({ chunkEnabled: Boolean(nextEnabled) });
          },
          getCueChunks: (cueId) => this._getCueChunksForOverlay(cueId),
          onHoverPause: () => this._handleChunkHoverPause(),
          onHoverResume: () => this._handleChunkHoverResume(),
          onLookupWord: (payload) => this._handleChunkWordLookup(payload),
          onPromoteWord: (payload) => this._handleChunkPromoteWord(payload),
          onRemoveChunk: (payload) => this._handleChunkRemove(payload),
          onClearChunkCacheItem: (payload) => this._clearChunkCacheItem(payload),
          onOpenSearch: (payload) => this._handleChunkOpenSearch(payload),
          onReplayCue: (cue) => this.playSingleCueReplay(cue),
          onRestorePlayerFocus: () => this._focusVideoPlayer(),
        });
        this._syncUi();
        if (this.settings.get().chunkEnabled && this.isPlaybackActive()) {
          this._maybeRunChunkPipeline();
        }
        log('Shadow DOM overlay mounted');
      }
    } catch (err) {
      console.error('[DLP] UI mount failed:', err);
    }
  }

  _syncPreferencesToAdapter() {
    const s = this.settings.get();
    this.adapter.setPreferences({
      primary: s.primary.language,
      secondary: s.secondary.language,
    });
  }

  _syncUi() {
    if (!this.ui) return;
    this.ui.sync({
      playbackActive: this.isPlaybackActive(),
      settings: this.settings.get(),
      adapterState: this.adapter.getState(),
      currentTime: this.clock.getTime(),
    });
  }

  async _restoreCachedAiSyncForCurrentRoute() {
    const pathname = location.pathname;
    if (!isPlaybackRoute()) return;
    const cached = await loadEpisodeAiSync(pathname);
    if (!cached || location.pathname !== pathname) return;
    const current = this.adapter.getState().aiSync;
    if (
      current &&
      current.active &&
      current.startOffset === cached.startOffset &&
      current.endOffset === cached.endOffset
    ) {
      return;
    }
    this.adapter.applyAiSyncResult(cached, { forceEnable: false });
  }

  async _loadBookmarksForCurrentRoute() {
    const pathname = location.pathname;
    if (!isPlaybackRoute()) {
      this._starredKeys = new Set();
      return this._starredKeys;
    }
    const loaded = await loadEpisodeBookmarks(pathname);
    if (location.pathname !== pathname) return this._starredKeys;
    this._starredKeys = loaded;
    if (this._starredKeys.size === 0 && this._bookmarkFilterActive) {
      this._bookmarkFilterActive = false;
      this._cancelBookmarkClipPlayback();
      this._pushStateToSidePanel();
    }
    return this._starredKeys;
  }

  _clearSeekAnchor() {
    this._anchoredCueId = null;
    this._anchoredCueStart = 0;
    this._anchoredCueEnd = 0;
    this._anchorSetAt = 0;
    this._anchorExpiry = 0;
    this._anchorSettled = false;
  }

  _setSeekAnchor(cue, now = Date.now()) {
    if (!cue) {
      this._clearSeekAnchor();
      return;
    }
    this._anchoredCueId = cue.id || cue.cueId || null;
    this._anchoredCueStart = Number.isFinite(cue.start) ? cue.start : 0;
    this._anchoredCueEnd = Number.isFinite(cue.end) ? cue.end : this._anchoredCueStart;
    this._anchorSetAt = now;
    this._anchorExpiry = now + 2500;
    this._anchorSettled = false;
  }

  _resolveActiveSeekAnchor(primaryCues, time, now = Date.now()) {
    if (!this._anchoredCueId || now > this._anchorExpiry) return null;
    if (!this._anchorSettled) return this._anchoredCueId;
    const idx = cueIndexAt(primaryCues, time);
    const curCue = idx >= 0 ? primaryCues[idx] : null;
    if (curCue && curCue.id === this._anchoredCueId) {
      return this._anchoredCueId;
    }
    if (time >= this._anchoredCueStart - 0.5 && time <= this._anchoredCueEnd + 0.12) {
      return this._anchoredCueId;
    }
    this._clearSeekAnchor();
    return null;
  }

  _isPrimaryTrackEnglish(state) {
    const primary = state?.primary;
    const cues = primary?.cues || [];
    const sig = `${state?.generation || 0}|${primary?.track?.id || ''}|${primary?.track?.language || ''}|${cues.length}`;
    if (sig !== this._rhythmTrackSig) {
      this._rhythmTrackSig = sig;
      this._rhythmPrimaryIsEnglish =
        cues.length > 0 ? isEnglishSubtitleTrack(primary?.track, cues) : true;
    }
    return this._rhythmPrimaryIsEnglish;
  }

  _isRhythmRepeatReplayActive(currentTime, primaryCue) {
    if (this._activeClipStop) {
      if (this._activeClipStop.isSubtitleReplay) {
        return Boolean(primaryCue && primaryCue.id === this._activeClipStop.clipId);
      }
      return Boolean(
        this._activeClipStop.armed ||
          (currentTime >= this._activeClipStop.start - 0.5 &&
            currentTime <= this._activeClipStop.end + 0.5)
      );
    }

    const target = this._rhythmRepeatCue;
    if (!target) return false;

    const matchesCue =
      Boolean(primaryCue && primaryCue.id === target.id) ||
      (currentTime >= target.start - 0.25 && currentTime <= target.end + 0.15);

    if (!this._rhythmRepeatLanded) {
      if (matchesCue) {
        this._rhythmRepeatLanded = true;
        return true;
      }
      if (Date.now() - this._rhythmRepeatSetAt > 4000) {
        this._rhythmRepeatCue = null;
      }
      return false;
    }

    if (
      (primaryCue && primaryCue.id !== target.id) ||
      currentTime > target.end + 0.15 ||
      currentTime < target.start - 0.5
    ) {
      this._rhythmRepeatCue = null;
      this._rhythmRepeatLanded = false;
      return false;
    }
    return true;
  }

  _cancelBookmarkClipPlayback() {
    this._clipPlaySeq += 1;
    this._activeClipStop = null;
    this._lastFinishedBookmarkClip = null;
    this._lastFinishedSubtitleReplay = null;
  }

  _checkRoute() {
    if (location.pathname !== this._lastPathname) {
      const nextEpKey = extractEpisodeKey(location.pathname);
      const episodeChanged = nextEpKey !== this._lastEpisodeKey;
      this._lastPathname = location.pathname;
      this._lastEpisodeKey = nextEpKey;
      this._clearSeekAnchor();
      this._rhythmRepeatCue = null;
      this._rhythmRepeatLanded = false;
      this._rhythmTrackSig = '';
      this._bookmarkFilterActive = false;
      this._starredKeys = new Set();
      this._cancelBookmarkClipPlayback();
      this._resetChunkStateForEpisode({ episodeChanged });
      this._lastPushedPrimaryIndex = -2;
      this._lastPushedPaused = null;
      this._lastPushedTimeAt = 0;
      if (isPlaybackRoute()) {
        this.clock.requestSync();
      }
      this.adapter.requestSync();
      this._syncUi();
      this._restoreCachedAiSyncForCurrentRoute();
      this._loadBookmarksForCurrentRoute();
      if (this.settings.get().chunkEnabled && this.isPlaybackActive()) {
        this._maybeRunChunkPipeline();
      }
      this._pushStateToSidePanel();
    }
  }

  _startTickLoop() {
    const tick = () => {
      if (this.ui && this.isPlaybackActive() && this.isEnabled()) {
        const currentTime = this.clock.getTime();
        const state = this.adapter.getState();
        const primaryCues = state.primary.cues;
        const secondaryCues = state.secondary.cues;
        const pIdx = cueIndexAt(primaryCues, currentTime);
        const sIdx = cueIndexAt(secondaryCues, currentTime);
        const primaryCue = pIdx >= 0 ? primaryCues[pIdx] : null;
        const secondaryCue = sIdx >= 0 ? secondaryCues[sIdx] : null;
        const paused = this.clock.isPaused();
        const seeking = this.clock.isSeeking();
        const nowMs = Date.now();

        // Auto-release seek anchor once playback settles and moves past the anchored cue
        if (this._anchoredCueId && this._anchorSettled && !seeking) {
          if (
            (primaryCue && primaryCue.id !== this._anchoredCueId) ||
            currentTime > this._anchoredCueEnd + 0.12 ||
            currentTime < this._anchoredCueStart - 0.5
          ) {
            this._clearSeekAnchor();
          }
        }

        const primaryIsEnglish = this._isPrimaryTrackEnglish(state);
        const isRepeatReplay = this._isRhythmRepeatReplayActive(currentTime, primaryCue);
        const video = typeof this.clock.getVideo === 'function' ? this.clock.getVideo() : null;
        const playbackRate =
          video && Number.isFinite(video.playbackRate) && video.playbackRate > 0
            ? video.playbackRate
            : 1;

        this.ui.renderTime({
          currentTime,
          primaryCue,
          secondaryCue,
          primaryIndex: pIdx,
          primaryIsEnglish,
          isRepeatReplay,
          isReplayActive: Boolean(this._activeClipStop),
          playbackRate,
        });

        if (
          this.settings.get().chunkEnabled &&
          primaryCues.length > 0 &&
          pIdx >= 0 &&
          pIdx !== this._lastChunkCheckIdx
        ) {
          this._lastChunkCheckIdx = pIdx;
          this._maybeRunChunkPipeline();
        }

        if (this._activeClipStop) {
          const tracker = this._activeClipStop;
          const action = stepBookmarkClipTracker(tracker, {
            currentTime,
            paused,
            seeking,
            nowMs,
          });
          if (action === 'pause') {
            this._activeClipStop = null;
            this._clearSeekAnchor();
            if (tracker.isSubtitleReplay) {
              this._lastFinishedSubtitleReplay = {
                id: tracker.clipId,
                start: tracker.start,
                end: tracker.end,
                finishedAt: nowMs,
                sawPaused: paused,
              };
            } else {
              this._lastFinishedBookmarkClip = {
                id: tracker.clipId,
                start: tracker.start,
                end: tracker.end,
                startIndex: tracker.startIndex,
                endIndex: tracker.endIndex,
                finishedAt: nowMs,
                sawPaused: paused,
              };
            }
            this.clock.pause();
          } else if (action === 'resume') {
            this.clock.resume();
          } else if (action === 'cancel') {
            this._activeClipStop = null;
          }
        } else if (this._lastFinishedBookmarkClip) {
          if (paused) {
            this._lastFinishedBookmarkClip.sawPaused = true;
          } else if (
            this._lastFinishedBookmarkClip.sawPaused ||
            nowMs - this._lastFinishedBookmarkClip.finishedAt > 1500
          ) {
            this._lastFinishedBookmarkClip = null;
          }
        } else if (this._lastFinishedSubtitleReplay) {
          if (paused) {
            this._lastFinishedSubtitleReplay.sawPaused = true;
          } else if (
            this._lastFinishedSubtitleReplay.sawPaused ||
            nowMs - this._lastFinishedSubtitleReplay.finishedAt > 1500
          ) {
            this._lastFinishedSubtitleReplay = null;
          }
        }
        const shouldPushTime =
          pIdx !== this._lastPushedPrimaryIndex ||
          paused !== this._lastPushedPaused ||
          (!paused && nowMs - this._lastPushedTimeAt >= 2000);

        if (shouldPushTime) {
          this._lastPushedPrimaryIndex = pIdx;
          this._lastPushedPaused = paused;
          this._lastPushedTimeAt = nowMs;
          safeRuntimeSend({
            type: 'DLP_TIME_UPDATE',
            pathname: location.pathname,
            paused,
            currentTime,
            primaryIndex: pIdx,
            hasCues: primaryCues.length > 0,
          });
        }
      }
      this._rafId = requestAnimationFrame(tick);
    };
    this._rafId = requestAnimationFrame(tick);
  }

  handleTogglePlayPause() {
    if (this._chunkPromptActiveKey) return;
    this._hoverPausedByChunk = false;
    if (this.clock.isPaused()) {
      Promise.resolve(this.clock.resume()).catch(() => {});
    } else {
      this._cancelBookmarkClipPlayback();
      this.clock.pause();
    }
  }

  handleHotkeyAction(action) {
    if (action === 'previous' || action === 'repeat' || action === 'next') {
      this.handleSeekAction(action);
    } else if (action === 'toggleBookmark') {
      this.handleToggleCurrentBookmark();
    } else if (action === 'toggleBookmarkFilter') {
      this.handleToggleBookmarkFilter();
    } else if (action === 'toggleChunk') {
      this.handleToggleChunkMode();
    } else if (action === 'toggleRhythm') {
      this.handleToggleRhythmMode();
    } else if (action === 'togglePrimaryHide') {
      this.handleToggleSubtitleHide('primary');
    } else if (action === 'toggleSecondaryHide') {
      this.handleToggleSubtitleHide('secondary');
    } else if (action === 'moveSubtitlesUp') {
      this.handleSubtitleVerticalNudge(2);
    } else if (action === 'moveSubtitlesDown') {
      this.handleSubtitleVerticalNudge(-2);
    } else if (action === 'syncBack01') {
      this.handleSyncNudge(-0.1);
    } else if (action === 'syncForward01') {
      this.handleSyncNudge(0.1);
    } else if (action === 'syncBack001') {
      this.handleSyncNudge(-0.01);
    } else if (action === 'syncForward001') {
      this.handleSyncNudge(0.01);
    } else if (action === 'syncReset') {
      this.resetSync();
    }
  }

  async handleToggleCurrentBookmark() {
    const primaryCues = this.adapter.getState().primary.cues;
    if (!primaryCues || primaryCues.length === 0) {
      if (this.ui && typeof this.ui.showToast === 'function') {
        this.ui.showToast(t('toastBookmarkNoSubtitles', undefined, 'No loaded subtitles to bookmark'));
      }
      return;
    }

    const time = this.clock.getTime();
    const activeIdx = cueIndexAt(primaryCues, time);
    let cue = activeIdx >= 0 ? primaryCues[activeIdx] : null;

    // If pressed shortly after a line just finished (within 4.0s gap), bookmark that recent cue
    if (!cue) {
      const recent = targetCue(primaryCues, time, null, 'repeat');
      if (recent && time >= recent.start && time - recent.end <= 4.0) {
        cue = recent;
      }
    }

    if (!cue) {
      if (this.ui && typeof this.ui.showToast === 'function') {
        this.ui.showToast(t('toastBookmarkNoCurrentCue', undefined, 'No subtitle at the current time to bookmark'));
      }
      return;
    }

    const bookmarkKey = cueBookmarkKey(cue);
    if (!bookmarkKey) return;

    const current = await loadEpisodeBookmarks(location.pathname);
    const next = new Set(current);
    const wasStarred = next.has(bookmarkKey);
    if (wasStarred) {
      next.delete(bookmarkKey);
    } else {
      next.add(bookmarkKey);
    }
    await saveEpisodeBookmarks(location.pathname, next);
    this._starredKeys = next;

    if (next.size === 0 && this._bookmarkFilterActive) {
      this._bookmarkFilterActive = false;
      this._cancelBookmarkClipPlayback();
      this._pushStateToSidePanel();
    }

    const flatText = String(cue.text || '').replace(/\s+/g, ' ').trim();
    const snippet = flatText.length > 26 ? `${flatText.slice(0, 26)}…` : flatText;
    if (this.ui && typeof this.ui.showToast === 'function') {
      this.ui.showToast(
        wasStarred
          ? t('toastBookmarkRemoved', [snippet], `☆ Bookmark removed: "${snippet}"`)
          : t('toastBookmarkAdded', [snippet], `★ Bookmarked: "${snippet}"`)
      );
    }
  }

  async handleToggleBookmarkFilter() {
    if (this._bookmarkFilterActive) {
      this._bookmarkFilterActive = false;
      this._clearSeekAnchor();
      this._rhythmRepeatCue = null;
      this._rhythmRepeatLanded = false;
      this._cancelBookmarkClipPlayback();
      this._pushStateToSidePanel();
      if (this.ui && typeof this.ui.showToast === 'function') {
        this.ui.showToast(t('toastBookmarkFilterOff', undefined, 'Bookmark Filter OFF (all subtitles)'));
      }
      return;
    }

    await this._loadBookmarksForCurrentRoute();
    const primaryCues = this.adapter.getState().primary.cues || [];
    const clips = buildBookmarkClips(primaryCues, this._starredKeys);
    const starredCount = clips.reduce((sum, c) => sum + (c.cueCount || 1), 0);

    if (clips.length === 0 || starredCount === 0) {
      if (this.ui && typeof this.ui.showToast === 'function') {
        const keyLabel = formatKeyCode(this.settings.get().hotkeys?.toggleBookmark?.code || 'KeyB');
        this.ui.showToast(
          t('toastBookmarkFilterEmpty', [keyLabel], `No saved bookmarks (press ${keyLabel} to add)`)
        );
      }
      return;
    }

    this._bookmarkFilterActive = true;
    this._clearSeekAnchor();
    this._pushStateToSidePanel();
    if (this.ui && typeof this.ui.showToast === 'function') {
      this.ui.showToast(
        t('toastBookmarkFilterOn', [String(starredCount)], `★ Bookmark Filter ON (${starredCount} · bookmark navigation)`)
      );
    }
  }

  async handleToggleChunkMode() {
    const next = !Boolean(this.settings.get().chunkEnabled);
    await this.settings.update({ chunkEnabled: next });
    this._focusVideoPlayer();
  }

  async handleToggleRhythmMode() {
    const s = this.settings.get();
    const next = !Boolean(s.rhythm?.enabled);
    await this.settings.updateRhythm({ enabled: next });
    this._focusVideoPlayer();
    if (this.ui && typeof this.ui.showToast === 'function') {
      const primaryBlocked = Boolean(s.primary?.language === 'none' || s.primary?.hidden);
      const msg = next
        ? primaryBlocked
          ? t(
              'toastRhythmOnWaiting',
              undefined,
              'Rhythm Mode ON (activates when primary subtitle is visible)'
            )
          : t('toastRhythmOn', undefined, 'Rhythm Mode ON')
        : t('toastRhythmOff', undefined, 'Rhythm Mode OFF');
      this.ui.showToast(msg);
    }
  }

  async handleToggleSubtitleHide(slot) {
    const current = Boolean(this.settings.get()[slot]?.hidden);
    const next = !current;
    if (slot === 'primary' && next) {
      if (this.ui && typeof this.ui.dismissHover === 'function') {
        this.ui.dismissHover({ resume: true });
      }
      this._hoverPausedByChunk = false;
    }
    await this.settings.updateTrack(slot, { hidden: next });
    if (slot === 'primary' && next) {
      this._focusVideoPlayer();
    }
    const label =
      slot === 'primary'
        ? t('slotPrimary', undefined, 'Primary')
        : t('slotSecondary', undefined, 'Secondary');
    if (this.ui && typeof this.ui.showToast === 'function') {
      this.ui.showToast(
        t('toastSubtitleHideToggle', [label, next ? 'ON' : 'OFF'], `Hide ${label}: ${next ? 'ON' : 'OFF'}`)
      );
    }
  }

  async handleSubtitleVerticalNudge(deltaPct) {
    const s = this.settings.get();
    const primaryVisible = !s.primary?.hidden;
    const hasSecondary = Boolean(s.secondary && s.secondary.language !== 'none');
    const secondaryVisible = hasSecondary && !s.secondary?.hidden;

    if (!primaryVisible && !secondaryVisible) {
      if (this.ui && typeof this.ui.showToast === 'function') {
        const hk = s.hotkeys?.togglePrimaryHide;
        const msg =
          hk && hk.enabled && hk.code
            ? t(
                'toastMoveBlockedHiddenKey',
                [formatKeyCode(hk.code)],
                `Subtitles are hidden (press ${formatKeyCode(hk.code)} to unhide)`
              )
            : t(
                'toastMoveBlockedHidden',
                undefined,
                'Subtitles are hidden. Unhide subtitles first.'
              );
        this.ui.showToast(msg);
      }
      return;
    }

    const patch = {};
    let nextPrimary = null;
    let nextSecondary = null;

    if (primaryVisible && secondaryVisible) {
      const prevPrimary = Number(s.primary?.verticalPos ?? 10);
      nextPrimary = Math.max(0, Math.min(90, Math.round(prevPrimary + deltaPct)));
      const appliedDelta = nextPrimary - prevPrimary;
      const prevSecondary = Number(s.secondary.verticalPos ?? 22);
      nextSecondary = Math.max(0, Math.min(90, Math.round(prevSecondary + appliedDelta)));
      patch.primary = { ...s.primary, verticalPos: nextPrimary };
      patch.secondary = { ...s.secondary, verticalPos: nextSecondary };
    } else if (primaryVisible) {
      const prevPrimary = Number(s.primary?.verticalPos ?? 10);
      nextPrimary = Math.max(0, Math.min(90, Math.round(prevPrimary + deltaPct)));
      patch.primary = { ...s.primary, verticalPos: nextPrimary };
    } else {
      const prevSecondary = Number(s.secondary?.verticalPos ?? 22);
      nextSecondary = Math.max(0, Math.min(90, Math.round(prevSecondary + deltaPct)));
      patch.secondary = { ...s.secondary, verticalPos: nextSecondary };
    }

    await this.settings.update(patch);

    if (this.ui && typeof this.ui.showToast === 'function') {
      const dir =
        deltaPct > 0
          ? t('dirUp', undefined, 'up')
          : t('dirDown', undefined, 'down');
      let msg;
      if (nextPrimary !== null && nextSecondary !== null) {
        msg = t(
          'toastMoveBoth',
          [dir, String(nextPrimary), String(nextSecondary)],
          `Moved subtitles ${dir} (Primary ${nextPrimary}% · Secondary ${nextSecondary}%)`
        );
      } else if (nextPrimary !== null) {
        msg = t(
          'toastMovePrimary',
          [dir, String(nextPrimary)],
          `Moved primary subtitle ${dir} (${nextPrimary}%)`
        );
      } else {
        msg = t(
          'toastMoveSecondary',
          [dir, String(nextSecondary)],
          `Moved secondary subtitle ${dir} (${nextSecondary}%)`
        );
      }
      this.ui.showToast(msg);
    }
  }

  _formatOffset(sec) {
    const rounded = Math.round(sec * 100) / 100;
    return `${rounded >= 0 ? '+' : ''}${rounded.toFixed(2)}s`;
  }

  handleSyncNudge(deltaSec) {
    const next = this.adapter.nudgeManualSync(deltaSec);
    const stepStr = this._formatOffset(deltaSec);
    const totalStr = this._formatOffset(next);
    if (this.ui && typeof this.ui.showToast === 'function') {
      this.ui.showToast(
        t('toastSyncNudge', [stepStr, totalStr], `Subtitle sync ${stepStr} (total ${totalStr})`)
      );
    }
  }

  syncToCue(cue) {
    const nowTime = this.clock.getTime();
    const next = this.adapter.syncCueToTime(cue, nowTime);
    const totalStr = this._formatOffset(next);
    if (this.ui && typeof this.ui.showToast === 'function') {
      this.ui.showToast(
        t('toastSyncToCue', [totalStr], `Aligned subtitles to current time (${totalStr})`)
      );
    }
  }

  resetSync() {
    this.adapter.resetAllSync();
    removeEpisodeAiSync(location.pathname);
    if (this.ui && typeof this.ui.showToast === 'function') {
      this.ui.showToast(t('toastSyncReset', undefined, 'Reset to original subtitle timing'));
    }
  }

  _resolveSeekTimeForCue(cue, { resume = null } = {}) {
    const start = Number(cue?.start) || 0;
    const willBePaused = typeof resume === 'boolean' ? !resume : this.clock.isPaused();
    if (!willBePaused) return start;
    // While paused, video frame PTS rounding (e.g. 23.976fps = 41.7ms/frame) can land
    // 1-40ms before cue.start, leaving cueIndexAt() === -1 (blank subtitle & no highlight).
    const span = Number.isFinite(cue?.end) ? Math.max(0, Number(cue.end) - start) : 0;
    const nudge = span > 0 ? Math.min(0.06, span * 0.25) : 0.04;
    return start + nudge;
  }

  async seekToCue(cue) {
    if (!cue || !Number.isFinite(cue.start)) return;
    this._cancelBookmarkClipPlayback();
    this._rhythmRepeatCue = null;
    this._rhythmRepeatLanded = false;
    if (this.ui && typeof this.ui.dismissChunkHover === 'function') {
      this.ui.dismissChunkHover({ resume: false });
    }
    this._hoverPausedByChunk = false;
    this._setSeekAnchor(cue);
    const targetTime = this._resolveSeekTimeForCue(cue);
    const res = await this.clock.seek(targetTime, { cueId: cue.id });
    if (this._anchoredCueId === cue.id && res && res.status === 'settled') {
      this._anchorSettled = true;
    }
    log(`Seek cue -> ${targetTime.toFixed(2)}s (${res.status})`, cue.text.slice(0, 40));
  }

  async playBookmarkClip(clip) {
    if (!clip || !Number.isFinite(clip.start)) return;
    const token = ++this._clipPlaySeq;
    const nowMs = Date.now();
    const tracker = createBookmarkClipTracker(clip, token, nowMs);
    if (!tracker) return;

    this._lastFinishedBookmarkClip = null;
    this._lastFinishedSubtitleReplay = null;
    this._rhythmRepeatCue = null;
    this._rhythmRepeatLanded = false;
    this._activeClipStop = tracker;
    const anchorId = clip.id || clip.cueId || null;
    this._setSeekAnchor({ id: anchorId, start: clip.start, end: clip.end }, nowMs);

    const res = await this.clock.seek(clip.start, {
      cueId: clip.cueId || clip.id || null,
      resume: true,
    });

    if (!this._activeClipStop || this._activeClipStop.token !== token) return;
    if (res && (res.status === 'cancelled' || res.status === 'failed' || res.status === 'timeout')) {
      this._activeClipStop = null;
      return;
    }
    if (this._anchoredCueId === anchorId) {
      this._anchorSettled = true;
    }

    if (this.clock.isPaused()) {
      await this.clock.resume();
    }
    if (!this._activeClipStop || this._activeClipStop.token !== token) return;

    this._activeClipStop.armed = true;
    this._activeClipStop.armedAt = Date.now();
    log(
      `Play bookmark clip ${tracker.start.toFixed(2)}s -> ${tracker.stopAt.toFixed(2)}s (cues=${clip.cueCount || 1})`
    );
  }

  async handleSeekAction(direction) {
    const primaryCues = this.adapter.getState().primary.cues;
    if (!primaryCues || primaryCues.length === 0) {
      log(`Hotkey [${direction}] ignored: no primary cues loaded yet`);
      return;
    }

    const now = Date.now();
    const time = this.clock.getTime();
    const activeAnchor = this._resolveActiveSeekAnchor(primaryCues, time, now);

    if (this._bookmarkFilterActive) {
      const bookmarkClips = buildBookmarkClips(primaryCues, this._starredKeys);
      if (bookmarkClips.length === 0) {
        if (this.ui && typeof this.ui.showToast === 'function') {
          this.ui.showToast(t('toastBookmarkNoTarget', undefined, 'No bookmarked subtitles to jump to'));
        }
        return;
      }
      const clip = resolveBookmarkSeekTarget(bookmarkClips, {
        time,
        activeAnchor,
        finishedClip: this._lastFinishedBookmarkClip,
        direction,
      });
      if (!clip) return;
      await this.playBookmarkClip(clip);
      return;
    }

    const finishedSubtitleReplay = this._lastFinishedSubtitleReplay;
    const effectiveAnchor = activeAnchor || (finishedSubtitleReplay ? finishedSubtitleReplay.id : null);
    const resumedFromAutoPause = Boolean(finishedSubtitleReplay);

    this._cancelBookmarkClipPlayback();
    if (this.ui && typeof this.ui.dismissChunkHover === 'function') {
      this.ui.dismissChunkHover({ resume: false });
    }
    this._hoverPausedByChunk = false;

    const cue = targetCue(primaryCues, time, effectiveAnchor, direction);
    if (!cue) return;

    // '/' (repeat) performs a 1-shot cue replay with auto-pause at cue.end - 0.025s
    if (direction === 'repeat') {
      await this.playSingleCueReplay(cue);
      return;
    }

    this._setSeekAnchor(cue, now);
    this._rhythmRepeatCue = { id: cue.id, start: cue.start, end: cue.end };
    this._rhythmRepeatSetAt = now;
    this._rhythmRepeatLanded = false;

    const seekOpts = { cueId: cue.id };
    if (resumedFromAutoPause) {
      seekOpts.resume = true;
    }
    const targetTime = this._resolveSeekTimeForCue(cue, {
      resume: resumedFromAutoPause ? true : null,
    });
    const res = await this.clock.seek(targetTime, seekOpts);
    if (this._anchoredCueId === cue.id && res && res.status === 'settled') {
      this._anchorSettled = true;
    }
    log(
      `Hotkey [${direction}] ${time.toFixed(2)}s -> ${targetTime.toFixed(2)}s (${res.status}, landed=${Number(res.landedTime ?? 0).toFixed(2)}s)`,
      cue.text.slice(0, 40)
    );
  }

  // ============ AI Chunk Sliding-Window Pipeline, Rewatch Modal & Overlay Interactions ============

  _getChunkApiSignature(s) {
    const cfg = s?.chunkApi || {};
    return `${cfg.apiKey || ''}|${cfg.model || ''}|${cfg.autoPreprocess !== false ? '1' : '0'}`;
  }

  _getChunkFilterSignature(s) {
    const cats = s?.chunkFilter?.categories || {};
    return `${cats.idiom_phrasal !== false ? '1' : '0'}${cats.spoken_expr !== false ? '1' : '0'}${cats.cultural_icon !== false ? '1' : '0'}${cats.advanced_vocab ? '1' : '0'}`;
  }

  _focusVideoPlayer() {
    if (!this.isPlaybackActive()) return;
    try {
      const active = document.activeElement;
      if (active && active !== document.body && typeof active.blur === 'function') {
        active.blur();
      }
      const target =
        document.querySelector('[data-uia="player"]') ||
        document.querySelector('.watch-video--player-view') ||
        this.clock.getVideo();
      if (target && typeof target.focus === 'function') {
        if (!target.hasAttribute('tabindex')) {
          target.setAttribute('tabindex', '-1');
        }
        target.focus({ preventScroll: true });
      }
    } catch {
      // Ignore focus errors
    }
  }

  _getCurrentTrackKey() {
    const track = this.adapter.getState().primary?.track;
    if (!track) return '';
    return getStableChunkTrackKey(track);
  }

  _getCurrentChunkHydrateKey() {
    const trackKey = this._getCurrentTrackKey();
    if (!trackKey) return '';
    return buildChunkCacheKey(location.pathname, trackKey);
  }

  _cancelChunkPromptSettle() {
    if (this._chunkPromptSettleTimer) {
      clearTimeout(this._chunkPromptSettleTimer);
      this._chunkPromptSettleTimer = null;
    }
  }

  _removeChunkPromptPlayGuard() {
    if (this._chunkPromptPlayGuard) {
      document.removeEventListener('play', this._chunkPromptPlayGuard, true);
      this._chunkPromptPlayGuard = null;
    }
  }

  _dismissChunkCachePromptIfOpen() {
    this._chunkPromptActiveKey = '';
    this._removeChunkPromptPlayGuard();
    if (this.ui && typeof this.ui.dismissChunkCachePrompt === 'function') {
      this.ui.dismissChunkCachePrompt();
    }
  }

  _abortChunkPipeline() {
    this._chunkRunSeq += 1;
    this._chunkInFlight = false;
    if (this._chunkPacingTimer) {
      clearTimeout(this._chunkPacingTimer);
      this._chunkPacingTimer = null;
    }
    safeRuntimeSend({ type: 'DLP_CHUNK_ABORT_ALL' });
  }

  _resetChunkStateForEpisode({ episodeChanged = true } = {}) {
    this._abortChunkPipeline();
    if (episodeChanged) {
      this._cancelChunkPromptSettle();
      this._dismissChunkCachePromptIfOpen();
      this._chunkPromptedKeys.clear();
      this._chunkReadOnlyKeys.clear();
      this._chunkContinueKeys.clear();
    }
    this._chunkCache.clear();
    this._chunkRevision += 1;
    this._lastPushedChunkCueSig = '';
    this._chunkHydratedKey = '';
    this._chunkHydratedCount = 0;
    this._chunkHydratingPromise = null;
    this._chunkQuotaStopped = false;
    this._chunkAuthError = false;
    this._chunkConsecutive429 = 0;
    this._chunkConsecutive5xx = 0;
    this._chunkServerCooldownUntil = 0;
    this._wordMeaningCache.clear();
    this._wordMeaningInFlight.clear();
    this._wordLookupFailedUntil.clear();
    this._lastChunkCheckIdx = -2;
    this._hoverPausedByChunk = false;
    this._setChunkProgress({ active: false, analyzed: 0, total: 0, message: '' });
    this._clearChunkNotice({ onlyTransient: true });
    if (this.ui && typeof this.ui.dismissHover === 'function') {
      this.ui.dismissHover({ resume: false });
    }
  }

  _setChunkProgress(progress) {
    const prev = this._chunkProgress;
    if (
      prev.active === progress.active &&
      prev.analyzed === progress.analyzed &&
      prev.total === progress.total &&
      prev.message === progress.message
    ) {
      return;
    }
    this._chunkProgress = progress;
    this._pushStateToSidePanel();
  }

  _setChunkNotice({ text, variant = 'warn', transient = true, autoDismissMs = 0 }) {
    if (this._chunkNoticeTimer) {
      clearTimeout(this._chunkNoticeTimer);
      this._chunkNoticeTimer = null;
    }
    const now = Date.now();
    const id = `${now}:${Math.random().toString(36).slice(2, 7)}`;
    this._chunkNotice = {
      id,
      text,
      variant,
      transient: Boolean(transient),
      autoDismissMs: Number(autoDismissMs) || 0,
      expiresAt: autoDismissMs > 0 ? now + autoDismissMs : 0,
    };
    if (autoDismissMs > 0) {
      this._chunkNoticeTimer = setTimeout(() => {
        this._chunkNoticeTimer = null;
        if (this._chunkNotice && this._chunkNotice.id === id) {
          this._chunkNotice = null;
          this._pushStateToSidePanel();
        }
      }, autoDismissMs);
    }
    this._pushStateToSidePanel();
  }

  _clearChunkNotice({ onlyTransient = false } = {}) {
    if (!this._chunkNotice) return;
    if (onlyTransient && !this._chunkNotice.transient) return;
    if (this._chunkNoticeTimer) {
      clearTimeout(this._chunkNoticeTimer);
      this._chunkNoticeTimer = null;
    }
    this._chunkNotice = null;
    this._pushStateToSidePanel();
  }

  async _ensureChunkCacheHydrated() {
    const trackKey = this._getCurrentTrackKey();
    const hydrateKey = buildChunkCacheKey(location.pathname, trackKey);
    if (!hydrateKey) return { ok: false, hydrateKey: '' };
    if (this._chunkHydratedKey === hydrateKey) {
      return { ok: true, hydrateKey };
    }
    if (this._chunkHydratingPromise) {
      return this._chunkHydratingPromise;
    }

    const targetPathname = location.pathname;
    const promise = (async () => {
      const loaded = await loadEpisodeChunkCache(targetPathname, trackKey);
      if (this._getCurrentChunkHydrateKey() !== hydrateKey) {
        return { ok: false, hydrateKey: '' };
      }

      for (const [cueId, data] of loaded.entries()) {
        if (!this._chunkCache.has(cueId) || this._chunkCache.get(cueId)?.source !== 'ai') {
          this._chunkCache.set(cueId, data);
        }
      }
      const primaryCues = this.adapter.getState().primary?.cues || [];
      const migrated = reconcileShiftedChunkCache(primaryCues, this._chunkCache);
      if (migrated > 0) {
        this._persistCurrentChunkCache();
      }
      this._chunkHydratedKey = hydrateKey;
      this._chunkHydratedCount = loaded.size;
      if (loaded.size > 0 || migrated > 0) {
        this._chunkRevision += 1;
        this._lastPushedChunkCueSig = '';
        if (this.ui && typeof this.ui.refreshChunks === 'function') {
          this.ui.refreshChunks({ force: false });
        }
        this._pushStateToSidePanel();
      }
      return { ok: true, hydrateKey };
    })().finally(() => {
      this._chunkHydratingPromise = null;
    });

    this._chunkHydratingPromise = promise;
    return promise;
  }

  async _persistCurrentChunkCache() {
    const trackKey = this._getCurrentTrackKey();
    if (!trackKey) return;
    await saveEpisodeChunkCache(location.pathname, trackKey, this._chunkCache);
  }

  _fillFallbackForCues(cues) {
    let changed = false;
    for (const c of cues) {
      if (!c || !c.id) continue;
      const existing = this._chunkCache.get(c.id);
      if (existing && existing.source === 'ai') continue;
      const fb = lookupFallbackChunks(c.text);
      const merged = mergeAiChunksWithUserChunks(fb, existing?.chunks || []);
      this._chunkCache.set(c.id, { source: 'fallback', chunks: merged });
      changed = true;
    }
    if (changed) {
      this._chunkRevision += 1;
      if (this.ui && typeof this.ui.refreshChunks === 'function') {
        this.ui.refreshChunks({ force: false });
      }
      this._pushStateToSidePanel();
    }
  }

  _getCueChunksForOverlay(cueId) {
    if (!cueId) return [];
    const primary = this.adapter.getState().primary;
    const cues = primary?.cues || [];
    if (!isEnglishSubtitleTrack(primary?.track, cues)) {
      return [];
    }

    const hydrateKey = this._getCurrentChunkHydrateKey();
    const s = this.settings.get();
    const autoPreprocess = s.chunkApi?.autoPreprocess !== false;

    // Never flash on-the-fly local fallback before persistent cache hydration completes
    if (!hydrateKey || this._chunkHydratedKey !== hydrateKey) {
      return [];
    }

    const entry = this._chunkCache.get(cueId);
    if (entry && Array.isArray(entry.chunks)) {
      return filterChunksBySettings(entry.chunks, s.chunkFilter);
    }

    // Block on-the-fly local fallback while rewatch modal is active or in read-only cache mode
    if (
      this._chunkPromptActiveKey === hydrateKey ||
      this._chunkReadOnlyKeys.has(hydrateKey) ||
      (!autoPreprocess && !this._chunkContinueKeys.has(hydrateKey))
    ) {
      return [];
    }

    // Instant local fallback when API key missing / quota stopped / auth failed / server cooldown
    const apiKey = String(s.chunkApi?.apiKey || '').trim();
    if (
      !apiKey ||
      this._chunkQuotaStopped ||
      this._chunkAuthError ||
      Date.now() < this._chunkServerCooldownUntil
    ) {
      const cue = cues.find((c) => c.id === cueId);
      if (cue) {
        const fb = lookupFallbackChunks(cue.text);
        this._chunkCache.set(cueId, { source: 'fallback', chunks: fb });
        this._chunkRevision += 1;
        this._pushStateToSidePanel();
        return filterChunksBySettings(fb, s.chunkFilter);
      }
    }
    return [];
  }

  _handleChunkBatchResponse(res, requestedCues) {
    if (!res || res.aborted) return false;

    if (res.ok && res.entries && typeof res.entries === 'object') {
      this._chunkConsecutive429 = 0;
      this._chunkConsecutive5xx = 0;
      this._chunkServerCooldownUntil = 0;
      this._clearChunkNotice({ onlyTransient: true });
      for (const [cueId, val] of Object.entries(res.entries)) {
        if (!cueId || !val || !Array.isArray(val.chunks)) continue;
        const existing = this._chunkCache.get(cueId);
        const merged = mergeAiChunksWithUserChunks(val.chunks, existing?.chunks || []);
        this._chunkCache.set(cueId, { source: 'ai', chunks: merged });
      }
      this._chunkRevision += 1;
      this._persistCurrentChunkCache();
      if (this.ui && typeof this.ui.refreshChunks === 'function') {
        this.ui.refreshChunks({ force: false });
      }
      this._pushStateToSidePanel();
      return true;
    }

    // Apply local dictionary fallback for the failed batch so subtitles remain interactive
    this._fillFallbackForCues(requestedCues);

    if (res.missingKey) {
      if (!this._chunkMissingKeyNotified) {
        this._chunkMissingKeyNotified = true;
        this._setChunkNotice({
          text: t('chunkNoticeNoKey', undefined, 'Chunk API key not set · Using built-in dictionary'),
          variant: 'warn',
          transient: true,
          autoDismissMs: 4500,
        });
      }
      return false;
    }

    if (res.authError) {
      this._chunkAuthError = true;
      this._setChunkNotice({
        text: t('chunkNoticeAuthError', undefined, 'Chunk API key auth failed (401/403) · Check key in API tab'),
        variant: 'error',
        transient: false,
        autoDismissMs: 0,
      });
      return false;
    }

    if (res.rateLimited) {
      this._chunkConsecutive429 += 1;
      if (this._chunkConsecutive429 >= 2) {
        this._chunkQuotaStopped = true;
        this._setChunkNotice({
          text: t('chunkNoticeQuotaExceeded', undefined, 'Chunk API quota exceeded (429) · Using built-in dictionary'),
          variant: 'warn',
          transient: true,
          autoDismissMs: 5500,
        });
      } else {
        this._setChunkNotice({
          text: t('chunkNoticeRateLimit', undefined, 'Chunk API rate limit (429) · Supplementing with local dictionary'),
          variant: 'warn',
          transient: true,
          autoDismissMs: 5000,
        });
      }
      return false;
    }

    if (res.serverOverloaded || (typeof res.status === 'number' && res.status >= 500)) {
      this._chunkConsecutive5xx += 1;
      if (this._chunkConsecutive5xx >= 2) {
        this._chunkServerCooldownUntil = Date.now() + CHUNK_SERVER_COOLDOWN_MS;
      }
    }

    // Transient API delay / 5xx / timeout -> 4.5s auto-dismiss + 2-minute cooldown per episode
    const epKey = extractEpisodeKey(location.pathname) || location.pathname;
    const lastDelayAt = this._chunkApiDelayCooldownByEpisode.get(epKey) || 0;
    const now = Date.now();
    if (now - lastDelayAt >= CHUNK_API_DELAY_COOLDOWN_MS) {
      this._chunkApiDelayCooldownByEpisode.set(epKey, now);
      this._setChunkNotice({
        text: t('chunkNoticeApiDelay', undefined, 'Chunk API delayed · Supplementing with local dictionary'),
        variant: 'warn',
        transient: true,
        autoDismissMs: 4500,
      });
    }
    return false;
  }

  _scheduleRewatchPromptIfEligible(hydrateKey) {
    const s = this.settings.get();
    const primary = this.adapter.getState().primary;
    if (
      !s.enabled ||
      !s.chunkEnabled ||
      !this.isPlaybackActive() ||
      s.chunkApi?.promptOnCachedEpisode === false ||
      this._chunkHydratedCount <= 0 ||
      primary?.status !== 'ready' ||
      !primary?.cues?.length ||
      this._chunkPromptedKeys.has(hydrateKey) ||
      this._chunkPromptActiveKey === hydrateKey ||
      !this.ui ||
      typeof this.ui.showChunkCachePrompt !== 'function'
    ) {
      return false;
    }

    // Mark active key immediately to block on-the-fly local fallback while settling
    this._chunkPromptActiveKey = hydrateKey;
    if (this._chunkPromptSettleTimer) {
      return true;
    }

    this._chunkPromptSettleTimer = setTimeout(() => {
      this._chunkPromptSettleTimer = null;
      this._openRewatchCachePrompt(hydrateKey);
    }, CHUNK_PROMPT_SETTLE_MS);
    return true;
  }

  async _openRewatchCachePrompt(hydrateKey) {
    const s = this.settings.get();
    const primary = this.adapter.getState().primary;
    const primaryCues = primary?.cues || [];
    if (
      !s.enabled ||
      !s.chunkEnabled ||
      !this.isPlaybackActive() ||
      this._getCurrentChunkHydrateKey() !== hydrateKey ||
      this._chunkPromptedKeys.has(hydrateKey) ||
      !this.ui ||
      typeof this.ui.showChunkCachePrompt !== 'function'
    ) {
      if (this._chunkPromptActiveKey === hydrateKey) {
        this._chunkPromptActiveKey = '';
      }
      return;
    }

    const shouldResumeAfterPrompt = !this.clock.isPaused();
    if (shouldResumeAfterPrompt) {
      this.clock.pause();
    }

    // Document capture-phase play guard: keep playback paused even across video swaps / auto-play
    this._removeChunkPromptPlayGuard();
    this._chunkPromptPlayGuard = (ev) => {
      if (this._chunkPromptActiveKey !== hydrateKey) return;
      const target = ev?.target;
      if (target && typeof target.pause === 'function') {
        try {
          target.pause();
        } catch {
          // Ignore
        }
      }
      this.clock.pause();
    };
    document.addEventListener('play', this._chunkPromptPlayGuard, true);

    let choice = null;
    try {
      const totalDialogue = primaryCues.length;
      choice = await this.ui.showChunkCachePrompt({
        cachedCount: this._chunkHydratedCount,
        totalCount: totalDialogue,
      });
    } finally {
      this._removeChunkPromptPlayGuard();
      if (this._chunkPromptActiveKey === hydrateKey) {
        this._chunkPromptActiveKey = '';
      }
    }

    if (!choice || choice.action === 'dismissed') {
      // Do NOT record _chunkPromptedKeys on external dismiss so prompt isn't permanently lost
      return;
    }

    // Record only after explicit user decision
    this._chunkPromptedKeys.add(hydrateKey);

    if (choice.dontAskAgain) {
      await this.settings.updateChunkApi({ promptOnCachedEpisode: false });
    }

    if (this._getCurrentChunkHydrateKey() !== hydrateKey) {
      return;
    }

    const resumePlaybackAfterPrompt = () => {
      if (!shouldResumeAfterPrompt) return;
      // Resume unconditionally (ignoring stale isPaused() lag) + 220ms safety recheck
      this.clock.resume();
      setTimeout(() => {
        if (
          !this._chunkPromptActiveKey &&
          !this._hoverPausedByChunk &&
          this.isPlaybackActive() &&
          this.clock.isPaused()
        ) {
          this.clock.resume();
        }
      }, 220);
    };

    if (choice.action === 'cacheOnly') {
      this._chunkContinueKeys.delete(hydrateKey);
      this._chunkReadOnlyKeys.add(hydrateKey);
      resumePlaybackAfterPrompt();
      this._focusVideoPlayer();
      if (this.ui && typeof this.ui.refreshChunks === 'function') {
        this.ui.refreshChunks({ force: false });
      }
      this._pushStateToSidePanel();
      return;
    }

    if (choice.action === 'reanalyze') {
      this._chunkReadOnlyKeys.delete(hydrateKey);
      this._chunkContinueKeys.add(hydrateKey);
      await clearEpisodeChunkCache(location.pathname);
      this._chunkCache.clear();
      this._chunkHydratedCount = 0;
      this._chunkRevision += 1;
      this._chunkAuthError = false;
      this._chunkQuotaStopped = false;
      this._chunkConsecutive429 = 0;
      this._chunkConsecutive5xx = 0;
      this._chunkServerCooldownUntil = 0;
      this._lastChunkCheckIdx = -2;
      if (this.ui && typeof this.ui.refreshChunks === 'function') {
        this.ui.refreshChunks({ force: true });
      }
      this._pushStateToSidePanel();
      resumePlaybackAfterPrompt();
      this._focusVideoPlayer();
      this._maybeRunChunkPipeline({ force: true, forceGenerate: true, justResolvedPrompt: true });
      return;
    }

    // choice.action === 'continue'
    this._chunkReadOnlyKeys.delete(hydrateKey);
    this._chunkContinueKeys.add(hydrateKey);
    resumePlaybackAfterPrompt();
    this._focusVideoPlayer();
    this._maybeRunChunkPipeline({ force: true, forceGenerate: true, justResolvedPrompt: true });
  }

  async _maybeRunChunkPipeline({ force = false, forceGenerate = false, justResolvedPrompt = false } = {}) {
    const s = this.settings.get();
    if (!s.enabled || !s.chunkEnabled || !this.isPlaybackActive()) return;

    const primary = this.adapter.getState().primary;
    const primaryCues = primary?.cues || [];
    if (primaryCues.length === 0) return;

    // Guard 1: Never send non-English primary tracks (Korean/Japanese/Spanish/etc.) to English chunk API
    if (!isEnglishSubtitleTrack(primary?.track, primaryCues)) return;

    // Sync pathname immediately so _routeTimer doesn't race with hydration/modal
    if (location.pathname !== this._lastPathname) {
      this._lastPathname = location.pathname;
      this._lastEpisodeKey = extractEpisodeKey(location.pathname);
    }

    // Step 0: Always hydrate persistent cache & evaluate rewatch prompt EVEN if currently seeking
    const { ok: hydrated, hydrateKey } = await this._ensureChunkCacheHydrated();
    if (!hydrated || !hydrateKey) return;

    // If rewatch confirmation modal is pending/open for this episode, pause pipeline until user chooses
    if (!forceGenerate) {
      if (this._chunkPromptActiveKey === hydrateKey) return;
      if (this._scheduleRewatchPromptIfEligible(hydrateKey)) return;
    }

    // Read-only cache mode: stop here after hydration — do NOT generate any new AI or local chunks
    const autoPreprocess = s.chunkApi?.autoPreprocess !== false;
    const allowGeneration =
      forceGenerate ||
      (!this._chunkReadOnlyKeys.has(hydrateKey) &&
        (autoPreprocess || this._chunkContinueKeys.has(hydrateKey)));
    if (!allowGeneration) {
      return;
    }

    // Guard 4: Skip speculative API calls while scrubbing/seeking or when tab is hidden
    if (!force && (this.clock.isSeeking() || document.hidden)) return;

    const apiKey = String(s.chunkApi?.apiKey || '').trim();
    if (!apiKey) {
      if (!this._chunkMissingKeyNotified) {
        this._chunkMissingKeyNotified = true;
        this._setChunkNotice({
          text: t('chunkNoticeNoKey', undefined, 'Chunk API key not set · Using built-in dictionary'),
          variant: 'warn',
          transient: true,
          autoDismissMs: 4500,
        });
      }
      if (this.ui && typeof this.ui.refreshChunks === 'function') {
        this.ui.refreshChunks({ force: false });
      }
      return;
    }

    if (
      this._chunkAuthError ||
      this._chunkQuotaStopped ||
      Date.now() < this._chunkServerCooldownUntil ||
      this._chunkInFlight
    ) {
      return;
    }

    const currentTime = this.clock.getTime();
    let currentIndex = cueIndexAt(primaryCues, currentTime);
    if (currentIndex < 0) {
      currentIndex = primaryCues.findIndex((c) => c.end >= currentTime);
      if (currentIndex < 0) currentIndex = primaryCues.length - 1;
    }

    const plan = planSlidingWindowBatch({
      cues: primaryCues,
      currentIndex,
      cacheMap: this._chunkCache,
    });

    const hasPriority = plan.priorityBatch.length > 0;
    const hasWindow = plan.windowBatch.length > 0;
    if (!hasPriority && !hasWindow) return;

    // Respect 4.3s minimum interval pacing (~13.9 RPM ceiling to stay under 15 RPM free tier)
    const elapsedSinceLast = Date.now() - this._chunkLastBatchAt;
    if (!hasPriority && elapsedSinceLast < CHUNK_MIN_BATCH_INTERVAL_MS) {
      if (!this._chunkPacingTimer) {
        this._chunkPacingTimer = setTimeout(() => {
          this._chunkPacingTimer = null;
          this._maybeRunChunkPipeline();
        }, CHUNK_MIN_BATCH_INTERVAL_MS - elapsedSinceLast + 50);
      }
      return;
    }

    const runSeq = ++this._chunkRunSeq;
    this._chunkInFlight = true;

    try {
      // Step 1: Priority batch (±5 lines around current cue) with max 3s pause guard
      if (hasPriority) {
        let pausedForPriority = false;
        let guardTimer = null;
        const releasePriorityPause = () => {
          if (guardTimer) {
            clearTimeout(guardTimer);
            guardTimer = null;
          }
          if (pausedForPriority) {
            pausedForPriority = false;
            if (!this._hoverPausedByChunk && !this._chunkPromptActiveKey && this.clock.isPaused()) {
              this.clock.resume();
            }
          }
        };

        if (
          !justResolvedPrompt &&
          !this.clock.isPaused() &&
          !this._hoverPausedByChunk &&
          !this._chunkPromptActiveKey
        ) {
          pausedForPriority = true;
          this.clock.pause();
          guardTimer = setTimeout(() => {
            releasePriorityPause();
          }, CHUNK_PRIORITY_TIMEOUT_MS);
        }

        this._setChunkProgress({
          active: true,
          analyzed: 0,
          total: plan.priorityBatch.length + (hasWindow ? plan.windowBatch.length : 0),
          message: t(
            'chunkProgressPriority',
            [String(plan.priorityBatch.length)],
            `Analyzing priority chunks (${plan.priorityBatch.length} lines)…`
          ),
        });

        this._chunkLastBatchAt = Date.now();
        const priorityRes = await chrome.runtime
          .sendMessage({
            type: 'DLP_CHUNK_ANALYZE_BATCH',
            cues: plan.priorityBatch,
          })
          .catch((err) => ({ ok: false, transient: true, error: String(err) }));

        releasePriorityPause();

        // Aborted guard: never feed aborted responses into error/delay handler!
        if (priorityRes?.aborted || runSeq !== this._chunkRunSeq) {
          return;
        }

        this._handleChunkBatchResponse(priorityRes, plan.priorityBatch);
        if (this._chunkAuthError || this._chunkQuotaStopped || Date.now() < this._chunkServerCooldownUntil) {
          return;
        }
      }

      // Step 2: Silent background window refill (~55 remaining lines in 1 request, NO pause)
      if (
        hasWindow &&
        runSeq === this._chunkRunSeq &&
        !this._chunkAuthError &&
        !this._chunkQuotaStopped &&
        Date.now() >= this._chunkServerCooldownUntil
      ) {
        const waitMs = Math.max(0, CHUNK_MIN_BATCH_INTERVAL_MS - (Date.now() - this._chunkLastBatchAt));
        if (waitMs > 0) {
          await new Promise((r) => setTimeout(r, waitMs));
        }
        if (runSeq !== this._chunkRunSeq || !this.settings.get().chunkEnabled) return;

        this._setChunkProgress({
          active: true,
          analyzed: plan.priorityBatch.length,
          total: plan.priorityBatch.length + plan.windowBatch.length,
          message: t(
            'chunkProgressWindow',
            [String(plan.windowBatch.length)],
            `Pre-analyzing upcoming chunks (${plan.windowBatch.length} lines)…`
          ),
        });

        this._chunkLastBatchAt = Date.now();
        const winRes = await chrome.runtime
          .sendMessage({
            type: 'DLP_CHUNK_ANALYZE_BATCH',
            cues: plan.windowBatch,
          })
          .catch((err) => ({ ok: false, transient: true, error: String(err) }));

        // Aborted guard: never feed aborted responses into error/delay handler!
        if (winRes?.aborted || runSeq !== this._chunkRunSeq) {
          return;
        }

        this._handleChunkBatchResponse(winRes, plan.windowBatch);
      }
    } finally {
      if (runSeq === this._chunkRunSeq) {
        this._chunkInFlight = false;
        this._setChunkProgress({ active: false, analyzed: 0, total: 0, message: '' });
      }
    }
  }

  _handleChunkHoverPause() {
    if (this._activeClipStop) return false;
    if (!this.clock.isPaused()) {
      this._hoverPausedByChunk = true;
      this.clock.pause();
      return true;
    }
    return false;
  }

  _handleChunkHoverResume() {
    if (this._hoverPausedByChunk && !this._chunkPromptActiveKey) {
      this._hoverPausedByChunk = false;
      this.clock.resume();
    }
  }

  async _handleChunkWordLookup({ cue, word }) {
    if (!cue || !word) {
      return { ok: false, error: t('errWordEmpty', undefined, 'No word provided for lookup.') };
    }

    // Guard 1: Block non-English primary tracks from calling English word lookup API
    const primary = this.adapter.getState().primary;
    if (!isEnglishSubtitleTrack(primary?.track, primary?.cues)) {
      return {
        ok: false,
        error: t('errWordEnglishOnly', undefined, 'Word context lookup is only available for English subtitles.'),
      };
    }

    const norm = String(word).trim().toLowerCase().replace(/^[^a-z0-9'-]+|[^a-z0-9'-]+$/gi, '');
    if (!norm) {
      return { ok: false, error: t('errWordEmpty', undefined, 'No word provided for lookup.') };
    }

    const exactKey = `${cue.id || ''}|${norm}`;
    const cached = this._wordMeaningCache.get(exactKey);
    if (cached) {
      return { ok: true, ...cached };
    }

    // Guard 5: Respect auth/quota/5xx server cooldown flags & 15s negative cache
    const now = Date.now();
    const apiKey = String(this.settings.get().chunkApi?.apiKey || '').trim();
    if (
      !apiKey ||
      this._chunkAuthError ||
      this._chunkQuotaStopped ||
      now < this._chunkServerCooldownUntil
    ) {
      const fb = lookupFallbackWord(word);
      if (fb) return { ok: true, baseForm: fb.baseForm, meaningEn: fb.meaningEn };
      return {
        ok: false,
        error: !apiKey
          ? t('errWordNeedApiKey', undefined, 'Enter your Gemini API key in API > AI Chunk.')
          : this._chunkAuthError
            ? t('errWordAuthError', undefined, 'Chunk API key auth error. Check your key in the API tab.')
            : t('errWordRateLimited', undefined, 'Chunk API is temporarily limited. Try again shortly.'),
      };
    }

    const failedUntil = this._wordLookupFailedUntil.get(exactKey) || 0;
    if (now < failedUntil) {
      const fb = lookupFallbackWord(word);
      if (fb) return { ok: true, baseForm: fb.baseForm, meaningEn: fb.meaningEn };
      return { ok: false, error: t('errWordRetryLater', undefined, 'Please try looking up again shortly.') };
    }

    const pending = this._wordMeaningInFlight.get(exactKey);
    if (pending) return pending;

    const promise = (async () => {
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'DLP_CHUNK_LOOKUP_WORD',
          word,
          sentence: cue.text,
        });
        if (res && res.ok && res.meaningEn) {
          const entry = {
            baseForm: res.baseForm || word,
            meaningEn: res.meaningEn,
          };
          this._wordMeaningCache.set(exactKey, entry);
          this._wordLookupFailedUntil.delete(exactKey);
          return { ok: true, ...entry };
        }
        if (res && res.authError) {
          this._chunkAuthError = true;
        } else if (res && res.rateLimited) {
          this._chunkConsecutive429 += 1;
          if (this._chunkConsecutive429 >= 2) this._chunkQuotaStopped = true;
        } else if (res && typeof res.status === 'number' && res.status >= 500) {
          this._chunkConsecutive5xx += 1;
          if (this._chunkConsecutive5xx >= 2) {
            this._chunkServerCooldownUntil = Date.now() + CHUNK_SERVER_COOLDOWN_MS;
          }
        }
        if (!res?.aborted) {
          this._wordLookupFailedUntil.set(exactKey, Date.now() + WORD_LOOKUP_FAIL_COOLDOWN_MS);
        }
        const fb = lookupFallbackWord(word);
        if (fb) return { ok: true, baseForm: fb.baseForm, meaningEn: fb.meaningEn };
        return { ok: false, error: res?.error || t('errWordFail', undefined, 'Failed to look up word meaning.') };
      } catch {
        this._wordLookupFailedUntil.set(exactKey, Date.now() + WORD_LOOKUP_FAIL_COOLDOWN_MS);
        return { ok: false, error: t('errWordConnFail', undefined, 'Failed to connect for word lookup.') };
      } finally {
        this._wordMeaningInFlight.delete(exactKey);
      }
    })();

    this._wordMeaningInFlight.set(exactKey, promise);
    return promise;
  }

  async _handleChunkPromoteWord({ cue, word, wordIdx, lookupResult }) {
    if (!cue || !cue.id || !lookupResult) return { promoted: false };
    const startHydrateKey = this._getCurrentChunkHydrateKey();
    if (startHydrateKey && this._chunkHydratedKey !== startHydrateKey) {
      await this._ensureChunkCacheHydrated();
      if (this._getCurrentChunkHydrateKey() !== startHydrateKey) {
        return { promoted: false };
      }
    }
    const existing = this._chunkCache.get(cue.id);
    const existingChunks = existing && Array.isArray(existing.chunks) ? existing.chunks : [];

    const res = promoteWordLookupToCueChunks({
      cueText: cue.text,
      existingChunks,
      clickedWord: word,
      clickedWordIdx: wordIdx,
      lookupResult,
      chunkFilter: this.settings.get().chunkFilter,
    });

    if (res.promoted) {
      this._chunkCache.set(cue.id, { source: 'ai', chunks: res.chunks });
      this._chunkRevision += 1;
      await this._persistCurrentChunkCache();
      this._pushStateToSidePanel();
    }
    return res;
  }

  async _handleChunkRemove({ cue, chunk }) {
    if (!cue || !cue.id || !chunk) return;
    const existing = this._chunkCache.get(cue.id);
    const existingChunks = existing && Array.isArray(existing.chunks) ? existing.chunks : [];
    const nextChunks = removeChunkFromCueChunks(existingChunks, chunk);
    this._chunkCache.set(cue.id, { source: 'ai', chunks: nextChunks });
    this._chunkRevision += 1;
    await this._persistCurrentChunkCache();
    this._pushStateToSidePanel();
  }

  async _clearChunkCacheItem({ cue, chunk, word }) {
    if (!cue) return;
    const cueId = cue.id || '';

    // 1. Remove targeted chunk from cue cache & persist
    if (chunk && cueId) {
      const existing = this._chunkCache.get(cueId);
      const existingChunks = existing && Array.isArray(existing.chunks) ? existing.chunks : [];
      const nextChunks = removeChunkFromCueChunks(existingChunks, chunk);
      this._chunkCache.set(cueId, { source: 'ai', chunks: nextChunks });
      this._chunkRevision += 1;
      await this._persistCurrentChunkCache();
      this._pushStateToSidePanel();
    }

    // 2. Purge word meaning cache + negative cooldown cache for exact cue and wildcard words
    const normSet = new Set();
    const collectWords = (raw) => {
      const parts = String(raw || '')
        .replace(/[’‘`]/g, "'")
        .split(/[^A-Za-z0-9'-]+/)
        .map((w) => w.trim().toLowerCase().replace(/^[^a-z0-9'-]+|[^a-z0-9'-]+$/gi, ''))
        .filter(Boolean);
      for (const p of parts) normSet.add(p);
    };
    collectWords(word);
    if (chunk) {
      collectWords(chunk.surface);
      collectWords(chunk.baseForm);
    }

    for (const norm of normSet) {
      if (cueId) {
        const exactKey = `${cueId}|${norm}`;
        this._wordMeaningCache.delete(exactKey);
        this._wordMeaningInFlight.delete(exactKey);
        this._wordLookupFailedUntil.delete(exactKey);
      }
      const suffix = `|${norm}`;
      for (const key of Array.from(this._wordMeaningCache.keys())) {
        if (key.endsWith(suffix)) this._wordMeaningCache.delete(key);
      }
      for (const key of Array.from(this._wordLookupFailedUntil.keys())) {
        if (key.endsWith(suffix)) this._wordLookupFailedUntil.delete(key);
      }
    }

    const displayLabel = String(chunk?.surface || word || '').trim();
    if (displayLabel && this.ui && typeof this.ui.showToast === 'function') {
      this.ui.showToast(
        t(
          'toastChunkCacheItemCleared',
          [displayLabel],
          `Cleared chunk cache for "${displayLabel}" — Alt+hover to re-analyze`
        )
      );
    }
  }

  _handleChunkOpenSearch({ term, mode, url }) {
    if (!url) return;
    safeRuntimeSend({
      type: 'DLP_CHUNK_OPEN_SEARCH_TAB',
      term,
      mode,
      url,
      searchTabMode: this.settings.get().chunkApi?.searchTabMode || 'reuse',
    });
  }

  /**
   * Left-click on primary subtitle text -> 1-shot replay of that single cue
   * with auto-pause at `cue.end - 0.025s` (reusing the common clip tracker).
   */
  async playSingleCueReplay(cue) {
    if (!cue || !Number.isFinite(cue.start) || !Number.isFinite(cue.end)) return;
    const stopEnd = Math.max(cue.start + 0.12, cue.end - SUBTITLE_REPLAY_STOP_TAIL_SEC);
    const token = ++this._clipPlaySeq;
    const nowMs = Date.now();
    const tracker = createBookmarkClipTracker(
      {
        id: cue.id,
        cueId: cue.id,
        start: cue.start,
        end: stopEnd,
        cueCount: 1,
      },
      token,
      nowMs,
      { stopTailSec: 0, isSubtitleReplay: true }
    );
    if (!tracker) return;

    this._hoverPausedByChunk = false;
    this._lastFinishedBookmarkClip = null;
    this._lastFinishedSubtitleReplay = null;
    this._rhythmRepeatCue = null;
    this._rhythmRepeatLanded = false;
    this._activeClipStop = tracker;
    this._setSeekAnchor(cue, nowMs);

    const res = await this.clock.seek(cue.start, {
      cueId: cue.id,
      resume: true,
    });

    if (!this._activeClipStop || this._activeClipStop.token !== token) return;
    if (res && (res.status === 'cancelled' || res.status === 'failed' || res.status === 'timeout')) {
      this._activeClipStop = null;
      return;
    }
    if (this._anchoredCueId === cue.id) {
      this._anchorSettled = true;
    }

    if (this.clock.isPaused()) {
      await this.clock.resume();
    }
    if (!this._activeClipStop || this._activeClipStop.token !== token) return;

    this._activeClipStop.armed = true;
    this._activeClipStop.armedAt = Date.now();
  }
}

const app = new NetflixLanguagePlayerApp();
app.init();
