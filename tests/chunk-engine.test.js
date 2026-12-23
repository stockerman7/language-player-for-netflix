import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CHUNK_CATEGORIES,
  CHUNK_RESPONSE_SCHEMA,
  buildChunkHighlightsPayload,
  buildGoogleSearchUrl,
  computeChunkSourceStats,
  filterChunksBySettings,
  isEnglishSubtitleTrack,
  isNoiseCueText,
  isNonDialogueCue,
  mapChunksToTokens,
  mergeAiChunksWithUserChunks,
  parseChunkBatchResponse,
  planSlidingWindowBatch,
  promoteWordLookupToCueChunks,
  reconcileShiftedChunkCache,
  removeChunkFromCueChunks,
  sanitizeChunkSurface,
  stripNonDialogueNoise,
} from '../src/core/chunk-engine.js';
import { normalizeCues } from '../src/core/subtitles.js';
import {
  FALLBACK_DICT_SIZE,
  lookupFallbackChunks,
  lookupFallbackWord,
} from '../src/core/chunk-fallback-dict.js';
import {
  CHUNK_CACHE_SCHEMA_VERSION,
  CHUNK_CACHE_STORAGE_KEY,
  MAX_CACHED_CHUNK_EPISODES,
  MAX_CHUNK_CACHE_BYTES,
  buildChunkCacheKey,
  clearEpisodeChunkCache,
  collectMatchingEpisodeCues,
  decodeCompactEpisodeEntry,
  encodeCompactEpisodeEntry,
  loadEpisodeChunkCache,
  saveEpisodeChunkCache,
  trimChunkCacheStore,
} from '../src/storage/chunk-cache.js';
import {
  CHUNK_FILTER_PRESETS,
  CHUNK_MODELS,
  DEFAULT_CHUNK_API,
  DEFAULT_CHUNK_FILTER,
  SettingsStore,
  resolveChunkFilterPreset,
  sanitizeChunkFilter,
  sanitizeSettings,
} from '../src/storage/settings.js';
import { createBookmarkClipTracker } from '../src/storage/bookmarks.js';
import { buildEnglishSearchUrl } from '../src/ui/chunk-popup.js';
import { NoticeStackModel, SubtitlesTab, renderCuePrimaryText } from '../src/ui/tab-subtitles.js';

test('planSlidingWindowBatch plans ~60-line window, priority batch, noise skip, and 20-line refill', () => {
  const cues = Array.from({ length: 120 }, (_, i) => ({
    id: `c${i}`,
    text: i === 11 ? '[music]' : i === 12 ? '(SIGHS)' : `Spoken line number ${i} worth a shot`,
  }));

  const cache = new Map();

  // Uncached current line (10): returns priority (±5) + remaining window up to +55 (60 total)
  const p1 = planSlidingWindowBatch({ cues, currentIndex: 10, cacheMap: cache });
  assert.equal(p1.needsPriority, true);
  assert.ok(p1.priorityBatch.some((c) => c.id === 'c10'));
  // Noise cues c11 and c12 must be skipped
  assert.equal(p1.priorityBatch.some((c) => c.id === 'c11' || c.id === 'c12'), false);
  assert.equal(p1.windowBatch.some((c) => c.id === 'c11' || c.id === 'c12'), false);
  // No overlap between priorityBatch and windowBatch
  const pIds = new Set(p1.priorityBatch.map((c) => c.id));
  assert.equal(p1.windowBatch.some((c) => pIds.has(c.id)), false);
  // Total planned covers [5..65] minus 2 noise lines = 59 cues
  assert.equal(p1.priorityBatch.length + p1.windowBatch.length, 59);

  // Mark [5..65] as AI-cached -> playback at index 20 needs 0 API calls (horizon 20..40 all cached)
  for (let i = 5; i <= 65; i++) {
    cache.set(`c${i}`, { source: 'ai', chunks: [] });
  }
  const p2 = planSlidingWindowBatch({ cues, currentIndex: 20, cacheMap: cache });
  assert.equal(p2.needsPriority, false);
  assert.equal(p2.priorityBatch.length, 0);
  assert.equal(p2.windowBatch.length, 0);

  // Advance to index 46 -> refill horizon [46..66] hits uncached c66 -> silent windowBatch refill, NO priority pause
  const p3 = planSlidingWindowBatch({ cues, currentIndex: 46, cacheMap: cache });
  assert.equal(p3.needsPriority, false);
  assert.equal(p3.priorityBatch.length, 0);
  assert.ok(p3.windowBatch.length > 0);
  assert.equal(p3.windowBatch[0].id, 'c66');
});

test('sanitizeChunkSurface trims stray outer articles/determiners while preserving genuine idioms', () => {
  assert.equal(sanitizeChunkSurface('beats the', 'beat'), 'beats');
  assert.equal(sanitizeChunkSurface('a splintery', 'splintery'), 'splintery');
  assert.equal(sanitizeChunkSurface('my chandelier', 'chandelier'), 'chandelier');
  assert.equal(sanitizeChunkSurface('the grenade', 'grenade'), 'grenade');

  // Genuine idioms must stay intact
  assert.equal(sanitizeChunkSurface('on the house', 'on the house'), 'on the house');
  assert.equal(sanitizeChunkSurface('worth a shot', 'worth a shot'), 'worth a shot');
  assert.equal(sanitizeChunkSurface('at the end of the day', 'at the end of the day'), 'at the end of the day');
});

test('parseChunkBatchResponse sanitizes chunks and marks omitted cueIds as AI-analyzed empty', () => {
  const raw = JSON.stringify({
    items: [
      {
        cueId: 'c1',
        chunks: [
          {
            surface: 'beats the',
            baseForm: 'beat',
            meaningEn: 'to defeat or be better than',
            subChunks: ['beat', 'defeat'],
          },
        ],
      },
    ],
  });

  const parsed = parseChunkBatchResponse(raw, ['c1', 'c2', 'c3']);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.entries.get('c1').chunks[0].surface, 'beats');
  assert.deepEqual(parsed.entries.get('c1').chunks[0].subChunks, ['defeat']);
  assert.deepEqual(parsed.entries.get('c2'), { source: 'ai', chunks: [] });
  assert.deepEqual(parsed.entries.get('c3'), { source: 'ai', chunks: [] });
});

