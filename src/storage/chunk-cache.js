// Persistent per-episode byte-budgeted LRU cache for AI-analyzed subtitle chunks in chrome.storage.local.
// Uses a compact storage layout (~25-35KB/episode) with a 7.5MB byte budget (up to 200 episodes)
// safely inside Chrome's standard 10MB storage.local quota without requiring unlimitedStorage.
// Model-independent canonical key: `v4|{episodeKey}|{stableTrackKey}`.
// Automatically merges & consolidates legacy `v4|{episodeKey}|*` keys (URL-hashed or model-tagged).
// Only persists 'ai' and 'user' entries so local fallback cues can upgrade to AI once quota/key is available.

import { extractEpisodeKey } from './ai-sync-cache.js';

export const CHUNK_CACHE_STORAGE_KEY = 'dlp_chunk_cache_v1';
export const MAX_CACHED_CHUNK_EPISODES = 200;
export const MAX_CHUNK_CACHE_BYTES = Math.floor(7.5 * 1024 * 1024); // 7.5 MB safe budget under 10 MB quota
export const CHUNK_CACHE_SCHEMA_VERSION = 4;

/**
 * Model-agnostic canonical cache key per (schema, episode, stable subtitle track key).
 * Switching Gemini models reuses already-analyzed episode chunks without re-fetching.
 */
export function buildChunkCacheKey(pathname, trackKey = 'en') {
  const ep = extractEpisodeKey(pathname);
  if (!ep) return '';
  const safeTrack = String(trackKey || 'primary').trim().slice(0, 64);
  return `v${CHUNK_CACHE_SCHEMA_VERSION}|${ep}|${safeTrack}`;
}

// Backwards-compatible alias (ignores legacy 3rd `model` argument)
export function makeEpisodeChunkCacheKey(pathname, trackKey = 'en') {
  return buildChunkCacheKey(pathname, trackKey);
}

function isValidEpisodeEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  return Boolean(
    (entry.c && typeof entry.c === 'object') ||
      Array.isArray(entry.e) ||
      (entry.cues && typeof entry.cues === 'object')
  );
}

const CATEGORY_TO_CODE = {
  idiom_phrasal: 'a',
  spoken_expr: 'b',
  cultural_icon: 'c',
  advanced_vocab: 'd',
};

const CODE_TO_CATEGORY = {
  a: 'idiom_phrasal',
  b: 'spoken_expr',
  c: 'cultural_icon',
  d: 'advanced_vocab',
};

function normalizeCategory(raw) {
  if (typeof raw === 'string' && Object.prototype.hasOwnProperty.call(CATEGORY_TO_CODE, raw)) {
    return raw;
  }
  return 'idiom_phrasal';
}

function encodeChunkTuple(chunk) {
  const surface = String(chunk?.surface || '').trim();
  if (!surface) return null;
  const baseForm = String(chunk?.baseForm || surface).trim();
  const baseFormOrEmpty = baseForm === surface ? '' : baseForm;
  const meaningEn = String(chunk?.meaningEn || '').trim();
  const subChunks = Array.isArray(chunk?.subChunks)
    ? chunk.subChunks.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 2)
    : [];
  const isUser = chunk?.source === 'user';
  const catCode = CATEGORY_TO_CODE[normalizeCategory(chunk?.category)] || 'a';

  if (catCode !== 'a') {
    return [surface, baseFormOrEmpty, meaningEn, subChunks, isUser ? 1 : 0, catCode];
  }
  if (isUser) {
    return [surface, baseFormOrEmpty, meaningEn, subChunks, 1];
  }
  if (subChunks.length > 0) {
    return [surface, baseFormOrEmpty, meaningEn, subChunks];
  }
  return [surface, baseFormOrEmpty, meaningEn];
}

function decodeChunkItem(item) {
  if (Array.isArray(item)) {
    const surface = String(item[0] || '').trim();
    if (!surface) return null;
    const rawBase = String(item[1] || '').trim();
    const baseForm = rawBase || surface;
    const meaningEn = String(item[2] || '').trim();
    const subChunks = Array.isArray(item[3])
      ? item[3].map((s) => String(s || '').trim()).filter(Boolean).slice(0, 2)
      : [];
    const source = item[4] === 1 || item[4] === true ? 'user' : 'ai';
    const category =
      typeof item[5] === 'string' && Object.prototype.hasOwnProperty.call(CODE_TO_CATEGORY, item[5])
        ? CODE_TO_CATEGORY[item[5]]
        : 'idiom_phrasal';
    return { surface, baseForm, meaningEn, subChunks, category, source };
  }
  if (item && typeof item === 'object') {
    const surface = String(item.surface || '').trim();
    if (!surface) return null;
    return {
      surface,
      baseForm: String(item.baseForm || surface).trim(),
      meaningEn: String(item.meaningEn || '').trim(),
      subChunks: Array.isArray(item.subChunks)
        ? item.subChunks.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 2)
        : [],
      category: normalizeCategory(item.category),
      source: item.source === 'user' ? 'user' : 'ai',
    };
  }
  return null;
}

