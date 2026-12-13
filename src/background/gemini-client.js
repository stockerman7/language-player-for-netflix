// Zero-dependency Gemini Interactions API REST client for connection testing
// and multimodal audio-to-subtitle alignment.

import {
  alignWordsToCandidates,
  buildAlignmentPrompt,
  extractInteractionText,
  parseAlignmentResponse,
} from '../core/ai-sync.js';
import {
  CHUNK_RESPONSE_SCHEMA,
  WORD_LOOKUP_SCHEMA,
  buildChunkBatchPrompt,
  buildWordLookupPrompt,
  parseChunkBatchResponse,
  parseWordLookupResponse,
} from '../core/chunk-engine.js';
import { t } from '../core/i18n.js';

const BASE_V1BETA = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const API_REVISION = '2026-05-20';
const REQUEST_TIMEOUT_MS = 25000;
const CHUNK_BATCH_TIMEOUT_MS = 35000;
const WORD_LOOKUP_TIMEOUT_MS = 10000;
const TRANSCRIBE_FALLBACK_MODEL = 'gemini-3.6-flash';

function formatApiError(status, bodyText) {
  let detail = '';
  try {
    const parsed = JSON.parse(bodyText);
    detail = parsed?.error?.message || parsed?.message || '';
  } catch {
    detail = String(bodyText || '').slice(0, 140);
  }

  const suffix = detail ? `: ${detail}` : '';
  if (status === 401 || status === 403) {
    return t('errApiAuth', [status, suffix], `API key authentication failed (${status})${suffix}`);
  }
  if (status === 400) {
    return t('errApiBadReq', [suffix], `Invalid request (400)${suffix}`);
  }
  if (status === 404) {
    return t('errApiNotFound', [status, suffix], `Selected model not found (${status})${suffix}`);
  }
  if (status === 429) {
    return t('errApiRateLimit', [suffix], `Rate limit exceeded (429)${suffix}`);
  }
  return t('errApiGeneric', [status, suffix], `Gemini API error (${status})${suffix}`);
}

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return 4500;
  const trimmed = String(headerVal).trim();
  const secs = Number(trimmed);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.max(4500, Math.min(12000, Math.round(secs * 1000)));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    return Math.max(4500, Math.min(12000, diff));
  }
  return 4500;
}

