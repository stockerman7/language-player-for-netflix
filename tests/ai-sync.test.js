import test from 'node:test';
import assert from 'node:assert/strict';
import {
  selectCandidateCues,
  extractInteractionText,
  parseAlignmentResponse,
  parseDurationSeconds,
  refineTimestampWithEnvelope,
  computeAiSyncOffsets,
  alignWordsToCandidates,
} from '../src/core/ai-sync.js';
import { formatTimestampPrecise } from '../src/core/subtitles.js';
import { bandpassVoice, computeRmsEnvelope } from '../src/core/audio-capture.js';
import { extractTranscribeWords } from '../src/background/gemini-client.js';
import { NetflixSubtitleAdapter } from '../src/netflix/adapter.js';
import { sanitizeSettings, GEMINI_MODELS } from '../src/storage/settings.js';
import { extractEpisodeKey, trimAiSyncCache } from '../src/storage/ai-sync-cache.js';

test('refineTimestampWithEnvelope snaps coarse timestamps to exact 0.01s acoustic onset/offset', () => {
  // 600 bins = 6.00s at 10ms resolution; quiet background (0.01), loud speech from 1.24s (bin 124) to 3.17s (bin 317)
  const env = new Array(600).fill(0.01);
  for (let i = 124; i <= 317; i++) {
    env[i] = 0.25;
  }

  // Coarse LLM estimate off by ~0.12s
  const refined = refineTimestampWithEnvelope(1.35, 3.08, env, 0.01, 0.25);
  assert.equal(refined.start, 1.24);
  assert.equal(refined.end, 3.18); // first bin below threshold after 317
});

test('computeAiSyncOffsets computes uniform 0.01s parallel shift from speech onset', () => {
  const candidates = [
    { id: 'c1', start: 100.0, end: 102.0, text: 'Hello there' },
    { id: 'c2', start: 103.0, end: 105.0, text: 'How are you doing?' },
  ];

  // Capture starts at contentTime = 99.00s
  // Actual audio has c1 at [1.14, 2.50] (dStart +0.14) and c2 at [4.16, 5.40] (dStart +0.16)
  // Uniform parallel shift keeps original cue duration intact: startOffset === endOffset === +0.15
  const result = computeAiSyncOffsets({
    candidates,
    matches: [
      { idx: 0, id: 'c1', audioStart: 1.14, audioEnd: 2.5, confidence: 0.95 },
      { idx: 1, id: 'c2', audioStart: 4.16, audioEnd: 5.4, confidence: 0.92 },
    ],
    captureStartContentTime: 99.0,
    envelope: null,
  });

  assert.ok(result);
  assert.equal(result.matchedCount, 2);
  assert.equal(result.startOffset, 0.15);
  assert.equal(result.endOffset, 0.15);
});

test('extractInteractionText, parseAlignmentResponse, selectCandidateCues, and alignWordsToCandidates work accurately', () => {
  const restResponse = {
    steps: [
      { type: 'user_input', content: [{ type: 'text', text: 'prompt' }] },
      {
        type: 'model_output',
        content: [
          {
            type: 'text',
            text: '```json\n{"matches":[{"idx":0,"id":"c1","audioStart":0.52,"audioEnd":2.14,"confidence":0.9}]}\n```',
          },
        ],
      },
    ],
  };

  const text = extractInteractionText(restResponse);
  const matches = parseAlignmentResponse(text);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].audioStart, 0.52);

  const cues = [
    { id: 'c0', start: 10, end: 12, text: 'Far away' },
    { id: 'c1', start: 100, end: 102, text: 'I have read that' },
    { id: 'c2', start: 200, end: 202, text: 'Too far' },
  ];
  const nearby = selectCandidateCues(cues, 98, 104, 10);
  assert.equal(nearby.length, 1);
  assert.equal(nearby[0].id, 'c1');

  const wordMatches = alignWordsToCandidates(
    [
      { word: 'I', start: 1.05, end: 1.15 },
      { word: 'have', start: 1.16, end: 1.35 },
      { word: 'read', start: 1.36, end: 1.55 },
      { word: 'that.', start: 1.56, end: 1.88 },
    ],
    nearby
  );
  assert.equal(wordMatches.length, 1);
  assert.equal(wordMatches[0].audioStart, 1.05);
  assert.equal(wordMatches[0].audioEnd, 1.88);
});

