// Persistent user settings stored in chrome.storage.local.

import { t } from '../core/i18n.js';

export const STORAGE_KEY = 'dlp_settings_v1';

export const WEIGHT_MAP = {
  1: 300,
  2: 400,
  3: 500,
  4: 600,
  5: 700,
};

export const SHADOW_MAP = {
  0: 'none',
  1: '0 1px 2px rgba(0, 0, 0, 0.65)',
  2: '0 1px 3px rgba(0, 0, 0, 0.85), 0 0 6px rgba(0, 0, 0, 0.55)',
  3: '0 2px 4px rgba(0, 0, 0, 0.92), 0 0 10px rgba(0, 0, 0, 0.72)',
  4: '0 2px 6px rgba(0, 0, 0, 0.96), 0 0 14px rgba(0, 0, 0, 0.85), 0 1px 2px rgba(0, 0, 0, 0.95)',
  5: '0 3px 8px rgba(0, 0, 0, 1), 0 0 18px rgba(0, 0, 0, 0.95), 0 1px 3px rgba(0, 0, 0, 1)',
};

export const DEFAULT_HOTKEYS = {
  previous: { code: 'Comma', enabled: true },
  repeat: { code: 'Slash', enabled: true },
  next: { code: 'Period', enabled: true },
  toggleBookmark: { code: 'KeyB', enabled: true },
  toggleBookmarkFilter: { code: 'KeyV', enabled: true },
  toggleChunk: { code: 'KeyC', enabled: true },
  toggleRhythm: { code: 'KeyN', enabled: true },
  togglePrimaryHide: { code: 'Semicolon', enabled: true },
  toggleSecondaryHide: { code: 'Quote', enabled: true },
  moveSubtitlesUp: { code: 'KeyO', enabled: true },
  moveSubtitlesDown: { code: 'KeyL', enabled: true },
  syncBack01: { code: 'BracketLeft', enabled: true },
  syncForward01: { code: 'BracketRight', enabled: true },
  syncBack001: { code: 'Minus', enabled: true },
  syncForward001: { code: 'Equal', enabled: true },
  syncReset: { code: 'Backslash', enabled: true },
};

export const HOTKEY_ACTIONS = Object.keys(DEFAULT_HOTKEYS);

export const GEMINI_MODELS = [
  {
    id: 'gemini-3.5-transcribe',
    get label() {
      return t('modelTranscribeLabel', undefined, 'Gemini 3.5 Transcribe (Default · Best word timestamps)');
    },
    get description() {
      return t('modelTranscribeDesc', undefined, 'Dedicated word-timestamp speech model with automatic multimodal fallback');
    },
  },
  {
    id: 'gemini-3.6-flash',
    get label() {
      return t('model36FlashLabel', undefined, 'Gemini 3.6 Flash (High precision)');
    },
    get description() {
      return t('model36FlashDesc', undefined, 'High accuracy with background music or overlapping dialogue');
    },
  },
  {
    id: 'gemini-3.5-flash-lite',
    get label() {
      return t('model35FlashLiteAudioLabel', undefined, 'Gemini 3.5 Flash-Lite (Fast & low cost)');
    },
    get description() {
      return t('model35FlashLiteAudioDesc', undefined, 'Fast, cost-effective multimodal audio alignment model');
    },
  },
  {
    id: 'gemini-3.1-flash-lite',
    get label() {
      return t('model31FlashLiteAudioLabel', undefined, 'Gemini 3.1 Flash-Lite (Ultra-lightweight)');
    },
    get description() {
      return t('model31FlashLiteAudioDesc', undefined, 'Optimized for lightweight repeated requests');
    },
  },
  {
    id: 'gemini-4-hydrogen',
    get label() {
      return t('model4HydrogenLabel', undefined, 'Gemini 4 Hydrogen (Next-gen balanced)');
    },
    get description() {
      return t('model4HydrogenDesc', undefined, 'Latest Gemini 4 multimodal alignment model');
    },
  },
];

