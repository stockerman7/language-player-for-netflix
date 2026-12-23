// Pure English prosody (stress classification & syllable-weighted word timing) engine.
// Zero DOM / Chrome API dependencies; compatible with Netflix chunk-engine tokens ({ isWord, isStage, clean, wordIdx })
// as well as generic { type: 'word'|'punct'|'newline', normalized, wordIndex } token shapes.

const UNSTRESSED_WORDS = new Set([
  // Articles
  'a',
  'an',
  'the',
  // Weak prepositions
  'in',
  'on',
  'at',
  'of',
  'for',
  'to',
  'with',
  'by',
  'from',
  'as',
  'into',
  'than',
  'til',
  'till',
  'per',
  // Pronouns & possessive determiners
  'i',
  'you',
  'he',
  'she',
  'it',
  'we',
  'they',
  'me',
  'him',
  'her',
  'us',
  'them',
  'my',
  'your',
  'his',
  'its',
  'our',
  'their',
  'ya',
  'em',
  "'em",
  // Affirmative auxiliaries & be/do/have/modals
  'is',
  'am',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'do',
  'does',
  'did',
  'have',
  'has',
  'had',
  'will',
  'would',
  'shall',
  'should',
  'can',
  'could',
  'may',
  'might',
  'must',
  'gonna',
  'wanna',
  'gotta',
  'kinda',
  'sorta',
  'lemme',
  'gimme',
  // Affirmative weak contractions
  "i'm",
  "i've",
  "i'll",
  "i'd",
  "you're",
  "you've",
  "you'll",
  "you'd",
  "he's",
  "he'll",
  "he'd",
  "she's",
  "she'll",
  "she'd",
  "it's",
  "it'll",
  "it'd",
  "we're",
  "we've",
  "we'll",
  "we'd",
  "they're",
  "they've",
  "they'll",
  "they'd",
  "that's",
  "there's",
  "let's",
  // Conjunctions & weak particles
  'and',
  'but',
  'or',
  'nor',
  'so',
  'that',
  'if',
  'then',
  'because',
  "'cause",
  'cuz',
  'though',
  'although',
  'while',
  'until',
  'since',
  'there',
  'some',
]);

const NEGATIVE_EMPHASIS_WORDS = new Set([
  'not',
  'no',
  'never',
  'none',
  'nothing',
  'nobody',
  'nowhere',
  'neither',
  'cannot',
  "don't",
  "doesn't",
  "didn't",
  "can't",
  "couldn't",
  "won't",
  "wouldn't",
  "shouldn't",
  "shan't",
  "isn't",
  "aren't",
  "wasn't",
  "weren't",
  "haven't",
  "hasn't",
  "hadn't",
  "mustn't",
  "ain't",
  "needn't",
  "mightn't",
]);

const WH_INTERROGATIVE_WORDS = new Set([
  'what',
  'why',
  'how',
  'where',
  'when',
  'who',
  'whom',
  'whose',
  'which',
  "what's",
  "why's",
  "how's",
  "where's",
  "when's",
  "who's",
]);

const SINGLE_SYLLABLE_NT = new Set(["don't", "can't", "won't", "ain't", "shan't"]);

const STRESS_WEIGHT = {
  unstressed: 0.65,
  secondary: 1.25,
  primary: 1.55,
};

const FRONT_MARGIN_RATIO = 0.03;
const FRONT_MARGIN_MAX_SEC = 0.1;
const BACK_MARGIN_RATIO = 0.08;
const BACK_MARGIN_MAX_SEC = 0.28;
const MAX_SEC_PER_SYLLABLE = 0.25;
const SPEECH_BASE_CUSHION_SEC = 0.22;
const MAJOR_PUNCT_PAUSE = 1.8;
const MINOR_PUNCT_PAUSE = 1.2;
const MAJOR_PUNCT_SEC = 0.28;
const MINOR_PUNCT_SEC = 0.16;
const SPEAKER_BREAK_PAUSE = 2.6;
const SPEAKER_BREAK_SEC = 0.42;
const SENTENCE_NEWLINE_BONUS_PAUSE = 0.6;
const SENTENCE_NEWLINE_BONUS_SEC = 0.1;
const RHYTHM_TRANSITION_BASE_MS = 95;
const RHYTHM_TRANSITION_MIN_MS = 45;
const RHYTHM_TRANSITION_MAX_MS = 160;
const MAX_CACHE_ENTRIES = 240;