test('NetflixSubtitleAdapter applies independent AI start/end offsets and cleanly reverts when toggled OFF', async () => {
  const adapter = new NetflixSubtitleAdapter({
    windowRef: { addEventListener() {}, removeEventListener() {} },
    documentRef: null,
    getPathname: () => '/watch/81000055',
    getHref: () => 'https://www.netflix.com/watch/81000055',
    getOrigin: () => 'https://www.netflix.com',
    postMessage: () => {},
    fetchResource: async () =>
      '<?xml version="1.0"?><tt ttp:tickRate="10000000"><body><div><p begin="50000000t" end="70000000t">Test dialogue line</p></div></body></tt>',
  });

  adapter.setPreferences({ primary: 'en', secondary: 'none' });
  adapter.start();
  adapter.ingestBridgeMessage({
    type: 'tracks-data',
    ok: true,
    movieId: '81000055',
    tracks: [
      {
        trackId: 'T:en',
        bcp47: 'en',
        language: 'en',
        label: 'English',
        url: 'https://ipv4-c001.nflxvideo.net/en.xml',
        forced: false,
        isSDH: false,
        extension: 'nfimsc',
      },
    ],
  });

  await new Promise((r) => setTimeout(r, 25));

  // Apply 0.01s AI parallel shift (+0.23s) — even if legacy cached endOffset differs, uniform shift preserves duration & baseStart
  adapter.applyAiSyncResult({
    startOffset: 0.23,
    endOffset: -0.51,
    matchedCount: 2,
    model: 'gemini-3.5-transcribe',
  });

  let state = adapter.getState();
  assert.equal(state.aiSync.active, true);
  assert.equal(state.aiSync.startOffset, 0.23);
  assert.equal(state.aiSync.endOffset, 0.23);
  assert.ok(Math.abs(state.primary.cues[0].start - 5.23) < 1e-6);
  assert.ok(Math.abs(state.primary.cues[0].end - 7.23) < 1e-6);
  assert.ok(Math.abs(state.primary.cues[0].baseStart - 5.0) < 1e-6);

  // Turning AI Sync OFF reverts to base timing
  adapter.setAiSyncEnabled(false);
  state = adapter.getState();
  assert.ok(Math.abs(state.primary.cues[0].start - 5.0) < 1e-6);
  assert.ok(Math.abs(state.primary.cues[0].end - 7.0) < 1e-6);

  // Turning AI Sync ON re-applies immediately
  adapter.setAiSyncEnabled(true);
  state = adapter.getState();
  assert.ok(Math.abs(state.primary.cues[0].start - 5.23) < 1e-6);
  assert.ok(Math.abs(state.primary.cues[0].end - 7.23) < 1e-6);

  // Precise 0.01s timestamp formatting handles centisecond carryover cleanly
  assert.equal(formatTimestampPrecise(235.16), '03:55.16');
  assert.equal(formatTimestampPrecise(59.999), '01:00.00');
  assert.equal(formatTimestampPrecise(3661.05), '1:01:01.05');

  // Settings sanitization validates Gemini model IDs
  const sanitized = sanitizeSettings({ aiSync: { enabled: true, apiKey: '  AIzaTest  ', model: 'invalid-model' } });
  assert.equal(sanitized.aiSync.apiKey, 'AIzaTest');
  assert.equal(sanitized.aiSync.model, GEMINI_MODELS[0].id);

  // Episode key extraction & LRU cache trimming
  assert.equal(
    extractEpisodeKey('/ko-kr/play/b9e8639c-a245-4c52-be53-c99e38d65318'),
    'b9e8639c-a245-4c52-be53-c99e38d65318'
  );
  assert.equal(extractEpisodeKey('/watch/abc-123'), 'abc-123');
  const trimmed = trimAiSyncCache(
    {
      old1: { startOffset: 0.1, endOffset: 0.1, updatedAt: 100 },
      new1: { startOffset: 0.2, endOffset: 0.2, updatedAt: 300 },
      mid1: { startOffset: 0.3, endOffset: 0.3, updatedAt: 200 },
    },
    2
  );
  assert.deepEqual(Object.keys(trimmed).sort(), ['mid1', 'new1']);
});