export const CHUNK_MODELS = [
  {
    id: 'gemini-3.5-flash-lite',
    get label() {
      return t('modelChunk35Label', undefined, 'Gemini 3.5 Flash-Lite (Default · Fast & low cost)');
    },
    get description() {
      return t('modelChunk35Desc', undefined, 'Fast, low-cost model optimized for 2–3 min sliding-window analysis');
    },
  },
  {
    id: 'gemini-3.1-flash-lite',
    get label() {
      return t('modelChunk31Label', undefined, 'Gemini 3.1 Flash-Lite (Ultra-lightweight)');
    },
    get description() {
      return t('modelChunk31Desc', undefined, 'Great for frequent chunk analysis and contextual word lookups');
    },
  },
  {
    id: 'gemini-3.6-flash',
    get label() {
      return t('modelChunk36Label', undefined, 'Gemini 3.6 Flash (High precision)');
    },
    get description() {
      return t('modelChunk36Desc', undefined, 'More precise extraction of complex slang, idioms & cultural references');
    },
  },
];

export const DEFAULT_AI_SYNC = {
  enabled: false,
  apiKey: '',
  model: 'gemini-3.5-transcribe',
  modelExplicitlyChosen: false,
};

export const DEFAULT_CHUNK_API = {
  provider: 'gemini',
  model: 'gemini-3.5-flash-lite',
  apiKey: '',
  autoPreprocess: true,
  promptOnCachedEpisode: true,
  searchTabMode: 'reuse', // 'reuse' | 'new'
};

export const CHUNK_CATEGORY_KEYS = [
  'idiom_phrasal',
  'spoken_expr',
  'cultural_icon',
  'advanced_vocab',
];

export const CHUNK_FILTER_PRESETS = {
  all: {
    idiom_phrasal: true,
    spoken_expr: true,
    cultural_icon: true,
    advanced_vocab: true,
  },
  immersion: {
    idiom_phrasal: true,
    spoken_expr: true,
    cultural_icon: true,
    advanced_vocab: false,
  },
  minimal: {
    idiom_phrasal: true,
    spoken_expr: false,
    cultural_icon: false,
    advanced_vocab: false,
  },
};

export const DEFAULT_CHUNK_FILTER = {
  preset: 'immersion',
  categories: { ...CHUNK_FILTER_PRESETS.immersion },
};

export function resolveChunkFilterPreset(categories) {
  const cats = categories && typeof categories === 'object' ? categories : {};
  for (const [presetName, presetCats] of Object.entries(CHUNK_FILTER_PRESETS)) {
    const matches = CHUNK_CATEGORY_KEYS.every((k) => Boolean(cats[k]) === Boolean(presetCats[k]));
    if (matches) return presetName;
  }
  return 'custom';
}

export function sanitizeChunkFilter(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const hasExplicitCats = Boolean(src.categories && typeof src.categories === 'object');
  const presetSeed =
    !hasExplicitCats &&
    typeof src.preset === 'string' &&
    Object.prototype.hasOwnProperty.call(CHUNK_FILTER_PRESETS, src.preset)
      ? CHUNK_FILTER_PRESETS[src.preset]
      : DEFAULT_CHUNK_FILTER.categories;

  const categories = {};
  for (const key of CHUNK_CATEGORY_KEYS) {
    categories[key] =
      hasExplicitCats && typeof src.categories[key] === 'boolean'
        ? src.categories[key]
        : Boolean(presetSeed[key]);
  }
  return {
    preset: resolveChunkFilterPreset(categories),
    categories,
  };
}

export const RHYTHM_MODES = ['always', 'repeat_pulse', 'repeat_only'];

export const DEFAULT_RHYTHM = {
  enabled: false,
  mode: 'repeat_pulse', // 'always' | 'repeat_pulse' | 'repeat_only'
  pulseScale: 1.05, // 1.00 .. 1.08 (step 0.01)
  unstressedOpacity: 62, // 50 .. 100 (step 2)
  boxOpacity: 26, // 10 .. 50 (step 1)
  timingOffset: 0, // -0.50 .. +0.50 (step 0.05; negative = earlier, positive = later)
};

