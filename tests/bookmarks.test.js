import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBookmarkClips,
  computeBookmarkClipRange,
  createBookmarkClipTracker,
  cueBookmarkKey,
  resolveBookmarkSeekTarget,
  shouldCancelBookmarkClipOnSeek,
  stepBookmarkClipTracker,
  trimBookmarkStore,
} from '../src/storage/bookmarks.js';
import { targetCue } from '../src/core/playback.js';

test('cueBookmarkKey stays invariant when manual or AI sync shifts cue.start while preserving baseStart', () => {
  const original = { id: 'aaa', start: 503.13, end: 505.0, baseStart: 503.13, text: "- I'M NOT GONNA LIE.\nLYE!" };
  const shifted = { id: 'bbb', start: 503.48, end: 505.35, baseStart: 503.13, text: "- I'M NOT GONNA LIE.\nLYE!" };
  const other = { id: 'ccc', start: 505.55, end: 507.0, baseStart: 505.55, text: '- NO.' };

  const k1 = cueBookmarkKey(original);
  const k2 = cueBookmarkKey(shifted);
  const k3 = cueBookmarkKey(other);

  assert.equal(k1.length, 8);
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);
  assert.equal(cueBookmarkKey({ start: 1, text: '' }), '');
});

test('trimBookmarkStore removes empty entries and keeps the most recently updated episodes', () => {
  const trimmed = trimBookmarkStore(
    {
      ep1: { keys: ['a'], updatedAt: 100 },
      ep2: { keys: [], updatedAt: 500 },
      ep3: { keys: ['b', 'c'], updatedAt: 300 },
      ep4: { keys: ['d'], updatedAt: 200 },
    },
    2
  );

  assert.deepEqual(Object.keys(trimmed).sort(), ['ep3', 'ep4']);
});

test('computeBookmarkClipRange merges contiguous bookmarked cues within 1.5s and splits on unstarred or large gaps', () => {
  const cues = [
    { id: 'c0', start: 10.0, end: 12.0, baseStart: 10.0, text: 'Line 0 (starred)' },
    { id: 'c1', start: 12.4, end: 14.5, baseStart: 12.4, text: 'Line 1 (starred contiguous)' },
    { id: 'c2', start: 15.8, end: 17.0, baseStart: 15.8, text: 'Line 2 (starred contiguous 1.3s)' },
    { id: 'c3', start: 17.5, end: 19.0, baseStart: 17.5, text: 'Line 3 (not starred)' },
    { id: 'c4', start: 19.2, end: 21.0, baseStart: 19.2, text: 'Line 4 (starred after unstarred)' },
    { id: 'c5', start: 23.0, end: 25.0, baseStart: 23.0, text: 'Line 5 (starred after 2.0s gap)' },
  ];

  const starred = new Set([
    cueBookmarkKey(cues[0]),
    cueBookmarkKey(cues[1]),
    cueBookmarkKey(cues[2]),
    cueBookmarkKey(cues[4]),
    cueBookmarkKey(cues[5]),
  ]);

  // Merging 3 contiguous starred cues (c0 + c1 + c2) stops before unstarred c3
  const r0 = computeBookmarkClipRange(cues, 0, starred);
  assert.equal(r0.start, 10.0);
  assert.equal(r0.end, 17.0);
  assert.equal(r0.startIndex, 0);
  assert.equal(r0.endIndex, 2);
  assert.equal(r0.cueCount, 3);

  // c4 stops before c5 because gap is 2.0s > 1.5s
  const r4 = computeBookmarkClipRange(cues, 4, starred);
  assert.equal(r4.start, 19.2);
  assert.equal(r4.end, 21.0);
  assert.equal(r4.cueCount, 1);

  // Single cue at c5
  const r5 = computeBookmarkClipRange(cues, 5, starred);
  assert.equal(r5.start, 23.0);
  assert.equal(r5.end, 25.0);
  assert.equal(r5.cueCount, 1);
});

