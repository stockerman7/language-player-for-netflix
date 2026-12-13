import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCues } from '../src/core/subtitles.js';
import { targetCue } from '../src/core/playback.js';

const cues = normalizeCues([
  { start: 2.0, end: 4.0, text: 'Cue 0' },
  { start: 6.0, end: 8.0, text: 'Cue 1' },
  { start: 10.0, end: 12.0, text: 'Cue 2' },
]);

test('targetCue handles previous/repeat/next while inside a cue', () => {
  // Inside Cue 1 (t = 7.0)
  assert.equal(targetCue(cues, 7.0, null, 'previous').text, 'Cue 0');
  assert.equal(targetCue(cues, 7.0, null, 'repeat').text, 'Cue 1');
  assert.equal(targetCue(cues, 7.0, null, 'next').text, 'Cue 2');

  // Boundaries
  assert.equal(targetCue(cues, 2.5, null, 'previous').text, 'Cue 0');
  assert.equal(targetCue(cues, 11.0, null, 'next').text, 'Cue 2');
});

test('targetCue handles gap intervals accurately', () => {
  // In gap between Cue 0 (2..4) and Cue 1 (6..8) at t = 5.0
  assert.equal(targetCue(cues, 5.0, null, 'previous').text, 'Cue 0');
  assert.equal(targetCue(cues, 5.0, null, 'repeat').text, 'Cue 0');
  assert.equal(targetCue(cues, 5.0, null, 'next').text, 'Cue 1');

  // Before first cue at t = 0.5
  assert.equal(targetCue(cues, 0.5, null, 'previous').text, 'Cue 0');
  assert.equal(targetCue(cues, 0.5, null, 'repeat').text, 'Cue 0');
  assert.equal(targetCue(cues, 0.5, null, 'next').text, 'Cue 0');

  // After last cue at t = 15.0
  assert.equal(targetCue(cues, 15.0, null, 'previous').text, 'Cue 2');
  assert.equal(targetCue(cues, 15.0, null, 'repeat').text, 'Cue 2');
  assert.equal(targetCue(cues, 15.0, null, 'next').text, 'Cue 2');
});

test('targetCue supports anchored rapid stepping via currentId and guarantees 0.15s min span', () => {
  const shortCues = [{ id: 'a', start: 5.0, end: 5.05, text: 'Tiny' }];
  const res = targetCue(shortCues, 5.0, null, 'repeat');
  assert.ok(res.end - res.start >= 0.15);

  // Rapid next from Cue 0 even if clock time is still at 2.1
  const step1 = targetCue(cues, 2.1, cues[0].id, 'next');
  assert.equal(step1.text, 'Cue 1');
  const step2 = targetCue(cues, 2.1, step1.id, 'next');
  assert.equal(step2.text, 'Cue 2');
});
