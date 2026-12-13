// Pure subtitle navigation target calculation.

import { cueIndexAt, MIN_CUE_DURATION } from './subtitles.js';

function ensureMinSpan(cue) {
  if (!cue) return null;
  const end = Math.max(cue.end, cue.start + MIN_CUE_DURATION);
  if (end === cue.end) return cue;
  return { ...cue, end };
}

function lastCueIndexBefore(cues, time, inclusive) {
  let lo = 0;
  let hi = cues.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const match = inclusive ? cues[mid].start <= time : cues[mid].start < time;
    if (match) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function firstCueIndexAfter(cues, time) {
  let lo = 0;
  let hi = cues.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].start > time) {
      best = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return best;
}

/**
 * Compute the target cue for subtitle-level seek.
 *
 * @param {Array<{id: string, start: number, end: number, text: string}>} cues
 * @param {number} time Current content clock time in seconds
 * @param {string|null} currentId Optional active/anchored cue ID (e.g. during rapid stepping)
 * @param {'previous'|'repeat'|'next'} direction
 * @returns {{id: string, start: number, end: number, text: string}|null}
 */
export function targetCue(cues, time, currentId, direction) {
  if (!Array.isArray(cues) || cues.length === 0) return null;

  const safeTime = Number.isFinite(time) ? time : 0;

  let anchorIdx = -1;
  if (currentId) {
    anchorIdx = cues.findIndex((c) => c.id === currentId);
  }
  if (anchorIdx === -1) {
    anchorIdx = cueIndexAt(cues, safeTime);
  }

  if (direction === 'previous') {
    if (anchorIdx >= 0) {
      return ensureMinSpan(cues[Math.max(0, anchorIdx - 1)]);
    }
    const prevIdx = lastCueIndexBefore(cues, safeTime, false);
    return ensureMinSpan(cues[prevIdx >= 0 ? prevIdx : 0]);
  }

  if (direction === 'repeat') {
    if (anchorIdx >= 0) {
      return ensureMinSpan(cues[anchorIdx]);
    }
    const recentIdx = lastCueIndexBefore(cues, safeTime, true);
    return ensureMinSpan(cues[recentIdx >= 0 ? recentIdx : 0]);
  }

  if (direction === 'next') {
    if (anchorIdx >= 0) {
      return ensureMinSpan(cues[Math.min(cues.length - 1, anchorIdx + 1)]);
    }
    const nextIdx = firstCueIndexAfter(cues, safeTime);
    return ensureMinSpan(cues[nextIdx >= 0 ? nextIdx : cues.length - 1]);
  }

  return null;
}