export const DEFAULT_SETTINGS = {
  enabled: true,
  chunkEnabled: false,
  listTextSize: 2, // 1 = small, 2 = default, 3 = large
  aiSync: { ...DEFAULT_AI_SYNC },
  chunkApi: { ...DEFAULT_CHUNK_API },
  chunkFilter: {
    preset: DEFAULT_CHUNK_FILTER.preset,
    categories: { ...DEFAULT_CHUNK_FILTER.categories },
  },
  rhythm: { ...DEFAULT_RHYTHM },
  primary: {
    hidden: false,
    language: '', // '' = auto (English preferred, else first non-forced track)
    verticalPos: 10, // % from bottom (0..90)
    scale: 1.0, // 0.5..2.5
    color: '#ffffff',
    weightLevel: 3, // 1..5 -> 300..700
    shadowLevel: 2, // 0..5
    bgOpacity: 0, // 0..100
    lineWrap: 'multi', // 'single' | 'multi'
  },
  secondary: {
    hidden: false,
    language: 'none', // 'none' = disabled by default
    verticalPos: 22,
    scale: 0.8,
    color: '#c9c9c9',
    weightLevel: 3,
    shadowLevel: 2,
    bgOpacity: 0,
    lineWrap: 'multi',
  },
  showSecondaryInList: true,
  hotkeys: {
    previous: { ...DEFAULT_HOTKEYS.previous },
    repeat: { ...DEFAULT_HOTKEYS.repeat },
    next: { ...DEFAULT_HOTKEYS.next },
    toggleBookmark: { ...DEFAULT_HOTKEYS.toggleBookmark },
    toggleBookmarkFilter: { ...DEFAULT_HOTKEYS.toggleBookmarkFilter },
    toggleChunk: { ...DEFAULT_HOTKEYS.toggleChunk },
    toggleRhythm: { ...DEFAULT_HOTKEYS.toggleRhythm },
    togglePrimaryHide: { ...DEFAULT_HOTKEYS.togglePrimaryHide },
    toggleSecondaryHide: { ...DEFAULT_HOTKEYS.toggleSecondaryHide },
    moveSubtitlesUp: { ...DEFAULT_HOTKEYS.moveSubtitlesUp },
    moveSubtitlesDown: { ...DEFAULT_HOTKEYS.moveSubtitlesDown },
    syncBack01: { ...DEFAULT_HOTKEYS.syncBack01 },
    syncForward01: { ...DEFAULT_HOTKEYS.syncForward01 },
    syncBack001: { ...DEFAULT_HOTKEYS.syncBack001 },
    syncForward001: { ...DEFAULT_HOTKEYS.syncForward001 },
    syncReset: { ...DEFAULT_HOTKEYS.syncReset },
  },
};

const CODE_LABELS = {
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
  Minus: '-',
  Equal: '=',
  Backquote: '`',
  Space: 'Space',
  Enter: 'Enter',
  Backspace: 'Backspace',
  Tab: 'Tab',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
};

export function formatKeyCode(code) {
  if (!code || typeof code !== 'string') return '—';
  if (Object.prototype.hasOwnProperty.call(CODE_LABELS, code)) {
    return CODE_LABELS[code];
  }
  if (code.startsWith('Key') && code.length === 4) {
    return code.slice(3);
  }
  if (code.startsWith('Digit') && code.length === 6) {
    return code.slice(5);
  }
  if (code.startsWith('Numpad')) {
    return `Num ${code.slice(6)}`;
  }
  return code;
}

function clamp(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function sanitizeHex(val, fallback) {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

function sanitizeTrackSettings(raw, defaults) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    hidden: typeof src.hidden === 'boolean' ? src.hidden : defaults.hidden,
    language: typeof src.language === 'string' ? src.language : defaults.language,
    verticalPos: clamp(src.verticalPos, 0, 90, defaults.verticalPos),
    scale: Math.round(clamp(src.scale, 0.5, 2.5, defaults.scale) * 100) / 100,
    color: sanitizeHex(src.color, defaults.color),
    weightLevel: Math.round(clamp(src.weightLevel, 1, 5, defaults.weightLevel)),
    shadowLevel: Math.round(clamp(src.shadowLevel, 0, 5, defaults.shadowLevel)),
    bgOpacity: Math.round(clamp(src.bgOpacity, 0, 100, defaults.bgOpacity)),
    lineWrap: src.lineWrap === 'single' ? 'single' : 'multi',
  };
}

