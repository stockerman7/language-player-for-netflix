// Netflix subtitle adapter (ISOLATED World).
// Drop-in interface compatible with the shared subtitle adapter contract:
// - Discovers full track list via MAIN World netflix-bridge (getTimedTextTrackList + DFS)
// - Resolves 'lazy' sentinel URLs on-demand via serialized MAIN World track switch
// - Fetches IMSC/TTML/VTT via AbortController-guarded HTTP fetch & parses via parser.js
// - Suppresses Netflix native DOM subtitles (.player-timedtext) cleanly (also prevents lazy flicker)
// - Resets caches & aborts in-flight fetches on SPA /watch/{id} episode transitions
// - Preserves 100% of manual sync, AI Auto-Sync, and slot state contracts for common UI

import { fnv1a, normalizeCues } from '../core/subtitles.js';
import { parseNetflixSubtitle } from './parser.js';

const SUBTITLE_CHANNEL = 'nlp:subtitle-bridge';
const NATIVE_HIDE_STYLE_ID = 'nlp-hide-native-subtitles';
const WATCH_PATH_RE = /(?:^|\/)watch\/(\d+)(?:\/|$)/i;
const BRIDGE_REQUEST_TIMEOUT_MS = 16_000;
const FETCH_TIMEOUT_MS = 15_000;
const EMPTY_TRACKS_RETRY_DELAYS_MS = [1000, 2000, 3500];

function extractWatchMovieId(pathname) {
  const m = String(pathname || '').match(WATCH_PATH_RE);
  return m && m[1] ? m[1] : '';
}

export class NetflixSubtitleAdapter {
  constructor(options = {}) {
    this._win = options.windowRef || (typeof window !== 'undefined' ? window : null);
    this._doc = options.documentRef || (typeof document !== 'undefined' ? document : null);
    this._clock = options.clock || null;
    this._getPathname =
      options.getPathname || (() => (this._win && this._win.location ? this._win.location.pathname : ''));
    this._getHref =
      options.getHref || (() => (this._win && this._win.location ? this._win.location.href : this._getPathname()));
    this._getOrigin =
      options.getOrigin || (() => (this._win && this._win.location ? this._win.location.origin : ''));
    this._postMessage =
      options.postMessage ||
      ((msg) => {
        if (this._win && typeof this._win.postMessage === 'function') {
          this._win.postMessage(msg, this._getOrigin());
        }
      });
    this._customFetch = options.fetchResource || null;
    this._log = options.log || (() => {});

    this._generation = 1;
    this._requestSeq = 0;
    this._pendingBridgeRequests = new Map();
    this._activeAbortControllers = new Set();
    this._retryTimers = [];
    this._emptyRetryCount = 0;
    this._lastSyncedLocation = '';
    this._lastSyncedMovieId = '';

    // Discovered tracks & caches for current episode generation
    this._tracks = [];
    this._trackById = new Map();
    this._resolvedUrlByTrackId = new Map();
    this._subtitleTextCache = new Map();

    // User manual subtitle sync offset (seconds)
    this._manualSyncOffset = 0;

    // AI Auto-Sync state (0.01s precision)
    this._aiSync = {
      enabled: false,
      active: false,
      status: 'idle',
      startOffset: 0,
      endOffset: 0,
      matchedCount: 0,
      model: '',
      message: '',
      error: '',
    };

    // Per-slot state ('primary' | 'secondary')
    this._slots = {
      primary: this._createEmptySlotState(),
      secondary: this._createEmptySlotState(),
    };
    this._preferredLanguages = {
      primary: '',
      secondary: 'none',
    };

    // Native subtitle suppression (Netflix .player-timedtext DOM + any HTML5 TextTracks)
    this._activeVideo = null;
    this._originalTrackModes = new WeakMap();
    this._suppressNative = true;
    this._boundOnLoadedMetadata = this._handleLoadedMetadata.bind(this);
    this._boundOnCanPlay = this._handleVideoReady.bind(this);
    this._boundOnMessage = this._onMessage.bind(this);

    this._listeners = new Set();
    this._started = false;
  }