function decodeEpisodeEntryInto(entry, targetCues) {
  if (!entry || typeof entry !== 'object') return;

  // Legacy verbose format: { cues: { [cueId]: { source, chunks: [...] } } }
  if (entry.cues && typeof entry.cues === 'object') {
    for (const [cueId, data] of Object.entries(entry.cues)) {
      if (!cueId || !data || typeof data !== 'object') continue;
      const decoded = Array.isArray(data.chunks)
        ? data.chunks.map(decodeChunkItem).filter(Boolean)
        : [];
      targetCues[cueId] = { source: 'ai', chunks: decoded };
    }
  }

  // Compact format: { e: [emptyCueIds], c: { [cueId]: [tuples] } }
  if (Array.isArray(entry.e)) {
    for (const cueId of entry.e) {
      if (typeof cueId === 'string' && cueId) {
        targetCues[cueId] = { source: 'ai', chunks: [] };
      }
    }
  }
  if (entry.c && typeof entry.c === 'object') {
    for (const [cueId, rawList] of Object.entries(entry.c)) {
      if (!cueId || !Array.isArray(rawList)) continue;
      const decoded = rawList.map(decodeChunkItem).filter(Boolean);
      targetCues[cueId] = { source: 'ai', chunks: decoded };
    }
  }
}

export function encodeCompactEpisodeEntry(cuesRecord, updatedAt = Date.now()) {
  const c = {};
  const e = [];
  for (const [cueId, data] of Object.entries(cuesRecord || {})) {
    if (!cueId || !data || typeof data !== 'object') continue;
    const rawChunks = Array.isArray(data.chunks) ? data.chunks : [];
    const encoded = rawChunks.map(encodeChunkTuple).filter(Boolean);
    if (encoded.length === 0) {
      e.push(cueId);
    } else {
      c[cueId] = encoded;
    }
  }
  return {
    updatedAt: Number.isFinite(Number(updatedAt)) ? Number(updatedAt) : Date.now(),
    c,
    e,
  };
}

export function decodeCompactEpisodeEntry(entry) {
  const cues = {};
  decodeEpisodeEntryInto(entry, cues);
  return cues;
}

/**
 * Collect and merge all schema-v4 entries belonging to the same episode (`v4|{ep}|*`),
 * ordered oldest -> newest so canonical or most recently updated entries win.
 * Recovers legacy caches previously keyed by signed URLs or Gemini model names.
 */
export function collectMatchingEpisodeCues(storeObj, pathname, preferredKey = '') {
  const ep = extractEpisodeKey(pathname);
  const cues = {};
  const matchedKeys = [];
  if (!ep || !storeObj || typeof storeObj !== 'object') {
    return { cues, matchedKeys };
  }

  const epPrefix = `v${CHUNK_CACHE_SCHEMA_VERSION}|${ep}|`;
  const matches = Object.entries(storeObj)
    .filter(([k, v]) => k.startsWith(epPrefix) && isValidEpisodeEntry(v))
    .sort((a, b) => {
      const diff = Number(a[1].updatedAt || 0) - Number(b[1].updatedAt || 0);
      if (diff !== 0) return diff;
      if (preferredKey) {
        if (a[0] === preferredKey) return 1;
        if (b[0] === preferredKey) return -1;
      }
      return 0;
    });

  for (const [key, entry] of matches) {
    matchedKeys.push(key);
    decodeEpisodeEntryInto(entry, cues);
  }
  return { cues, matchedKeys };
}

export function estimateChunkCacheBytes(storeObj) {
  try {
    const json = JSON.stringify(storeObj || {});
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(json).length;
    }
    return json.length * 2;
  } catch {
    return 0;
  }
}

export function trimChunkCacheStore(
  storeObj,
  maxEntries = MAX_CACHED_CHUNK_EPISODES,
  maxBytes = MAX_CHUNK_CACHE_BYTES
) {
  if (!storeObj || typeof storeObj !== 'object') return {};
  const prefix = `v${CHUNK_CACHE_SCHEMA_VERSION}|`;
  const entries = Object.entries(storeObj).filter(
    ([k, v]) => k.startsWith(prefix) && isValidEpisodeEntry(v)
  );
  entries.sort((a, b) => Number(b[1].updatedAt || 0) - Number(a[1].updatedAt || 0));

  const capped = entries.slice(0, Math.max(1, Number(maxEntries) || MAX_CACHED_CHUNK_EPISODES));
  const out = {};
  const budget = Math.max(1024, Number(maxBytes) || MAX_CHUNK_CACHE_BYTES);

  // Add newest-first and evict oldest entries if serialized JSON exceeds byte budget
  let runningBytes = 2; // "{}"
  for (let i = 0; i < capped.length; i++) {
    const [k, v] = capped[i];
    const entryBytes = estimateChunkCacheBytes({ [k]: v });
    if (i > 0 && runningBytes + entryBytes > budget) {
      break;
    }
    out[k] = v;
    runningBytes += entryBytes;
  }

  return out;
}