function sanitizeHotkeyEntry(raw, defaults) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    code: typeof src.code === 'string' && src.code.length > 0 ? src.code : defaults.code,
    enabled: typeof src.enabled === 'boolean' ? src.enabled : defaults.enabled,
  };
}

function sanitizeAiSync(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const validIds = new Set(GEMINI_MODELS.map((m) => m.id));
  const explicit = Boolean(src.modelExplicitlyChosen);
  let model = typeof src.model === 'string' && validIds.has(src.model)
    ? src.model
    : DEFAULT_AI_SYNC.model;

  // One-time default upgrade from legacy flash-lite default to gemini-3.5-transcribe
  if (!explicit && model === 'gemini-3.5-flash-lite') {
    model = DEFAULT_AI_SYNC.model;
  }

  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_AI_SYNC.enabled,
    apiKey: typeof src.apiKey === 'string' ? src.apiKey.trim() : '',
    model,
    modelExplicitlyChosen: explicit,
  };
}

function sanitizeChunkApi(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const validIds = new Set(CHUNK_MODELS.map((m) => m.id));
  const model = typeof src.model === 'string' && validIds.has(src.model)
    ? src.model
    : DEFAULT_CHUNK_API.model;

  return {
    provider: 'gemini',
    model,
    apiKey: typeof src.apiKey === 'string' ? src.apiKey.trim() : '',
    autoPreprocess:
      typeof src.autoPreprocess === 'boolean'
        ? src.autoPreprocess
        : DEFAULT_CHUNK_API.autoPreprocess,
    promptOnCachedEpisode:
      typeof src.promptOnCachedEpisode === 'boolean'
        ? src.promptOnCachedEpisode
        : DEFAULT_CHUNK_API.promptOnCachedEpisode,
    searchTabMode: src.searchTabMode === 'new' ? 'new' : 'reuse',
  };
}

export function sanitizeRhythm(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const mode = RHYTHM_MODES.includes(src.mode) ? src.mode : DEFAULT_RHYTHM.mode;
  const pulseScale =
    Math.round(clamp(src.pulseScale, 1.0, 1.08, DEFAULT_RHYTHM.pulseScale) * 100) / 100;
  const unstressedOpacity = Math.round(
    clamp(src.unstressedOpacity, 50, 100, DEFAULT_RHYTHM.unstressedOpacity)
  );
  const boxOpacity = Math.round(clamp(src.boxOpacity, 10, 50, DEFAULT_RHYTHM.boxOpacity));
  const rawOffset = clamp(src.timingOffset, -0.5, 0.5, DEFAULT_RHYTHM.timingOffset);
  const timingOffset = Math.round(rawOffset * 100) / 100 || 0;
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_RHYTHM.enabled,
    mode,
    pulseScale,
    unstressedOpacity,
    boxOpacity,
    timingOffset,
  };
}

export function sanitizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const hk = src.hotkeys && typeof src.hotkeys === 'object' ? src.hotkeys : {};
  const hotkeys = {};
  for (const action of HOTKEY_ACTIONS) {
    hotkeys[action] = sanitizeHotkeyEntry(hk[action], DEFAULT_HOTKEYS[action]);
  }
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_SETTINGS.enabled,
    chunkEnabled:
      typeof src.chunkEnabled === 'boolean' ? src.chunkEnabled : DEFAULT_SETTINGS.chunkEnabled,
    listTextSize: Math.round(clamp(src.listTextSize, 1, 3, DEFAULT_SETTINGS.listTextSize)),
    aiSync: sanitizeAiSync(src.aiSync),
    chunkApi: sanitizeChunkApi(src.chunkApi),
    chunkFilter: sanitizeChunkFilter(src.chunkFilter),
    rhythm: sanitizeRhythm(src.rhythm),
    primary: sanitizeTrackSettings(src.primary, DEFAULT_SETTINGS.primary),
    secondary: sanitizeTrackSettings(src.secondary, DEFAULT_SETTINGS.secondary),
    showSecondaryInList:
      typeof src.showSecondaryInList === 'boolean'
        ? src.showSecondaryInList
        : DEFAULT_SETTINGS.showSecondaryInList,
    hotkeys,
  };
}

export class SettingsStore {
  constructor() {
    this._state = sanitizeSettings(DEFAULT_SETTINGS);
    this._listeners = new Set();
    this._storageListener = null;
  }