test('gemini-3.5-transcribe WordInfo duration parsing, clip-edge exclusion, voice bandpass, and default model migration', () => {
  // Default model is gemini-3.5-transcribe and migrates implicit legacy flash-lite
  assert.equal(GEMINI_MODELS[0].id, 'gemini-3.5-transcribe');
  assert.equal(sanitizeSettings({}).aiSync.model, 'gemini-3.5-transcribe');
  assert.equal(
    sanitizeSettings({ aiSync: { model: 'gemini-3.5-flash-lite' } }).aiSync.model,
    'gemini-3.5-transcribe'
  );
  assert.equal(
    sanitizeSettings({ aiSync: { model: 'gemini-3.5-flash-lite', modelExplicitlyChosen: true } }).aiSync.model,
    'gemini-3.5-flash-lite'
  );

  // Google protobuf duration parsing
  assert.equal(parseDurationSeconds('1.240s'), 1.24);
  assert.equal(parseDurationSeconds('00:05.500'), 5.5);
  assert.equal(parseDurationSeconds({ seconds: 2, nanos: 350000000 }), 2.35);

  // WordInfo extraction from Interactions REST response
  const transcribeRes = {
    steps: [
      {
        type: 'model_output',
        content: [
          {
            type: 'text',
            text: "Well that depends Frank",
            annotations: [
              { type: 'word_info', text: 'Well', start_offset: '1.120s', end_offset: '1.350s' },
              { type: 'word_info', text: 'that', start_offset: '1.360s', end_offset: '1.520s' },
              { type: 'word_info', text: 'depends', start_offset: '1.530s', end_offset: '1.940s' },
              { type: 'word_info', text: 'Frank', start_offset: '1.950s', end_offset: '2.310s' },
            ],
          },
        ],
      },
    ],
  };

  const words = extractTranscribeWords(transcribeRes);
  assert.equal(words.length, 4);

  const candidates = [
    { id: 'c0', start: 99.0, end: 100.5, text: 'Cut off start line' },
    { id: 'c1', start: 101.0, end: 102.2, text: 'CHARLIE:\nWell, that depends, Frank.' },
    { id: 'c2', start: 106.0, end: 108.6, text: 'Cut off end line' },
  ];
  const aligned = alignWordsToCandidates(words, candidates);
  assert.equal(aligned.length, 1);
  assert.equal(aligned[0].id, 'c1');
  assert.equal(aligned[0].audioStart, 1.12);
  assert.equal(aligned[0].audioEnd, 2.31);

  // Clip-edge exclusion ignores clipped start (<0.2s) and clipped end (>8.3s) when interior match exists
  const offsets = computeAiSyncOffsets({
    candidates,
    matches: [
      { id: 'c0', audioStart: 0.05, audioEnd: 0.63, confidence: 0.9 }, // start clipped! (dStart = +1.05, dEnd = +0.13)
      { id: 'c1', audioStart: 1.12, audioEnd: 2.31, confidence: 0.95 }, // clean interior! (dStart = +0.12, dEnd = +0.11)
      { id: 'c2', audioStart: 6.12, audioEnd: 8.45, confidence: 0.9 }, // end clipped! (dStart = +0.12, dEnd = -0.15)
    ],
    captureStartContentTime: 100.0,
    clipDurationSec: 8.5,
    source: 'transcribe',
  });
  assert.ok(offsets);
  assert.equal(offsets.startOffset, 0.12); // median of [0.12, 0.12], ignoring +1.05 from clipped start
  assert.equal(offsets.endOffset, 0.12); // median of [0.13, 0.11], ignoring -0.15 from clipped end

  // Voice bandpass (300-3400Hz) attenuates 60Hz bass BGM while preserving 1000Hz speech energy
  const sr = 16000;
  const n = 1600; // 0.1s
  const bass = new Float32Array(n);
  const voice = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    bass[i] = Math.sin((2 * Math.PI * 60 * i) / sr);
    voice[i] = Math.sin((2 * Math.PI * 1000 * i) / sr);
  }
  const bassEnv = computeRmsEnvelope(bandpassVoice(bass, sr), sr, 0.01);
  const voiceEnv = computeRmsEnvelope(bandpassVoice(voice, sr), sr, 0.01);
  // Compare steady-state bin (index 5)
  assert.ok(voiceEnv[5] > 0.55, `Expected 1kHz speech preserved, got ${voiceEnv[5]}`);
  assert.ok(bassEnv[5] < 0.08, `Expected 60Hz bass strongly attenuated, got ${bassEnv[5]}`);
});
