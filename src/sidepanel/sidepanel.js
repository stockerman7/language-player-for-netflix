// Chrome Side Panel controller: connects to the active Netflix tab's content script
// and renders the [자막], [설정], and [단축키] tabs cleanly beside the video.

import { HOTKEY_ACTIONS, SettingsStore } from '../storage/settings.js';
import { NON_REPEATABLE_ACTIONS, REPEAT_THROTTLE_MS } from '../content/hotkeys.js';
import { extractEpisodeKey } from '../storage/ai-sync-cache.js';
import { clearAllChunkCache } from '../storage/chunk-cache.js';
import {
  BOOKMARKS_STORAGE_KEY,
  loadEpisodeBookmarks,
  saveEpisodeBookmarks,
} from '../storage/bookmarks.js';
import { DEFAULT_CAPTURE_DURATION_MS, recordAudioStreamClip } from '../core/audio-capture.js';
import { applyDocumentI18n, t } from '../core/i18n.js';
import { SubtitlesTab } from '../ui/tab-subtitles.js';
import { SettingsTab } from '../ui/tab-settings.js';
import { HotkeysTab } from '../ui/tab-hotkeys.js';
import { ApiTab } from '../ui/tab-api.js';
import { attachSidePanelPointerAutoBlur } from './focus-guard.js';

const CHUNK_STAT_MODE_KEY = 'dlp_chunk_stat_mode';

const EMPTY_ADAPTER_STATE = {
  generation: 0,
  tracks: [],
  manualSyncOffset: 0,
  aiSync: {
    enabled: false,
    active: false,
    status: 'idle',
    startOffset: 0,
    endOffset: 0,
    matchedCount: 0,
    model: '',
    message: '',
    error: '',
  },
  primary: {
    track: null,
    status: 'idle',
    alignmentSource: 'none',
    alignmentOffset: 0,
    cues: [],
    loadedSegments: 0,
    totalSegments: 0,
    error: null,
  },
  secondary: {
    track: null,
    status: 'idle',
    alignmentSource: 'none',
    alignmentOffset: 0,
    cues: [],
    loadedSegments: 0,
    totalSegments: 0,
    error: null,
  },
};

function isNetflixUrl(url) {
  return typeof url === 'string' && /^https:\/\/([^/]+\.)?netflix\.com\//i.test(url);
}

class SidePanelController {
  constructor() {
    this.settings = new SettingsStore();
    this.windowId = null;
    this.boundTabId = null;
    this.activeTabId = null;
    this.activeTabUrl = '';
    this.currentPathname = '';
    this.connected = false;
    this.playbackActive = false;
    this.paused = true;
    this.dragSlot = null;
    this.bookmarkFilterActive = false;
    this.chunkState = null;
    this.adapterState = EMPTY_ADAPTER_STATE;
    this.primaryIndex = -1;
    this.activeTabName = 'subtitles';

    this._port = null;
    this._closing = false;
    this._aiRunning = false;
    this._aiNeedsSessionPermission = false;
    this._sessionAudioStream = null;
    this._autoAttemptedEpisodes = new Set();
    this._starredEpisodeKey = '';
    this._starredKeys = new Set();
    this._bookmarkStorageListener = null;
    this._lastCurrentTime = 0;
    this._lastSelfHealAt = 0;
    this._retryTimers = [];
    this._healthTimer = null;
    this._isRecordingHotkey = false;
    this._lastPanelHotkeyCode = '';
    this._lastPanelHotkeyAt = 0;
    this._detachPointerAutoBlur = null;

    this._bodyEl = document.getElementById('dlp-sp-body');
    this._brandDot = document.getElementById('dlp-brand-dot');
    this._enabledSwitch = document.getElementById('dlp-enabled-switch');
    this._enabledLabel = document.getElementById('dlp-enabled-label');
    this._aiSwitch = document.getElementById('dlp-ai-switch');
    this._aiLabel = document.getElementById('dlp-ai-label');
    this._chunkSwitch = document.getElementById('dlp-chunk-switch');
    this._chunkLabel = document.getElementById('dlp-chunk-label');
    this._connDot = document.getElementById('dlp-conn-dot');
    this._connText = document.getElementById('dlp-conn-text');
    this._chunkStatsBtn = document.getElementById('dlp-chunk-stats-btn');
    this._chunkAiVal = document.getElementById('dlp-chunk-ai-val');
    this._chunkLocalVal = document.getElementById('dlp-chunk-local-val');
    this._chunkLocalItem = this._chunkLocalVal ? this._chunkLocalVal.parentElement : null;
    this._chunkStatMode = this._loadChunkStatMode();
    this._hiddenBadge = document.getElementById('dlp-hidden-badge');
    this._tabButtons = Array.from(document.querySelectorAll('.dlp-tab-btn'));

    this._hotkeysProxy = {
      setRecording: (recording) => {
        this._isRecordingHotkey = Boolean(recording);
        this._sendToActiveTab({ type: 'DLP_SET_RECORDING', recording: this._isRecordingHotkey });
      },
    };

    this.subtitlesTab = new SubtitlesTab({
      onSeekCue: (cue) => this._sendToActiveTab({ type: 'DLP_SEEK_CUE', cue }),
      onPlayBookmarkClip: (clip) => this._sendToActiveTab({ type: 'DLP_PLAY_BOOKMARK_CLIP', clip }),
      onSyncCue: (cue) => this._sendToActiveTab({ type: 'DLP_SYNC_CUE', cue }),
      onResetSync: () => this._sendToActiveTab({ type: 'DLP_RESET_SYNC' }),
      onRunAiSync: () => this._triggerAiAutoSync(),
      onToggleSecondaryInList: (show) => {
        this.settings.update({ showSecondaryInList: show });
      },
      onToggleStar: (bookmarkKey) => this._toggleCueBookmark(bookmarkKey),
      onClearAllStars: () => this._clearAllEpisodeBookmarks(),
      onToggleBookmarkFilter: (active) => {
        this.bookmarkFilterActive = Boolean(active);
        this._sendToActiveTab({
          type: 'DLP_SET_BOOKMARK_FILTER',
          active: this.bookmarkFilterActive,
        });
      },
      onChangeListTextSize: (size) => {
        this.settings.update({ listTextSize: size });
      },
    });

    this.settingsTab = new SettingsTab({
      onUpdateTrack: (slot, patch) => {
        this.settings.updateTrack(slot, patch);
      },
      onUpdateRhythm: (patch) => {
        this.settings.updateRhythm(patch);
      },
      onToggleDragMode: async (slot) => {
        const res = await this._sendToActiveTab({ type: 'DLP_TOGGLE_DRAG', slot });
        if (res && 'dragSlot' in res) {
          this.dragSlot = res.dragSlot;
          this._renderAll();
        }
      },
    });

    this.hotkeysTab = new HotkeysTab({
      hotkeysManager: this._hotkeysProxy,
      onUpdateHotkey: (action, patch) => {
        this.settings.updateHotkey(action, patch);
      },
      onResetHotkey: (action) => {
        this.settings.resetHotkey(action);
      },
    });

    this.apiTab = new ApiTab({
      onSaveApiConfig: async ({ apiKey, model }) => {
        await this.settings.updateAiSync({ apiKey, model, modelExplicitlyChosen: true });
      },
      onTestConnection: async ({ apiKey, model }) => {
        return chrome.runtime.sendMessage({
          type: 'DLP_TEST_GEMINI_API',
          apiKey,
          model,
        });
      },
      onRunAiSync: () => this._triggerAiAutoSync(),
      onSaveChunkConfig: async ({ apiKey, model }) => {
        await this.settings.updateChunkApi({ apiKey, model });
      },
      onUpdateChunkOptions: async (patch) => {
        await this.settings.updateChunkApi(patch);
      },
      onSaveChunkFilter: async (patch) => {
        await this.settings.updateChunkFilter(patch);
      },
      onClearChunkCache: async () => {
        await clearAllChunkCache();
        await this._sendToActiveTab({ type: 'DLP_CLEAR_CHUNK_CACHE' });
      },
      onContinueChunkAnalysis: async () => {
        return this._sendToActiveTab({ type: 'DLP_CONTINUE_CHUNK_ANALYSIS' });
      },
      onReanalyzeEpisode: async () => {
        return this._sendToActiveTab({ type: 'DLP_REANALYZE_CURRENT_EPISODE' });
      },
    });

    this._panels = {
      subtitles: this.subtitlesTab.el,
      settings: this.settingsTab.el,
      hotkeys: this.hotkeysTab.el,
      api: this.apiTab.el,
    };

    this._bodyEl.append(
      this.subtitlesTab.el,
      this.settingsTab.el,
      this.hotkeysTab.el,
      this.apiTab.el
    );
  }

