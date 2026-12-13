import test from 'node:test';
import assert from 'node:assert/strict';
import { NetflixSubtitleAdapter } from '../src/netflix/adapter.js';

const SAMPLE_EN_IMSC = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" ttp:tickRate="10000000">
  <body>
    <div>
      <p begin="20000000t" end="40000000t">First line</p>
      <p begin="50000000t" end="70000000t">Second line</p>
    </div>
  </body>
</tt>`;

const SAMPLE_KO_IMSC = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" ttp:tickRate="10000000">
  <body>
    <div>
      <p begin="20000000t" end="40000000t">첫 번째 대사</p>
    </div>
  </body>
</tt>`;

test('NetflixSubtitleAdapter resolves direct & lazy tracks, supports manual sync, and resets cleanly on SPA episode transition', async () => {
  const posted = [];
  let currentPath = '/watch/81000001';
  const resources = {
    'https://ipv4-c001.nflxvideo.net/en.xml': SAMPLE_EN_IMSC,
    'https://ipv4-c001.nflxvideo.net/ko.xml': SAMPLE_KO_IMSC,
  };

  const adapter = new NetflixSubtitleAdapter({
    windowRef: { addEventListener() {}, removeEventListener() {} },
    documentRef: null,
    getPathname: () => currentPath,
    getHref: () => `https://www.netflix.com${currentPath}`,
    getOrigin: () => 'https://www.netflix.com',
    postMessage: (msg) => posted.push(msg),
    fetchResource: async (url) => resources[url],
  });

  adapter.setPreferences({ primary: 'en', secondary: 'ko' });
  adapter.start();

  // Initial sync should request tracks for movieId 81000001
  const getTracksReq = posted.find((m) => m.type === 'get-tracks');
  assert.ok(getTracksReq);
  assert.equal(getTracksReq.expectedMovieId, '81000001');

  // Bridge replies with en (direct URL) and ko ('lazy' sentinel)
  adapter.ingestBridgeMessage({
    type: 'tracks-data',
    requestId: getTracksReq.requestId,
    ok: true,
    movieId: '81000001',
    tracks: [
      {
        trackId: 'T:en',
        bcp47: 'en',
        language: 'en',
        label: 'English',
        url: 'https://ipv4-c001.nflxvideo.net/en.xml',
        forced: false,
        default: true,
        isSDH: false,
        extension: 'nfimsc',
      },
      {
        trackId: 'T:ko',
        bcp47: 'ko',
        language: 'ko',
        label: '한국어',
        url: 'lazy',
        forced: false,
        default: false,
        isSDH: false,
        extension: 'nfimsc',
      },
    ],
  });

  // Wait for primary direct fetch & secondary lazy request
  await new Promise((r) => setTimeout(r, 20));

  let state = adapter.getState();
  assert.equal(state.primary.status, 'ready');
  assert.equal(state.primary.alignmentSource, 'direct');
  assert.equal(state.primary.cues.length, 2);
  assert.equal(state.primary.cues[0].start, 2.0);
  assert.equal(state.primary.cues[0].text, 'First line');

  // Secondary should have dispatched resolve-lazy-url
  const lazyReq = posted.find((m) => m.type === 'resolve-lazy-url' && m.trackId === 'T:ko');
  assert.ok(lazyReq);
  assert.equal(lazyReq.expectedMovieId, '81000001');

  adapter.ingestBridgeMessage({
    type: 'lazy-url-result',
    requestId: lazyReq.requestId,
    ok: true,
    trackId: 'T:ko',
    movieId: '81000001',
    url: 'https://ipv4-c001.nflxvideo.net/ko.xml',
  });

  await new Promise((r) => setTimeout(r, 20));

  state = adapter.getState();
  assert.equal(state.secondary.status, 'ready');
  assert.equal(state.secondary.alignmentSource, 'direct');
  assert.equal(state.secondary.cues.length, 1);
  assert.equal(state.secondary.cues[0].text, '첫 번째 대사');

  // Manual per-cue sync + fine nudges
  adapter.syncCueToTime(state.primary.cues[1], 10.0);
  state = adapter.getState();
  assert.equal(state.manualSyncOffset, 5.0);
  assert.ok(Math.abs(state.primary.cues[0].start - 7.0) < 1e-6);
  assert.ok(Math.abs(state.secondary.cues[0].start - 7.0) < 1e-6);

  adapter.nudgeManualSync(-0.1);
  adapter.nudgeManualSync(0.01);
  assert.equal(adapter.getManualSyncOffset(), 4.91);

  // SPA transition to next episode /watch/81000002 resets generation, tracks, and sync
  const prevGen = adapter.getState().generation;
  currentPath = '/watch/81000002';
  adapter.requestSync();

  state = adapter.getState();
  assert.equal(state.generation, prevGen + 1);
  assert.equal(state.manualSyncOffset, 0);
  assert.equal(state.tracks.length, 0);
  assert.equal(state.primary.cues.length, 0);

  const nextTracksReq = posted.filter((m) => m.type === 'get-tracks').pop();
  assert.equal(nextTracksReq.expectedMovieId, '81000002');
});
