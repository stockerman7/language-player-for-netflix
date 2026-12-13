// AI Chunk analysis core engine:
// - Sliding-window batch planner (2~3 min / ~60 lines per request, quota-safe)
// - Gemini Interactions API JSON schemas & prompt builders
// - Surface trimmer (removes stray outer articles/determiners while preserving idioms)
// - Contiguous & separable 2-part phrasal verb token mapper
// - Opt+Hover word promotion & Shift+Hover chunk removal helpers

export const CHUNK_PRIORITY_TIMEOUT_MS = 3000;
export const CHUNK_WINDOW_BACK_CUES = 5;
export const CHUNK_WINDOW_AHEAD_CUES = 55;
export const CHUNK_WINDOW_REFILL_AHEAD = 20;
export const CHUNK_MIN_BATCH_INTERVAL_MS = 4300;
export const CHUNK_PRIORITY_RADIUS = 5;

export const CHUNK_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          cueId: { type: 'string' },
          chunks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                surface: { type: 'string' },
                baseForm: { type: 'string' },
                meaningEn: { type: 'string' },
                subChunks: {
                  type: 'array',
                  items: { type: 'string' },
                },
              },
              required: ['surface', 'baseForm', 'meaningEn'],
            },
          },
        },
        required: ['cueId', 'chunks'],
      },
    },
  },
  required: ['items'],
};

export const WORD_LOOKUP_SCHEMA = {
  type: 'object',
  properties: {
    baseForm: { type: 'string' },
    meaningEn: { type: 'string' },
  },
  required: ['baseForm', 'meaningEn'],
};

const TRIM_EDGE_WORDS = new Set([
  'the',
  'a',
  'an',
  'my',
  'your',
  'his',
  'her',
  'its',
  'our',
  'their',
  'this',
  'that',
  'these',
  'those',
  'some',
  'any',
  'to',
]);

const STAGE_DIRECTION_ONLY_RE = /^[\s♪♫♬♩*•·\-—–~!?.,:;'"()[\]{}0-9]+$/;

/**
 * Strip bracketed/parenthesized stage directions and music symbols from a subtitle cue.
 */
export function stripNonDialogueNoise(text) {
  return String(text || '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[♪♫♬♩]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Returns true if a subtitle cue consists solely of sound effects / stage directions
 * (e.g. "[music]", "(SIGHS)", "♪ ... ♪") or punctuation with no spoken dialogue.
 */
export function isNoiseCueText(text) {
  if (!text || typeof text !== 'string') return true;
  const stripped = stripNonDialogueNoise(text);
  if (!stripped) return true;
  if (STAGE_DIRECTION_ONLY_RE.test(stripped)) return true;
  return !/[a-zA-Z]{2,}/.test(stripped);
}

export function isNonDialogueCue(text) {
  const cleaned = stripNonDialogueNoise(text);
  return !/[A-Za-z0-9]/.test(cleaned);
}

/**
 * Check whether the active primary subtitle track is English so Chunk Mode never
 * wastes Gemini API quota sending Korean/Japanese/Spanish/etc. subtitles to the English prompt.
 */
export function isEnglishSubtitleTrack(track, cues = []) {
  const lang = String(track?.language || '').trim().toLowerCase();
  if (lang) {
    return lang === 'en' || lang.startsWith('en-') || lang.startsWith('en_') || lang === 'eng';
  }

  const label = String(track?.label || '').trim();
  if (label) {
    if (/\benglish\b|영어/i.test(label)) return true;
    if (
      /한국어|korean|日本語|japanese|中文|chinese|español|spanish|français|french|deutsch|german|português|italiano|tiếng việt|ไทย/i.test(
        label
      )
    ) {
      return false;
    }
  }

  if (Array.isArray(cues) && cues.length > 0) {
    let latin = 0;
    let nonLatin = 0;
    let sampled = 0;
    for (const c of cues) {
      const clean = String(c?.text || '')
        .replace(/\[[^\]]*\]/g, ' ')
        .replace(/\([^)]*\)/g, ' ')
        .replace(/[♪♫♬♩]/g, ' ')
        .trim();
      if (!clean) continue;
      latin += (clean.match(/[A-Za-z]/g) || []).length;
      nonLatin += (
        clean.match(/[\uAC00-\uD7AF\u3040-\u30FF\u4E00-\u9FFF\u0400-\u04FF\u0600-\u06FF\u0E00-\u0E7F]/g) ||
        []
      ).length;
      sampled += 1;
      if (sampled >= 10) break;
    }
    if (sampled > 0) {
      return latin > 0 && latin >= nonLatin * 4;
    }
  }

  return true;
}

function normalizeWord(word) {
  return String(word || '')
    .replace(/[’‘`]/g, "'")
    .toLowerCase()
    .replace(/^[^a-z0-9'-]+|[^a-z0-9'-]+$/gi, '');
}

/**
 * Trim stray leading/trailing articles or determiners from `surface` when those edge words
 * are NOT part of `baseForm` (e.g. surface="beats the", baseForm="beat" -> "beats"),
 * while keeping genuine idioms intact (e.g. "on the house", "worth a shot").
 */
export function sanitizeChunkSurface(surface, baseForm = '') {
  const raw = String(surface || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';

  const baseWords = String(baseForm || '')
    .replace(/[’‘`]/g, "'")
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/^[^a-z0-9'-]+|[^a-z0-9'-]+$/gi, ''))
    .filter(Boolean);
  const baseFirst = baseWords[0] || '';
  const baseLast = baseWords[baseWords.length - 1] || '';
  const baseWordSet = new Set(baseWords);

  const words = raw.split(/\s+/).filter(Boolean);
  if (words.length <= 1) return raw;

  // Trim stray leading determiner/article not present at the start of baseForm
  while (words.length > 1) {
    const firstNorm = normalizeWord(words[0]);
    if (
      TRIM_EDGE_WORDS.has(firstNorm) &&
      firstNorm !== baseFirst &&
      !(firstNorm === 'a' && baseFirst === 'an') &&
      !(firstNorm === 'an' && baseFirst === 'a') &&
      !baseWordSet.has(firstNorm)
    ) {
      words.shift();
    } else {
      break;
    }
  }

  // Trim stray trailing determiner/article not present at the end of baseForm
  while (words.length > 1) {
    const lastNorm = normalizeWord(words[words.length - 1]);
    if (
      TRIM_EDGE_WORDS.has(lastNorm) &&
      lastNorm !== baseLast &&
      !(lastNorm === 'a' && baseLast === 'an') &&
      !(lastNorm === 'an' && baseLast === 'a') &&
      !baseWordSet.has(lastNorm)
    ) {
      words.pop();
    } else {
      break;
    }
  }

  return words.join(' ').trim();
}