  _createEmptySlotState() {
    return {
      track: null,
      status: 'idle', // 'idle' | 'loading' | 'ready' | 'error'
      alignmentSource: 'none', // 'none' | 'direct'
      alignmentOffset: 0,
      rawMediaCues: [],
      cues: [],
      loadedSegments: 0,
      totalSegments: 0,
      error: null,
      downloadToken: 0,
    };
  }

  start() {
    if (this._started) return;
    this._started = true;
    if (this._win && typeof this._win.addEventListener === 'function') {
      this._win.addEventListener('message', this._boundOnMessage);
    }
    this._applyNativeSuppressionStyle();
    if (this._clock) {
      this.bindVideo(this._clock.getVideo());
      this._unsubVideo = this._clock.onVideoChange((video) => this.bindVideo(video));
    }
    if (extractWatchMovieId(this._getPathname())) {
      this.requestSync();
    }
  }

  destroy() {
    if (!this._started) return;
    this._started = false;
    this._clearRetryTimers();
    this._abortAllFetches();
    this._rejectAllPendingBridgeRequests('destroyed');
    if (this._win && typeof this._win.removeEventListener === 'function') {
      this._win.removeEventListener('message', this._boundOnMessage);
    }
    if (this._unsubVideo) {
      this._unsubVideo();
      this._unsubVideo = null;
    }
    this._detachVideo();
    this._removeNativeSuppressionStyle();
    this._listeners.clear();
  }

  setNativeSuppression(enabled) {
    this._suppressNative = Boolean(enabled);
    this._applyNativeSuppressionStyle();
    if (this._suppressNative) {
      this._suppressVideoTextTracks();
    } else {
      this._restoreVideoTextTracks();
    }
  }

  _applyNativeSuppressionStyle() {
    if (!this._doc || typeof this._doc.getElementById !== 'function') return;
    const existing = this._doc.getElementById(NATIVE_HIDE_STYLE_ID);

    if (!this._suppressNative) {
      if (existing && existing.parentNode) {
        existing.parentNode.removeChild(existing);
      }
      return;
    }

    if (existing) return;
    const container = this._doc.head || this._doc.documentElement;
    if (!container || typeof this._doc.createElement !== 'function') return;

    const styleEl = this._doc.createElement('style');
    styleEl.id = NATIVE_HIDE_STYLE_ID;
    styleEl.textContent =
      '.player-timedtext { visibility: hidden !important; opacity: 0 !important; pointer-events: none !important; }';
    container.appendChild(styleEl);
  }

  _removeNativeSuppressionStyle() {
    if (!this._doc || typeof this._doc.getElementById !== 'function') return;
    const existing = this._doc.getElementById(NATIVE_HIDE_STYLE_ID);
    if (existing && existing.parentNode) {
      existing.parentNode.removeChild(existing);
    }
  }

  _suppressVideoTextTracks() {
    if (!this._activeVideo || !this._activeVideo.textTracks) return;
    const list = this._activeVideo.textTracks;
    for (let i = 0; i < list.length; i++) {
      const track = list[i];
      if (track.kind !== 'subtitles' && track.kind !== 'captions') continue;
      if (!this._originalTrackModes.has(track)) {
        this._originalTrackModes.set(track, track.mode);
      }
      if (track.mode === 'showing') {
        try {
          track.mode = 'hidden';
        } catch {
          // Ignore readonly mode
        }
      }
    }
  }

  _restoreVideoTextTracks() {
    if (!this._activeVideo || !this._activeVideo.textTracks) return;
    const list = this._activeVideo.textTracks;
    for (let i = 0; i < list.length; i++) {
      const track = list[i];
      if (this._originalTrackModes.has(track)) {
        try {
          track.mode = this._originalTrackModes.get(track);
        } catch {
          // Ignore
        }
      }
    }
  }

