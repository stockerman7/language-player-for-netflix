// Pure AI Auto-Sync logic: candidate cue selection, Gemini prompt/response parsing,
// 10ms (0.01s) acoustic energy onset/offset snapping, and median start/end offset calculation.

export const ENVELOPE_STEP_SEC = 0.01; // 10ms resolution
export const CLIP_BOUNDARY_MARGIN_SEC = 0.2; // Ignore start/end timestamps clipped at clip edges

function round001(n) {
  return Math.round(n * 100) / 100;
}

/**
 * Parse numeric seconds, Google protobuf duration strings ("1.240s"),
 * { seconds, nanos } objects, or MM:SS.mmm strings into finite seconds.
 */
export function parseDurationSeconds(val) {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : NaN;
  }
  if (typeof val === 'string') {
    const s = val.trim();
    if (!s) return NaN;
    if (/^-?\d+(?:\.\d+)?s$/i.test(s)) {
      return Number(s.slice(0, -1));
    }
    if (/^-?\d+(?:\.\d+)?$/.test(s)) {
      return Number(s);
    }
    const parts = s.split(':').map(Number);
    if (parts.length === 2 && parts.every(Number.isFinite)) {
      return parts[0] * 60 + parts[1];
    }
    if (parts.length === 3 && parts.every(Number.isFinite)) {
      return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
    return NaN;
  }
  if (val && typeof val === 'object') {
    const sec = Number(val.seconds ?? 0);
    const nanos = Number(val.nanos ?? 0);
    if (Number.isFinite(sec) && Number.isFinite(nanos)) {
      return sec + nanos / 1e9;
    }
  }
  return NaN;
}

export function median(values) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

/**
 * Select candidate subtitle cues around the captured audio window
 * [captureStart - searchRadius, captureEnd + searchRadius].
 */
export function selectCandidateCues(cues, captureStart, captureEnd, searchRadius = 15) {
  if (!Array.isArray(cues) || cues.length === 0) return [];
  const winStart = Math.max(0, captureStart - searchRadius);
  const winEnd = captureEnd + searchRadius;
  const filtered = cues.filter((c) => c.end >= winStart && c.start <= winEnd);
  return filtered.slice(0, 40);
}

/**
 * Build concise structured prompt for Gemini multimodal audio-to-subtitle alignment.
 */
export function buildAlignmentPrompt(candidates, clipDurationSec) {
  const rows = candidates.map((c, idx) => ({
    idx,
    id: c.id,
    text: c.text.replace(/\s+/g, ' ').trim(),
  }));

  return [
    `You are a precision audio-subtitle timestamp aligner.`,
    `The attached audio clip is ${clipDurationSec.toFixed(2)} seconds long (from 0.00s to ${clipDurationSec.toFixed(2)}s).`,
    `Below are candidate subtitle lines that may be spoken during this audio clip:`,
    JSON.stringify(rows),
    ``,
    `Listen carefully to the spoken dialogue in the audio clip and match ONLY the lines that are actually spoken inside [0.00, ${clipDurationSec.toFixed(2)}].`,
    `Prefer complete lines spoken fully inside the clip over fragments cut off at 0.00s or ${clipDurationSec.toFixed(2)}s.`,
    `For each matched line, measure the exact second (to 0.01s precision) when the first spoken syllable starts (audioStart) and when the last spoken syllable ends (audioEnd) inside this clip.`,
    `Return ONLY valid JSON with no markdown fences:`,
    `{"matches":[{"idx":0,"id":"...","audioStart":1.24,"audioEnd":3.18,"confidence":0.95}]}`,
    `If no candidate dialogue is clearly spoken in the clip, return {"matches":[]}.`,
  ].join('\n');
}

/**
 * Extract plain text from a Gemini Interactions API REST response (`steps` array).
 */
