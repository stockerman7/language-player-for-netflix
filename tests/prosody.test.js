import test from 'node:test';
import assert from 'node:assert/strict';

import { tokenizeSubtitleText, mapChunksToTokens } from '../src/core/chunk-engine.js';
import {
  clearProsodyCache,
  classifyStress,
  computeRhythmTransitionMs,
  estimateSyllables,
  estimateWordTimings,
  findActiveWordBeatIndex,
} from '../src/core/prosody.js';
import { DEFAULT_RHYTHM, sanitizeSettings } from '../src/storage/settings.js';

test('estimateSyllables handles regular words, contractions, and hyphenated compounds', () => {
  assert.equal(estimateSyllables('cat'), 1);
  assert.equal(estimateSyllables('table'), 2);
  assert.equal(estimateSyllables('beautiful'), 3);
  assert.equal(estimateSyllables("don't"), 1);
  assert.equal(estimateSyllables("can't"), 1);
  assert.equal(estimateSyllables("didn't"), 2);
  assert.equal(estimateSyllables("couldn't"), 2);
  assert.equal(estimateSyllables('well-known'), 2);
  assert.equal(estimateSyllables('mother-in-law'), 4);
});

test('classifyStress separates unstressed function words, secondary content words, and primary focus beats', () => {
  const tokens = tokenizeSubtitleText('I am going to the store right now.');
  const stress = classifyStress(tokens);

  const byWord = new Map();
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].isWord) {
      byWord.set(tokens[i].clean, stress.get(i));
    }
  }

  assert.equal(byWord.get('i'), 'unstressed');
  assert.equal(byWord.get('am'), 'unstressed');
  assert.equal(byWord.get('to'), 'unstressed');
  assert.equal(byWord.get('the'), 'unstressed');
  assert.equal(byWord.get('going'), 'secondary');
  assert.equal(byWord.get('store'), 'secondary');
  // Clause-final focus word promoted to primary
  assert.equal(byWord.get('now'), 'primary');
});

test('classifyStress promotes negative contractions, wh-interrogatives, ALL-CAPS emphasis, and pre-exclamation focus', () => {
  const tokens = tokenizeSubtitleText("Why didn't you NEVER stop! Wait for ME!");
  const stress = classifyStress(tokens);
  const byText = new Map();
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].isWord) {
      byText.set(tokens[i].text, stress.get(i));
    }
  }

  assert.equal(byText.get('Why'), 'primary');
  assert.equal(byText.get("didn't"), 'primary');
  assert.equal(byText.get('you'), 'unstressed');
  assert.equal(byText.get('NEVER'), 'primary');
  assert.equal(byText.get('stop'), 'primary');
  assert.equal(byText.get('ME'), 'primary');
});

test('classifyStress does NOT falsely promote function words when the entire cue is ALL-CAPS', () => {
  const tokens = tokenizeSubtitleText('I AM IN THE HOUSE');
  const stress = classifyStress(tokens);
  const byWord = new Map();
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].isWord) {
      byWord.set(tokens[i].clean, stress.get(i));
    }
  }

  assert.equal(byWord.get('i'), 'unstressed');
  assert.equal(byWord.get('am'), 'unstressed');
  assert.equal(byWord.get('in'), 'unstressed');
  assert.equal(byWord.get('the'), 'unstressed');
  assert.equal(byWord.get('house'), 'primary');
});

test('classifyStress promotes content words inside AI Chunks to primary while keeping articles unstressed', () => {
  const tokens = mapChunksToTokens('We should bite the bullet before morning.', [
    { surface: 'bite the bullet', baseForm: 'bite the bullet', meaningEn: 'endure a difficult situation' },
  ]);
  const stress = classifyStress(tokens, { useChunkPromotion: true });
  const byWord = new Map();
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].isWord) {
      byWord.set(tokens[i].clean, stress.get(i));
    }
  }

  assert.equal(byWord.get('bite'), 'primary');
  assert.equal(byWord.get('the'), 'unstressed');
  assert.equal(byWord.get('bullet'), 'primary');
  assert.equal(byWord.get('morning'), 'primary');
});

test('estimateWordTimings produces monotonic intervals, caps subtitle tail padding, and invalidates cache on sync shift', () => {
  clearProsodyCache();
  const text = 'Wait, I think we found it.';
  const tokens = tokenizeSubtitleText(text);
  // 6 syllables across a generously padded 4.0s cue
  const cue = { id: 'cue-1', start: 10.0, end: 14.0, text };

  const timings = estimateWordTimings(cue, tokens);
  assert.equal(timings.length, 6);

  // Front margin capped at 0.10s => starts at 10.10s
  assert.ok(Math.abs(timings[0].start - 10.1) < 1e-6);
  // Speech-duration cap prevents 6 syllables from stretching across 4.0s reading hold
  assert.ok(timings[timings.length - 1].end < 12.2);
  assert.ok(timings[timings.length - 1].end > 11.5);

  // Strictly contiguous & monotonic
  for (let i = 0; i < timings.length; i++) {
    assert.ok(timings[i].end > timings[i].start);
    if (i > 0) {
      assert.ok(Math.abs(timings[i].start - timings[i - 1].end) < 1e-9);
    }
  }

  // Punctuation pause gives "Wait," a larger weight than unstressed "we"
  assert.ok(timings[0].weight > timings[3].weight);

  // Cache hit returns identical reference for unchanged cue
  const cached = estimateWordTimings(cue, tokens);
  assert.equal(cached, timings);

  // Sync shift changes cue.start/cue.end => cache recomputes with shifted timestamps
  const shiftedCue = { ...cue, start: 10.5, end: 14.5 };
  const shifted = estimateWordTimings(shiftedCue, tokens);
  assert.notEqual(shifted, timings);
  assert.ok(Math.abs(shifted[0].start - 10.6) < 1e-6);

  // Dense fast speech fills the full effective [start + frontMargin, end - backMargin] span
  const denseText = 'The safety of everyone in this building is right there in your hands';
  const denseTokens = tokenizeSubtitleText(denseText);
  const denseCue = { id: 'cue-dense', start: 20.0, end: 22.5, text: denseText };
  const denseTimings = estimateWordTimings(denseCue, denseTokens);
  assert.ok(Math.abs(denseTimings[0].start - 20.075) < 1e-6);
  assert.ok(Math.abs(denseTimings[denseTimings.length - 1].end - 22.3) < 1e-6);
});