function abortableSleep(ms, signal) {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function callInteractionsApi(
  apiKey,
  _model,
  body,
  timeoutMs = REQUEST_TIMEOUT_MS,
  externalSignal = null
) {
  if (externalSignal?.aborted) {
    return { ok: false, status: 0, aborted: true, error: t('errReqCancelled', undefined, 'Request cancelled.') };
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(BASE_V1BETA, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
        'Api-Revision': API_REVISION,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);

    const text = await res.text();
    if (!res.ok) {
      const retryAfterMs = res.status === 429 ? parseRetryAfterMs(res.headers.get('retry-after')) : 0;
      return {
        ok: false,
        status: res.status,
        retryAfterMs,
        error: formatApiError(res.status, text),
      };
    }

    const json = JSON.parse(text);
    return { ok: true, status: res.status, data: json };
  } catch (err) {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    if (externalSignal?.aborted && !timedOut) {
      return { ok: false, status: 0, aborted: true, error: t('errReqCancelled', undefined, 'Request cancelled.') };
    }
    if (err && err.name === 'AbortError') {
      return { ok: false, status: 0, timeout: true, error: t('errApiTimeout', undefined, 'Gemini API request timed out.') };
    }
    return {
      ok: false,
      status: 0,
      networkError: true,
      error: t('errNetwork', [String(err && err.message ? err.message : err)], `Network error: ${String(err && err.message ? err.message : err)}`),
    };
  }
}

export async function testGeminiConnection({ apiKey, model }) {
  const trimmedKey = String(apiKey || '').trim();
  if (!trimmedKey) {
    return { ok: false, error: t('apiNoticeEnterKeyFirst', undefined, 'Please enter a Gemini API key first.') };
  }

  const startedAt = Date.now();

  // gemini-3.5-transcribe is audio-only; verify key with lightweight flash-lite probe models
  const probeModels =
    model === 'gemini-3.5-transcribe'
      ? ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.6-flash']
      : [model];

  let lastRes = null;
  for (const probeModel of probeModels) {
    const res = await callInteractionsApi(
      trimmedKey,
      probeModel,
      {
        model: probeModel,
        store: false,
        input: 'Reply with OK.',
      },
      15000
    );

    const latencyMs = Date.now() - startedAt;
    if (res.ok) {
      const reply = extractInteractionText(res.data);
      return {
        ok: true,
        model,
        latencyMs,
        reply: reply.slice(0, 40) || 'OK',
      };
    }

    lastRes = { ok: false, error: res.error, latencyMs };
    if (res.status !== 503 && res.status !== 500) {
      return lastRes;
    }
  }

  return lastRes || { ok: false, error: t('apiNoticeTestFail', undefined, 'Connection test failed.') };
}

function sliceUtf8Bytes(str, startIndex, endIndex) {
  if (typeof str !== 'string' || !Number.isFinite(startIndex) || !Number.isFinite(endIndex)) {
    return '';
  }
  try {
    const bytes = new TextEncoder().encode(str);
    return new TextDecoder().decode(bytes.slice(startIndex, endIndex)).trim();
  } catch {
    return str.slice(startIndex, endIndex).trim();
  }
}

export function extractTranscribeWords(responseJson) {
  if (!responseJson || typeof responseJson !== 'object') return [];
  const words = [];
  const containers = [
    ...(Array.isArray(responseJson.steps) ? responseJson.steps : []),
    ...(Array.isArray(responseJson.outputs) ? responseJson.outputs : []),
  ];

  for (const item of containers) {
    if (!item || typeof item !== 'object') continue;
    const parts = Array.isArray(item.content) ? item.content : [item];
    for (const part of parts) {
      if (!part || typeof part !== 'object') continue;
      if (Array.isArray(part.words)) {
        words.push(...part.words);
      }
      if (Array.isArray(part.annotations)) {
        for (const ann of part.annotations) {
          if (!ann || typeof ann !== 'object') continue;
          const hasTiming =
            ann.start_offset !== undefined ||
            ann.startOffset !== undefined ||
            ann.start !== undefined ||
            ann.start_time !== undefined ||
            ann.startTime !== undefined;
          if (!hasTiming) continue;

          const wordText =
            ann.text ||
            ann.word ||
            (typeof part.text === 'string' &&
            typeof ann.start_index === 'number' &&
            typeof ann.end_index === 'number'
              ? sliceUtf8Bytes(part.text, ann.start_index, ann.end_index)
              : '');
          if (wordText) {
            words.push({
              ...ann,
              text: wordText,
            });
          }
        }
      }
    }
  }
  return words;
}

export async function analyzeAudioForSync({
  apiKey,
  model,
  wavBase64,
  mimeType = 'audio/wav',
  clipDurationSec,
  candidates,
}) {
  const trimmedKey = String(apiKey || '').trim();
  if (!trimmedKey) {
    return { ok: false, error: t('errAiNeedKeyFirst', undefined, 'Please enter and save your Gemini API key in the API tab first.') };
  }

  let transcribeFallbackReason = '';

  if (model === 'gemini-3.5-transcribe') {
    const res = await callInteractionsApi(trimmedKey, model, {
      model,
      store: false,
      input: [
        {
          type: 'audio',
          data: wavBase64,
          mime_type: mimeType,
        },
      ],
      generation_config: {
        transcription_config: {
          mode: {
            type: 'verbatim',
            timestamp_granularities: ['word'],
          },
        },
      },
    });

    if (res.ok) {
      const words = extractTranscribeWords(res.data);
      let matches = alignWordsToCandidates(words, candidates);
      if (matches.length === 0) {
        const rawText = extractInteractionText(res.data);
        matches = parseAlignmentResponse(rawText);
      }
      if (matches.length > 0) {
        return { ok: true, matches, usedModel: 'gemini-3.5-transcribe', source: 'transcribe' };
      }
      // If transcribe produced no direct lexical match (e.g., paraphrased/translated subtitles),
      // fall through seamlessly to multimodal alignment using the same audio clip!
      transcribeFallbackReason = 'no-direct-word-match';
    } else if (res.status !== 503 && res.status !== 500 && res.status !== 404) {
      return res;
    } else {
      transcribeFallbackReason = `status-${res.status}`;
    }
  }

  const prompt = buildAlignmentPrompt(candidates, clipDurationSec);
  // Prevent cross-model quota bleed: transcribe falls back to 1 multimodal model;
  // an explicitly selected multimodal model calls ONLY that chosen model.
  const candidatesToTry =
    model === 'gemini-3.5-transcribe' ? [TRANSCRIBE_FALLBACK_MODEL] : [model];
  let lastRes = null;

  for (let i = 0; i < candidatesToTry.length; i++) {
    const tryModel = candidatesToTry[i];
    const res = await callInteractionsApi(trimmedKey, tryModel, {
      model: tryModel,
      store: false,
      input: [
        { type: 'text', text: prompt },
        { type: 'audio', data: wavBase64, mime_type: mimeType },
      ],
    });

    if (res.ok) {
      const rawText = extractInteractionText(res.data);
      const matches = parseAlignmentResponse(rawText);
      return {
        ok: true,
        matches,
        rawText,
        usedModel: tryModel,
        source: 'multimodal',
        fallbackFrom: transcribeFallbackReason ? 'gemini-3.5-transcribe' : '',
      };
    }

    lastRes = res;
    if (res.status !== 503 && res.status !== 500) {
      return res;
    }
  }

  return lastRes || { ok: false, error: t('errApiBusy', undefined, 'Gemini server is temporarily busy. Please try again shortly.') };
}

/**
 * Analyze a sliding-window batch of subtitle cues (up to ~60 cues) for learning chunks.
 * Retry policy:
 * - 400/401/403/404: no retry
 * - 429: honor Retry-After (4.5s..12s), max 1 retry
 * - 5xx / timeout / network: 1s -> 2s exponential backoff, max 2 retries
 */
export async function analyzeChunkBatch({
  apiKey,
  model = 'gemini-3.5-flash-lite',
  cues = [],
  signal = null,
}) {
  const trimmedKey = String(apiKey || '').trim();
  if (!trimmedKey) {
    return { ok: false, missingKey: true, error: t('errChunkKeyUnset', undefined, 'Chunk API key is not configured.') };
  }
  if (!Array.isArray(cues) || cues.length === 0) {
    return { ok: true, entries: {}, usedModel: model };
  }

  const prompt = buildChunkBatchPrompt(cues);
  const requestedIds = cues.map((c) => c.id);
  const body = {
    model,
    store: false,
    input: prompt,
    response_mime_type: 'application/json',
    response_format: CHUNK_RESPONSE_SCHEMA,
    generation_config: {
      temperature: 0.1,
    },
  };

  let retry429Used = false;
  let transientRetries = 0;
  const maxTransientRetries = 1; // Strict maxRetries = 1 to prevent 503/5xx retry amplification

  while (true) {
    if (signal?.aborted) {
      return { ok: false, aborted: true, error: t('errReqCancelled', undefined, 'Request cancelled.') };
    }

    const res = await callInteractionsApi(
      trimmedKey,
      model,
      body,
      CHUNK_BATCH_TIMEOUT_MS,
      signal
    );

    if (res.aborted) {
      return { ok: false, aborted: true, error: res.error };
    }

    if (res.ok) {
      const rawText = extractInteractionText(res.data);
      const parsed = parseChunkBatchResponse(rawText, requestedIds);
      if (parsed.ok) {
        return {
          ok: true,
          entries: Object.fromEntries(parsed.entries),
          usedModel: model,
        };
      }
      if (transientRetries < maxTransientRetries) {
        transientRetries += 1;
        const ok = await abortableSleep(1500, signal);
        if (!ok) return { ok: false, aborted: true, error: t('errReqCancelled', undefined, 'Request cancelled.') };
        continue;
      }
      return {
        ok: false,
        status: 200,
        transient: true,
        error: t('errChunkParse', undefined, 'Failed to parse chunk analysis JSON.'),
      };
    }

    // Non-retryable client/auth errors
    if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404) {
      return {
        ok: false,
        status: res.status,
        authError: res.status === 401 || res.status === 403,
        error: res.error,
      };
    }

    // 429 Rate limit: respect Retry-After (4.5s..12s), max 1 retry
    if (res.status === 429) {
      if (!retry429Used) {
        retry429Used = true;
        const waitMs = res.retryAfterMs || 4500;
        const ok = await abortableSleep(waitMs, signal);
        if (!ok) return { ok: false, aborted: true, error: t('errReqCancelled', undefined, 'Request cancelled.') };
        continue;
      }
      return {
        ok: false,
        status: 429,
        rateLimited: true,
        error: res.error,
      };
    }

    // 5xx / timeout / network: max 1 retry (2,500ms on 5xx overload, 1,500ms on timeout/network)
    if (transientRetries < maxTransientRetries) {
      transientRetries += 1;
      const delay = res.status >= 500 ? 2500 : 1500;
      const ok = await abortableSleep(delay, signal);
      if (!ok) return { ok: false, aborted: true, error: t('errReqCancelled', undefined, 'Request cancelled.') };
      continue;
    }

    return {
      ok: false,
      status: res.status || 0,
      serverOverloaded: res.status >= 500,
      transient: true,
      error: res.error || t('errChunkDelay', undefined, 'Chunk analysis request was delayed.'),
    };
  }
}