test('mapChunksToTokens supports contiguous chunks, separable 2-part phrasal verbs, and excludes stage directions', () => {
  const text = '[music] We can turn that bathtub into a hot tub, worth a shot!';
  const chunks = [
    { surface: 'turn into', baseForm: 'turn into', meaningEn: 'to transform into' },
    { surface: 'worth a shot', baseForm: 'worth a shot', meaningEn: 'worth trying' },
  ];

  const tokens = mapChunksToTokens(text, chunks);
  const stageTok = tokens.find((t) => t.text === '[music]');
  assert.equal(stageTok.isStage, true);
  assert.equal(stageTok.isChunkMember, false);

  const memberWords = tokens.filter((t) => t.isWord && t.isChunkMember).map((t) => t.text);
  assert.deepEqual(memberWords, ['turn', 'that', 'bathtub', 'into', 'worth', 'a', 'shot']);
});

test('promoteWordLookupToCueChunks promotes multi-word compounds & single words without breaking existing chunks', () => {
  // 1. Compound / proper noun promotion ("Charleston" -> "Charleston chew")
  const res1 = promoteWordLookupToCueChunks({
    cueText: 'A Charleston chew.',
    existingChunks: [],
    clickedWord: 'Charleston',
    clickedWordIdx: 1,
    lookupResult: {
      baseForm: 'Charleston Chew',
      meaningEn: 'a classic American chocolate-covered nougat candy bar',
    },
  });
  assert.equal(res1.promoted, true);
  assert.equal(res1.isInsideChunk, false);
  assert.equal(res1.chunk.surface, 'Charleston chew');
  assert.equal(res1.chunk.source, 'user');

  // 2. Plain hyphenated word promotion
  const res2 = promoteWordLookupToCueChunks({
    cueText: 'The glass is half-empty.',
    existingChunks: [],
    clickedWord: 'half-empty',
    clickedWordIdx: 3,
    lookupResult: {
      baseForm: 'half-empty',
      meaningEn: 'pessimistic view of a situation',
    },
  });
  assert.equal(res2.promoted, true);
  assert.equal(res2.chunk.surface, 'half-empty');

  // 3. Word inside an existing chunk ("bathtub" inside "turn that bathtub into") must NOT alter parent chunk
  const existing = [
    { surface: 'turn that bathtub into', baseForm: 'turn into', meaningEn: 'to transform into', source: 'ai' },
  ];
  const res3 = promoteWordLookupToCueChunks({
    cueText: 'Let us turn that bathtub into a planter.',
    existingChunks: existing,
    clickedWord: 'bathtub',
    clickedWordIdx: 4,
    lookupResult: { baseForm: 'bathtub', meaningEn: 'a large tub for bathing' },
  });
  assert.equal(res3.promoted, false);
  assert.equal(res3.isInsideChunk, true);
  assert.equal(res3.chunks.length, 1);
  assert.equal(res3.chunks[0].baseForm, 'turn into');
});

test('removeChunkFromCueChunks and mergeAiChunksWithUserChunks preserve user edits', () => {
  const userChunk = {
    surface: 'squinting',
    baseForm: 'squint',
    meaningEn: 'to look with eyes partly closed',
    source: 'user',
  };
  const aiChunk = {
    surface: 'figure out',
    baseForm: 'figure out',
    meaningEn: 'to understand or solve',
    source: 'ai',
  };

  const merged = mergeAiChunksWithUserChunks([aiChunk], [userChunk]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].source, 'user');

  const afterRemove = removeChunkFromCueChunks(merged, aiChunk);
  assert.equal(afterRemove.length, 1);
  assert.equal(afterRemove[0].surface, 'squinting');

  const afterRemoveUser = removeChunkFromCueChunks(afterRemove, userChunk);
  assert.equal(afterRemoveUser.length, 0);
});