test('estimateWordTimings honors explicit AI Sync wordTimings when provided', () => {
  const tokens = tokenizeSubtitleText('Hello world');
  const cue = { id: 'cue-ext', start: 1.0, end: 3.0, text: 'Hello world' };
  const custom = [
    { start: 1.12, end: 1.85 },
    { start: 2.05, end: 2.75 },
  ];
  const timings = estimateWordTimings(cue, tokens, { wordTimings: custom });
  assert.equal(timings.length, 2);
  assert.equal(timings[0].start, 1.12);
  assert.equal(timings[0].end, 1.85);
  assert.equal(timings[1].start, 2.05);
  assert.equal(timings[1].end, 2.75);
});

test('findActiveWordBeatIndex resolves forward hints, backward seeks, and out-of-range times accurately', () => {
  const timings = [
    { tokenIndex: 0, start: 1.0, end: 1.5, stress: 'primary' },
    { tokenIndex: 2, start: 1.5, end: 2.2, stress: 'unstressed' },
    { tokenIndex: 4, start: 2.2, end: 3.0, stress: 'primary' },
  ];

  assert.equal(findActiveWordBeatIndex(timings, 0.99, -1), -1);
  assert.equal(findActiveWordBeatIndex(timings, 1.0, -1), 0);
  assert.equal(findActiveWordBeatIndex(timings, 1.25, 0), 0);
  assert.equal(findActiveWordBeatIndex(timings, 1.5, 0), 1);
  assert.equal(findActiveWordBeatIndex(timings, 2.6, 1), 2);
  assert.equal(findActiveWordBeatIndex(timings, 3.0, 2), 2);
  assert.equal(findActiveWordBeatIndex(timings, 3.01, 2), -1);
  // Backward seek jump (binary search)
  assert.equal(findActiveWordBeatIndex(timings, 1.1, 2), 0);
});

test('sanitizeSettings enforces defaults and bounds for rhythm settings', () => {
  const defaults = sanitizeSettings({});
  assert.deepEqual(defaults.rhythm, DEFAULT_RHYTHM);
  assert.equal(defaults.rhythm.enabled, false);
  assert.equal(defaults.rhythm.mode, 'repeat_pulse');
  assert.equal('blindBoxOnHide' in defaults.rhythm, false);
  assert.equal(defaults.rhythm.pulseScale, 1.05);
  assert.equal(defaults.rhythm.unstressedOpacity, 62);
  assert.equal(defaults.rhythm.boxOpacity, 26);
  assert.equal(defaults.rhythm.timingOffset, 0);

  const clamped = sanitizeSettings({
    rhythm: {
      enabled: true,
      mode: 'invalid_mode',
      blindBoxOnHide: true,
      pulseScale: 1.5,
      unstressedOpacity: 10,
      boxOpacity: 99,
      timingOffset: -0.95,
    },
  });
  assert.equal(clamped.rhythm.enabled, true);
  assert.equal(clamped.rhythm.mode, 'repeat_pulse');
  assert.equal('blindBoxOnHide' in clamped.rhythm, false);
  assert.equal(clamped.rhythm.pulseScale, 1.08);
  assert.equal(clamped.rhythm.unstressedOpacity, 50);
  assert.equal(clamped.rhythm.boxOpacity, 50);
  assert.equal(clamped.rhythm.timingOffset, -0.5);
});

test('computeRhythmTransitionMs scales inversely with playbackRate and clamps cleanly', () => {
  assert.equal(computeRhythmTransitionMs(1.0), 95);
  assert.equal(computeRhythmTransitionMs(1.5), 63);
  assert.equal(computeRhythmTransitionMs(2.0), 48);
  assert.equal(computeRhythmTransitionMs(3.0), 45);
  assert.equal(computeRhythmTransitionMs(0.75), 127);
  assert.equal(computeRhythmTransitionMs(0.5), 160);
  assert.equal(computeRhythmTransitionMs(0), 95);
  assert.equal(computeRhythmTransitionMs(NaN), 95);
});

test('estimateWordTimings allocates speaker-turn pause on 2-speaker newline dashes without penalizing soft wraps', () => {
  clearProsodyCache();
  const twoSpeaker = estimateWordTimings(
    { id: 'spk-2', start: 0, end: 2.5, text: '- Never\n- Stop' },
    tokenizeSubtitleText('- Never\n- Stop')
  );
  const softWrap = estimateWordTimings(
    { id: 'wrap-2', start: 0, end: 2.5, text: 'Never\nStop' },
    tokenizeSubtitleText('Never\nStop')
  );
  const singleLine = estimateWordTimings(
    { id: 'single-2', start: 0, end: 2.5, text: 'Never Stop' },
    tokenizeSubtitleText('Never Stop')
  );

  assert.ok(twoSpeaker[1].start > softWrap[1].start + 0.15);
  assert.ok(twoSpeaker[1].end > softWrap[1].end + 0.25);
  assert.ok(Math.abs(softWrap[1].start - singleLine[1].start) < 1e-6);
  assert.ok(Math.abs(softWrap[1].end - singleLine[1].end) < 1e-6);
});