/**
 * Context-aware single-word lookup for Opt(Alt) + Hover.
 */
export async function lookupWordMeaning({
  apiKey,
  model = 'gemini-3.5-flash-lite',
  word,
  sentence,
  signal = null,
}) {
  const trimmedKey = String(apiKey || '').trim();
  if (!trimmedKey) {
    return { ok: false, missingKey: true, error: t('errChunkKeyUnset', undefined, 'Chunk API key is not configured.') };
  }

  const prompt = buildWordLookupPrompt(word, sentence);
  const body = {
    model,
    store: false,
    input: prompt,
    response_mime_type: 'application/json',
    response_format: WORD_LOOKUP_SCHEMA,
    generation_config: {
      temperature: 0.1,
    },
  };

  const res = await callInteractionsApi(
    trimmedKey,
    model,
    body,
    WORD_LOOKUP_TIMEOUT_MS,
    signal
  );

  if (res.aborted) {
    return { ok: false, aborted: true, error: res.error };
  }
  if (!res.ok) {
    return {
      ok: false,
      status: res.status || 0,
      authError: res.status === 401 || res.status === 403,
      rateLimited: res.status === 429,
      error: res.error,
    };
  }

  const rawText = extractInteractionText(res.data);
  const parsed = parseWordLookupResponse(rawText, word);
  if (!parsed) {
    return { ok: false, error: t('errWordParse', undefined, 'Failed to parse word meaning response.') };
  }

  return {
    ok: true,
    baseForm: parsed.baseForm,
    meaningEn: parsed.meaningEn,
    usedModel: model,
  };
}