test('chunk-cache compact v4 format, 200-episode / 7.5MB LRU, legacy URL-hash merge & single-episode clear', async () => {
  assert.equal(MAX_CACHED_CHUNK_EPISODES, 200);
  assert.equal(MAX_CHUNK_CACHE_BYTES, Math.floor(7.5 * 1024 * 1024));

  const canonical = buildChunkCacheKey('/watch/81234567', 'en');
  assert.equal(canonical, `v${CHUNK_CACHE_SCHEMA_VERSION}|81234567|en`);

  // Compact tuple encode/decode round-trip (preserving empty cues in `e` and `source: 'user'` flag)
  const encoded = encodeCompactEpisodeEntry(
    {
      c1: { source: 'ai', chunks: [] },
      c2: {
        source: 'ai',
        chunks: [
          { surface: 'got kicked off', baseForm: 'get kicked off', meaningEn: 'forced to leave', subChunks: ['kick off'], source: 'ai' },
          { surface: 'charleston chew', baseForm: 'Charleston Chew', meaningEn: 'classic candy bar', subChunks: [], source: 'user' },
        ],
      },
    },
    12345
  );
  assert.deepEqual(encoded.e, ['c1']);
  assert.equal(encoded.c.c2[0].length, 4);
  assert.equal(encoded.c.c2[1][4], 1);

  const decoded = decodeCompactEpisodeEntry(encoded);
  assert.deepEqual(decoded.c1, { source: 'ai', chunks: [] });
  assert.equal(decoded.c2.chunks[0].baseForm, 'get kicked off');
  assert.equal(decoded.c2.chunks[0].source, 'ai');
  assert.equal(decoded.c2.chunks[1].source, 'user');

  // Legacy signed-URL / model-tagged keys automatically merge oldest -> newest
  const legacyStore = {
    [`v${CHUNK_CACHE_SCHEMA_VERSION}|81234567|signed-url-hash-1|gemini-3.5-flash-lite`]: {
      updatedAt: 1000,
      cues: {
        c1: { source: 'ai', chunks: [{ surface: 'worth a shot', baseForm: 'worth a shot', meaningEn: 'old' }] },
        c2: { source: 'ai', chunks: [] },
      },
    },
    [canonical]: encodeCompactEpisodeEntry(
      {
        c1: { source: 'ai', chunks: [{ surface: 'worth a shot', baseForm: 'worth a shot', meaningEn: 'new', source: 'ai' }] },
      },
      2000
    ),
  };
  const merged = collectMatchingEpisodeCues(legacyStore, '/watch/81234567', canonical);
  assert.equal(merged.cues.c1.chunks[0].meaningEn, 'new');
  assert.deepEqual(merged.cues.c2, { source: 'ai', chunks: [] });

  // Byte-budget LRU trims oldest entries when exceeding maxBytes
  const bigStore = {};
  for (let i = 0; i < 12; i++) {
    bigStore[`v${CHUNK_CACHE_SCHEMA_VERSION}|ep${i}|en`] = encodeCompactEpisodeEntry(
      {
        c1: {
          source: 'ai',
          chunks: [{ surface: 'x'.repeat(200), baseForm: 'y'.repeat(200), meaningEn: 'z'.repeat(200), source: 'ai' }],
        },
      },
      1000 + i
    );
  }
  const trimmedByBytes = trimChunkCacheStore(bigStore, 200, 2200);
  const keptKeys = Object.keys(trimmedByBytes);
  assert.ok(keptKeys.length >= 1 && keptKeys.length < 12);
  assert.ok(keptKeys.includes(`v${CHUNK_CACHE_SCHEMA_VERSION}|ep11|en`));
  assert.equal(keptKeys.includes(`v${CHUNK_CACHE_SCHEMA_VERSION}|ep0|en`), false);

  // Full save / load / clearEpisodeChunkCache lifecycle with mocked chrome.storage.local
  const mem = {};
  const prevChrome = globalThis.chrome;
  globalThis.chrome = {
    storage: {
      local: {
        get: async (k) => ({ [k]: mem[k] }),
        set: async (obj) => Object.assign(mem, obj),
        remove: async (k) => {
          delete mem[k];
        },
      },
    },
  };
  try {
    mem[CHUNK_CACHE_STORAGE_KEY] = { ...legacyStore };
    await saveEpisodeChunkCache(
      '/watch/81234567',
      'en',
      new Map([
        ['c1', { source: 'ai', chunks: [{ surface: 'figure out', baseForm: 'figure out', meaningEn: 'solve', source: 'ai' }] }],
        ['c_fb', { source: 'fallback', chunks: [{ surface: 'local only', baseForm: 'local only', meaningEn: 'fb', source: 'fallback' }] }],
      ])
    );
    await saveEpisodeChunkCache(
      '/watch/99999999',
      'en',
      new Map([['other1', { source: 'ai', chunks: [] }]])
    );

    // Legacy key consolidated and fallback excluded
    assert.equal(
      `v${CHUNK_CACHE_SCHEMA_VERSION}|81234567|signed-url-hash-1|gemini-3.5-flash-lite` in mem[CHUNK_CACHE_STORAGE_KEY],
      false
    );
    const loadedEp1 = await loadEpisodeChunkCache('/watch/81234567', 'en');
    assert.equal(loadedEp1.has('c1'), true);
    assert.equal(loadedEp1.has('c_fb'), false);

    // clearEpisodeChunkCache removes ONLY episode 81234567, keeping 99999999 intact
    await clearEpisodeChunkCache('/watch/81234567');
    assert.equal((await loadEpisodeChunkCache('/watch/81234567', 'en')).size, 0);
    assert.equal((await loadEpisodeChunkCache('/watch/99999999', 'en')).size, 1);
  } finally {
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

test('fallback dictionary covers 150+ entries, separable phrasal verbs, and noise filtering', () => {
  assert.ok(FALLBACK_DICT_SIZE >= 150);
  assert.equal(isNoiseCueText('[music]'), true);
  assert.equal(isNoiseCueText('(SIGHS)'), true);
  assert.equal(isNoiseCueText('Fair enough.'), false);

  const chunks = lookupFallbackChunks('I cannot put up with this, let us figure it out.');
  assert.ok(chunks.some((c) => c.baseForm === 'put up with'));
  assert.ok(chunks.some((c) => c.baseForm === 'figure out'));

  const word = lookupFallbackWord('beats me');
  assert.ok(word && word.meaningEn.length > 0);
});

test('buildEnglishSearchUrl enforces English Google means & image URLs', () => {
  assert.equal(
    buildEnglishSearchUrl('put up with', 'means'),
    'https://www.google.com/search?q=put%20up%20with%20means&hl=en&gl=us&lr=lang_en'
  );
  assert.equal(
    buildEnglishSearchUrl('chandelier', 'image'),
    'https://www.google.com/search?udm=2&q=chandelier&hl=en&gl=us'
  );
});

test('NoticeStackModel preserves order, closes the VERY LAST notice cleanly, and handles auto-dismiss/expiry', async () => {
  const model = new NoticeStackModel();
  const now = Date.now();

  // Chronological insertion order
  const r1 = model.reconcile(
    [
      { key: 'manual-sync', variant: 'sync', text: '수동 싱크 +0.10s', signature: '+0.10' },
      { key: 'chunk-notice', variant: 'warn', text: 'API 지연', signature: 'delay1', expiresAt: now + 4500 },
    ],
    { nowMs: now }
  );
  assert.equal(r1.changed, true);
  assert.deepEqual(
    r1.items.map((i) => i.key),
    ['manual-sync', 'chunk-notice']
  );

  // Dismiss first notice -> second remains
  model.dismiss('manual-sync', '+0.10');
  const r2 = model.reconcile(
    [
      { key: 'manual-sync', variant: 'sync', text: '수동 싱크 +0.10s', signature: '+0.10' },
      { key: 'chunk-notice', variant: 'warn', text: 'API 지연', signature: 'delay1', expiresAt: now + 4500 },
    ],
    { nowMs: now }
  );
  assert.equal(r2.changed, true);
  assert.deepEqual(
    r2.items.map((i) => i.key),
    ['chunk-notice']
  );

  // CRITICAL INVARIANT: Dismissing the LAST remaining notice must reset _lastNoticeRenderSig to null
  // so reconcile() reports changed === true and renders empty []!
  model.dismiss('chunk-notice', 'delay1');
  assert.equal(model._lastNoticeRenderSig, null);
  const r3 = model.reconcile(
    [
      { key: 'manual-sync', variant: 'sync', text: '수동 싱크 +0.10s', signature: '+0.10' },
      { key: 'chunk-notice', variant: 'warn', text: 'API 지연', signature: 'delay1', expiresAt: now + 4500 },
    ],
    { nowMs: now }
  );
  assert.equal(r3.changed, true);
  assert.equal(r3.items.length, 0);

  // Expired transient notice must not resurrect on panel reopen
  const freshModel = new NoticeStackModel();
  const rExpired = freshModel.reconcile(
    [{ key: 'chunk-notice', variant: 'warn', text: 'API 지연', signature: 'old', expiresAt: now - 10 }],
    { nowMs: now }
  );
  assert.equal(rExpired.items.length, 0);

  // Auto-dismiss timer triggers callback cleanly
  let autoDismissedKey = null;
  const timerModel = new NoticeStackModel();
  timerModel.reconcile(
    [{ key: 'chunk-notice', variant: 'warn', text: '429', signature: 'rl1', autoDismissMs: 25 }],
    {
      nowMs: now,
      onAutoDismiss: (k) => {
        autoDismissedKey = k;
      },
    }
  );
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(autoDismissedKey, 'chunk-notice');

  // v1.3.1 secondary-list-option notice: toggleAction.active re-renders without dismissing;
  // dismiss persists for same language and re-appears on OFF->ON or language switch.
  const secModel = new NoticeStackModel();
  const makeSecNotice = (lang, active) => ({
    key: 'secondary-list-option',
    variant: 'info',
    dotCls: active ? 'is-ok' : '',
    text: '리스트 표시 옵션',
    signature: `sec:${lang}`,
    autoDismissMs: 0,
    toggleAction: { label: '보조 자막 병기', active, onClick: () => {} },
  });
  const s1 = secModel.reconcile([makeSecNotice('ko', true)], { nowMs: now });
  assert.equal(s1.changed, true);
  assert.equal(s1.items.length, 1);

  const s2 = secModel.reconcile([makeSecNotice('ko', false)], { nowMs: now });
  assert.equal(s2.changed, true);
  assert.equal(s2.items.length, 1);
  assert.equal(s2.items[0].toggleAction.active, false);

  secModel.dismiss('secondary-list-option', 'sec:ko');
  const s3 = secModel.reconcile([makeSecNotice('ko', false)], { nowMs: now });
  assert.equal(s3.items.length, 0);

  // OFF -> ON re-shows the option bar
  secModel.reconcile([], { nowMs: now });
  const s4 = secModel.reconcile([makeSecNotice('ko', false)], { nowMs: now });
  assert.equal(s4.items.length, 1);

  // Dismissed for 'ko', then switching secondary language to 'ja' re-shows it
  secModel.dismiss('secondary-list-option', 'sec:ko');
  const s5 = secModel.reconcile([makeSecNotice('ja', false)], { nowMs: now });
  assert.equal(s5.items.length, 1);

  model.clearTimers();
  timerModel.clearTimers();
  secModel.clearTimers();
});

test('sanitizeSettings preserves independent chunkEnabled/chunkApi and single-cue replay tail', () => {
  const s = sanitizeSettings({
    chunkEnabled: true,
    chunkApi: {
      model: CHUNK_MODELS[2].id,
      apiKey: '  AIzaChunkKey  ',
      autoPreprocess: false,
      searchTabMode: 'new',
    },
  });
  assert.equal(s.chunkEnabled, true);
  assert.equal(s.chunkApi.model, 'gemini-3.6-flash');
  assert.equal(s.chunkApi.apiKey, 'AIzaChunkKey');
  assert.equal(s.chunkApi.autoPreprocess, false);
  assert.equal(s.chunkApi.promptOnCachedEpisode, true);
  assert.equal(s.chunkApi.searchTabMode, 'new');
  assert.equal(s.aiSync.apiKey, '');

  const noPrompt = sanitizeSettings({ chunkApi: { promptOnCachedEpisode: false } });
  assert.equal(noPrompt.chunkApi.promptOnCachedEpisode, false);

  // Deprecated gemini-2.5-flash-lite removed from CHUNK_MODELS and auto-migrated to default
  assert.equal(CHUNK_MODELS.some((m) => m.id === 'gemini-2.5-flash-lite'), false);
  const migrated = sanitizeSettings({
    chunkApi: { model: 'gemini-2.5-flash-lite', searchTabMode: 'invalid' },
  });
  assert.equal(migrated.chunkApi.model, DEFAULT_CHUNK_API.model);
  assert.equal(migrated.chunkApi.searchTabMode, 'reuse');

  const replayTracker = createBookmarkClipTracker(
    { id: 'cue-1', start: 10, end: 12.5 - 0.025 },
    1,
    1000,
    0
  );
  assert.equal(replayTracker.stopAt, 12.475);
});

test('isEnglishSubtitleTrack blocks non-English primary tracks from calling English chunk API', () => {
  assert.equal(isEnglishSubtitleTrack({ language: 'en' }), true);
  assert.equal(isEnglishSubtitleTrack({ language: 'en-US' }), true);
  assert.equal(isEnglishSubtitleTrack({ language: 'en-CC' }), true);
  assert.equal(isEnglishSubtitleTrack({ language: 'eng' }), true);
  assert.equal(isEnglishSubtitleTrack({ language: 'ko' }), false);
  assert.equal(isEnglishSubtitleTrack({ language: 'ja' }), false);
  assert.equal(isEnglishSubtitleTrack({ language: 'es-419' }), false);
  assert.equal(isEnglishSubtitleTrack({ language: '', label: 'English [CC]' }), true);
  assert.equal(isEnglishSubtitleTrack({ language: '', label: '영어' }), true);
  assert.equal(isEnglishSubtitleTrack({ language: '', label: '한국어' }), false);
  assert.equal(isEnglishSubtitleTrack(null, [{ text: '안녕하세요, 반갑습니다.' }]), false);
  assert.equal(isEnglishSubtitleTrack(null, [{ text: 'We should figure this out.' }]), true);
});

test('computeChunkSourceStats, buildChunkHighlightsPayload, noise helpers & buildGoogleSearchUrl', () => {
  assert.equal(stripNonDialogueNoise('[music] ♪ Hello (SIGHS) world! ♪'), 'Hello world!');
  assert.equal(isNonDialogueCue('[APPLAUSE]'), true);
  assert.equal(isNonDialogueCue('Hey!'), false);

  const cues = [
    { id: 'c1', text: 'Let us figure it out.' },
    { id: 'c2', text: 'Worth a shot.' },
    { id: 'c3', text: 'Okay.' },
    { id: 'c4', text: 'Unanalyzed line.' },
  ];
  const cache = new Map([
    ['c1', { source: 'ai', chunks: [{ surface: 'figure it out', baseForm: 'figure out', meaningEn: 'solve' }] }],
    ['c2', { source: 'fallback', chunks: [{ surface: 'Worth a shot', baseForm: 'worth a shot', meaningEn: 'try' }] }],
    ['c3', { source: 'ai', chunks: [] }],
  ]);

  const stats = computeChunkSourceStats(cues, cache);
  assert.equal(stats.aiCount, 2);
  assert.equal(stats.localCount, 1);
  assert.equal(stats.analyzedCount, 3);
  assert.equal(stats.totalCues, 4);
  assert.equal(stats.aiPct + stats.localPct, 100);
  assert.equal(stats.aiPct, 67);
  assert.equal(stats.localPct, 33);

  const payload = buildChunkHighlightsPayload(cues, cache);
  assert.deepEqual(Object.keys(payload).sort(), ['c1', 'c2']);
  assert.deepEqual(payload.c1, [{ surface: 'figure it out', baseForm: 'figure out' }]);

  assert.equal(
    buildGoogleSearchUrl('figure out', 'means'),
    'https://www.google.com/search?q=figure%20out%20means&hl=en&gl=us&lr=lang_en'
  );
});

test('renderCuePrimaryText composes display-only chunk underlines and <mark> search highlights cleanly', () => {
  const createNode = (tag) => {
    const node = {
      tagName: tag,
      className: '',
      children: [],
      _text: '',
      get textContent() {
        return this.children.length > 0
          ? this.children.map((c) => c.textContent).join('')
          : this._text;
      },
      set textContent(v) {
        this.children = [];
        this._text = String(v);
      },
      appendChild(child) {
        if (child.tagName === '#fragment') {
          this.children.push(...child.children);
        } else {
          this.children.push(child);
        }
        return child;
      },
    };
    return node;
  };

  const mockDoc = {
    createDocumentFragment: () => createNode('#fragment'),
    createElement: (tag) => createNode(tag.toUpperCase()),
    createTextNode: (text) => ({ tagName: '#text', textContent: String(text) }),
  };

  const el = createNode('SPAN');
  el.ownerDocument = mockDoc;

  const text = 'We should figure it out soon.';
  const chunks = [{ surface: 'figure it out', baseForm: 'figure out' }];
  renderCuePrimaryText(el, text, chunks, 'it out', true);

  // Full text must be preserved verbatim with zero character loss/duplication
  assert.equal(el.textContent, text);
  // Must contain chunk span(s) and current search <mark> inside overlapping span
  const chunkSpans = el.children.filter((c) => c.tagName === 'SPAN' && c.className === 'dlp-cue-chunk');
  assert.ok(chunkSpans.length >= 2);
  const overlapping = chunkSpans.find(
    (s) => s.children.length === 1 && s.children[0].tagName === 'MARK' && s.children[0].className === 'dlp-search-mark is-current'
  );
  assert.ok(overlapping);
  assert.equal(overlapping.textContent, 'it out');
});

test('v1.3.0 chunkFilter presets, category filtering, user-chunk protection, and highlight payload filtering', () => {
  assert.deepEqual(CHUNK_CATEGORIES, ['idiom_phrasal', 'spoken_expr', 'cultural_icon', 'advanced_vocab']);
  assert.deepEqual(CHUNK_RESPONSE_SCHEMA.properties.items.items.properties.chunks.items.properties.category.enum, CHUNK_CATEGORIES);
  assert.equal(DEFAULT_CHUNK_FILTER.preset, 'immersion');
  assert.equal(DEFAULT_CHUNK_FILTER.categories.advanced_vocab, false);

  assert.equal(resolveChunkFilterPreset(CHUNK_FILTER_PRESETS.all), 'all');
  assert.equal(resolveChunkFilterPreset(CHUNK_FILTER_PRESETS.immersion), 'immersion');
  assert.equal(resolveChunkFilterPreset(CHUNK_FILTER_PRESETS.minimal), 'minimal');
  assert.equal(
    resolveChunkFilterPreset({
      idiom_phrasal: true,
      spoken_expr: false,
      cultural_icon: true,
      advanced_vocab: false,
    }),
    'custom'
  );

  const sanitizedPreset = sanitizeChunkFilter({ preset: 'minimal' });
  assert.equal(sanitizedPreset.preset, 'minimal');
  assert.deepEqual(sanitizedPreset.categories, CHUNK_FILTER_PRESETS.minimal);

  const sampleChunks = [
    { surface: 'figure out', baseForm: 'figure out', meaningEn: 'solve', category: 'idiom_phrasal', source: 'ai' },
    { surface: 'frowny-face', baseForm: 'frowny-face', meaningEn: 'sad expression', category: 'spoken_expr', source: 'ai' },
    { surface: 'Shakespeare', baseForm: 'Shakespeare', meaningEn: 'English playwright', category: 'cultural_icon', source: 'ai' },
    { surface: 'chandelier', baseForm: 'chandelier', meaningEn: 'hanging light fixture', category: 'advanced_vocab', source: 'ai' },
    { surface: 'myword', baseForm: 'myword', meaningEn: 'user added word', category: 'advanced_vocab', source: 'user' },
  ];

  // Default immersion hides advanced_vocab AI chunks, but ALWAYS keeps source === 'user'
  const immersionFiltered = filterChunksBySettings(sampleChunks, DEFAULT_CHUNK_FILTER);
  assert.deepEqual(
    immersionFiltered.map((c) => c.surface),
    ['figure out', 'frowny-face', 'Shakespeare', 'myword']
  );

  // Even when ALL 4 categories are turned OFF, source === 'user' chunks remain protected
  const allOff = sanitizeChunkFilter({
    categories: { idiom_phrasal: false, spoken_expr: false, cultural_icon: false, advanced_vocab: false },
  });
  const allOffFiltered = filterChunksBySettings(sampleChunks, allOff);
  assert.deepEqual(allOffFiltered.map((c) => c.surface), ['myword']);

  // buildChunkHighlightsPayload respects chunkFilter
  const cues = [{ id: 'c1', text: 'figure out chandelier' }];
  const cache = new Map([['c1', { source: 'ai', chunks: sampleChunks }]]);
  const filteredPayload = buildChunkHighlightsPayload(cues, cache, sanitizeChunkFilter({ preset: 'minimal' }));
  assert.deepEqual(
    filteredPayload.c1.map((c) => c.surface),
    ['figure out', 'myword']
  );

  // Fallback dictionary chunks carry category: 'idiom_phrasal'
  const fbChunks = lookupFallbackChunks('Let us figure it out right now.');
  assert.ok(fbChunks.length >= 1);
  assert.equal(fbChunks[0].category, 'idiom_phrasal');
});

test('v1.3.0 compact cache preserves 6th-element category codes and stays backwards-compatible with legacy v4 tuples', () => {
  const encoded = encodeCompactEpisodeEntry({
    c1: {
      source: 'ai',
      chunks: [
        { surface: 'figure out', baseForm: 'figure out', meaningEn: 'solve', category: 'idiom_phrasal', source: 'ai' },
        { surface: 'frowny-face', baseForm: 'frowny-face', meaningEn: 'sad face', category: 'spoken_expr', source: 'ai' },
        { surface: 'Einstein', baseForm: 'Albert Einstein', meaningEn: 'physicist', category: 'cultural_icon', source: 'ai' },
        { surface: 'chandelier', baseForm: 'chandelier', meaningEn: 'light fixture', category: 'advanced_vocab', source: 'user' },
      ],
    },
  });

  // Default idiom_phrasal omits trailing code; non-default stores 'b'/'c'/'d' at index 5
  assert.equal(encoded.c.c1[0].length, 3);
  assert.equal(encoded.c.c1[1][5], 'b');
  assert.equal(encoded.c.c1[2][5], 'c');
  assert.equal(encoded.c.c1[3][4], 1);
  assert.equal(encoded.c.c1[3][5], 'd');

  const decoded = decodeCompactEpisodeEntry(encoded);
  assert.deepEqual(
    decoded.c1.chunks.map((c) => [c.surface, c.category, c.source]),
    [
      ['figure out', 'idiom_phrasal', 'ai'],
      ['frowny-face', 'spoken_expr', 'ai'],
      ['Einstein', 'cultural_icon', 'ai'],
      ['chandelier', 'advanced_vocab', 'user'],
    ]
  );

  // Legacy 3/4/5-element tuples decode cleanly as idiom_phrasal
  const legacyDecoded = decodeCompactEpisodeEntry({
    updatedAt: 1000,
    c: {
      old1: [['got kicked off', 'get kicked off', 'forced out', ['kick off']]],
      old2: [['custom', '', 'mine', [], 1]],
    },
    e: ['empty1'],
  });
  assert.equal(legacyDecoded.old1.chunks[0].category, 'idiom_phrasal');
  assert.equal(legacyDecoded.old2.chunks[0].source, 'user');
  assert.equal(legacyDecoded.old2.chunks[0].category, 'idiom_phrasal');
});

test('v1.3.0 mapChunksToTokens blocks comma merges and supports 3-word-gap separable phrasal verbs', () => {
  // Comma boundary guard: chunk surface without comma must NOT span across comma-separated list
  const commaTokens = mapChunksToTokens('intuition, savvy, and cunning', [
    { surface: 'intuition savvy', baseForm: 'intuition savvy', meaningEn: 'bad merge', source: 'ai' },
  ]);
  assert.equal(commaTokens.some((t) => t.isChunkMember), false);

  // Separable 2-part phrasal verb with 2~3 intervening words ("took the little tiara off")
  const sepTokens = mapChunksToTokens('She took the little tiara off slowly.', [
    { surface: 'take off', baseForm: 'take off', meaningEn: 'remove clothing or accessory', source: 'ai' },
  ]);
  const claimed = sepTokens.filter((t) => t.isChunkMember && t.isWord).map((t) => t.text);
  assert.deepEqual(claimed, ['took', 'the', 'little', 'tiara', 'off']);

  // Must NOT bridge across a comma/sentence boundary for separable verbs
  const blockedSep = mapChunksToTokens('Take it, then run off.', [
    { surface: 'take off', baseForm: 'take off', meaningEn: 'leave', source: 'ai' },
  ]);
  assert.equal(blockedSep.some((t) => t.isChunkMember), false);
});

test('v1.3.0 promoteWordLookupToCueChunks expands plural compounds and separable phrasal verbs', () => {
  // Plural/inflected compound noun: "Tape measures?" + baseForm "tape measure" -> "Tape measures"
  const compoundRes = promoteWordLookupToCueChunks({
    cueText: 'Do you have any Tape measures?',
    existingChunks: [],
    clickedWord: 'measures',
    clickedWordIdx: 5,
    lookupResult: { baseForm: 'tape measure', meaningEn: 'a flexible ruler for measuring length' },
  });
  assert.equal(compoundRes.promoted, true);
  assert.equal(compoundRes.chunk.surface, 'Tape measures');
  assert.equal(compoundRes.chunk.source, 'user');

  // Separable 2-part phrasal verb: hovering "took" or "off" in "She took the tiara off." -> "took the tiara off"
  const sepVerbRes = promoteWordLookupToCueChunks({
    cueText: 'She took the tiara off.',
    existingChunks: [],
    clickedWord: 'took',
    clickedWordIdx: 1,
    lookupResult: { baseForm: 'take off', meaningEn: 'remove an item worn on the body' },
  });
  assert.equal(sepVerbRes.promoted, true);
  assert.equal(sepVerbRes.chunk.surface, 'took the tiara off');

  const sepParticleRes = promoteWordLookupToCueChunks({
    cueText: 'She took the tiara off.',
    existingChunks: [],
    clickedWord: 'off',
    clickedWordIdx: 4,
    lookupResult: { baseForm: 'take off', meaningEn: 'remove an item worn on the body' },
  });
  assert.equal(sepParticleRes.promoted, true);
  assert.equal(sepParticleRes.chunk.surface, 'took the tiara off');
});

test('v1.3.0 SettingsStore.updateChunkFilter & parseChunkBatchResponse category normalization', async () => {
  const store = new SettingsStore();
  assert.equal(store.get().chunkFilter.preset, 'immersion');

  await store.updateChunkFilter({ preset: 'all' });
  assert.equal(store.get().chunkFilter.preset, 'all');
  assert.equal(store.get().chunkFilter.categories.advanced_vocab, true);

  await store.updateChunkFilter({ categories: { spoken_expr: false } });
  assert.equal(store.get().chunkFilter.preset, 'custom');
  assert.equal(store.get().chunkFilter.categories.spoken_expr, false);

  await store.updateChunkFilter({ preset: 'minimal' });
  assert.equal(store.get().chunkFilter.preset, 'minimal');
  assert.deepEqual(store.get().chunkFilter.categories, CHUNK_FILTER_PRESETS.minimal);

  const parsed = parseChunkBatchResponse(
    JSON.stringify({
      items: [
        {
          cueId: 'q1',
          chunks: [
            { surface: 'frowny-face', baseForm: 'frowny-face', meaningEn: 'sad expression', category: 'spoken_expr' },
            { surface: 'chandelier', baseForm: 'chandelier', meaningEn: 'light fixture', category: 'advanced_vocab' },
            { surface: 'figure out', baseForm: 'figure out', meaningEn: 'solve', category: 'invalid_cat' },
          ],
        },
      ],
    }),
    ['q1', 'q2']
  );
  assert.equal(parsed.ok, true);
  assert.deepEqual(
    parsed.entries.get('q1').chunks.map((c) => c.category),
    ['spoken_expr', 'advanced_vocab', 'idiom_phrasal']
  );
  assert.deepEqual(parsed.entries.get('q2'), { source: 'ai', chunks: [] });
});

test('v1.3.0+ normalizeCues keeps cue.id sync-invariant via baseStart|baseEnd|text and attaches legacyId when shifted', () => {
  const unshifted = normalizeCues([
    { start: 10.0, end: 12.5, baseStart: 10.0, baseEnd: 12.5, text: 'We should figure it out.' },
  ]);
  const shifted = normalizeCues([
    { start: 9.84, end: 12.34, baseStart: 10.0, baseEnd: 12.5, text: 'We should figure it out.' },
  ]);
  const oldShiftedOnly = normalizeCues([
    { start: 9.84, end: 12.34, text: 'We should figure it out.' },
  ]);

  assert.equal(unshifted[0].id, shifted[0].id);
  assert.equal(unshifted[0].legacyId, undefined);
  assert.equal(shifted[0].legacyId, oldShiftedOnly[0].id);
  assert.notEqual(shifted[0].legacyId, shifted[0].id);
});

test('v1.3.0+ reconcileShiftedChunkCache migrates legacy shifted-ID entries to permanent cue.id', () => {
  const cues = normalizeCues([
    { start: 9.84, end: 12.34, baseStart: 10.0, baseEnd: 12.5, text: 'We should figure it out.' },
    { start: 14.84, end: 17.0, baseStart: 15.0, baseEnd: 17.16, text: 'Worth a shot.' },
  ]);

  const cache = new Map([
    [
      cues[0].legacyId,
      { source: 'ai', chunks: [{ surface: 'figure it out', baseForm: 'figure out', meaningEn: 'solve', source: 'ai' }] },
    ],
    [
      cues[1].id,
      { source: 'fallback', chunks: [{ surface: 'local', baseForm: 'local', meaningEn: 'fb', source: 'fallback' }] },
    ],
    [
      cues[1].legacyId,
      { source: 'ai', chunks: [{ surface: 'Worth a shot', baseForm: 'worth a shot', meaningEn: 'try it', source: 'ai' }] },
    ],
  ]);

  const migrated = reconcileShiftedChunkCache(cues, cache);
  assert.equal(migrated, 2);
  assert.equal(cache.has(cues[0].legacyId), false);
  assert.equal(cache.has(cues[1].legacyId), false);
  assert.equal(cache.get(cues[0].id)?.chunks[0]?.baseForm, 'figure out');
  assert.equal(cache.get(cues[1].id)?.source, 'ai');
  assert.equal(cache.get(cues[1].id)?.chunks[0]?.baseForm, 'worth a shot');
});

test('v1.3.2 SubtitlesTab initial synchronous snap, 00:00 flash guard, gap/sequential loading & ResizeObserver recovery', () => {
  // Minimal DOM + ResizeObserver mock to exercise SubtitlesTab scrolling lifecycle directly
  const makeClassList = () => {
    const set = new Set();
    return {
      add: (...cls) => cls.forEach((c) => set.add(c)),
      remove: (...cls) => cls.forEach((c) => set.delete(c)),
      toggle: (c, force) => {
        if (force === undefined) {
          if (set.has(c)) { set.delete(c); return false; }
          set.add(c); return true;
        }
        if (force) set.add(c); else set.delete(c);
        return Boolean(force);
      },
      contains: (c) => set.has(c),
    };
  };

  let scrollHeightPx = 0;
  let scrollToCalls = 0;
  const rowHeightPx = 50;
  const mockScrollEl = {
    scrollTop: 0,
    get clientHeight() { return scrollHeightPx; },
    getBoundingClientRect: () => ({ top: 0, bottom: scrollHeightPx, height: scrollHeightPx }),
    scrollTo: ({ top }) => {
      scrollToCalls += 1;
      mockScrollEl.scrollTop = top;
    },
  };
  const mockListEl = { classList: makeClassList() };

  const makeRow = (index) => ({
    classList: makeClassList(),
    getBoundingClientRect: () => {
      const top = index * rowHeightPx - mockScrollEl.scrollTop;
      return {
        top,
        bottom: top + (scrollHeightPx > 0 ? rowHeightPx : 0),
        height: scrollHeightPx > 0 ? rowHeightPx : 0,
      };
    },
  });

  // Construct an isolated SubtitlesTab prototype instance to test scroll/snap state machine
  const tab = Object.create(SubtitlesTab.prototype);
  tab._scrollEl = mockScrollEl;
  tab._listEl = mockListEl;
  tab._primaryCues = Array.from({ length: 40 }, (_, i) => ({
    id: `c${i}`,
    start: i * 5,
    end: i * 5 + 3,
    text: `Line ${i}`,
  }));
  tab._rowEls = tab._primaryCues.map((_, i) => makeRow(i));
  tab._activeIndex = -1;
  tab._lastCurrentTime = 0;
  tab._manualScrollUntil = 0;
  tab._primaryStatus = 'ready';
  tab._filterStarredOnly = false;
  tab._findOpen = false;
  tab._searchQuery = '';
  tab._needsInitialScroll = true;
  tab._justRebuiltCueList = true;
  tab._pendingScroll = null;
  tab._pendingScrollRafId = null;
  tab._pendingScrollFrames = 0;
  tab._initialRevealTimer = null;
  tab._initialSnapAt = 0;
  tab._lastScrollClientHeight = 0;
  tab._resizeObserver = null;
  tab._noticeModel = new NoticeStackModel();

  // 1) Initial open while clientHeight === 0 hides list to prevent 00:00 flash and queues pending scroll
  tab.setActiveIndex(-1, true, 102); // Dialogue gap around cue 20 (start 100, end 103)
  assert.equal(mockListEl.classList.contains('is-initial-positioning'), true);
  assert.ok(tab._pendingScroll);
  assert.equal(mockScrollEl.scrollTop, 0);

  // 2) Layout settles (height 400px): flushing snaps synchronously via scrollTop (NOT scrollTo) & reveals list
  scrollHeightPx = 400;
  assert.equal(tab._flushPendingScroll(), true);
  assert.equal(scrollToCalls, 0);
  // Cue 20 top=1000, height=50 -> center at 1025 -> targetTop = 1025 - 200 = 825
  assert.equal(mockScrollEl.scrollTop, 825);
  assert.equal(mockListEl.classList.contains('is-initial-positioning'), false);
  assert.equal(tab._needsInitialScroll, false);

  // 3) Sequential loading keeps _needsInitialScroll alive until loaded cues reach currentTime
  tab._needsInitialScroll = true;
  tab._primaryStatus = 'loading';
  tab._lastCurrentTime = 500; // Beyond last loaded cue (end = 198)
  tab.scrollToIndex(39, 'auto');
  assert.equal(tab._needsInitialScroll, true);

  tab._primaryStatus = 'ready';
  tab.scrollToIndex(39, 'auto');
  assert.equal(tab._needsInitialScroll, false);

  // 4) destroy() cleans up timers safely
  tab.destroy();
  assert.equal(tab._pendingScroll, null);
  assert.equal(tab._initialRevealTimer, null);
});

test('v1.3.6 promoteWordLookupToCueChunks upgrades hidden filtered-out AI chunks in-place to source: user and protects against AI batch merge', () => {
  const immersionFilter = {
    preset: 'immersion',
    categories: {
      idiom_phrasal: true,
      spoken_expr: true,
      cultural_icon: true,
      advanced_vocab: false,
    },
  };
  const cueText = 'The chandelier looked splintery in the attic.';
  const existingChunks = [
    {
      surface: 'chandelier',
      baseForm: 'chandelier',
      meaningEn: 'a decorative hanging light with branches',
      subChunks: [],
      category: 'advanced_vocab',
      source: 'ai',
    },
  ];

  // Hidden by immersion filter initially
  assert.equal(filterChunksBySettings(existingChunks, immersionFilter).length, 0);

  // Alt+Hover promotes the hidden AI chunk in-place to source: 'user'
  const promoted = promoteWordLookupToCueChunks({
    cueText,
    existingChunks,
    clickedWord: 'chandelier',
    clickedWordIdx: 1,
    lookupResult: {
      baseForm: 'chandelier',
      meaningEn: 'a decorative hanging light with branches',
      category: 'advanced_vocab',
    },
    chunkFilter: immersionFilter,
  });
  assert.equal(promoted.promoted, true);
  assert.equal(promoted.chunks.length, 1);
  assert.equal(promoted.chunk.source, 'user');
  assert.equal(filterChunksBySettings(promoted.chunks, immersionFilter).length, 1);

  // Re-promoting an already user-owned chunk is a no-op
  const repeat = promoteWordLookupToCueChunks({
    cueText,
    existingChunks: promoted.chunks,
    clickedWord: 'chandelier',
    clickedWordIdx: 1,
    lookupResult: {
      baseForm: 'chandelier',
      meaningEn: 'a decorative hanging light with branches',
      category: 'advanced_vocab',
    },
    chunkFilter: immersionFilter,
  });
  assert.equal(repeat.promoted, false);

  // Background AI batch merge preserves the user-promoted chunk over incoming AI duplicate
  const merged = mergeAiChunksWithUserChunks(existingChunks, promoted.chunks);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].source, 'user');
});

test('v1.3.6 SubtitleOverlay snaps multi-word chunk space-gap Alt+Hover, keeps single-word popup on Alt release, and cancels dwell on popup enter', async () => {
  const { SubtitleOverlay } = await import('../src/ui/overlay.js');
  const overlay = Object.create(SubtitleOverlay.prototype);
  overlay._renderedTokens = mapChunksToTokens('We should put up with it.', [
    { surface: 'put up with', baseForm: 'put up with', meaningEn: 'tolerate', source: 'ai' },
  ]);
  overlay._renderedTokenEls = overlay._renderedTokens.map((tok, ti) => {
    const dataset = { tokenIdx: String(ti) };
    if (tok.isWord) {
      dataset.word = tok.text;
      dataset.wordIdx = String(tok.wordIdx);
    }
    if (tok.isChunkMember && tok.chunkIndex >= 0) {
      dataset.chunkIdx = String(tok.chunkIndex);
    }
    return { dataset, isConnected: true };
  });

  // Space span between "put" and "up" inside chunk 0 snaps to adjacent word "put"
  const spaceIdx = overlay._renderedTokens.findIndex(
    (t) => !t.isWord && t.isChunkMember && t.chunkIndex === 0
  );
  assert.ok(spaceIdx >= 0);
  const snapped = overlay._resolveAltWordTokenEl(overlay._renderedTokenEls[spaceIdx]);
  assert.ok(snapped);
  assert.equal(snapped.dataset.word, 'put');

  // Alt keyup keeps an active visible single-word popup open while clearing _lastPromotedWordKey
  let activatedParent = false;
  overlay._lastPromotedWordKey = 'cue-1|2';
  overlay._activeWordMode = true;
  overlay._activeWordKey = 'cue-1|2';
  overlay._activeWordInsideChunkIdx = 0;
  overlay._pointerInZone = true;
  overlay._renderedPrimaryChunks = [{ surface: 'put up with' }];
  overlay._popup = { isVisible: () => true, isPointerInside: () => false };
  overlay._activateChunkHover = () => {
    activatedParent = true;
  };
  overlay._onWindowKeyUp({ key: 'Alt', code: 'AltLeft' });
  assert.equal(overlay._lastPromotedWordKey, '');
  assert.equal(overlay._activeWordMode, true);
  assert.equal(activatedParent, false);

  // Entering popup cancels both dismiss and dwell timers
  let dwellCleared = 0;
  let dismissCleared = 0;
  overlay._cancelDwellTimer = () => {
    dwellCleared += 1;
  };
  overlay._cancelDismissTimer = () => {
    dismissCleared += 1;
  };
  overlay.onPopupPointerEnter();
  assert.equal(dismissCleared, 1);
  assert.equal(dwellCleared, 1);
});