async function readStore() {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      const res = await chrome.storage.local.get(CHUNK_CACHE_STORAGE_KEY);
      const raw = res && res[CHUNK_CACHE_STORAGE_KEY];
      if (raw && typeof raw === 'object') return raw;
    }
  } catch {
    // Ignore storage read failures
  }
  return {};
}

async function writeStore(store) {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      await chrome.storage.local.set({ [CHUNK_CACHE_STORAGE_KEY]: store });
    }
  } catch {
    // Ignore storage write failures
  }
}

/**
 * Load cached AI/user chunks for an episode (merging any legacy keys for the same episode).
 * Returns a Map<cueId, { source: 'ai', chunks: Chunk[] }>.
 */
export async function loadEpisodeChunkCache(pathname, trackKey = 'en') {
  const map = new Map();
  const canonicalKey = buildChunkCacheKey(pathname, trackKey);
  if (!canonicalKey) return map;

  const store = await readStore();
  const { cues } = collectMatchingEpisodeCues(store, pathname, canonicalKey);

  for (const [cueId, val] of Object.entries(cues)) {
    if (!cueId || !val || !Array.isArray(val.chunks)) continue;
    map.set(cueId, {
      source: 'ai',
      chunks: val.chunks,
    });
  }
  return map;
}

/**
 * Persist AI-analyzed entries (and entries containing user-edited chunks) in compact format.
 * Pure fallback entries are excluded so they can upgrade to AI results later.
 * Consolidates any legacy `v4|{ep}|*` keys into the single canonical key.
 *
 * Accepts `(pathname, trackKey, entriesMap)` or legacy `(pathname, trackKey, _model, entriesMap)`.
 */
export async function saveEpisodeChunkCache(pathname, trackKey, entriesOrModel, maybeEntries) {
  const entriesMap = maybeEntries !== undefined ? maybeEntries : entriesOrModel;
  const canonicalKey = buildChunkCacheKey(pathname, trackKey);
  if (!canonicalKey || !entriesMap) return false;

  const cuesObj = {};
  const iter = entriesMap instanceof Map ? entriesMap.entries() : Object.entries(entriesMap);
  for (const [cueId, val] of iter) {
    if (!cueId || !val || typeof val !== 'object' || !Array.isArray(val.chunks)) continue;
    const hasUser = val.chunks.some((c) => c && c.source === 'user');
    if (val.source !== 'ai' && !hasUser) continue;
    cuesObj[cueId] = {
      source: 'ai',
      chunks: val.chunks,
    };
  }

  const store = await readStore();
  const ep = extractEpisodeKey(pathname);
  const epPrefix = ep ? `v${CHUNK_CACHE_SCHEMA_VERSION}|${ep}|` : '';

  // Remove any legacy keys for this episode so storage stays clean & deduplicated
  if (epPrefix) {
    for (const k of Object.keys(store)) {
      if (k.startsWith(epPrefix) && k !== canonicalKey) {
        delete store[k];
      }
    }
  }

  store[canonicalKey] = encodeCompactEpisodeEntry(cuesObj, Date.now());
  const trimmed = trimChunkCacheStore(store, MAX_CACHED_CHUNK_EPISODES, MAX_CHUNK_CACHE_BYTES);
  await writeStore(trimmed);
  return true;
}

/**
 * Delete cached chunks for ONLY the specified episode (preserving all other episodes).
 */
export async function clearEpisodeChunkCache(pathname) {
  const ep = extractEpisodeKey(pathname);
  if (!ep) return false;
  const epPrefix = `v${CHUNK_CACHE_SCHEMA_VERSION}|${ep}|`;

  try {
    const store = await readStore();
    let removed = false;
    for (const k of Object.keys(store)) {
      if (k.startsWith(epPrefix)) {
        delete store[k];
        removed = true;
      }
    }
    if (removed) {
      await writeStore(store);
    }
    return true;
  } catch {
    return false;
  }
}

export async function clearAllChunkCache() {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      await chrome.storage.local.remove(CHUNK_CACHE_STORAGE_KEY);
    }
    return true;
  } catch {
    return false;
  }
}