test('buildBookmarkClips + targetCue navigates exclusively across merged bookmarked clips', () => {
  const cues = [
    { id: 'c0', start: 1.0, end: 2.0, baseStart: 1.0, text: 'Unstarred intro' },
    { id: 'c1', start: 10.0, end: 12.0, baseStart: 10.0, text: 'Star A1' },
    { id: 'c2', start: 12.5, end: 14.0, baseStart: 12.5, text: 'Star A2' },
    { id: 'c3', start: 20.0, end: 22.0, baseStart: 20.0, text: 'Unstarred middle' },
    { id: 'c4', start: 30.0, end: 32.0, baseStart: 30.0, text: 'Star B1' },
    { id: 'c5', start: 40.0, end: 42.0, baseStart: 40.0, text: 'Star C1' },
  ];

  const starred = new Set([
    cueBookmarkKey(cues[1]),
    cueBookmarkKey(cues[2]),
    cueBookmarkKey(cues[4]),
    cueBookmarkKey(cues[5]),
  ]);

  const clips = buildBookmarkClips(cues, starred);
  assert.equal(clips.length, 3);
  assert.equal(clips[0].id, 'c1');
  assert.equal(clips[0].end, 14.0);
  assert.equal(clips[0].cueCount, 2);
  assert.equal(clips[1].id, 'c4');
  assert.equal(clips[2].id, 'c5');

  // Inside unstarred middle (t = 21.0): next jumps directly to Star B1, previous jumps to Star A1..A2
  assert.equal(targetCue(clips, 21.0, null, 'next').id, 'c4');
  assert.equal(targetCue(clips, 21.0, null, 'previous').id, 'c1');
  assert.equal(targetCue(clips, 21.0, null, 'repeat').id, 'c1');

  // Anchored stepping across bookmark clips
  assert.equal(targetCue(clips, 11.0, 'c1', 'next').id, 'c4');
  assert.equal(targetCue(clips, 31.0, 'c4', 'next').id, 'c5');
  assert.equal(targetCue(clips, 31.0, 'c4', 'previous').id, 'c1');
  assert.equal(targetCue(clips, 31.0, 'c4', 'repeat').id, 'c4');
});

test('bookmark clip tracker prevents premature pause on cold reverse seek and handles resume/pause/cancel', () => {
  // Cold reverse seek from 22:00 (1320s) -> top bookmark 05:00..05:03 (300..303s)
  const tracker = createBookmarkClipTracker(
    { id: 'clip-top', start: 300.0, end: 303.0, startIndex: 0, endIndex: 0 },
    1,
    1000
  );
  tracker.armed = true;
  tracker.armedAt = 1100;

  // Still at old timestamp 1320s before landing -> must WAIT, never prematurely pause or cancel!
  assert.equal(
    stepBookmarkClipTracker(tracker, { currentTime: 1320.0, paused: false, seeking: false, nowMs: 1200 }),
    'wait'
  );
  assert.equal(tracker.enteredClip, false);

  // Seeking/buffering in progress -> wait
  assert.equal(
    stepBookmarkClipTracker(tracker, { currentTime: 300.0, paused: true, seeking: true, nowMs: 1300 }),
    'wait'
  );

  // Timeline landing jump inside [start - 5.0, stopAt + 0.5] (including GOP keyframe snap) must NOT cancel
  assert.equal(shouldCancelBookmarkClipOnSeek(tracker, { owner: 'timeline', targetTime: 300.0 }), false);
  assert.equal(shouldCancelBookmarkClipOnSeek(tracker, { owner: 'timeline', targetTime: 295.5 }), false);
  // Real user seek or out-of-clip timeline jump MUST cancel
  assert.equal(shouldCancelBookmarkClipOnSeek(tracker, { owner: 'user', targetTime: 300.0 }), true);
  assert.equal(shouldCancelBookmarkClipOnSeek(tracker, { owner: 'timeline', targetTime: 294.0 }), true);
  assert.equal(shouldCancelBookmarkClipOnSeek(tracker, { owner: 'timeline', targetTime: 900.0 }), true);

  // Landed at 300.0s while still paused -> retry resume once
  assert.equal(
    stepBookmarkClipTracker(tracker, { currentTime: 300.0, paused: true, seeking: false, nowMs: 1400 }),
    'resume'
  );
  assert.equal(tracker.enteredClip, true);
  assert.equal(tracker.resumeRetried, true);

  // Playing inside clip -> wait
  assert.equal(
    stepBookmarkClipTracker(tracker, { currentTime: 301.5, paused: false, seeking: false, nowMs: 2900 }),
    'wait'
  );
  assert.equal(tracker.sawPlaying, true);

  // Reaches stopAt (303.08s) -> pause!
  assert.equal(
    stepBookmarkClipTracker(tracker, { currentTime: 303.1, paused: false, seeking: false, nowMs: 4500 }),
    'pause'
  );

  // Separate check: if user manually pauses mid-clip after sawPlaying -> cancel
  const manualPauseTracker = createBookmarkClipTracker({ id: 'c2', start: 50, end: 53 }, 2, 1000);
  manualPauseTracker.armed = true;
  manualPauseTracker.armedAt = 1050;
  assert.equal(
    stepBookmarkClipTracker(manualPauseTracker, { currentTime: 51.0, paused: false, seeking: false, nowMs: 2000 }),
    'wait'
  );
  assert.equal(
    stepBookmarkClipTracker(manualPauseTracker, { currentTime: 51.5, paused: true, seeking: false, nowMs: 2500 }),
    'cancel'
  );
});

