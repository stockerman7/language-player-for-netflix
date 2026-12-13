import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTtmlTimestampMs,
  parseNetflixTtml,
  parseNetflixVtt,
  parseNetflixSubtitle,
  hasVisibleSubtitleContent,
} from '../src/netflix/parser.js';

test('parseTtmlTimestampMs handles tick (t), offset (h/m/s/ms), and clock formats accurately', () => {
  // 1. Tick unit with dynamic tickRate
  assert.equal(parseTtmlTimestampMs('10000000t', 10_000_000), 1000);
  assert.equal(parseTtmlTimestampMs('25500000t', 10_000_000), 2550);
  assert.equal(parseTtmlTimestampMs('1500t', 1000), 1500);
  // Missing or invalid tickRate -> NaN
  assert.ok(Number.isNaN(parseTtmlTimestampMs('10000000t')));
  assert.ok(Number.isNaN(parseTtmlTimestampMs('10000000t', 0)));

  // 2. Offset units
  assert.equal(parseTtmlTimestampMs('1h'), 3_600_000);
  assert.equal(parseTtmlTimestampMs('1.5m'), 90_000);
  assert.equal(parseTtmlTimestampMs('2.345s'), 2345);
  assert.equal(parseTtmlTimestampMs('420.9ms'), 420);

  // 3. Clock format
  assert.equal(parseTtmlTimestampMs('00:01:02.500'), 62_500);
  assert.equal(parseTtmlTimestampMs('01:02:03.456'), 3_723_456);
  assert.equal(parseTtmlTimestampMs('02:10.25'), 130_250);
});

test('parseNetflixTtml sorts bottom-to-top simultaneous <p> cues by tts:origin Y and merges lines top-to-bottom', () => {
  const imsc = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml"
    xmlns:ttp="http://www.w3.org/ns/ttml#parameter"
    xmlns:tts="http://www.w3.org/ns/ttml#styling"
    ttp:tickRate="10000000">
  <head>
    <layout>
      <region xml:id="r_top" tts:origin="10% 15%" />
      <region xml:id="r_bottom" tts:origin="10% 80%" />
    </layout>
  </head>
  <body>
    <div>
      <!-- Bottom line appears BEFORE top line in XML -->
      <p begin="10000000t" end="35000000t" region="r_bottom">Bottom line</p>
      <p begin="10000000t" end="35000000t" region="r_top">Top line</p>
      <!-- dur attribute instead of end -->
      <p begin="5.0s" dur="2.25s">Line one<br/>Line two</p>
      <!-- Invisible/control-only cue should be dropped -->
      <p begin="9.0s" end="10.0s">&#x200E;   </p>
    </div>
  </body>
</tt>`;

  const cues = parseNetflixTtml(imsc);
  assert.equal(cues.length, 2);

  assert.equal(cues[0].start, 1.0);
  assert.equal(cues[0].end, 3.5);
  assert.equal(cues[0].text, 'Top line\nBottom line');

  assert.equal(cues[1].start, 5.0);
  assert.equal(cues[1].end, 7.25);
  assert.equal(cues[1].text, 'Line one\nLine two');
});

test('parseNetflixTtml strips ruby reading spans (base text only) across style roles and <rt>/<rp>', () => {
  const jaImsc = `<?xml version="1.0" encoding="UTF-8"?>
<tt:tt xmlns:tt="http://www.w3.org/ns/ttml"
       xmlns:ttp="http://www.w3.org/ns/ttml#parameter"
       xmlns:tts="http://www.w3.org/ns/ttml#styling"
       ttp:tickRate="10000000">
  <tt:head>
    <tt:styling>
      <tt:style xml:id="plain" tts:color="white"/>
      <tt:style xml:id="rubyContainer" tts:ruby="container"/>
      <tt:style xml:id="rubyBase" tts:ruby="base"/>
      <tt:style xml:id="rubyText" tts:ruby="text"/>
    </tt:styling>
  </tt:head>
  <tt:body>
    <tt:div>
      <tt:p begin="20000000t" end="45000000t">
        ひろ<tt:span style="plain rubyContainer"><tt:span style="rubyBase">子</tt:span><tt:span style="rubyText">こ</tt:span></tt:span>さん、<tt:span style="rubyContainer"><tt:span style="rubyBase">3月</tt:span><tt:span style="rubyText">さんがつ</tt:span></tt:span>です
      </tt:p>
    </tt:div>
  </tt:body>
</tt:tt>`;

  const cues = parseNetflixTtml(jaImsc);
  assert.equal(cues.length, 1);
  assert.equal(cues[0].start, 2.0);
  assert.equal(cues[0].end, 4.5);
  assert.equal(cues[0].text, 'ひろ子さん、3月です');
});

test('parseNetflixSubtitle auto-detects WebVTT fallback and cleans inline tags/RTL', () => {
  const vtt = [
    'WEBVTT',
    '',
    '00:00:01.000 --> 00:00:03.000',
    '<c.white>Hello &lt;00:00:01.500&gt; world</c>',
    '',
    '00:00:04.000 --> 00:00:06.000',
    '&lrm;Right to left line',
  ].join('\n');

  const cues = parseNetflixSubtitle(vtt, 'nfvtt');
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, 'Hello world');
  assert.ok(cues[1].text.includes('Right to left line'));
  assert.equal(hasVisibleSubtitleContent('\u200E\u200F  \t'), false);
  assert.equal(hasVisibleSubtitleContent('OK'), true);
});
