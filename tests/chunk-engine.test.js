import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildChunkHighlightsPayload,
  buildGoogleSearchUrl,
  computeChunkSourceStats,
  isEnglishSubtitleTrack,
  isNoiseCueText,
  isNonDialogueCue,
  mapChunksToTokens,
  mergeAiChunksWithUserChunks,
  parseChunkBatchResponse,
  planSlidingWindowBatch,
  promoteWordLookupToCueChunks,
  removeChunkFromCueChunks,
  sanitizeChunkSurface,
  stripNonDialogueNoise,
} from '../src/core/chunk-engine.js';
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
import { CHUNK_MODELS, DEFAULT_CHUNK_API, sanitizeSettings } from '../src/storage/settings.js';
import { createBookmarkClipTracker } from '../src/storage/bookmarks.js';
import { buildEnglishSearchUrl } from '../src/ui/chunk-popup.js';
import { NoticeStackModel, renderCuePrimaryText } from '../src/ui/tab-subtitles.js';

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
  model.clearTimers();
  timerModel.clearTimers();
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