  get() {
    return this._state;
  }

  async load() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        const result = await chrome.storage.local.get(STORAGE_KEY);
        if (result && result[STORAGE_KEY]) {
          this._state = sanitizeSettings(result[STORAGE_KEY]);
        }
        this._attachStorageListener();
      }
    } catch {
      // Fallback to defaults if storage is unavailable
    }
    this._notify();
    return this._state;
  }

  _attachStorageListener() {
    if (this._storageListener) return;
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.onChanged) return;
    this._storageListener = (changes, areaName) => {
      if (areaName !== 'local' || !changes[STORAGE_KEY]) return;
      const next = sanitizeSettings(changes[STORAGE_KEY].newValue);
      this._state = next;
      this._notify();
    };
    chrome.storage.onChanged.addListener(this._storageListener);
  }

  async _persist() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        await chrome.storage.local.set({ [STORAGE_KEY]: this._state });
      }
    } catch {
      // Ignore transient storage write errors
    }
  }

  subscribe(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _notify() {
    for (const fn of this._listeners) {
      try {
        fn(this._state);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  async update(patch) {
    this._state = sanitizeSettings({
      ...this._state,
      ...patch,
    });
    this._notify();
    await this._persist();
    return this._state;
  }

  async updateAiSync(patch) {
    this._state = sanitizeSettings({
      ...this._state,
      aiSync: {
        ...this._state.aiSync,
        ...patch,
      },
    });
    this._notify();
    await this._persist();
    return this._state;
  }

  async updateChunkApi(patch) {
    this._state = sanitizeSettings({
      ...this._state,
      chunkApi: {
        ...this._state.chunkApi,
        ...patch,
      },
    });
    this._notify();
    await this._persist();
    return this._state;
  }

  async updateChunkFilter(patch) {
    const src = patch && typeof patch === 'object' ? patch : {};
    let nextFilter;
    if (
      typeof src.preset === 'string' &&
      Object.prototype.hasOwnProperty.call(CHUNK_FILTER_PRESETS, src.preset) &&
      !src.categories
    ) {
      nextFilter = sanitizeChunkFilter({
        preset: src.preset,
        categories: { ...CHUNK_FILTER_PRESETS[src.preset] },
      });
    } else {
      const mergedCats = {
        ...(this._state.chunkFilter?.categories || DEFAULT_CHUNK_FILTER.categories),
        ...(src.categories && typeof src.categories === 'object' ? src.categories : {}),
      };
      nextFilter = sanitizeChunkFilter({ categories: mergedCats });
    }
    this._state = sanitizeSettings({
      ...this._state,
      chunkFilter: nextFilter,
    });
    this._notify();
    await this._persist();
    return this._state;
  }

  async updateTrack(slot, patch) {
    if (slot !== 'primary' && slot !== 'secondary') return this._state;
    this._state = sanitizeSettings({
      ...this._state,
      [slot]: {
        ...this._state[slot],
        ...patch,
      },
    });
    this._notify();
    await this._persist();
    return this._state;
  }

  async updateRhythm(patch) {
    this._state = sanitizeSettings({
      ...this._state,
      rhythm: {
        ...this._state.rhythm,
        ...(patch && typeof patch === 'object' ? patch : {}),
      },
    });
    this._notify();
    await this._persist();
    return this._state;
  }

  async updateHotkey(action, patch) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_HOTKEYS, action)) {
      return this._state;
    }
    this._state = sanitizeSettings({
      ...this._state,
      hotkeys: {
        ...this._state.hotkeys,
        [action]: {
          ...this._state.hotkeys[action],
          ...patch,
        },
      },
    });
    this._notify();
    await this._persist();
    return this._state;
  }

  async resetHotkey(action) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_HOTKEYS, action)) {
      return this._state;
    }
    return this.updateHotkey(action, { ...DEFAULT_HOTKEYS[action] });
  }

  destroy() {
    if (
      this._storageListener &&
      typeof chrome !== 'undefined' &&
      chrome.storage &&
      chrome.storage.onChanged
    ) {
      chrome.storage.onChanged.removeListener(this._storageListener);
      this._storageListener = null;
    }
    this._listeners.clear();
  }
}