export function extractInteractionText(responseJson) {
  if (!responseJson || typeof responseJson !== 'object') return '';
  if (typeof responseJson.output_text === 'string') return responseJson.output_text;

  const steps = Array.isArray(responseJson.steps)
    ? responseJson.steps
    : Array.isArray(responseJson.outputs)
      ? responseJson.outputs
      : [];

  const texts = [];
  for (const step of steps) {
    if (!step || typeof step !== 'object') continue;
    if (step.type === 'model_output' && Array.isArray(step.content)) {
      for (const part of step.content) {
        if (part && part.type === 'text' && typeof part.text === 'string') {
          texts.push(part.text);
        }
      }
    } else if (step.type === 'text' && typeof step.text === 'string') {
      texts.push(step.text);
    }
  }
  return texts.join('\n').trim();
}

/**
 * Parse JSON match array safely even if wrapped in code fences or extra prose.
 */
export function parseAlignmentResponse(rawText) {
  if (!rawText || typeof rawText !== 'string') return [];
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();

  let parsed = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return [];
      }
    }
  }

  if (!parsed || !Array.isArray(parsed.matches)) return [];
  return parsed.matches.filter(
    (m) =>
      m &&
      typeof m === 'object' &&
      Number.isFinite(Number(m.audioStart)) &&
      Number.isFinite(Number(m.audioEnd)) &&
      Number(m.audioEnd) > Number(m.audioStart)
  );
}