  _loadChunkStatMode() {
    try {
      const saved = window.localStorage.getItem(CHUNK_STAT_MODE_KEY);
      return saved === 'count' ? 'count' : 'pct';
    } catch {
      return 'pct';
    }
  }

  _saveChunkStatMode(mode) {
    try {
      window.localStorage.setItem(CHUNK_STAT_MODE_KEY, mode);
    } catch {
      // Ignore storage errors
    }
  }

  async init() {
    applyDocumentI18n(document);
    // Select [자막] tab at t=0ms so its flex layout height is ready before first state arrives
    this._selectTab('subtitles');
    this._detachPointerAutoBlur = attachSidePanelPointerAutoBlur(document, window);

    const [win, queriedTabs] = await Promise.all([
      chrome.windows.getCurrent().catch(() => null),
      chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []),
      this.settings.load(),
    ]);
    if (win && typeof win.id === 'number') {
      this.windowId = win.id;
    }
    const initialTab = Array.isArray(queriedTabs) ? queriedTabs[0] : null;
    if (initialTab && typeof initialTab.id === 'number') {
      this.activeTabId = initialTab.id;
      this.activeTabUrl = initialTab.url || '';
      if (isNetflixUrl(initialTab.url)) {
        this.boundTabId = initialTab.id;
      }
    }

    if (this._chunkStatsBtn) {
      this._chunkStatsBtn.addEventListener('click', () => {
        this._chunkStatMode = this._chunkStatMode === 'pct' ? 'count' : 'pct';
        this._saveChunkStatMode(this._chunkStatMode);
        this._renderChunkStatsBadge(this.settings.get());
      });
    }

    this._connectLifecyclePort();

    // Header Extension ON/OFF toggle
    this._enabledSwitch.addEventListener('click', async () => {
      const next = this._enabledSwitch.getAttribute('aria-checked') !== 'true';
      await this.settings.update({ enabled: next });
    });

    // Header AI Auto-Sync ON/OFF toggle
    // IMPORTANT: Call _triggerAiAutoSync() synchronously before any await so getDisplayMedia keeps the click gesture!
    this._aiSwitch.addEventListener('click', () => {
      const next = this._aiSwitch.getAttribute('aria-checked') !== 'true';
      if (next) {
        const hasSavedForEpisode = Boolean(this.adapterState?.aiSync?.active);
        if (hasSavedForEpisode) {
          // Reuse already-saved per-episode AI sync offsets immediately (zero API call, zero popup!)
          this.settings.updateAiSync({ enabled: true });
          return;
        }
        const apiKey = String(this.settings.get().aiSync?.apiKey || '').trim();
        if (!apiKey) {
          this._selectTab('api');
          this.apiTab.showNotice(
            t('errAiNeedKeyToEnable', undefined, 'Please enter and save your Gemini API key first to use AI Auto-Sync.'),
            'error'
          );
          return;
        }
        this.settings.updateAiSync({ enabled: true });
        if (this.connected && this.playbackActive) {
          this._triggerAiAutoSync();
        }
      } else {
        this._stopSessionAudioStream();
        this.settings.updateAiSync({ enabled: false });
      }
    });

    // Header AI Chunk ON/OFF toggle
    if (this._chunkSwitch) {
      this._chunkSwitch.addEventListener('click', async () => {
        const next = this._chunkSwitch.getAttribute('aria-checked') !== 'true';
        await this.settings.update({ chunkEnabled: next });
      });
    }

    // Tab switching
    for (const btn of this._tabButtons) {
      btn.addEventListener('click', () => {
        const id = btn.dataset.tab;
        if (id) this._selectTab(id);
      });
    }