test('resolveBookmarkSeekTarget replays just-finished clip on 1st previous/repeat, steps back on 2nd previous, and matches 2nd line of contiguous clip', () => {
  const cues = [
    { id: 'c0', start: 10.0, end: 12.0, baseStart: 10.0, text: 'Single clip' },
    { id: 'c1', start: 30.0, end: 32.0, baseStart: 30.0, text: 'Upper line 1' },
    { id: 'c2', start: 32.4, end: 34.5, baseStart: 32.4, text: 'Upper line 2' },
    { id: 'c3', start: 60.0, end: 62.0, baseStart: 60.0, text: 'Lower line 1' },
    { id: 'c4', start: 62.5, end: 65.0, baseStart: 62.5, text: 'Lower line 2' },
  ];
  const starred = new Set(cues.map((c) => cueBookmarkKey(c)));
  const clips = buildBookmarkClips(cues, starred);
  assert.equal(clips.length, 3); // [c0], [c1..c2], [c3..c4]

  // Finished upper contiguous clip (clicked 2nd line c2 -> startIndex=2, endIndex=2)
  const finishedUpperFromSecondLine = {
    id: 'c2',
    start: 32.4,
    end: 34.5,
    startIndex: 2,
    endIndex: 2,
  };

  // 1st previous (,) -> replays the matched upper contiguous clip [c1..c2] from start!
  const firstPrev = resolveBookmarkSeekTarget(clips, {
    time: 34.6,
    activeAnchor: null,
    finishedClip: finishedUpperFromSecondLine,
    direction: 'previous',
  });
  assert.equal(firstPrev.id, 'c1');

  // 1st repeat (/) -> replays the same matched upper contiguous clip [c1..c2]
  const firstRepeat = resolveBookmarkSeekTarget(clips, {
    time: 34.6,
    activeAnchor: null,
    finishedClip: finishedUpperFromSecondLine,
    direction: 'repeat',
  });
  assert.equal(firstRepeat.id, 'c1');

  // 2nd consecutive previous (,) right after replay started (finishedClip cleared, activeAnchor='c1') -> steps to preceding clip c0!
  const secondPrev = resolveBookmarkSeekTarget(clips, {
    time: 30.1,
    activeAnchor: 'c1',
    finishedClip: null,
    direction: 'previous',
  });
  assert.equal(secondPrev.id, 'c0');

  // Next (.) right after finishing upper clip -> jumps straight to lower clip [c3..c4]
  const nextAfterUpper = resolveBookmarkSeekTarget(clips, {
    time: 34.6,
    activeAnchor: null,
    finishedClip: finishedUpperFromSecondLine,
    direction: 'next',
  });
  assert.equal(nextAfterUpper.id, 'c3');
});

test('createBookmarkClipTracker supports options object (isSubtitleReplay + stopTailSec) and 5.0s GOP timeline tolerance', () => {
  const replay = createBookmarkClipTracker(
    { id: 'cue-42', start: 120.0, end: 122.475 },
    7,
    5000,
    { stopTailSec: 0, isSubtitleReplay: true }
  );
  assert.equal(replay.isSubtitleReplay, true);
  assert.equal(replay.stopAt, 122.475);
  assert.equal(replay.clipId, 'cue-42');

  // Within 5.0s keyframe snap before start -> do not cancel
  assert.equal(shouldCancelBookmarkClipOnSeek(replay, { owner: 'timeline', targetTime: 115.2 }), false);
  // Beyond 5.0s before start -> cancel
  assert.equal(shouldCancelBookmarkClipOnSeek(replay, { owner: 'timeline', targetTime: 114.5 }), true);
  // Real user seek always cancels
  assert.equal(shouldCancelBookmarkClipOnSeek(replay, { owner: 'user', targetTime: 120.0 }), true);
});