function normalizeWordsList(text) {
  // Strip common subtitle stage directions like "(SIGHS)", "[LAUGHING]", speaker prefixes like "CHARLIE:"
  const stripped = String(text || '')
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/(?:^|\n)\s*[A-Z0-9][A-Z0-9\s.'-]{0,20}:\s*/g, ' ')
    .toLowerCase()
    .replace(/['’]/g, '') // Normalize contractions ("don't" -> "dont", "i'm" -> "im")
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped ? stripped.split(' ') : [];
}

/**
 * Order-preserving token overlap between cueWords and a window of ASR tokens.
 * Tolerates minor ASR insertions/deletions (e.g. "going to" vs "gonna").
 */
function matchOrderedTokens(cueWords, windowTokens) {
  let wi = 0;
  let firstHit = -1;
  let lastHit = -1;
  let hits = 0;

  for (let ci = 0; ci < cueWords.length; ci++) {
    const target = cueWords[ci];
    // Look ahead up to 2 ASR tokens for a match
    const limit = Math.min(windowTokens.length, wi + 3);
    for (let k = wi; k < limit; k++) {
      if (windowTokens[k].tok === target) {
        if (firstHit === -1) firstHit = k;
        lastHit = k;
        hits += 1;
        wi = k + 1;
        break;
      }
    }
  }

  return { hits, firstHit, lastHit };
}

/**
 * Align word-level transcription output (from gemini-3.5-transcribe WordInfo annotations)
 * to candidate subtitle cues. Supports Google duration strings ("1.240s") and numeric seconds.
 */
export function alignWordsToCandidates(words, candidates) {
  if (!Array.isArray(words) || words.length === 0 || !Array.isArray(candidates) || candidates.length === 0) {
    return [];
  }

  const wTokens = [];
  for (const w of words) {
    if (!w || typeof w !== 'object') continue;
    const start = parseDurationSeconds(
      w.start_offset ?? w.startOffset ?? w.start ?? w.startTime ?? w.start_time
    );
    const end = parseDurationSeconds(
      w.end_offset ?? w.endOffset ?? w.end ?? w.endTime ?? w.end_time
    );
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

    const subTokens = normalizeWordsList(w.text ?? w.word ?? '');
    if (subTokens.length === 0) continue;
    for (const tok of subTokens) {
      wTokens.push({ tok, start, end });
    }
  }

  if (wTokens.length === 0) return [];

  const matches = [];
  for (let idx = 0; idx < candidates.length; idx++) {
    const cue = candidates[idx];
    const cueWords = normalizeWordsList(cue.text);
    if (cueWords.length < 2) continue;

    let bestScore = 0;
    let bestSpan = null;

    for (let i = 0; i < wTokens.length; i++) {
      // Quick anchor filter: window must start with one of the first 2 cue words
      if (wTokens[i].tok !== cueWords[0] && (cueWords.length < 3 || wTokens[i].tok !== cueWords[1])) {
        continue;
      }
      const maxWin = Math.min(wTokens.length - i, cueWords.length + 3);
      const slice = wTokens.slice(i, i + maxWin);
      const { hits, firstHit, lastHit } = matchOrderedTokens(cueWords, slice);
      if (firstHit < 0 || lastHit < firstHit) continue;

      const recall = hits / cueWords.length;
      const spanLen = lastHit - firstHit + 1;
      const precision = hits / Math.max(1, spanLen);
      const f1 = recall + precision > 0 ? (2 * recall * precision) / (recall + precision) : 0;

      // Require strong lexical match AND matching edge words so start/end timestamps are trustworthy
      const startMatched = slice[firstHit].tok === cueWords[0];
      const endMatched = slice[lastHit].tok === cueWords[cueWords.length - 1];
      const bonus = (startMatched ? 0.04 : 0) + (endMatched ? 0.04 : 0);
      const score = f1 + bonus;

      if (recall >= 0.65 && precision >= 0.6 && score > bestScore) {
        bestScore = score;
        bestSpan = {
          idx,
          id: cue.id,
          audioStart: slice[firstHit].start,
          audioEnd: slice[lastHit].end,
          confidence: Math.min(1, round001(f1)),
          startExact: startMatched,
          endExact: endMatched,
        };
      }
    }
    if (bestSpan) matches.push(bestSpan);
  }
  return matches;
}

/**
 * Snap coarse Gemini speech start/end timestamps to exact 10ms (0.01s) acoustic
 * onset/offset transitions in the captured RMS energy envelope.
 */
export function refineTimestampWithEnvelope(
  roughStart,
  roughEnd,
  envelope,
  stepSec = ENVELOPE_STEP_SEC,
  searchWindowSec = 0.25
) {
  if (!Array.isArray(envelope) || envelope.length < 10) {
    return { start: round001(roughStart), end: round001(roughEnd) };
  }

  const maxIdx = envelope.length - 1;
  const sortedEnv = [...envelope].sort((a, b) => a - b);
  const noiseFloor = sortedEnv[Math.floor(sortedEnv.length * 0.2)] || 0;
  const peakEnergy = sortedEnv[Math.floor(sortedEnv.length * 0.95)] || 0;
  const dynamicRange = peakEnergy - noiseFloor;

  // Skip snapping if clip is essentially silent or flat constant noise
  if (dynamicRange < 0.005) {
    return { start: round001(roughStart), end: round001(roughEnd) };
  }

  const threshold = noiseFloor + dynamicRange * 0.16;
  const radiusBins = Math.round(searchWindowSec / stepSec);

  // Refine onset (first rising crossing above threshold near roughStart)
  const roughStartBin = Math.max(0, Math.min(maxIdx, Math.round(roughStart / stepSec)));
  const sLo = Math.max(0, roughStartBin - radiusBins);
  const sHi = Math.min(maxIdx, roughStartBin + radiusBins);

  let bestStartBin = roughStartBin;
  let foundOnset = false;
  for (let i = Math.max(1, sLo); i <= sHi; i++) {
    if (envelope[i - 1] < threshold && envelope[i] >= threshold) {
      if (!foundOnset || Math.abs(i - roughStartBin) < Math.abs(bestStartBin - roughStartBin)) {
        bestStartBin = i;
        foundOnset = true;
      }
    }
  }

  // Refine offset (last falling crossing below threshold near roughEnd)
  const roughEndBin = Math.max(0, Math.min(maxIdx, Math.round(roughEnd / stepSec)));
  const eLo = Math.max(bestStartBin + 5, roughEndBin - radiusBins);
  const eHi = Math.min(maxIdx, roughEndBin + radiusBins);

  let bestEndBin = roughEndBin;
  let foundOffset = false;
  for (let i = Math.max(1, eLo); i <= eHi; i++) {
    if (envelope[i - 1] >= threshold && envelope[i] < threshold) {
      if (!foundOffset || Math.abs(i - roughEndBin) < Math.abs(bestEndBin - roughEndBin)) {
        bestEndBin = i;
        foundOffset = true;
      }
    }
  }

  const refinedStart = round001(bestStartBin * stepSec);
  const refinedEnd = round001(Math.max(refinedStart + 0.15, bestEndBin * stepSec));
  return { start: refinedStart, end: refinedEnd };
}

/**
 * Compute final 0.01s startOffset and endOffset from Gemini matches + 10ms voice-band envelope.
 * Excludes timestamps truncated at clip edges (< 0.2s from start or end) when clean interior
 * matches exist, and uses tighter snapping radius for word-timestamp models (transcribe).
 *
 * @param {object} params
 * @param {Array} params.candidates Candidate cues (in base-aligned seconds, WITHOUT previous AI offset)
 * @param {Array} params.matches Matches from Gemini ({ idx, id, audioStart, audioEnd, confidence })
 * @param {number} params.captureStartContentTime Content clock seconds when audio clip t=0 began
 * @param {number[]} [params.envelope] Voice-bandpassed 10ms RMS energy bins
 * @param {number} [params.clipDurationSec] Total duration of captured audio clip in seconds
 * @param {string} [params.source] 'transcribe' | 'multimodal'
 * @returns {{ startOffset: number, endOffset: number, matchedCount: number } | null}
 */
export function computeAiSyncOffsets({
  candidates,
  matches,
  captureStartContentTime,
  envelope = null,
  clipDurationSec = 0,
  source = 'multimodal',
}) {
  if (!Array.isArray(candidates) || !Array.isArray(matches) || matches.length === 0) {
    return null;
  }

  const effectiveDuration =
    Number.isFinite(clipDurationSec) && clipDurationSec > 0
      ? clipDurationSec
      : Array.isArray(envelope) && envelope.length > 0
        ? envelope.length * ENVELOPE_STEP_SEC
        : 0;

  // Word-level transcribe timestamps are already tight (~20-50ms), so use a tighter 120ms snap window
  const searchWindowSec = source === 'transcribe' ? 0.12 : 0.25;

  const cleanStartDeltas = [];
  const cleanEndDeltas = [];
  const fallbackStartDeltas = [];
  const fallbackEndDeltas = [];
  let matchedCount = 0;

  for (const m of matches) {
    const conf = m.confidence !== undefined ? Number(m.confidence) : 1;
    if (Number.isFinite(conf) && conf < 0.55) continue;

    let cue = null;
    if (typeof m.id === 'string') {
      cue = candidates.find((c) => c.id === m.id) || null;
    }
    if (!cue && typeof m.idx === 'number' && candidates[m.idx]) {
      cue = candidates[m.idx];
    }
    if (!cue) continue;

    const rawStart = Number(m.audioStart);
    const rawEnd = Number(m.audioEnd);
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd) || rawEnd <= rawStart) continue;

    const refined = refineTimestampWithEnvelope(
      rawStart,
      rawEnd,
      envelope,
      ENVELOPE_STEP_SEC,
      searchWindowSec
    );

    const actualStart = captureStartContentTime + refined.start;
    const actualEnd = captureStartContentTime + refined.end;

    const dStart = actualStart - cue.start;
    const dEnd = actualEnd - cue.end;

    // Guard against wild hallucinated outliers (> 20s jump)
    if (Math.abs(dStart) > 20 || Math.abs(dEnd) > 20) continue;

    matchedCount += 1;

    const clippedAtStart = rawStart < CLIP_BOUNDARY_MARGIN_SEC;
    const clippedAtEnd =
      effectiveDuration > CLIP_BOUNDARY_MARGIN_SEC * 2 &&
      rawEnd > effectiveDuration - CLIP_BOUNDARY_MARGIN_SEC;

    if (!clippedAtStart && m.startExact !== false) {
      cleanStartDeltas.push(dStart);
    } else {
      fallbackStartDeltas.push(dStart);
    }

    if (!clippedAtEnd && m.endExact !== false) {
      cleanEndDeltas.push(dEnd);
    } else {
      fallbackEndDeltas.push(dEnd);
    }
  }

  const finalStartDeltas = cleanStartDeltas.length > 0 ? cleanStartDeltas : fallbackStartDeltas;

  if (finalStartDeltas.length === 0) return null;

  // Uniform parallel shift based on speech onset: keeps original subtitle display durations intact
  // so rapid lines never disappear before speech finishes.
  const shift = round001(median(finalStartDeltas));

  return {
    startOffset: shift,
    endOffset: shift,
    matchedCount,
  };
}