/**
 * Build token-efficient Gemini prompt for extracting language-learning chunks
 * across the 4 curated categories (A: phrasal verbs/idioms/collocations,
 * B: short spoken expressions, C: real-world celebrities/icons, D: useful B2+/C1 nouns/words).
 */
export function buildChunkBatchPrompt(cues) {
  const lines = cues
    .map((c) => `${c.id}: ${String(c.text || '').replace(/\s+/g, ' ').trim()}`)
    .join('\n');

  return [
    'You are an English language-learning assistant analyzing TV/movie subtitles.',
    'Extract high-value learning chunks from each subtitle line into JSON {"items": [...]}.',
    '',
    'Include ONLY these 4 categories:',
    '(A) Key multi-word chunks: phrasal verbs (e.g., "put up with", "figure out", separable like "turn that bathtub into" -> baseForm "turn into"), idioms ("worth a shot", "on the house"), natural collocations ("make sense").',
    '(B) Short spoken expressions/exclamations worth memorizing whole ("It\'s stuck", "What the hell", "Fair enough", "No wonder", "Beats me").',
    '(C) Real-world celebrities, historical figures, or pop-culture icons ("Albert Einstein", "Shakespeare") -> full name as 1 chunk, 1-line English identity summary in meaningEn, subChunks: [].',
    '(D) Up to 1-2 notable/uncommon concrete nouns or B2+/C1 vocabulary words per line ("grenade", "splintery", "chandelier").',
    '',
    'Strict rules:',
    '- EXCLUDE basic everyday words ("dad", "hotel", "look"), basic grammar ("I am", "in the"), and ordinary fictional character names ("Haley", "Luke").',
    '- EXCLUDE stage directions like [music], (SIGHS), sound effects.',
    '- "surface" MUST be an exact substring from the subtitle line without stray leading/trailing articles/determiners (e.g. never "beats the", use "beats").',
    '- "meaningEn" MUST be a crisp 1-line English explanation (max 14 words).',
    '- "subChunks": 0 to 2 useful smaller sub-expressions/words to look up, or [] if none.',
    '- TOKEN SAVING: Completely OMIT any cueId that has NO noteworthy chunks from the "items" array.',
    '',
    'Subtitles:',
    lines,
  ].join('\n');
}