  bindVideo(video) {
    if (video === this._activeVideo) return;
    this._detachVideo();
    this._activeVideo = video || null;

    if (!this._activeVideo) {
      // <video> disappeared (episode unload or navigated away from /watch/)
      if (!extractWatchMovieId(this._getPathname())) {
        this.resetForEpisodeChange();
      }
      return;
    }

    if (typeof this._activeVideo.addEventListener === 'function') {
      this._activeVideo.addEventListener('loadedmetadata', this._boundOnLoadedMetadata);
      this._activeVideo.addEventListener('canplay', this._boundOnCanPlay);
    }

    if (this._suppressNative) {
      this._suppressVideoTextTracks();
    }

    const movieId = extractWatchMovieId(this._getPathname());
    if (movieId) {
      if (this._lastSyncedMovieId && this._lastSyncedMovieId !== movieId) {
        this.resetForEpisodeChange();
      }
      if (this._tracks.length === 0) {
        this.requestSync();
      }
    }
  }

  _detachVideo() {
    if (this._activeVideo && typeof this._activeVideo.removeEventListener === 'function') {
      this._activeVideo.removeEventListener('loadedmetadata', this._boundOnLoadedMetadata);
      this._activeVideo.removeEventListener('canplay', this._boundOnCanPlay);
    }
    this._activeVideo = null;
  }

  _handleLoadedMetadata() {
    // 0ms debounce on Netflix (spec §6.1)
    const pathname = this._getPathname();
    const href = this._getHref();
    const movieId = extractWatchMovieId(pathname);

    if (!movieId) {
      this.resetForEpisodeChange();
      return;
    }

    // Guard against MSE blob URL rotation on the same episode URL (spec §5.1)
    if (this._tracks.length > 0 && this._lastSyncedLocation === href) {
      return;
    }

    if (this._lastSyncedMovieId && this._lastSyncedMovieId !== movieId) {
      this.resetForEpisodeChange();
    }

    this.requestSync();
  }

  _handleVideoReady() {
    const movieId = extractWatchMovieId(this._getPathname());
    if (movieId && this._tracks.length === 0) {
      this.requestSync();
    }
  }

  /**
   * Reset all per-episode caches, abort in-flight fetches, increment generation,
   * and notify UI subscribers.
   */
  resetForEpisodeChange() {
    this._clearRetryTimers();
    this._abortAllFetches();
    this._rejectAllPendingBridgeRequests('episode-reset');

    this._generation += 1;
    this._emptyRetryCount = 0;
    this._lastSyncedLocation = '';
    this._lastSyncedMovieId = '';
    this._tracks = [];
    this._trackById.clear();
    this._resolvedUrlByTrackId.clear();
    this._subtitleTextCache.clear();
    this._manualSyncOffset = 0;
    this._aiSync = {
      ...this._aiSync,
      active: false,
      status: 'idle',
      startOffset: 0,
      endOffset: 0,
      matchedCount: 0,
      model: '',
      message: '',
      error: '',
    };
    this._slots.primary = this._createEmptySlotState();
    this._slots.secondary = this._createEmptySlotState();
    this._log('Adapter reset for new episode generation', this._generation);
    this._notify();
  }

  requestSync() {
    const pathname = this._getPathname();
    const movieId = extractWatchMovieId(pathname);
    if (!movieId) {
      if (this._tracks.length > 0 || this._lastSyncedMovieId) {
        this.resetForEpisodeChange();
      }
      return;
    }

    if (this._lastSyncedMovieId && this._lastSyncedMovieId !== movieId) {
      this.resetForEpisodeChange();
    }

    const expectedGen = this._generation;
    const requestId = `nlp-tracks-${++this._requestSeq}`;
    this._pendingBridgeRequests.set(requestId, {
      type: 'get-tracks',
      generation: expectedGen,
      expectedMovieId: movieId,
      href: this._getHref(),
    });

    this._postMessage({
      channel: SUBTITLE_CHANNEL,
      direction: 'to-main',
      type: 'get-tracks',
      requestId,
      expectedMovieId: movieId,
      pathname,
    });
  }