    const isTextEditableTarget = (target) => {
      if (!target || typeof target !== 'object') return false;
      const tag = String(target.tagName || '').toUpperCase();
      if (tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return true;
      if (tag === 'INPUT') {
        const inputType = String(target.type || 'text').toLowerCase();
        return !['range', 'checkbox', 'radio', 'button', 'color'].includes(inputType);
      }
      return false;
    };

    // Cmd+F / Ctrl+F opens subtitle search; Space toggles video play/pause;
    // Alt/Shift/Control modifier keys & playback hotkeys forward directly to the active Netflix tab
    window.addEventListener(
      'keydown',
      (e) => {
        if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.code === 'KeyF' || e.key.toLowerCase() === 'f')) {
          e.preventDefault();
          if (this.activeTabName !== 'subtitles') {
            this._selectTab('subtitles');
          }
          this.subtitlesTab.openFind();
          return;
        }
        if (e.key === 'Escape' && this.activeTabName === 'subtitles' && this.subtitlesTab.isFindOpen()) {
          e.preventDefault();
          this.subtitlesTab.closeFind();
          return;
        }
        if (this._isRecordingHotkey) return;
        if (!this.connected || !this.playbackActive || this.settings.get().enabled === false) return;

        // Forward modifier keydowns (Alt/Option, Shift, Control — matching both e.key and e.code)
        // so Opt+Hover / Shift+Hover / Ctrl+Hover work seamlessly while Side Panel holds focus.
        const isAlt = e.key === 'Alt' || e.code === 'AltLeft' || e.code === 'AltRight';
        const isCtrl = e.key === 'Control' || e.code === 'ControlLeft' || e.code === 'ControlRight';
        const isShift = e.key === 'Shift' || e.code === 'ShiftLeft' || e.code === 'ShiftRight';
        if (
          !e.repeat &&
          (isAlt || isCtrl || (isShift && !isTextEditableTarget(e.target)))
        ) {
          this._sendToActiveTab({
            type: 'DLP_MODIFIER_KEY',
            phase: 'down',
            key: isAlt ? 'Alt' : isCtrl ? 'Control' : 'Shift',
            altKey: e.altKey,
            shiftKey: e.shiftKey,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
          });
          return;
        }

        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (isTextEditableTarget(e.target)) return;

        // Spacebar toggles play/pause on the active Netflix video even when Side Panel is focused
        if (e.code === 'Space' && !e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) {
            this._sendToActiveTab({ type: 'DLP_TOGGLE_PLAY_PAUSE' });
          }
          return;
        }

        const hotkeys = this.settings.get().hotkeys;
        const code = e.code;
        if (!hotkeys || !code) return;

        let matchedAction = null;
        for (const action of HOTKEY_ACTIONS) {
          const entry = hotkeys[action];
          if (entry && entry.enabled && entry.code === code) {
            matchedAction = action;
            break;
          }
        }
        if (!matchedAction) return;

        e.preventDefault();
        e.stopPropagation();

