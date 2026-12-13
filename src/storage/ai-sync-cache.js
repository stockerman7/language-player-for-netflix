// Per-episode AI Auto-Sync cache stored in chrome.storage.local (LRU max 200 episodes).

export const AI_CACHE_STORAGE_KEY = 'dlp_ai_sync_cache_v1';
export const MAX_CACHED_EPISODES = 200;

const PLAYBACK_ID_RE = /(?:^|\/)(?:play|watch)\/([^/?#]+)/i;

/**
 * Extract a canonical episode identifier from playback pathname.
 * e.g. "/watch/81234567" -> "81234567"
 */
export function extractEpisodeKey(pathname) {
  if (!pathname || typeof pathname !== 'string') return '';
  const match = pathname.match(PLAYBACK_ID_RE);
  if (match && match[1]) return match[1].trim();
  return pathname.trim();
}

export function trimAiSyncCache(cacheObj, maxEntries = MAX_CACHED_EPISODES) {
  if (!cacheObj || typeof cacheObj !== 'object') return {};
  const entries = Object.entries(cacheObj).filter(
    ([k, v]) =>
      k &&
      v &&
      typeof v === 'object' &&
      Number.isFinite(Number(v.startOffset)) &&
      Number.isFinite(Number(v.endOffset))
  );
  if (entries.length <= maxEntries) {
    return Object.fromEntries(entries);
  }
  entries.sort((a, b) => Number(b[1].updatedAt || 0) - Number(a[1].updatedAt || 0));
  return Object.fromEntries(entries.slice(0, maxEntries));
}

async function readCacheMap() {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      const res = await chrome.storage.local.get(AI_CACHE_STORAGE_KEY);
      if (res && res[AI_CACHE_STORAGE_KEY] && typeof res[AI_CACHE_STORAGE_KEY] === 'object') {
        return res[AI_CACHE_STORAGE_KEY];
      }
    }
  } catch {
    // Ignore storage read failures
  }
  return {};
}

async function writeCacheMap(map) {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      await chrome.storage.local.set({ [AI_CACHE_STORAGE_KEY]: map });
    }
  } catch {
    // Ignore storage write failures
  }
}

export async function loadEpisodeAiSync(pathname) {
  const key = extractEpisodeKey(pathname);
  if (!key) return null;
  const map = await readCacheMap();
  const entry = map[key];
  if (
    !entry ||
    typeof entry !== 'object' ||
    !Number.isFinite(Number(entry.startOffset)) ||
    !Number.isFinite(Number(entry.endOffset))
  ) {
    return null;
  }
  return {
    startOffset: Math.round(Number(entry.startOffset) * 100) / 100,
    endOffset: Math.round(Number(entry.endOffset) * 100) / 100,
    matchedCount: Number(entry.matchedCount || 0),
    model: typeof entry.model === 'string' ? entry.model : '',
    updatedAt: Number(entry.updatedAt || 0),
  };
}

export async function saveEpisodeAiSync(pathname, { startOffset, endOffset, matchedCount = 0, model = '' }) {
  const key = extractEpisodeKey(pathname);
  if (!key) return null;

  const sOff = Math.round(Number(startOffset || 0) * 100) / 100;
  const eOff = Math.round(Number(endOffset || 0) * 100) / 100;
  if (!Number.isFinite(sOff) || !Number.isFinite(eOff)) return null;

  const map = await readCacheMap();
  const entry = {
    startOffset: sOff,
    endOffset: eOff,
    matchedCount: Number(matchedCount || 0),
    model: String(model || ''),
    updatedAt: Date.now(),
  };
  map[key] = entry;

  const trimmed = trimAiSyncCache(map, MAX_CACHED_EPISODES);
  await writeCacheMap(trimmed);
  return entry;
}

export async function removeEpisodeAiSync(pathname) {
  const key = extractEpisodeKey(pathname);
  if (!key) return false;
  const map = await readCacheMap();
  if (!Object.prototype.hasOwnProperty.call(map, key)) return false;
  delete map[key];
  await writeCacheMap(map);
  return true;
}