const _timingCache = new Map();

function normalizeWord(raw) {
  return String(raw || '')
    .replace(/[’‘`]/g, "'")
    .toLowerCase()
    .trim();
}

function isWordToken(tok) {
  if (!tok) return false;
  if (typeof tok.isWord === 'boolean') return tok.isWord;
  return tok.type === 'word';
}

function isStageToken(tok) {
  return Boolean(tok && (tok.isStage || tok.type === 'noise'));
}

function getTokenWordNorm(tok) {
  return tok.normalized || tok.clean || normalizeWord(tok.text);
}

function getTokenWordIndex(tok, fallback) {
  if (typeof tok.wordIdx === 'number' && tok.wordIdx >= 0) return tok.wordIdx;
  if (typeof tok.wordIndex === 'number' && tok.wordIndex >= 0) return tok.wordIndex;
  return fallback;
}

function estimateSimpleSyllables(part) {
  const clean = normalizeWord(part);
  if (!clean) return 1;

  if (SINGLE_SYLLABLE_NT.has(clean)) return 1;

  // Handle syllabic -n't (e.g. didn't, couldn't, isn't, haven't)
  let extraSyllables = 0;
  let stem = clean;
  if (stem.endsWith("n't") && stem.length > 3) {
    stem = stem.slice(0, -3);
    extraSyllables += 1;
  } else {
    // Strip non-syllabic clitics ('ve, 're, 'll, 'd, 'm, 's)
    stem = stem.replace(/'(ve|re|ll|d|m|s)$/i, '');
  }

  const letters = stem.replace(/[^a-z]/g, '');
  if (!letters) {
    const digits = clean.replace(/[^0-9]/g, '');
    return Math.max(1, Math.min(4, digits.length || 1));
  }

  if (letters.length <= 3) {
    return Math.max(1, 1 + extraSyllables);
  }

  // Strip common silent endings before counting vowel groups
  let word = letters;
  if (word.endsWith('ed') && word.length > 3 && !/[td]ed$/.test(word) && !/[^aeiouy]led$/.test(word)) {
    word = word.slice(0, -2);
  }
  if (word.endsWith('es') && word.length > 3 && !/(s|x|z|ch|sh|ge|ce)es$/.test(word)) {
    word = word.slice(0, -2);
  }
  if (word.endsWith('e') && !word.endsWith('ee') && !/[^aeiouy]le$/.test(word) && word.length > 2) {
    word = word.slice(0, -1);
  }

  const groups = word.match(/[aeiouy]+/g);
  let count = groups ? groups.length : 1;

  // Hiatus adjustments where two adjacent vowels are commonly two syllables (e.g. "idea", "real", "create", "quiet")
  const hiatusMatches = word.match(/(?:ia|io|eo|ua|uo|iu)/g);
  if (hiatusMatches && !/(?:tion|sion|cious|tious|gious)$/.test(letters)) {
    count += hiatusMatches.length;
  }

  return Math.max(1, count + extraSyllables);
}

/**
 * Estimate English syllable count for a word token (supports contractions & hyphenated compounds).
 */
export function estimateSyllables(word) {
  const raw = String(word || '').trim();
  if (!raw) return 1;
  const parts = raw.split('-').filter(Boolean);
  if (parts.length <= 1) {
    return estimateSimpleSyllables(raw);
  }
  let total = 0;
  for (const part of parts) {
    total += estimateSimpleSyllables(part);
  }
  return Math.max(1, total);
}

function isAllCapsWord(raw) {
  const letters = String(raw || '').replace(/[^A-Za-z]/g, '');
  return letters.length >= 2 && letters === letters.toUpperCase();
}

function isCueMostlyAllCaps(tokens) {
  let alphaWords = 0;
  let allCapsWords = 0;
  for (const tok of tokens) {
    if (!isWordToken(tok)) continue;
    const letters = String(tok.text || '').replace(/[^A-Za-z]/g, '');
    if (letters.length < 2) continue;
    alphaWords += 1;
    if (letters === letters.toUpperCase()) {
      allCapsWords += 1;
    }
  }
  return alphaWords >= 2 && allCapsWords / alphaWords >= 0.75;
}

function getPunctuationPause(punctText) {
  if (!punctText) return 0;
  if (/[.?!]/.test(punctText)) return MAJOR_PUNCT_PAUSE;
  if (/[,;:—]/.test(punctText) || punctText.includes('--')) return MINOR_PUNCT_PAUSE;
  return 0;
}

function isClauseBreakToken(tok) {
  if (!tok || isWordToken(tok) || isStageToken(tok)) return false;
  if (tok.type === 'newline') return true;
  const txt = String(tok.text || '');
  return txt.includes('\n') || /[.?!,;:]/.test(txt) || txt.includes('--') || txt.includes('—');
}

function hasExclamationBeforeBreak(tok) {
  if (!tok || isWordToken(tok) || isStageToken(tok)) return false;
  const txt = String(tok.text || '');
  const beforeNl = txt.includes('\n') ? txt.split('\n')[0] : txt;
  return beforeNl.includes('!');
}

/**
 * Classify every word token into 3 prosodic tiers: 'unstressed' | 'secondary' | 'primary'.
 * Returns a Map<tokenIndex, 'unstressed' | 'secondary' | 'primary'>.
 */
export function classifyStress(tokens, { useChunkPromotion = true, chunkTokenIndices = null } = {}) {
  const stressByTokenIndex = new Map();
  if (!Array.isArray(tokens) || tokens.length === 0) {
    return stressByTokenIndex;
  }

  const allCapsCue = isCueMostlyAllCaps(tokens);

  // Pass 1: base lexical classification (unstressed function words vs secondary content words,
  // plus direct primary promotions for negatives, wh-interrogatives, ALL-CAPS emphasis, and AI chunks)
  const wordTokenIndices = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!isWordToken(tok)) continue;
    wordTokenIndices.push(i);

    const norm = getTokenWordNorm(tok);
    const inChunk =
      useChunkPromotion &&
      ((typeof tok.chunkIndex === 'number' && tok.chunkIndex >= 0) ||
        Boolean(tok.isChunkMember) ||
        (chunkTokenIndices instanceof Set && chunkTokenIndices.has(i)));

    const isNeg = NEGATIVE_EMPHASIS_WORDS.has(norm);
    const isWh = WH_INTERROGATIVE_WORDS.has(norm);
    const isCapsFocus = !allCapsCue && isAllCapsWord(tok.text);

    if (isNeg || isWh || isCapsFocus) {
      stressByTokenIndex.set(i, 'primary');
      continue;
    }

    if (UNSTRESSED_WORDS.has(norm)) {
      stressByTokenIndex.set(i, 'unstressed');
      continue;
    }

    stressByTokenIndex.set(i, inChunk ? 'primary' : 'secondary');
  }

  if (wordTokenIndices.length === 0) {
    return stressByTokenIndex;
  }

  // Pass 2: clause/sentence-final focus promotion & pre-exclamation focus promotion
  let clauseWords = [];
  const finalizeClause = (endsWithExclamation) => {
    if (clauseWords.length === 0) return;
    let focusIdx = -1;
    for (let j = clauseWords.length - 1; j >= 0; j--) {
      const idx = clauseWords[j];
      if (stressByTokenIndex.get(idx) !== 'unstressed') {
        focusIdx = idx;
        break;
      }
    }
    if (focusIdx === -1 && endsWithExclamation) {
      focusIdx = clauseWords[clauseWords.length - 1];
    }
    if (focusIdx !== -1) {
      stressByTokenIndex.set(focusIdx, 'primary');
    }
    clauseWords = [];
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    if (isWordToken(tok)) {
      clauseWords.push(i);
    } else if (isClauseBreakToken(tok)) {
      finalizeClause(hasExclamationBeforeBreak(tok));
    }
  }
  finalizeClause(false);

  // Pass 3: guarantee at least one primary beat when any content word exists
  let hasPrimary = false;
  let lastContentIdx = -1;
  for (const idx of wordTokenIndices) {
    const level = stressByTokenIndex.get(idx);
    if (level === 'primary') {
      hasPrimary = true;
      break;
    }
    if (level !== 'unstressed') {
      lastContentIdx = idx;
    }
  }
  if (!hasPrimary && lastContentIdx !== -1) {
    stressByTokenIndex.set(lastContentIdx, 'primary');
  }

  return stressByTokenIndex;
}

function buildChunkSignature(tokens, useChunkPromotion) {
  if (!useChunkPromotion) return '';
  let sig = '';
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (isWordToken(tok) && typeof tok.chunkIndex === 'number' && tok.chunkIndex >= 0) {
      sig += `${i}:${tok.chunkIndex},`;
    }
  }
  return sig;
}

/**
 * Estimate per-word speech timing intervals within [cue.start, cue.end].
 * Applies front margin min(3%, 0.10s), back margin min(8%, 0.28s), middle punctuation pauses,
 * and syllable-based spoken duration cap (totalSyllables * 0.25s + midPunctSec + 0.22s).
 * Results are cached by cue identity + synced start/end + chunk signature.
 */
export function estimateWordTimings(
  cue,
  tokens,
  { useChunkPromotion = true, chunkTokenIndices = null, wordTimings = null } = {}
) {
  if (!cue || !Array.isArray(tokens) || tokens.length === 0) {
    return [];
  }

  const cueStart = Number(cue.start);
  const cueEnd = Number(cue.end);
  if (!Number.isFinite(cueStart) || !Number.isFinite(cueEnd)) {
    return [];
  }

  const safeEnd = cueEnd > cueStart ? cueEnd : cueStart + 0.05;
  const externalTimings =
    Array.isArray(wordTimings) && wordTimings.length > 0
      ? wordTimings
      : Array.isArray(cue.wordTimings) && cue.wordTimings.length > 0
        ? cue.wordTimings
        : null;

  const canCache = !externalTimings && !(chunkTokenIndices instanceof Set);
  const chunkSig = canCache ? buildChunkSignature(tokens, useChunkPromotion) : '';
  const cacheKey = canCache
    ? `${cue.id || cue.text || ''}|${cueStart.toFixed(3)}|${safeEnd.toFixed(3)}|${useChunkPromotion ? 1 : 0}|${chunkSig}`
    : '';

  if (canCache && _timingCache.has(cacheKey)) {
    return _timingCache.get(cacheKey);
  }

  const stressMap = classifyStress(tokens, { useChunkPromotion, chunkTokenIndices });
  const entries = [];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!isWordToken(tok)) continue;

    const stress = stressMap.get(i) || 'secondary';
    const syllables = estimateSyllables(tok.text);

    // Inspect punctuation and speaker-turn line breaks between this word and the next word
    let trailingPunct = '';
    let sawNewline = false;
    let afterNewlineText = '';
    for (let j = i + 1; j < tokens.length; j++) {
      const next = tokens[j];
      if (!next || isWordToken(next)) break;
      if (isStageToken(next)) continue;
      if (next.type === 'newline') {
        sawNewline = true;
        continue;
      }
      const txt = String(next.text || '');
      if (!sawNewline) {
        const nlIdx = txt.indexOf('\n');
        if (nlIdx >= 0) {
          trailingPunct += txt.slice(0, nlIdx);
          sawNewline = true;
          afterNewlineText += txt.slice(nlIdx + 1);
        } else {
          trailingPunct += txt;
        }
      } else {
        afterNewlineText += txt;
      }
    }

    let punctPause = getPunctuationPause(trailingPunct);
    let pauseSec = 0;
    if (sawNewline && /^\s*[-–—]/.test(afterNewlineText)) {
      // Explicit 2-speaker turn break (e.g. "- Hello.\n- How are you?")
      punctPause = Math.max(punctPause, SPEAKER_BREAK_PAUSE);
      pauseSec = SPEAKER_BREAK_SEC;
    } else if (punctPause > 0) {
      pauseSec = punctPause >= MAJOR_PUNCT_PAUSE ? MAJOR_PUNCT_SEC : MINOR_PUNCT_SEC;
      if (sawNewline && punctPause >= MAJOR_PUNCT_PAUSE) {
        punctPause += SENTENCE_NEWLINE_BONUS_PAUSE;
        pauseSec += SENTENCE_NEWLINE_BONUS_SEC;
      }
    }

    entries.push({
      tokenIndex: i,
      wordIndex: getTokenWordIndex(tok, entries.length),
      text: tok.text,
      stress,
      syllables,
      punctPause,
      pauseSec,
      weight: syllables * (STRESS_WEIGHT[stress] || STRESS_WEIGHT.secondary),
      start: cueStart,
      end: safeEnd,
    });
  }

  if (entries.length === 0) {
    return [];
  }

  // Only add punctuation/speaker pause weight to non-final words (terminal punctuation happens after the last word)
  let totalSyllables = 0;
  let midPunctSec = 0;
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i];
    totalSyllables += item.syllables;
    if (i < entries.length - 1 && item.punctPause > 0) {
      item.weight += item.punctPause;
      midPunctSec += item.pauseSec;
    }
    delete item.punctPause;
    delete item.pauseSec;
  }

  // Prefer explicit word-level timestamps if provided by AI Sync
  if (externalTimings && externalTimings.length === entries.length) {
    let valid = true;
    for (let i = 0; i < entries.length; i++) {
      const ext = externalTimings[i];
      if (!ext || !Number.isFinite(ext.start) || !Number.isFinite(ext.end) || ext.end < ext.start) {
        valid = false;
        break;
      }
    }
    if (valid) {
      for (let i = 0; i < entries.length; i++) {
        entries[i].start = externalTimings[i].start;
        entries[i].end = externalTimings[i].end;
      }
      return entries;
    }
  }

  const totalDuration = safeEnd - cueStart;
  const frontMargin = Math.min(FRONT_MARGIN_MAX_SEC, totalDuration * FRONT_MARGIN_RATIO);
  const backMargin = Math.min(BACK_MARGIN_MAX_SEC, totalDuration * BACK_MARGIN_RATIO);
  const effectiveStart = cueStart + frontMargin;
  const availableEnd = Math.max(effectiveStart + 0.05, safeEnd - backMargin);
  // Cap estimated speech span so TTML/VTT reading-tail padding doesn't drag words behind actual speech
  const maxSpokenDuration = Math.max(
    0.45,
    totalSyllables * MAX_SEC_PER_SYLLABLE + midPunctSec + SPEECH_BASE_CUSHION_SEC
  );
  const effectiveEnd = Math.min(availableEnd, effectiveStart + maxSpokenDuration);
  const effectiveDuration = Math.max(0.05, effectiveEnd - effectiveStart);

  let totalWeight = 0;
  for (const item of entries) {
    totalWeight += item.weight;
  }
  if (totalWeight <= 0) totalWeight = entries.length;

  let cursor = effectiveStart;
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i];
    const span = (item.weight / totalWeight) * effectiveDuration;
    item.start = cursor;
    item.end = i === entries.length - 1 ? effectiveEnd : cursor + span;
    cursor = item.end;
  }

  if (canCache) {
    if (_timingCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = _timingCache.keys().next().value;
      if (oldestKey !== undefined) _timingCache.delete(oldestKey);
    }
    _timingCache.set(cacheKey, entries);
  }

  return entries;
}

/**
 * Find the active word timing index for `timeSec` (caller passes `currentTime - timingOffset`).
 * Uses O(1) incremental hint check first, falling back to O(log N) binary search.
 * Returns -1 when outside [timings[0].start, timings[last].end].
 */
export function findActiveWordBeatIndex(timings, timeSec, hintIndex = -1) {
  if (!Array.isArray(timings) || timings.length === 0 || !Number.isFinite(timeSec)) {
    return -1;
  }

  const lastIdx = timings.length - 1;
  if (timeSec < timings[0].start || timeSec > timings[lastIdx].end) {
    return -1;
  }

  // O(1) hint check: current index or immediate next word
  if (hintIndex >= 0 && hintIndex <= lastIdx) {
    const cur = timings[hintIndex];
    if (timeSec >= cur.start && (hintIndex === lastIdx ? timeSec <= cur.end : timeSec < cur.end)) {
      return hintIndex;
    }
    if (hintIndex + 1 <= lastIdx) {
      const nxt = timings[hintIndex + 1];
      if (timeSec >= nxt.start && (hintIndex + 1 === lastIdx ? timeSec <= nxt.end : timeSec < nxt.end)) {
        return hintIndex + 1;
      }
    }
  }

  // O(log N) binary search
  let lo = 0;
  let hi = lastIdx;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const item = timings[mid];
    if (timeSec < item.start) {
      hi = mid - 1;
    } else if (mid === lastIdx ? timeSec > item.end : timeSec >= item.end) {
      lo = mid + 1;
    } else {
      return mid;
    }
  }

  return -1;
}

/**
 * Scale the rhythm highlight CSS transition duration inversely with video playbackRate
 * so 0.5x..1.5x playback feels equally crisp without lagging behind fast speech.
 */
export function computeRhythmTransitionMs(playbackRate = 1) {
  const rate = Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1;
  const scaled = Math.round(RHYTHM_TRANSITION_BASE_MS / rate);
  return Math.max(RHYTHM_TRANSITION_MIN_MS, Math.min(RHYTHM_TRANSITION_MAX_MS, scaled));
}

export function clearProsodyCache() {
  _timingCache.clear();
}
