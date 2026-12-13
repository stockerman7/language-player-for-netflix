import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMasterManifest,
  parseMediaPlaylist,
  parseTimestampMap,
  parseVtt,
  parseSrt,
  normalizeCues,
  cueIndexAt,
  fnv1a,
} from '../src/core/subtitles.js';

test('parseMasterManifest extracts SUBTITLES tracks and resolves relative URLs', () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",URI="audio/en.m3u8"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English [CC]",LANGUAGE="en",DEFAULT=YES,FORCED=NO,CHARACTERISTICS="public.accessibility.transcribes-spoken-dialog",URI="subs/en_cc.m3u8"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="한국어",LANGUAGE="ko",DEFAULT=NO,FORCED=NO,URI="../ko/sub.m3u8"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="Korean Forced",LANGUAGE="ko",FORCED=YES,URI="https://cdn.disneyplus.com/ko_forced.m3u8"',
  ].join('\n');

  const tracks = parseMasterManifest(master, 'https://cdn.disneyplus.com/v1/title/master.m3u8');
  assert.equal(tracks.length, 3);

  assert.equal(tracks[0].language, 'en');
  assert.equal(tracks[0].label, 'English [CC]');
  assert.equal(tracks[0].default, true);
  assert.equal(tracks[0].forced, false);
  assert.equal(tracks[0].isSDH, true);
  assert.equal(tracks[0].url, 'https://cdn.disneyplus.com/v1/title/subs/en_cc.m3u8');

  assert.equal(tracks[1].language, 'ko');
  assert.equal(tracks[1].url, 'https://cdn.disneyplus.com/v1/ko/sub.m3u8');

  assert.equal(tracks[2].forced, true);
  assert.equal(tracks[2].url, 'https://cdn.disneyplus.com/ko_forced.m3u8');
});

test('parseMediaPlaylist accumulates #EXTINF durations and resolves segment URLs', () => {
  const playlist = [
    '#EXTM3U',
    '#EXT-X-TARGETDURATION:6',
    '#EXT-X-MEDIA-SEQUENCE:10',
    '#EXTINF:6.006,',
    'seg_000.vtt',
    '#EXTINF:6.000,',
    'seg_001.vtt?token=abc',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:4.5,',
    'https://cdn.disneyplus.com/seg_002.vtt',
  ].join('\n');

  const parsed = parseMediaPlaylist(playlist, 'https://cdn.disneyplus.com/subs/en/index.m3u8');
  assert.equal(parsed.targetDuration, 6);
  assert.equal(parsed.mediaSequence, 10);
  assert.equal(parsed.segments.length, 3);
  assert.equal(parsed.segments[0].timelineStart, 0);
  assert.equal(parsed.segments[0].url, 'https://cdn.disneyplus.com/subs/en/seg_000.vtt');
  assert.ok(Math.abs(parsed.segments[1].timelineStart - 6.006) < 1e-6);
  assert.equal(parsed.segments[2].discontinuity, true);
  assert.ok(Math.abs(parsed.segments[2].timelineStart - 12.006) < 1e-6);
  assert.ok(Math.abs(parsed.totalDuration - 16.506) < 1e-6);
});

test('parseTimestampMap computes MPEGTS / 90_000 - LOCAL in both attribute orders', () => {
  const map1 = parseTimestampMap('WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:900000\n');
  assert.ok(map1);
  assert.equal(map1.offset, 10);

  const map2 = parseTimestampMap('WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:1800000,LOCAL:00:00:05.000\n');
  assert.ok(map2);
  assert.equal(map2.offset, 15);
});

test('parseVtt and parseSrt strip tags and decode HTML entities', () => {
  const vtt = [
    'WEBVTT',
    'X-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:900000',
    '',
    'NOTE ignore this comment',
    '',
    'cue-1',
    '00:00:01.000 --> 00:00:03.500 align:center line:85%',
    '<i>Hello</i> &amp; <b>welcome</b>&#39;s',
    '',
    '00:00:04.000 --> 00:00:05.000',
    '<c.yellow>Line 1</c>&nbsp;&nbsp;here',
    'Line 2 &lt;3',
  ].join('\n');

  const parsedVtt = parseVtt(vtt);
  assert.equal(parsedVtt.timestampMap.offset, 10);
  assert.equal(parsedVtt.cues.length, 2);
  assert.equal(parsedVtt.cues[0].text, "Hello & welcome's");
  assert.equal(parsedVtt.cues[1].text, 'Line 1 here\nLine 2 <3');

  const srt = [
    '1',
    '00:00:01,250 --> 00:00:02,750',
    '<i>First</i> &quot;quote&quot;',
    '',
    '2',
    '00:00:03,000 --> 00:00:04,000',
    'Second line',
  ].join('\n');

  const parsedSrt = parseSrt(srt);
  assert.equal(parsedSrt.cues.length, 2);
  assert.equal(parsedSrt.cues[0].start, 1.25);
  assert.equal(parsedSrt.cues[0].text, 'First "quote"');
});

test('normalizeCues deduplicates, merges segment boundary splits, assigns deterministic FNV-1a IDs, and supports cueIndexAt', () => {
  const raw = [
    { start: 5.0, end: 7.0, text: 'Second' },
    { start: 1.0, end: 1.05, text: 'First' }, // shorter than 0.15s -> stretched
    { start: 1.01, end: 1.06, text: 'First' }, // duplicate within 0.05s
    { start: 5.0, end: 6.0, text: 'Second' }, // segment split 1
    { start: 6.0, end: 7.5, text: 'Second' }, // segment split 2 (contiguous)
  ];

  const cuesA = normalizeCues(raw);
  const cuesB = normalizeCues(raw);
  assert.equal(cuesA.length, 2);
  assert.equal(cuesA[0].id, cuesB[0].id);
  assert.equal(cuesA[0].id.length, 8);
  assert.equal(fnv1a('test').length, 8);
  assert.ok(cuesA[0].end - cuesA[0].start >= 0.15);
  assert.equal(cuesA[1].start, 5.0);
  assert.equal(cuesA[1].end, 7.5);

  assert.equal(cueIndexAt(cuesA, 0.5), -1);
  assert.equal(cueIndexAt(cuesA, 1.05), 0);
  assert.equal(cueIndexAt(cuesA, 3.0), -1);
  assert.equal(cueIndexAt(cuesA, 6.2), 1);
  assert.equal(cueIndexAt(cuesA, 8.0), -1);
});