  subscribe(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  getState() {
    return {
      generation: this._generation,
      tracks: this._tracks,
      manualSyncOffset: this._manualSyncOffset,
      aiSync: { ...this._aiSync },
      primary: this._publicSlotState('primary'),
      secondary: this._publicSlotState('secondary'),
    };
  }

  getManualSyncOffset() {
    return this._manualSyncOffset;
  }

  setAiSyncEnabled(enabled) {
    const next = Boolean(enabled);
    if (this._aiSync.enabled === next) return;
    this._aiSync.enabled = next;
    if (!next && this._aiSync.status === 'error') {
      this._aiSync.status = 'idle';
      this._aiSync.error = '';
    }
    this._rebuildCuesWithManualOffset('primary');
    this._rebuildCuesWithManualOffset('secondary');
    this._notify();
  }

  setAiSyncStatus({ status, message = '', error = '' }) {
    this._aiSync.status = status || 'idle';
    this._aiSync.message = message || '';
    this._aiSync.error = error || '';
    this._notify();
  }

  applyAiSyncResult({ startOffset, endOffset, matchedCount = 0, model = '' }, { forceEnable = true } = {}) {
    const sOff = Number.isFinite(Number(startOffset))
      ? Math.round(Number(startOffset) * 100) / 100
      : 0;
    const eOff = sOff;

    if (forceEnable) {
      this._manualSyncOffset = 0;
    }
    this._aiSync = {
      ...this._aiSync,
      enabled: forceEnable ? true : this._aiSync.enabled,
      active: true,
      status: 'synced',
      startOffset: sOff,
      endOffset: eOff,
      matchedCount,
      model,
      message: '',
      error: '',
    };
    this._rebuildCuesWithManualOffset('primary');
    this._rebuildCuesWithManualOffset('secondary');
    this._log(forceEnable ? 'AI Auto-Sync applied' : 'AI Auto-Sync restored from cache', {
      startOffset: sOff,
      endOffset: eOff,
      matchedCount,
      model,
      enabled: this._aiSync.enabled,
    });
    this._notify();
  }

  clearAiSync(status = 'idle') {
    const wasActive = this._aiSync.active || this._aiSync.status !== status;
    this._aiSync = {
      ...this._aiSync,
      active: false,
      status,
      startOffset: 0,
      endOffset: 0,
      matchedCount: 0,
      model: '',
      message: '',
      error: '',
    };
    if (wasActive) {
      this._rebuildCuesWithManualOffset('primary');
      this._rebuildCuesWithManualOffset('secondary');
      this._notify();
    }
  }

  resetAllSync() {
    this._manualSyncOffset = 0;
    this._aiSync = {
      ...this._aiSync,
      active: false,
      status: 'reset',
      startOffset: 0,
      endOffset: 0,
      matchedCount: 0,
      model: '',
      message: '',
      error: '',
    };
    this._rebuildCuesWithManualOffset('primary');
    this._rebuildCuesWithManualOffset('secondary');
    this._log('All manual & AI sync offsets reset to original subtitle timing');
    this._notify();
  }

  getBasePrimaryCues() {
    const slot = this._slots.primary;
    if (!slot || !slot.track || slot.status !== 'ready') return [];
    return this._buildAlignedCues(slot.rawMediaCues, slot.alignmentOffset, 0, 0);
  }

  _getEffectiveSyncDeltas() {
    const aiStart = this._aiSync.enabled && this._aiSync.active ? this._aiSync.startOffset : 0;
    const aiEnd = this._aiSync.enabled && this._aiSync.active ? this._aiSync.endOffset : 0;
    return {
      startDelta: this._manualSyncOffset + aiStart,
      endDelta: this._manualSyncOffset + aiEnd,
    };
  }

  setManualSyncOffset(offsetSec) {
    const safe = Number.isFinite(offsetSec) ? Math.round(offsetSec * 1000) / 1000 : 0;
    if (safe === this._manualSyncOffset) return this._manualSyncOffset;
    this._manualSyncOffset = safe;
    this._rebuildCuesWithManualOffset('primary');
    this._rebuildCuesWithManualOffset('secondary');
    this._log('Manual sync offset updated', `${safe >= 0 ? '+' : ''}${safe.toFixed(2)}s`);
    this._notify();
    return this._manualSyncOffset;
  }

  nudgeManualSync(deltaSec) {
    return this.setManualSyncOffset(this._manualSyncOffset + deltaSec);
  }

  syncCueToTime(cue, currentTime) {
    if (!cue || !Number.isFinite(cue.start) || !Number.isFinite(currentTime)) {
      return this._manualSyncOffset;
    }
    const delta = currentTime - cue.start;
    return this.nudgeManualSync(delta);
  }

  _rebuildCuesWithManualOffset(slotName) {
    const slot = this._slots[slotName];
    if (!slot || !slot.track || slot.status !== 'ready') return;
    const { startDelta, endDelta } = this._getEffectiveSyncDeltas();
    slot.cues = this._buildAlignedCues(
      slot.rawMediaCues,
      slot.alignmentOffset,
      startDelta,
      endDelta
    );
  }

  _publicSlotState(slotName) {
    const s = this._slots[slotName];
    return {
      track: s.track,
      status: s.status,
      alignmentSource: s.alignmentSource,
      alignmentOffset: s.alignmentOffset,
      cues: s.cues,
      loadedSegments: s.loadedSegments,
      totalSegments: s.totalSegments,
      error: s.error,
    };
  }

  setPreferences({ primary, secondary }) {
    let primaryChanged = false;
    let secondaryChanged = false;

    if (typeof primary === 'string' && primary !== this._preferredLanguages.primary) {
      this._preferredLanguages.primary = primary;
      primaryChanged = true;
    }
    if (typeof secondary === 'string' && secondary !== this._preferredLanguages.secondary) {
      this._preferredLanguages.secondary = secondary;
      secondaryChanged = true;
    }

    if (primaryChanged) this._selectAndLoadSlot('primary');
    if (secondaryChanged) this._selectAndLoadSlot('secondary');
  }

  /**
   * Direct ingestion helper (also used by unit tests).
   */
  ingestBridgeMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'tracks-data') {
      this._handleTracksData(msg);
    } else if (msg.type === 'lazy-url-result') {
      this._handleLazyUrlResult(msg);
    } else if (msg.type === 'reset') {
      this.resetForEpisodeChange();
    }
  }

  _onMessage(event) {
    if (this._win && event.source !== this._win) return;
    if (this._getOrigin() && event.origin !== this._getOrigin()) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.channel !== SUBTITLE_CHANNEL || msg.direction !== 'to-isolated') return;
    this.ingestBridgeMessage(msg);
  }

  _handleTracksData(msg) {
    let pending = null;
    if (msg.requestId && this._pendingBridgeRequests.has(msg.requestId)) {
      pending = this._pendingBridgeRequests.get(msg.requestId);
      this._pendingBridgeRequests.delete(msg.requestId);
      if (pending.generation !== this._generation) {
        return; // Stale response from previous episode
      }
    }

    const currentMovieId = extractWatchMovieId(this._getPathname());
    if (currentMovieId && msg.movieId && String(msg.movieId) !== currentMovieId) {
      return; // Episode navigated while waiting for response
    }

    const incoming = Array.isArray(msg.tracks) ? msg.tracks : [];
    if (!msg.ok || incoming.length === 0) {
      if (currentMovieId && this._tracks.length === 0) {
        this._scheduleEmptyTracksRetry();
      }
      return;
    }

    this._clearRetryTimers();
    this._emptyRetryCount = 0;
    this._lastSyncedLocation = (pending && pending.href) || this._getHref();
    this._lastSyncedMovieId = String(msg.movieId || currentMovieId || '');

    let addedCount = 0;
    for (const raw of incoming) {
      if (!raw || !raw.language) continue;
      const trackId = String(raw.trackId || '');
      const language = String(raw.language);
      const label = String(raw.label || language);
      const id = raw.id || fnv1a(`${language}|${label}|${trackId}`);
      const url = typeof raw.url === 'string' && raw.url ? raw.url : 'lazy';

      if (url !== 'lazy' && trackId) {
        this._resolvedUrlByTrackId.set(trackId, url);
      }

      if (!this._trackById.has(id)) {
        const normalized = {
          id,
          trackId,
          bcp47: raw.bcp47 || language.replace(/-cc$/i, ''),
          language,
          label,
          url,
          forced: Boolean(raw.forced),
          default: Boolean(raw.default),
          isSDH: Boolean(raw.isSDH),
          extension: raw.extension || 'nfimsc',
        };
        this._tracks.push(normalized);
        this._trackById.set(id, normalized);
        addedCount += 1;
      } else if (url !== 'lazy') {
        const existing = this._trackById.get(id);
        if (existing.url === 'lazy') existing.url = url;
      }
    }

    if (addedCount > 0) {
      this._log(`Discovered ${addedCount} Netflix subtitle tracks`, {
        movieId: this._lastSyncedMovieId,
        total: this._tracks.length,
      });
      this._selectAndLoadSlot('primary');
      this._selectAndLoadSlot('secondary');
      this._notify();
    }
  }

  _scheduleEmptyTracksRetry() {
    if (this._emptyRetryCount >= EMPTY_TRACKS_RETRY_DELAYS_MS.length) return;
    const delay = EMPTY_TRACKS_RETRY_DELAYS_MS[this._emptyRetryCount++];
    const gen = this._generation;
    const id = setTimeout(() => {
      if (!this._started || this._generation !== gen || this._tracks.length > 0) return;
      if (extractWatchMovieId(this._getPathname())) {
        this.requestSync();
      }
    }, delay);
    if (id && typeof id.unref === 'function') id.unref();
    this._retryTimers.push(id);
  }

  _clearRetryTimers() {
    for (const id of this._retryTimers) clearTimeout(id);
    this._retryTimers = [];
  }

  _resolveTrackForPreference(pref, slotName = 'primary') {
    if (!this._tracks.length) return null;
    if (pref === 'none') return null;

    if (pref) {
      // 1. Exact track ID match
      if (this._trackById.has(pref)) {
        return this._trackById.get(pref);
      }

      // 2. Composite preference key: "language|label|forcedFlag"
      if (pref.includes('|')) {
        const [prefLang = '', prefLabel = '', prefForced = ''] = pref.split('|');
        const exactComposite = this._tracks.find(
          (t) =>
            t.language.toLowerCase() === prefLang.toLowerCase() &&
            t.label === prefLabel &&
            (t.forced ? 'F' : '') === prefForced
        );
        if (exactComposite) return exactComposite;

        // Cross-episode fallback: exact language (preserving -cc choice) -> base language
        const exactLangPool = this._tracks.filter(
          (t) =>
            t.language.toLowerCase() === prefLang.toLowerCase() &&
            (t.forced ? 'F' : '') === prefForced
        );
        if (exactLangPool.length > 0) {
          return exactLangPool[0];
        }

        const baseLangPool = this._tracks.filter(
          (t) =>
            t.language.toLowerCase().split('-')[0] === prefLang.toLowerCase().split('-')[0] &&
            (t.forced ? 'F' : '') === prefForced
        );
        if (baseLangPool.length > 0) {
          return baseLangPool.find((t) => !t.isSDH) || baseLangPool[0];
        }
      }

      // 3. Language match (prefer non-forced, non-SDH)
      const prefLower = pref.split('|')[0].toLowerCase();
      const baseLang = prefLower.split('-')[0];

      const exactMatches = this._tracks.filter((t) => t.language.toLowerCase() === prefLower);
      const baseMatches = this._tracks.filter(
        (t) => t.language.toLowerCase().split('-')[0] === baseLang
      );
      const pool = exactMatches.length > 0 ? exactMatches : baseMatches;
      if (pool.length > 0) {
        return (
          pool.find((t) => !t.forced && !t.isSDH) ||
          pool.find((t) => !t.forced) ||
          pool[0]
        );
      }

      if (slotName === 'secondary') return null;
    }

    // Default auto-selection: English preferred, else first non-forced
    const enTracks = this._tracks.filter((t) => t.language.toLowerCase().split('-')[0] === 'en');
    if (enTracks.length > 0) {
      return (
        enTracks.find((t) => !t.forced && !t.isSDH) ||
        enTracks.find((t) => !t.forced) ||
        enTracks[0]
      );
    }

    return this._tracks.find((t) => !t.forced) || this._tracks[0];
  }

  _selectAndLoadSlot(slotName) {
    const pref = this._preferredLanguages[slotName];
    const resolved = this._resolveTrackForPreference(pref, slotName);
    const slot = this._slots[slotName];

    if (!resolved) {
      if (slot.track !== null || slot.cues.length > 0) {
        this._slots[slotName] = this._createEmptySlotState();
        this._notify();
      }
      return;
    }

    if (slot.track && slot.track.id === resolved.id && (slot.status === 'loading' || slot.status === 'ready')) {
      return;
    }

    const nextToken = slot.downloadToken + 1;
    this._slots[slotName] = {
      ...this._createEmptySlotState(),
      track: resolved,
      status: 'loading',
      totalSegments: 1,
      loadedSegments: 0,
      downloadToken: nextToken,
    };
    this._notify();
    this._downloadTrack(slotName, resolved, this._generation, nextToken);
  }

  _requestLazyTrackUrl(track, expectedGen) {
    const requestId = `nlp-lazy-${++this._requestSeq}`;
    const expectedMovieId = this._lastSyncedMovieId || extractWatchMovieId(this._getPathname());

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this._pendingBridgeRequests.has(requestId)) {
          this._pendingBridgeRequests.delete(requestId);
          reject(new Error('lazy-url-timeout'));
        }
      }, BRIDGE_REQUEST_TIMEOUT_MS);
      if (timer && typeof timer.unref === 'function') timer.unref();

      this._pendingBridgeRequests.set(requestId, {
        type: 'resolve-lazy-url',
        generation: expectedGen,
        resolve,
        reject,
        timer,
      });

      this._postMessage({
        channel: SUBTITLE_CHANNEL,
        direction: 'to-main',
        type: 'resolve-lazy-url',
        requestId,
        trackId: track.trackId,
        language: track.language,
        expectedMovieId,
        pathname: this._getPathname(),
      });
    });
  }

  _handleLazyUrlResult(msg) {
    const entry = this._pendingBridgeRequests.get(msg.requestId);
    if (!entry) return;
    this._pendingBridgeRequests.delete(msg.requestId);
    if (entry.timer) clearTimeout(entry.timer);

    if (entry.generation !== this._generation) {
      entry.reject(new Error('stale-generation'));
      return;
    }

    if (!msg.ok || !msg.url) {
      entry.reject(new Error(msg.error || 'lazy-url-unavailable'));
      return;
    }

    if (msg.trackId) {
      this._resolvedUrlByTrackId.set(String(msg.trackId), msg.url);
    }
    entry.resolve(msg.url);
  }

  _rejectAllPendingBridgeRequests(reason) {
    for (const [, entry] of this._pendingBridgeRequests) {
      if (entry.timer) clearTimeout(entry.timer);
      if (typeof entry.reject === 'function') {
        entry.reject(new Error(reason));
      }
    }
    this._pendingBridgeRequests.clear();
  }

  async _fetchSubtitleText(url, expectedGen) {
    if (this._customFetch) {
      return this._customFetch(url, expectedGen);
    }

    const controller = new AbortController();
    this._activeAbortControllers.add(controller);
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();

    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) {
        throw new Error(`http-${response.status}`);
      }
      return await response.text();
    } finally {
      clearTimeout(timer);
      this._activeAbortControllers.delete(controller);
    }
  }

  _abortAllFetches() {
    for (const controller of this._activeAbortControllers) {
      try {
        controller.abort();
      } catch {
        // Ignore
      }
    }
    this._activeAbortControllers.clear();
  }

  _isOwnerValid(slotName, trackId, expectedGen, expectedToken) {
    if (this._generation !== expectedGen) return false;
    const slot = this._slots[slotName];
    return Boolean(slot && slot.track && slot.track.id === trackId && slot.downloadToken === expectedToken);
  }

  async _downloadTrack(slotName, track, expectedGen, expectedToken) {
    try {
      let subtitleText = this._subtitleTextCache.get(track.id);

      if (!subtitleText) {
        let url =
          (track.url && track.url !== 'lazy' ? track.url : null) ||
          (track.trackId ? this._resolvedUrlByTrackId.get(track.trackId) : null);

        if (!url) {
          url = await this._requestLazyTrackUrl(track, expectedGen);
          if (!this._isOwnerValid(slotName, track.id, expectedGen, expectedToken)) return;
          track.url = url;
        }

        subtitleText = await this._fetchSubtitleText(url, expectedGen);
        if (!this._isOwnerValid(slotName, track.id, expectedGen, expectedToken)) return;
        this._subtitleTextCache.set(track.id, subtitleText);
      }

      if (!this._isOwnerValid(slotName, track.id, expectedGen, expectedToken)) return;

      const rawMediaCues = parseNetflixSubtitle(subtitleText, track.extension);
      const slot = this._slots[slotName];
      slot.rawMediaCues = rawMediaCues;
      slot.alignmentSource = 'direct';
      slot.alignmentOffset = 0;
      slot.loadedSegments = 1;
      slot.totalSegments = 1;
      slot.status = 'ready';

      const { startDelta, endDelta } = this._getEffectiveSyncDeltas();
      slot.cues = this._buildAlignedCues(rawMediaCues, 0, startDelta, endDelta);

      this._log(`Track ready [${slotName}] ${track.label} (${track.language})`, {
        cues: slot.cues.length,
        alignmentSource: slot.alignmentSource,
      });
      this._notify();
    } catch (err) {
      if (!this._isOwnerValid(slotName, track.id, expectedGen, expectedToken)) return;
      const slot = this._slots[slotName];
      slot.status = 'error';
      slot.error = String(err && err.message ? err.message : err);
      this._log(`Track download failed [${slotName}]`, slot.error);
      this._notify();
    }
  }

  _buildAlignedCues(rawMediaCues, baseOffset, startDelta = 0, endDelta = 0) {
    const shifted = [];
    for (const c of rawMediaCues) {
      const baseStart = Math.max(0, c.start + baseOffset);
      const baseEnd = Math.max(baseStart + 0.15, c.end + baseOffset);
      const rawStart = c.start + baseOffset + startDelta;
      const rawEnd = c.end + baseOffset + endDelta;
      if (rawEnd <= 0) continue;
      const start = Math.max(0, rawStart);
      const end = Math.max(start + 0.15, rawEnd);
      shifted.push({
        start,
        end,
        baseStart,
        baseEnd,
        text: c.text,
      });
    }
    return normalizeCues(shifted);
  }

  _notify() {
    const state = this.getState();
    for (const fn of this._listeners) {
      try {
        fn(state);
      } catch {
        // Isolate subscriber errors
      }
    }
  }
}