        const nowMs = Date.now();
        if (e.repeat) {
          if (NON_REPEATABLE_ACTIONS.has(matchedAction)) return;
          if (this._lastPanelHotkeyCode === code && nowMs - this._lastPanelHotkeyAt < REPEAT_THROTTLE_MS) {
            return;
          }
        }
        this._lastPanelHotkeyCode = code;
        this._lastPanelHotkeyAt = nowMs;
        this._sendToActiveTab({ type: 'DLP_HOTKEY_ACTION', action: matchedAction });
      },
      true
    );

    window.addEventListener(
      'keyup',
      (e) => {
        if (this._isRecordingHotkey) return;
        if (!this.connected || !this.playbackActive || this.settings.get().enabled === false) return;
        if (
          !isTextEditableTarget(e.target) &&
          e.code === 'Space' &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          !e.shiftKey
        ) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        const isAlt = e.key === 'Alt' || e.code === 'AltLeft' || e.code === 'AltRight';
        if (!isAlt) return;
        this._sendToActiveTab({
          type: 'DLP_MODIFIER_KEY',
          phase: 'up',
          key: 'Alt',
          altKey: false,
          shiftKey: e.shiftKey,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
        });
      },
      true
    );

    // Settings updates (from either this Side Panel or shortcut/content script)
    this.settings.subscribe(() => {
      this._renderAll();
    });

    // Live bookmark updates (e.g. toggled via keyboard shortcut while watching)
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
      this._bookmarkStorageListener = (changes, areaName) => {
        if (areaName !== 'local' || !changes[BOOKMARKS_STORAGE_KEY]) return;
        const epKey = this._currentEpisodeKey();
        if (!epKey) return;
        const map = changes[BOOKMARKS_STORAGE_KEY].newValue;
        const entry = map && typeof map === 'object' ? map[epKey] : null;
        this._starredEpisodeKey = epKey;
        this._starredKeys = new Set(
          entry && Array.isArray(entry.keys)
            ? entry.keys.filter((k) => typeof k === 'string' && k.length > 0)
            : []
        );
        this._renderAll();
      };
      chrome.storage.onChanged.addListener(this._bookmarkStorageListener);
    }

    // Receive live pushes from active Netflix tab
    chrome.runtime.onMessage.addListener((message, sender) => {
      if (!message || typeof message !== 'object') return;
      const senderTabId = sender && sender.tab ? sender.tab.id : null;
      if (senderTabId === null || senderTabId !== this.activeTabId) return;

      if (message.type === 'DLP_STATE_UPDATE') {
        const prevCueCount = this.adapterState?.primary?.cues?.length || 0;
        this.connected = true;
        this.playbackActive = Boolean(message.playbackActive);
        if (typeof message.paused === 'boolean') {
          this.paused = message.paused;
        }
        this.dragSlot = message.dragSlot || null;
        if (typeof message.bookmarkFilterActive === 'boolean') {
          this.bookmarkFilterActive = message.bookmarkFilterActive;
        }
        if ('chunkState' in message) {
          this.chunkState = message.chunkState || null;
        }
        if (typeof message.pathname === 'string' && message.pathname) {
          this.currentPathname = message.pathname;
        }
        if (typeof message.currentTime === 'number') {
          this._lastCurrentTime = message.currentTime;
        }
        if (message.adapterState) {
          this.adapterState = message.adapterState;
        }
        if (typeof message.primaryIndex === 'number') {
          this.primaryIndex = message.primaryIndex;
        }
        this._renderAll();
        const nextCueCount = this.adapterState?.primary?.cues?.length || 0;
        if (prevCueCount === 0 && nextCueCount > 0 && this.activeTabName === 'subtitles') {
          this.subtitlesTab.scrollToActive('auto', this._lastCurrentTime);
        }
        this._maybeAutoRunAiSync(this._lastCurrentTime);
      } else if (message.type === 'DLP_TIME_UPDATE') {
        if (typeof message.pathname === 'string' && message.pathname) {
          this.currentPathname = message.pathname;
        }
        if (typeof message.paused === 'boolean') {
          this.paused = message.paused;
        }
        if (typeof message.currentTime === 'number') {
          this._lastCurrentTime = message.currentTime;
        }
        // Self-heal if content script is actively playing cues but Side Panel state is missing
        const localCues = this.adapterState?.primary?.cues?.length || 0;
        if ((!this.connected || (message.hasCues && localCues === 0)) && Date.now() - this._lastSelfHealAt > 1000) {
          this._lastSelfHealAt = Date.now();
          this._refreshFromActiveTab({ keepOnTransientFailure: true });
          return;
        }
        if (typeof message.primaryIndex === 'number') {
          this.primaryIndex = message.primaryIndex;
          this.subtitlesTab.setActiveIndex(
            this.primaryIndex,
            this.activeTabName === 'subtitles',
            this._lastCurrentTime
          );
        }
        this._maybeAutoRunAiSync(this._lastCurrentTime);
      }
    });

    // Follow active tab changes ONLY for our bound Netflix tab (tab-scoped Side Panel)
    chrome.tabs.onActivated.addListener(async (activeInfo) => {
      if (this.windowId !== null && activeInfo.windowId !== this.windowId) {
        return;
      }
      if (this.boundTabId !== null) {
        if (activeInfo.tabId === this.boundTabId) {
          await this._refreshFromActiveTab({ keepOnTransientFailure: true });
        }
        return;
      }
      await this._attachToTab(activeInfo.tabId);
    });

    chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
      if (tabId !== this.activeTabId) return;
      if (changeInfo.url || changeInfo.status === 'complete') {
        this.activeTabUrl = tab.url || this.activeTabUrl;
        await this._refreshFromActiveTab({ keepOnTransientFailure: !changeInfo.url });
      }
    });

    // Re-sync when returning to this window or waking from sleep/tab switch
    if (chrome.windows && chrome.windows.onFocusChanged) {
      chrome.windows.onFocusChanged.addListener(async (focusedWindowId) => {
        if (this.windowId !== null && focusedWindowId === this.windowId) {
          await this._syncCurrentActiveTab({ keepOnTransientFailure: true });
        }
      });
    }

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        this._syncCurrentActiveTab({ keepOnTransientFailure: true });
      }
    });

    // Lightweight self-healing check + periodic auto-sync eligibility check
    this._healthTimer = setInterval(() => {
      if (this._closing || document.hidden) return;
      if (!isNetflixUrl(this.activeTabUrl)) return;
      const hasLocalCues = (this.adapterState?.primary?.cues?.length || 0) > 0;
      if (!this.connected || !hasLocalCues) {
        this._refreshFromActiveTab({ keepOnTransientFailure: true });
      } else {
        this._maybeAutoRunAiSync(this._lastCurrentTime);
      }
    }, 2500);

    // Clean up drag mode / hotkey recording / session audio stream when Side Panel closes
    window.addEventListener('pagehide', () => {
      this._closing = true;
      if (this._detachPointerAutoBlur) {
        this._detachPointerAutoBlur();
        this._detachPointerAutoBlur = null;
      }
      this._stopSessionAudioStream();
      this._clearRetryTimers();
      if (this._healthTimer) {
        clearInterval(this._healthTimer);
        this._healthTimer = null;
      }
      if (
        this._bookmarkStorageListener &&
        typeof chrome !== 'undefined' &&
        chrome.storage &&
        chrome.storage.onChanged
      ) {
        chrome.storage.onChanged.removeListener(this._bookmarkStorageListener);
        this._bookmarkStorageListener = null;
      }
      this.subtitlesTab.destroy();
      this.hotkeysTab.cancelRecording();
      if (this.dragSlot) {
        this._sendToActiveTab({ type: 'DLP_TOGGLE_DRAG', slot: null });
      }
      if (this._port) {
        try {
          this._port.disconnect();
        } catch {
          // Ignore
        }
        this._port = null;
      }
    });

    if (typeof this.activeTabId === 'number') {
      await this._refreshFromActiveTab();
    } else {
      await this._syncCurrentActiveTab();
    }
  }

  async _connectLifecyclePort() {
    if (this._closing) return;
    try {
      const port = chrome.runtime.connect({ name: 'dlp-sidepanel' });
      this._port = port;

      port.onMessage.addListener((msg) => {
        if (msg && msg.type === 'DLP_CLOSE_SIDE_PANEL') {
          this._closing = true;
          this._stopSessionAudioStream();
          this.subtitlesTab.destroy();
          this.hotkeysTab.cancelRecording();
          if (this.dragSlot) {
            this._sendToActiveTab({ type: 'DLP_TOGGLE_DRAG', slot: null });
          }
          window.close();
        }
      });

      port.onDisconnect.addListener(() => {
        if (this._port === port) this._port = null;
        if (!this._closing) {
          setTimeout(() => this._connectLifecyclePort(), 150);
        }
      });

      let registerWindowId = this.windowId;
      let registerTabId = this.boundTabId ?? this.activeTabId;
      if (typeof registerWindowId !== 'number') {
        const win = await chrome.windows.getCurrent().catch(() => null);
        if (win && typeof win.id === 'number') {
          registerWindowId = win.id;
          this.windowId = win.id;
        }
      }
      if (typeof registerTabId !== 'number') {
        const query =
          typeof registerWindowId === 'number'
            ? { active: true, windowId: registerWindowId }
            : { active: true, currentWindow: true };
        const [tab] = await chrome.tabs.query(query);
        if (tab && typeof tab.id === 'number') {
          registerTabId = tab.id;
          if (isNetflixUrl(tab.url)) {
            this.boundTabId = tab.id;
          }
        }
      }
      if (typeof registerTabId === 'number' && this._port === port) {
        port.postMessage({
          type: 'DLP_SIDEPANEL_REGISTER',
          windowId: registerWindowId ?? undefined,
          tabId: registerTabId,
        });
      }
    } catch {
      // Ignore transient reconnect error
    }
  }

  _selectTab(tabId) {
    this.activeTabName = tabId;
    if (tabId !== 'hotkeys') {
      this.hotkeysTab.cancelRecording();
    }

    for (const btn of this._tabButtons) {
      const active = btn.dataset.tab === tabId;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    }
    for (const [id, el] of Object.entries(this._panels)) {
      el.classList.toggle('is-active', id === tabId);
    }

    if (tabId === 'subtitles' && !this.subtitlesTab.isFindOpen()) {
      this.subtitlesTab.scrollToActive('auto', this._lastCurrentTime);
    }
  }

  _clearRetryTimers() {
    for (const id of this._retryTimers) clearTimeout(id);
    this._retryTimers = [];
  }

  _scheduleRefreshRetries(tabId) {
    this._clearRetryTimers();
    for (const delay of [400, 1200, 2500]) {
      const id = setTimeout(() => {
        if (this._closing || this.activeTabId !== tabId || this.connected) return;
        this._refreshFromActiveTab({ keepOnTransientFailure: true, isRetry: true });
      }, delay);
      this._retryTimers.push(id);
    }
  }

  async _syncCurrentActiveTab(options = {}) {
    try {
      if (this.boundTabId !== null) {
        const tab = await chrome.tabs.get(this.boundTabId);
        if (tab && typeof tab.id === 'number') {
          this.activeTabId = tab.id;
          this.activeTabUrl = tab.url || '';
          await this._refreshFromActiveTab({ keepOnTransientFailure: true });
          return;
        }
      }
      const query =
        this.windowId !== null
          ? { active: true, windowId: this.windowId }
          : { active: true, currentWindow: true };
      const [tab] = await chrome.tabs.query(query);
      if (tab && typeof tab.id === 'number') {
        const changedTab = tab.id !== this.activeTabId;
        this.activeTabId = tab.id;
        this.activeTabUrl = tab.url || '';
        if (this.boundTabId === null && isNetflixUrl(tab.url)) {
          this.boundTabId = tab.id;
          if (this._port) {
            try {
              this._port.postMessage({
                type: 'DLP_SIDEPANEL_REGISTER',
                windowId: this.windowId,
                tabId: tab.id,
              });
            } catch {
              // Ignore
            }
          }
        }
        await this._refreshFromActiveTab({
          keepOnTransientFailure: Boolean(options.keepOnTransientFailure && !changedTab),
        });
      } else {
        this._resetConnection();
      }
    } catch {
      if (!options.keepOnTransientFailure) this._resetConnection();
    }
  }

  async _attachToTab(tabId) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (this.windowId !== null && tab.windowId !== this.windowId) {
        return;
      }
      const changedTab = tab.id !== this.activeTabId;
      this.activeTabId = tab.id;
      this.activeTabUrl = tab.url || '';
      await this._refreshFromActiveTab({ keepOnTransientFailure: !changedTab });
    } catch {
      this._resetConnection();
    }
  }

  _resetConnection() {
    this._clearRetryTimers();
    this.connected = false;
    this.playbackActive = false;
    this.currentPathname = '';
    this.dragSlot = null;
    this.bookmarkFilterActive = false;
    this.chunkState = null;
    this.adapterState = EMPTY_ADAPTER_STATE;
    this.primaryIndex = -1;
    this._renderAll();
  }

  async _refreshFromActiveTab({ keepOnTransientFailure = false, isRetry = false } = {}) {
    const targetTabId = this.activeTabId;
    if (!targetTabId || !isNetflixUrl(this.activeTabUrl)) {
      this._resetConnection();
      return;
    }

    const res = await this._sendToActiveTab({ type: 'DLP_GET_STATE' });
    if (this.activeTabId !== targetTabId) return;

    if (!res || !res.ok) {
      if (!isRetry) {
        this._scheduleRefreshRetries(targetTabId);
      }
      if (!keepOnTransientFailure) {
        this.connected = false;
        this.playbackActive = false;
        this.dragSlot = null;
        this.bookmarkFilterActive = false;
        this.adapterState = EMPTY_ADAPTER_STATE;
        this.primaryIndex = -1;
        this._renderAll();
      }
      return;
    }

    this._clearRetryTimers();
    this.connected = true;
    this.playbackActive = Boolean(res.playbackActive);
    if (typeof res.paused === 'boolean') {
      this.paused = res.paused;
    }
    this.dragSlot = res.dragSlot || null;
    if (typeof res.bookmarkFilterActive === 'boolean') {
      this.bookmarkFilterActive = res.bookmarkFilterActive;
    }
    if ('chunkState' in res) {
      this.chunkState = res.chunkState || null;
    }
    if (typeof res.pathname === 'string' && res.pathname) {
      this.currentPathname = res.pathname;
    }
    if (typeof res.currentTime === 'number') {
      this._lastCurrentTime = res.currentTime;
    }
    this.adapterState = res.adapterState || EMPTY_ADAPTER_STATE;
    this.primaryIndex = typeof res.primaryIndex === 'number' ? res.primaryIndex : -1;
    this._renderAll();
    this._maybeAutoRunAiSync(this._lastCurrentTime);
    if (this.activeTabName === 'subtitles') {
      this.subtitlesTab.scrollToActive('auto', this._lastCurrentTime);
    }
  }

  async _sendToActiveTab(message) {
    if (typeof this.activeTabId !== 'number') return null;
    try {
      return await chrome.tabs.sendMessage(this.activeTabId, message);
    } catch {
      return null;
    }
  }

  _hasLiveSessionAudio() {
    if (!this._sessionAudioStream) return false;
    return this._sessionAudioStream
      .getAudioTracks()
      .some((t) => t.readyState === 'live');
  }

  _storeSessionAudioStream(stream) {
    this._stopSessionAudioStream();
    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) return;

    // IMPORTANT: Keep the original getDisplayMedia stream (including its tiny 16x16@1fps video track)
    // intact — in Chrome, stopping the video track immediately kills the tab audio track too!
    for (const track of stream.getTracks()) {
      track.addEventListener('ended', () => {
        if (this._sessionAudioStream === stream && !this._hasLiveSessionAudio()) {
          this._sessionAudioStream = null;
        }
      });
    }
    this._sessionAudioStream = stream;
  }

  _stopSessionAudioStream() {
    if (!this._sessionAudioStream) return;
    for (const track of this._sessionAudioStream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignore
      }
    }
    this._sessionAudioStream = null;
  }

  _currentEpisodeKey() {
    if (this.currentPathname) {
      const key = extractEpisodeKey(this.currentPathname);
      if (key) return key;
    }
    try {
      const url = new URL(this.activeTabUrl);
      return extractEpisodeKey(url.pathname);
    } catch {
      return '';
    }
  }

  async _ensureEpisodeBookmarksLoaded() {
    const episodeKey = this._currentEpisodeKey();
    if (!episodeKey) {
      if (this._starredEpisodeKey !== '' || this._starredKeys.size > 0) {
        this._starredEpisodeKey = '';
        this._starredKeys = new Set();
      }
      return;
    }
    if (episodeKey === this._starredEpisodeKey) return;

    this._starredEpisodeKey = episodeKey;
    this._starredKeys = new Set();
    const loaded = await loadEpisodeBookmarks(episodeKey);
    if (this._currentEpisodeKey() === episodeKey) {
      this._starredKeys = loaded;
      this._renderAll();
    }
  }

  async _toggleCueBookmark(bookmarkKey) {
    if (!bookmarkKey) return;
    const episodeKey = this._currentEpisodeKey();
    if (!episodeKey) return;

    if (this._starredEpisodeKey !== episodeKey) {
      this._starredEpisodeKey = episodeKey;
      this._starredKeys = await loadEpisodeBookmarks(episodeKey);
    }

    const next = new Set(this._starredKeys);
    if (next.has(bookmarkKey)) {
      next.delete(bookmarkKey);
    } else {
      next.add(bookmarkKey);
    }
    this._starredKeys = next;
    this._renderAll();
    await saveEpisodeBookmarks(episodeKey, next);
  }

  async _clearAllEpisodeBookmarks() {
    const episodeKey = this._currentEpisodeKey();
    const prevCount = this._starredKeys.size;
    if (!episodeKey || prevCount === 0) return;

    this._starredEpisodeKey = episodeKey;
    this._starredKeys = new Set();
    this._renderAll();
    await saveEpisodeBookmarks(episodeKey, this._starredKeys);
    this._sendToActiveTab({
      type: 'DLP_SHOW_TOAST',
      message: t('toastBookmarksClearedAll', [String(prevCount)], `Cleared all ${prevCount} bookmarks`),
    });
  }

  /**
   * Automatically triggers AI sync when a new episode starts playing and enters dialogue
   * (hands-free across series episodes whenever a live session stream or tabCapture grant exists).
   */
  _maybeAutoRunAiSync(currentTime) {
    if (this._closing || this._aiRunning) return;
    const s = this.settings.get();
    if (s.enabled === false || !s.aiSync?.enabled) return;
    if (!String(s.aiSync?.apiKey || '').trim()) return;
    if (!this.connected || !this.playbackActive || this.paused) return;

    const aiState = this.adapterState?.aiSync;
    if (
      aiState?.active ||
      aiState?.status === 'capturing' ||
      aiState?.status === 'analyzing' ||
      aiState?.status === 'reset'
    ) {
      return;
    }

    const primary = this.adapterState?.primary;
    if (!primary || primary.status !== 'ready' || !primary.cues?.length) return;

    const episodeKey = this._currentEpisodeKey();
    if (!episodeKey || this._autoAttemptedEpisodes.has(episodeKey)) return;

    // Wait until playback reaches a real dialogue region (avoid silent rating card / intro music)
    const t = Number.isFinite(currentTime) ? currentTime : 0;
    const upcomingDialogue = primary.cues.filter(
      (c) => c.end >= t - 0.5 && c.start <= t + DEFAULT_CAPTURE_DURATION_MS / 1000
    );
    if (upcomingDialogue.length === 0) return;

    this._autoAttemptedEpisodes.add(episodeKey);

    setTimeout(() => {
      if (this._closing || this._aiRunning) return;
      if (this._currentEpisodeKey() !== episodeKey) return;
      if (this.adapterState?.aiSync?.active) return;

      if (this.paused) {
        // Episode hadn't actually started playing yet; allow retrying once playback starts
        this._autoAttemptedEpisodes.delete(episodeKey);
        return;
      }

      if (this._hasLiveSessionAudio()) {
        console.info('[DLP:sp] Auto AI Sync starting via live session audio stream for', episodeKey);
        this._aiNeedsSessionPermission = false;
        this._runAiSyncWithStream(this._sessionAudioStream, {
          keepStreamAlive: true,
          isAuto: true,
        });
        return;
      }

      console.info('[DLP:sp] Auto AI Sync trying silent tabCapture for', episodeKey);
      this._runSilentTabCaptureAutoSync(episodeKey);
    }, 600);
  }

  async _runSilentTabCaptureAutoSync(episodeKey) {
    if (this._aiRunning || typeof this.activeTabId !== 'number') return;
    this._aiRunning = true;
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'DLP_RUN_AI_SYNC',
        tabId: this.activeTabId,
        silentOnAuthError: true,
      });
      if (res && res.ok) {
        this._aiNeedsSessionPermission = false;
        await this._refreshFromActiveTab({ keepOnTransientFailure: true });
      } else if (res && res.needsGesture) {
        console.info('[DLP:sp] Auto AI Sync requires 1-time audio permission in this session');
        this._aiNeedsSessionPermission = true;
        this._renderAll();
      }
    } catch {
      // Ignore silent auto-sync failures
    } finally {
      this._aiRunning = false;
    }
  }

  async _triggerAiAutoSync() {
    if (this._aiRunning) {
      return { ok: false, error: t('errAiAlreadyRunning', undefined, 'AI Auto-Sync is already running.') };
    }

    const apiKey = String(this.settings.get().aiSync?.apiKey || '').trim();
    if (!apiKey) {
      this._selectTab('api');
      this.apiTab.showNotice(t('apiNoticeEnterAndSaveKey', undefined, 'Please enter and save your Gemini API key first.'), 'error');
      return { ok: false, error: t('errApiKeyNotSet', undefined, 'API key is not configured.') };
    }
    if (typeof this.activeTabId !== 'number' || !isNetflixUrl(this.activeTabUrl)) {
      return { ok: false, error: t('errAiRunOnNetflixTab', undefined, 'Please run on an active Netflix playback tab.') };
    }

    if (!this.settings.get().aiSync?.enabled) {
      this.settings.updateAiSync({ enabled: true });
    }

    // Reuse live session audio stream immediately if already granted (zero popup!)
    if (this._hasLiveSessionAudio()) {
      return this._runAiSyncWithStream(this._sessionAudioStream, { keepStreamAlive: true });
    }

    // Call getDisplayMedia IMMEDIATELY (synchronously before any await!) to preserve the click user gesture.
    let streamPromise;
    try {
      streamPromise = navigator.mediaDevices.getDisplayMedia({
        audio: true,
        video: { width: 16, height: 16, frameRate: 1 },
        selfBrowserSurface: 'exclude',
      });
    } catch (err) {
      const errMsg = t('errAudioStartFail', [String(err && err.message ? err.message : err)], `Failed to start audio capture: ${String(err && err.message ? err.message : err)}`);
      await this._sendToActiveTab({ type: 'DLP_AI_SYNC_STATUS', status: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    }

    try {
      const rawStream = await streamPromise;
      if (rawStream.getAudioTracks().length === 0) {
        for (const tr of rawStream.getTracks()) tr.stop();
        const errMsg = t('errNoTabAudio', undefined, "No tab audio detected. Please select the tab with 'Share tab audio' enabled.");
        await this._sendToActiveTab({ type: 'DLP_AI_SYNC_STATUS', status: 'error', error: errMsg });
        return { ok: false, error: errMsg };
      }
      // Keep original stream alive while AI Auto-Sync is ON so next episodes sync hands-free!
      this._aiNeedsSessionPermission = false;
      this._storeSessionAudioStream(rawStream);
      return await this._runAiSyncWithStream(this._sessionAudioStream, { keepStreamAlive: true });
    } catch (err) {
      const isCancelled = err && (err.name === 'NotAllowedError' || err.name === 'AbortError');
      const errMsg = isCancelled
        ? t('errTabAudioCancelled', undefined, 'Tab audio sharing was cancelled.')
        : t('errAudioCaptureError', [String(err && err.message ? err.message : err)], `Audio capture error: ${String(err && err.message ? err.message : err)}`);
      await this._sendToActiveTab({ type: 'DLP_AI_SYNC_STATUS', status: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    }
  }

  async _runAiSyncWithStream(stream, { keepStreamAlive = true, isAuto = false } = {}) {
    if (!stream || this._aiRunning) {
      return { ok: false, error: t('errAiAlreadyRunning', undefined, 'AI Auto-Sync is already running.') };
    }

    this._aiRunning = true;
    const targetTabId = this.activeTabId;
    const episodeKey = this._currentEpisodeKey();
    if (episodeKey) this._autoAttemptedEpisodes.add(episodeKey);

    try {
      const startCtx = await this._sendToActiveTab({ type: 'DLP_GET_AI_CONTEXT' });
      if (!startCtx || !startCtx.ok || !startCtx.playbackActive || !startCtx.baseCues?.length) {
        if (isAuto && episodeKey) this._autoAttemptedEpisodes.delete(episodeKey);
        const errMsg = t('errAiNeedSubtitlesPlaying', undefined, 'Please run during Netflix playback with loaded subtitles.');
        if (!isAuto) await this._sendToActiveTab({ type: 'DLP_AI_SYNC_STATUS', status: 'error', error: errMsg });
        return { ok: false, error: errMsg };
      }
      if (startCtx.paused) {
        if (isAuto && episodeKey) this._autoAttemptedEpisodes.delete(episodeKey);
        const errMsg = t('errAiMustBePlaying', undefined, 'AI Auto-Sync can only run while video is playing.');
        if (!isAuto) await this._sendToActiveTab({ type: 'DLP_AI_SYNC_STATUS', status: 'error', error: errMsg });
        return { ok: false, error: errMsg };
      }

      const durationSecLabel = (DEFAULT_CAPTURE_DURATION_MS / 1000).toFixed(1);
      await this._sendToActiveTab({
        type: 'DLP_AI_SYNC_STATUS',
        status: 'capturing',
        message: t('statusAiCapturingAudio', [durationSecLabel], `Capturing audio sample (${durationSecLabel}s)…`),
      });

      // Synchronize contentTime on the EXACT instant the first AudioWorklet PCM chunk arrives
      // (eliminates AudioContext + audioWorklet.addModule startup bias of ~0.1–0.25s!)
      let exactStartTimePromise = null;
      const captureRes = await recordAudioStreamClip(stream, DEFAULT_CAPTURE_DURATION_MS, {
        routeToSpeakers: false,
        stopTracks: !keepStreamAlive,
        onRecordingStart: ({ chunkLeadSec }) => {
          exactStartTimePromise = (async () => {
            const tReq = performance.now();
            const ctx = await this._sendToActiveTab({ type: 'DLP_GET_AI_CONTEXT' });
            if (!ctx || !ctx.ok || !Number.isFinite(ctx.currentTime)) return null;
            const halfRttSec = Math.min(0.1, (performance.now() - tReq) / 2000);
            return Math.max(0, ctx.currentTime - chunkLeadSec - halfRttSec);
          })();
        },
      });

      if (!captureRes || !captureRes.ok) {
        const errMsg = captureRes?.error || t('errAudioRecordGeneric', undefined, 'Audio recording failed.');
        await this._sendToActiveTab({ type: 'DLP_AI_SYNC_STATUS', status: 'error', error: errMsg });
        return { ok: false, error: errMsg };
      }

      const postCtx = await this._sendToActiveTab({ type: 'DLP_GET_AI_CONTEXT' });
      const exactStartTime = exactStartTimePromise ? await exactStartTimePromise : null;
      const captureStartContentTime =
        Number.isFinite(exactStartTime)
          ? exactStartTime
          : startCtx.currentTime + (captureRes.startupLagSec || 0);
      const captureEndContentTime =
        postCtx && postCtx.ok ? postCtx.currentTime : captureStartContentTime + captureRes.durationSec;

      const res = await chrome.runtime.sendMessage({
        type: 'DLP_ANALYZE_AI_SYNC_CLIP',
        tabId: targetTabId,
        captureStartContentTime,
        captureEndContentTime,
        durationSec: captureRes.durationSec,
        wavBase64: captureRes.wavBase64,
        mimeType: captureRes.mimeType,
        envelope: captureRes.envelope,
        baseCues: startCtx.baseCues,
      });

      await this._refreshFromActiveTab({ keepOnTransientFailure: true });
      return res;
    } catch (err) {
      const errMsg = t('errAudioCaptureError', [String(err && err.message ? err.message : err)], `Audio capture error: ${String(err && err.message ? err.message : err)}`);
      await this._sendToActiveTab({ type: 'DLP_AI_SYNC_STATUS', status: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    } finally {
      this._aiRunning = false;
    }
  }

  _renderChunkStatsBadge(settings) {
    if (!this._chunkStatsBtn || !this._chunkAiVal || !this._chunkLocalVal) return;
    const stats = this.chunkState?.stats;
    const show = Boolean(
      settings?.enabled !== false &&
        settings?.chunkEnabled &&
        this.connected &&
        this.playbackActive &&
        stats &&
        stats.analyzedCount > 0
    );
    if (!show) {
      this._chunkStatsBtn.style.display = 'none';
      return;
    }

    const isCount = this._chunkStatMode === 'count';
    this._chunkAiVal.textContent = isCount ? String(stats.aiCount) : `${stats.aiPct}%`;
    this._chunkLocalVal.textContent = isCount ? String(stats.localCount) : `${stats.localPct}%`;
    if (this._chunkLocalItem) {
      this._chunkLocalItem.classList.toggle('has-local', stats.localCount > 0);
    }

    const tooltip = t(
      'footerChunkStatsTooltip',
      [
        String(stats.aiCount),
        String(stats.aiPct),
        String(stats.localCount),
        String(stats.localPct),
      ],
      `AI ${stats.aiCount} (${stats.aiPct}%) · Local ${stats.localCount} (${stats.localPct}%) — Click to toggle % / count`
    );
    this._chunkStatsBtn.title = tooltip;
    this._chunkStatsBtn.setAttribute('aria-label', tooltip);
    this._chunkStatsBtn.style.display = 'inline-flex';
  }

  _renderAll() {
    const s = this.settings.get();
    const enabled = s.enabled !== false;
    const aiEnabled = Boolean(s.aiSync && s.aiSync.enabled);
    const chunkEnabled = Boolean(s.chunkEnabled);

    this._enabledSwitch.setAttribute('aria-checked', String(enabled));
    this._enabledLabel.textContent = enabled ? 'ON' : 'OFF';
    this._brandDot.classList.toggle('is-off', !enabled);

    this._aiSwitch.setAttribute('aria-checked', String(aiEnabled));
    this._aiLabel.style.color = aiEnabled ? 'var(--accent-bright)' : '';

    if (this._chunkSwitch && this._chunkLabel) {
      this._chunkSwitch.setAttribute('aria-checked', String(chunkEnabled));
      this._chunkLabel.style.color = chunkEnabled ? 'var(--accent-bright)' : '';
    }

    // Footer status indicator (concise + single-line ellipsis + title sync)
    if (!isNetflixUrl(this.activeTabUrl)) {
      this._connDot.className = 'dlp-status-dot';
      this._connText.textContent = t('footerNotNetflix', undefined, 'Not a Netflix tab');
    } else if (!this.connected) {
      this._connDot.className = 'dlp-status-dot is-loading';
      this._connText.textContent = t('footerWaitingConn', undefined, 'Waiting for Netflix (refresh if needed)');
    } else if (!this.playbackActive) {
      this._connDot.className = 'dlp-status-dot is-est';
      this._connText.textContent = t('footerConnectedIdle', undefined, 'Connected · Waiting for video');
    } else if (!enabled) {
      this._connDot.className = 'dlp-status-dot';
      this._connText.textContent = t('footerPausedOff', undefined, 'Connected · Extension OFF');
    } else {
      this._connDot.className = 'dlp-status-dot is-ok';
      this._connText.textContent = t('footerPlayingConnected', undefined, 'Playing · Connected');
    }
    this._connText.title = this._connText.textContent;

    this._renderChunkStatsBadge(s);

    if (this._hiddenBadge) {
      const primaryHidden = Boolean(s.primary?.hidden && s.primary?.language !== 'none');
      const secondaryHidden = Boolean(s.secondary?.hidden && s.secondary?.language !== 'none');
      if (primaryHidden && secondaryHidden) {
        this._hiddenBadge.textContent = t('footerHiddenBoth', undefined, 'Both Hidden');
        this._hiddenBadge.style.display = 'inline-flex';
      } else if (primaryHidden) {
        this._hiddenBadge.textContent = t('footerHiddenPrimary', undefined, 'Primary Hidden');
        this._hiddenBadge.style.display = 'inline-flex';
      } else if (secondaryHidden) {
        this._hiddenBadge.textContent = t('footerHiddenSecondary', undefined, 'Secondary Hidden');
        this._hiddenBadge.style.display = 'inline-flex';
      } else {
        this._hiddenBadge.textContent = '';
        this._hiddenBadge.style.display = 'none';
      }
    }

    this._ensureEpisodeBookmarksLoaded();

    this.subtitlesTab.sync({
      adapterState: this.adapterState,
      settings: s,
      aiNeedsSessionPermission: this._aiNeedsSessionPermission && !this._hasLiveSessionAudio(),
      starredKeys: this._starredKeys,
      currentTime: this._lastCurrentTime,
      bookmarkFilterActive: this.bookmarkFilterActive,
      chunkState: this.chunkState,
    });
    this.subtitlesTab.setActiveIndex(
      this.primaryIndex,
      this.activeTabName === 'subtitles',
      this._lastCurrentTime
    );

    this.settingsTab.sync({
      settings: s,
      adapterState: this.adapterState,
      dragSlot: this.dragSlot,
    });

    this.hotkeysTab.sync({ settings: s });
    this.apiTab.sync({ settings: s, adapterState: this.adapterState });
  }
}

const controller = new SidePanelController();
controller.init();