/**
 * Build context-aware single-word lookup prompt for Opt(Alt) + Hover.
 */
export function buildWordLookupPrompt(word, sentence) {
  const cleanWord = String(word || '').trim();
  const cleanSentence = String(sentence || '').replace(/\s+/g, ' ').trim();
  return [
    `Define "${cleanWord}" as used in this subtitle sentence: "${cleanSentence}"`,
    'Return strict JSON {"baseForm": "...", "meaningEn": "..."}.',
    '- If the word is part of a recognizable proper noun, brand, or compound in this sentence (e.g., "Charleston" in "A Charleston chew." -> baseForm "Charleston Chew"), return the full baseForm.',
    '- Otherwise return the dictionary lemma/baseForm of the word.',
    '- "meaningEn" must be a concise, clear 1-line English definition (max 16 words) matching this exact context.',
  ].join('\n');
}

function stripJsonFences(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return '';
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return fenced ? fenced[1].trim() : s;
}

/**
 * Parse Gemini JSON response for a chunk batch.
 * Omitted cueIds from requestedCueIds are automatically filled with { source: 'ai', chunks: [] }.
 */
export function parseChunkBatchResponse(rawText, requestedCueIds = []) {
  const result = new Map();
  const cleaned = stripJsonFences(rawText);
  if (!cleaned) return { ok: false, entries: result };

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    // Attempt extracting outermost JSON object
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      } catch {
        return { ok: false, entries: result };
      }
    } else {
      return { ok: false, entries: result };
    }
  }

  const items = Array.isArray(parsed?.items) ? parsed.items : null;
  if (!items) return { ok: false, entries: result };

  const requestedSet = new Set(requestedCueIds.map(String));

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const cueId = String(item.cueId || '').trim();
    if (!cueId) continue;
    if (requestedSet.size > 0 && !requestedSet.has(cueId)) continue;

    const rawChunks = Array.isArray(item.chunks) ? item.chunks : [];
    const normalized = [];
    const seen = new Set();

    for (const c of rawChunks) {
      if (!c || typeof c !== 'object') continue;
      const baseForm = String(c.baseForm || c.surface || '').replace(/\s+/g, ' ').trim();
      const surface = sanitizeChunkSurface(c.surface || baseForm, baseForm);
      const meaningEn = String(c.meaningEn || '').replace(/\s+/g, ' ').trim();
      if (!surface || !baseForm || !meaningEn) continue;

      const dedupKey = `${surface.toLowerCase()}|${baseForm.toLowerCase()}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);

      const subChunks = Array.isArray(c.subChunks)
        ? c.subChunks
            .map((sc) => String(sc || '').replace(/\s+/g, ' ').trim())
            .filter((sc) => sc && sc.toLowerCase() !== baseForm.toLowerCase())
            .slice(0, 2)
        : [];

      normalized.push({
        surface,
        baseForm,
        meaningEn,
        subChunks,
        source: 'ai',
      });
    }

    result.set(cueId, {
      source: 'ai',
      chunks: normalized,
    });
  }

  // Omitted cueIds have zero noteworthy chunks -> mark as AI-analyzed empty so they aren't re-requested
  for (const id of requestedCueIds) {
    const key = String(id);
    if (!result.has(key)) {
      result.set(key, { source: 'ai', chunks: [] });
    }
  }

  return { ok: true, entries: result };
}

/**
 * Parse Gemini single-word contextual lookup response.
 */
export function parseWordLookupResponse(rawText, fallbackWord = '') {
  const cleaned = stripJsonFences(rawText);
  if (!cleaned) return null;
  let parsed = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      } catch {
        return null;
      }
    }
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const meaningEn = String(parsed.meaningEn || '').replace(/\s+/g, ' ').trim();
  const baseForm = String(parsed.baseForm || fallbackWord || '').replace(/\s+/g, ' ').trim();
  if (!baseForm || !meaningEn) return null;
  return { baseForm, meaningEn };
}

function isCueAiCached(cacheMap, cueId) {
  if (!cacheMap || !cueId) return false;
  const entry = cacheMap instanceof Map ? cacheMap.get(cueId) : cacheMap[cueId];
  return Boolean(entry && entry.source === 'ai');
}

/**
 * Quota-safe sliding window planner:
 * - Covers [currentIndex - windowBack, currentIndex + windowAhead] (~60 lines ≈ 2.5~3 min).
 * - If current cue (or next 2 non-noise cues) is uncached -> returns `priorityBatch` (±priorityRadius)
 *   plus `windowBatch` (remaining uncached cues in the window).
 * - If current area is already cached -> only returns `windowBatch` when an uncached cue enters
 *   the refill horizon `[currentIndex, currentIndex + refillAhead]` (silent background refill).
 */
export function planSlidingWindowBatch({
  cues,
  currentIndex,
  cacheMap,
  windowBack = CHUNK_WINDOW_BACK_CUES,
  windowAhead = CHUNK_WINDOW_AHEAD_CUES,
  priorityRadius = CHUNK_PRIORITY_RADIUS,
  refillAhead = CHUNK_WINDOW_REFILL_AHEAD,
}) {
  if (!Array.isArray(cues) || cues.length === 0) {
    return {
      needsPriority: false,
      priorityBatch: [],
      windowBatch: [],
      windowStart: 0,
      windowEnd: -1,
    };
  }

  const safeIdx = Math.max(0, Math.min(cues.length - 1, Number.isFinite(currentIndex) ? currentIndex : 0));
  const windowStart = Math.max(0, safeIdx - windowBack);
  const windowEnd = Math.min(cues.length - 1, safeIdx + windowAhead);

  // Check whether current cue or next 2 spoken cues need immediate priority analysis
  let needsPriority = false;
  let checkedSpoken = 0;
  for (let i = safeIdx; i <= Math.min(cues.length - 1, safeIdx + 6) && checkedSpoken < 3; i++) {
    const cue = cues[i];
    if (!cue || isNoiseCueText(cue.text)) continue;
    checkedSpoken += 1;
    if (!isCueAiCached(cacheMap, cue.id)) {
      needsPriority = true;
      break;
    }
  }

  const priorityBatch = [];
  const priorityIds = new Set();

  if (needsPriority) {
    const pStart = Math.max(windowStart, safeIdx - priorityRadius);
    const pEnd = Math.min(windowEnd, safeIdx + priorityRadius);
    for (let i = pStart; i <= pEnd; i++) {
      const cue = cues[i];
      if (!cue || isNoiseCueText(cue.text) || isCueAiCached(cacheMap, cue.id)) continue;
      priorityBatch.push({ id: cue.id, text: cue.text });
      priorityIds.add(cue.id);
    }
  }

  // Check whether background refill horizon has any uncached cue
  let needsRefill = needsPriority;
  if (!needsRefill) {
    const refillEnd = Math.min(windowEnd, safeIdx + refillAhead);
    for (let i = safeIdx; i <= refillEnd; i++) {
      const cue = cues[i];
      if (!cue || isNoiseCueText(cue.text)) continue;
      if (!isCueAiCached(cacheMap, cue.id)) {
        needsRefill = true;
        break;
      }
    }
  }

  const windowBatch = [];
  if (needsRefill) {
    for (let i = windowStart; i <= windowEnd; i++) {
      const cue = cues[i];
      if (!cue || isNoiseCueText(cue.text) || isCueAiCached(cacheMap, cue.id)) continue;
      if (priorityIds.has(cue.id)) continue;
      windowBatch.push({ id: cue.id, text: cue.text });
    }
  }

  return {
    needsPriority: priorityBatch.length > 0,
    priorityBatch,
    windowBatch,
    windowStart,
    windowEnd,
  };
}

/**
 * Tokenize subtitle text into alternating segments of stage directions, words, and separators.
 * Word tokens carry a sequential `wordIdx` so chunk mapping can match spans cleanly.
 */
export function tokenizeSubtitleText(text) {
  const src = String(text || '');
  const tokens = [];
  // Matches: [stage], (stage), word (letters/digits/internal apostrophe or hyphen), or separator/newline
  const re = /(\[[^\]]*\]|\([^)]*\)|[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*|[^A-Za-z0-9[\]()]+)/g;
  let match;
  let wordIdx = 0;

  while ((match = re.exec(src)) !== null) {
    const raw = match[0];
    const isStage =
      (raw.startsWith('[') && raw.endsWith(']')) ||
      (raw.startsWith('(') && raw.endsWith(')'));
    const isWord = !isStage && /[A-Za-z]/.test(raw);
    tokens.push({
      text: raw,
      clean: isWord ? normalizeWord(raw) : '',
      isWord,
      isStage,
      wordIdx: isWord ? wordIdx++ : -1,
      chunkIndex: -1,
      chunk: null,
      isChunkMember: false,
    });
  }

  return tokens;
}

function splitCleanWords(phrase) {
  return String(phrase || '')
    .replace(/[’‘`]/g, "'")
    .split(/[^A-Za-z0-9'-]+/)
    .map((w) => normalizeWord(w))
    .filter(Boolean);
}

function wordsRoughlyMatch(tokenClean, targetClean) {
  if (!tokenClean || !targetClean) return false;
  if (tokenClean === targetClean) return true;
  // Simple plural/past/gerund stem tolerance for 2-part separable verbs
  if (targetClean.length >= 3 && tokenClean.startsWith(targetClean) && tokenClean.length <= targetClean.length + 3) {
    return true;
  }
  return false;
}

/**
 * Map a cue's chunks onto tokenized subtitle text.
 * Supports:
 * 1) Contiguous single- or multi-word chunks (exact word sequence match)
 * 2) Separable 2-part phrasal verbs with 1~2 intervening words (e.g. "turn that bathtub into")
 * Excludes stage directions ([music], (SIGHS)).
 */
export function mapChunksToTokens(text, chunks = []) {
  const tokens = tokenizeSubtitleText(text);
  if (!Array.isArray(chunks) || chunks.length === 0) return tokens;

  const wordTokens = tokens
    .map((t, idx) => ({ token: t, idx }))
    .filter((entry) => entry.token.isWord);

  if (wordTokens.length === 0) return tokens;

  // Prioritize user-promoted chunks, then longer surfaces
  const ordered = chunks
    .map((chunk, origIdx) => ({
      chunk,
      origIdx,
      words: splitCleanWords(chunk?.surface || chunk?.baseForm || ''),
      baseWords: splitCleanWords(chunk?.baseForm || ''),
    }))
    .filter((item) => item.words.length > 0)
    .sort((a, b) => {
      const aUser = a.chunk.source === 'user' ? 1 : 0;
      const bUser = b.chunk.source === 'user' ? 1 : 0;
      if (aUser !== bUser) return bUser - aUser;
      return b.words.length - a.words.length;
    });

  const claimedWordPos = new Set();

  const tryClaimSpan = (startW, endW, chunk, origIdx) => {
    for (let p = startW; p <= endW; p++) {
      if (claimedWordPos.has(p)) return false;
    }
    const startTokenIdx = wordTokens[startW].idx;
    const endTokenIdx = wordTokens[endW].idx;
    // Reject spans that cross a stage direction like "[music]"
    for (let ti = startTokenIdx; ti <= endTokenIdx; ti++) {
      if (tokens[ti].isStage) return false;
    }
    for (let p = startW; p <= endW; p++) {
      claimedWordPos.add(p);
      const t = wordTokens[p].token;
      t.chunkIndex = origIdx;
      t.chunk = chunk;
      t.isChunkMember = true;
    }
    // Also mark intervening space tokens inside contiguous multi-word chunks so underline is unbroken
    for (let ti = startTokenIdx + 1; ti < endTokenIdx; ti++) {
      if (!tokens[ti].isWord && !tokens[ti].isStage && !tokens[ti].text.includes('\n')) {
        tokens[ti].chunkIndex = origIdx;
        tokens[ti].chunk = chunk;
        tokens[ti].isChunkMember = true;
      }
    }
    return true;
  };

  for (const item of ordered) {
    const targetWords = item.words;
    let matched = false;

    // Pass 1: Contiguous exact word sequence match
    for (let w = 0; w <= wordTokens.length - targetWords.length; w++) {
      let ok = true;
      for (let k = 0; k < targetWords.length; k++) {
        if (wordTokens[w + k].token.clean !== targetWords[k]) {
          ok = false;
          break;
        }
      }
      if (ok && tryClaimSpan(w, w + targetWords.length - 1, item.chunk, item.origIdx)) {
        matched = true;
        break;
      }
    }

    if (matched) continue;

    // Pass 2: Separable 2-part phrasal verb (verb + 1~2 object words + particle)
    const pairWords = targetWords.length === 2
      ? targetWords
      : item.baseWords.length === 2
        ? item.baseWords
        : null;

    if (pairWords) {
      const [firstW, secondW] = pairWords;
      for (let w = 0; w < wordTokens.length; w++) {
        if (claimedWordPos.has(w)) continue;
        if (!wordsRoughlyMatch(wordTokens[w].token.clean, firstW)) continue;
        for (let gap = 1; gap <= 2; gap++) {
          const endW = w + gap + 1;
          if (endW >= wordTokens.length) break;
          if (wordTokens[endW].token.clean === secondW) {
            if (tryClaimSpan(w, endW, item.chunk, item.origIdx)) {
              matched = true;
              break;
            }
          }
        }
        if (matched) break;
      }
    }
  }

  return tokens;
}

/**
 * Opt(Alt) + Hover promotion helper:
 * - If the hovered word is already inside an existing chunk (`isInsideChunk`), keep existing chunks intact.
 * - Otherwise, promote either the contiguous `baseForm` span around `clickedWordIdx` (e.g. "Charleston chew")
 *   or the single clicked word itself as a `source: 'user'` chunk.
 */
export function promoteWordLookupToCueChunks({
  cueText,
  existingChunks = [],
  clickedWord = '',
  clickedWordIdx = -1,
  lookupResult,
}) {
  const safeChunks = Array.isArray(existingChunks) ? existingChunks.slice() : [];
  if (!lookupResult || !lookupResult.baseForm || !lookupResult.meaningEn) {
    return { promoted: false, isInsideChunk: false, chunks: safeChunks, chunk: null };
  }

  const tokens = mapChunksToTokens(cueText, safeChunks);
  const wordTokens = tokens.filter((t) => t.isWord);

  let targetWordPos = clickedWordIdx;
  if (targetWordPos < 0 || targetWordPos >= wordTokens.length) {
    const cleanClicked = normalizeWord(clickedWord);
    targetWordPos = wordTokens.findIndex((t) => t.clean === cleanClicked);
  }

  if (targetWordPos >= 0 && wordTokens[targetWordPos]?.isChunkMember) {
    return {
      promoted: false,
      isInsideChunk: true,
      chunks: safeChunks,
      chunk: null,
    };
  }

  // Try matching multi-word baseForm contiguously around the hovered word (e.g. "Charleston Chew")
  let surface = '';
  const baseWords = splitCleanWords(lookupResult.baseForm);
  if (baseWords.length > 1 && targetWordPos >= 0) {
    for (let start = Math.max(0, targetWordPos - baseWords.length + 1); start <= targetWordPos; start++) {
      const end = start + baseWords.length - 1;
      if (end >= wordTokens.length) continue;
      let allMatch = true;
      let anyClaimed = false;
      for (let k = 0; k < baseWords.length; k++) {
        const wt = wordTokens[start + k];
        if (wt.isChunkMember) {
          anyClaimed = true;
          break;
        }
        if (wt.clean !== baseWords[k]) {
          allMatch = false;
          break;
        }
      }
      if (allMatch && !anyClaimed) {
        // Slice exact substring from original tokens
        const startTokIdx = tokens.indexOf(wordTokens[start]);
        const endTokIdx = tokens.indexOf(wordTokens[end]);
        if (startTokIdx >= 0 && endTokIdx >= startTokIdx) {
          surface = tokens
            .slice(startTokIdx, endTokIdx + 1)
            .map((t) => t.text)
            .join('')
            .trim();
          break;
        }
      }
    }
  }

  if (!surface) {
    surface =
      (targetWordPos >= 0 && wordTokens[targetWordPos] ? wordTokens[targetWordPos].text : '') ||
      String(clickedWord || '').trim() ||
      lookupResult.baseForm;
  }

  const newChunk = {
    surface,
    baseForm: String(lookupResult.baseForm).trim(),
    meaningEn: String(lookupResult.meaningEn).trim(),
    subChunks: [],
    source: 'user',
  };

  const nextChunks = safeChunks.filter(
    (c) =>
      c &&
      String(c.surface || '').toLowerCase() !== newChunk.surface.toLowerCase()
  );
  nextChunks.push(newChunk);

  return {
    promoted: true,
    isInsideChunk: false,
    chunks: nextChunks,
    chunk: newChunk,
  };
}

/**
 * Shift + Hover removal helper: removes the target chunk from a cue's chunk list.
 */
export function removeChunkFromCueChunks(existingChunks = [], targetChunk = null) {
  if (!Array.isArray(existingChunks) || !targetChunk) {
    return Array.isArray(existingChunks) ? existingChunks.slice() : [];
  }
  const targetSurface = String(targetChunk.surface || '').trim().toLowerCase();
  const targetBase = String(targetChunk.baseForm || '').trim().toLowerCase();

  return existingChunks.filter((c) => {
    if (!c) return false;
    if (c === targetChunk) return false;
    const cs = String(c.surface || '').trim().toLowerCase();
    const cb = String(c.baseForm || '').trim().toLowerCase();
    if (targetSurface && cs === targetSurface && (!targetBase || cb === targetBase)) {
      return false;
    }
    return true;
  });
}

/**
 * Merge newly arrived AI chunks with existing user-promoted (`source === 'user'`) chunks
 * so user edits are never overwritten by background AI batches.
 */
export function mergeAiChunksWithUserChunks(aiChunks = [], existingChunks = []) {
  const userChunks = Array.isArray(existingChunks)
    ? existingChunks.filter((c) => c && c.source === 'user')
    : [];
  if (userChunks.length === 0) {
    return Array.isArray(aiChunks) ? aiChunks.slice() : [];
  }

  const userWordSets = userChunks.map((u) => new Set(splitCleanWords(u.surface || u.baseForm)));
  const filteredAi = (Array.isArray(aiChunks) ? aiChunks : []).filter((ai) => {
    if (!ai) return false;
    const aiWords = splitCleanWords(ai.surface || ai.baseForm);
    return !userWordSets.some((uSet) => aiWords.some((w) => uSet.has(w)));
  });

  return [...userChunks, ...filteredAi];
}

/**
 * Compute AI vs local-fallback source share across currently loaded cues.
 * Percentages sum strictly to 100 when analyzedCount > 0.
 */
export function computeChunkSourceStats(cues, chunkCache) {
  const list = Array.isArray(cues) ? cues : [];
  const totalCues = list.length;
  if (!chunkCache || typeof chunkCache.get !== 'function' || totalCues === 0) {
    return {
      aiCount: 0,
      localCount: 0,
      analyzedCount: 0,
      totalCues,
      aiPct: 0,
      localPct: 0,
    };
  }

  let aiCount = 0;
  let localCount = 0;
  for (let i = 0; i < totalCues; i++) {
    const cue = list[i];
    if (!cue || !cue.id) continue;
    const entry = chunkCache.get(cue.id);
    if (!entry) continue;
    if (entry.source === 'fallback') {
      localCount += 1;
    } else {
      aiCount += 1;
    }
  }

  const analyzedCount = aiCount + localCount;
  if (analyzedCount === 0) {
    return {
      aiCount: 0,
      localCount: 0,
      analyzedCount: 0,
      totalCues,
      aiPct: 0,
      localPct: 0,
    };
  }

  const aiPct = Math.round((aiCount / analyzedCount) * 100);
  const localPct = 100 - aiPct;
  return {
    aiCount,
    localCount,
    analyzedCount,
    totalCues,
    aiPct,
    localPct,
  };
}

/**
 * Build a compact cueId -> [{ surface, baseForm }] map for display-only underlines
 * in the Side Panel subtitle list (omits cues with no chunks to keep IPC payloads tiny).
 */
export function buildChunkHighlightsPayload(cues, chunkCache) {
  const out = {};
  if (!Array.isArray(cues) || !chunkCache || typeof chunkCache.get !== 'function') {
    return out;
  }
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (!cue || !cue.id) continue;
    const entry = chunkCache.get(cue.id);
    if (!entry || !Array.isArray(entry.chunks) || entry.chunks.length === 0) continue;
    const compact = [];
    for (const c of entry.chunks) {
      const surface = String(c?.surface || '').trim();
      if (!surface) continue;
      const baseForm = String(c?.baseForm || surface).trim();
      compact.push({ surface, baseForm });
    }
    if (compact.length > 0) {
      out[cue.id] = compact;
    }
  }
  return out;
}

/**
 * Forced-English Google Search URL builder ('means' or 'image').
 */
export function buildGoogleSearchUrl(term, mode = 'means') {
  const clean = String(term || '').trim();
  if (!clean) return '';
  if (mode === 'image') {
    return `https://www.google.com/search?udm=2&q=${encodeURIComponent(clean)}&hl=en&gl=us`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(`${clean} means`)}&hl=en&gl=us&lr=lang_en`;
}
