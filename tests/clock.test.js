import test from 'node:test';
import assert from 'node:assert/strict';
import { NetflixClock } from '../src/netflix/clock.js';

function createHarness() {
  let fakeNow = 1000;
  const posted = [];
  const intervals = new Map();
  const timeouts = new Map();
  const videoHandlers = new Map();
  let nextTimerId = 1;

  const video = {
    currentTime: 10.0,
    duration: 1800.0,
    paused: false,
    seeking: false,
    readyState: 4,
    playbackRate: 1,
    isConnected: true,
    addEventListener(ev, fn) {
      if (!videoHandlers.has(ev)) videoHandlers.set(ev, new Set());
      videoHandlers.get(ev).add(fn);
    },
    removeEventListener(ev, fn) {
      videoHandlers.get(ev)?.delete(fn);
    },
    emit(ev) {
      for (const fn of videoHandlers.get(ev) || []) fn();
    },
  };

  const clock = new NetflixClock({
    windowRef: { addEventListener() {}, removeEventListener() {} },
    documentRef: { querySelectorAll: () => [video] },
    now: () => fakeNow,
    setInterval: (fn) => {
      const id = nextTimerId++;
      intervals.set(id, fn);
      return id;
    },
    clearInterval: (id) => intervals.delete(id),
    setTimeout: (fn, ms) => {
      const id = nextTimerId++;
      timeouts.set(id, { fn, runAt: fakeNow + ms });
      return id;
    },
    clearTimeout: (id) => timeouts.delete(id),
    getPathname: () => '/watch/81000001',
    getOrigin: () => 'https://www.netflix.com',
    postMessage: (msg) => posted.push(msg),
  });

  clock.start();

  return {
    clock,
    video,
    posted,
    advance(ms) {
      fakeNow += ms;
      for (const fn of Array.from(intervals.values())) fn();
      for (const [id, entry] of Array.from(timeouts.entries())) {
        if (fakeNow >= entry.runAt) {
          timeouts.delete(id);
          entry.fn();
        }
      }
    },
  };
}

test('NetflixClock reads <video>.currentTime directly, clamps seek targets, and NEVER writes video.currentTime', async () => {
  const { clock, video, posted, advance } = createHarness();

  assert.equal(clock.getTime(), 10.0);
  assert.equal(clock.getContentToRawOffset(), 0);

  // Seek beyond duration must be clamped to video.duration (1800s)
  const seekPromise = clock.seek(9999);
  const seekCmd = posted.find((m) => m.type === 'command' && m.command === 'seek');
  assert.ok(seekCmd);
  assert.equal(seekCmd.time, 1800);
  // video.currentTime must remain untouched by ISOLATED clock
  assert.equal(video.currentTime, 10.0);

  // MAIN bridge accepts & video lands at 1800
  video.currentTime = 1800;
  clock.ingestBridgeMessage({
    type: 'command-result',
    requestId: seekCmd.requestId,
    ok: true,
    targetTime: 1800,
  });

  advance(60);
  advance(60);

  const result = await seekPromise;
  assert.equal(result.status, 'settled');
  assert.equal(result.landedTime, 1800);
});

test('NetflixClock 2-slot seek queue supersedes middle requests and recovers immediately on seek-cancelled', async () => {
  const { clock, video, posted, advance } = createHarness();

  const p1 = clock.seek(20.0);
  const p2 = clock.seek(30.0);
  const p3 = clock.seek(40.0);

  // p2 superseded immediately by p3
  const r2 = await p2;
  assert.equal(r2.status, 'superseded');
  assert.equal(r2.targetTime, 30.0);

  const seekCmds = posted.filter((m) => m.type === 'command' && m.command === 'seek');
  assert.equal(seekCmds.length, 1);
  assert.equal(seekCmds[0].time, 20.0);

  video.currentTime = 20.0;
  clock.ingestBridgeMessage({
    type: 'command-result',
    requestId: seekCmds[0].requestId,
    ok: true,
  });

  advance(60);
  advance(60);

  const r1 = await p1;
  assert.equal(r1.status, 'settled');

  // p3 fires next; simulate Cadmium seek rejection -> immediate cancellation
  const allSeekCmds = posted.filter((m) => m.type === 'command' && m.command === 'seek');
  assert.equal(allSeekCmds.length, 2);
  assert.equal(allSeekCmds[1].time, 40.0);

  clock.ingestBridgeMessage({
    type: 'command-result',
    requestId: allSeekCmds[1].requestId,
    ok: false,
    error: 'seek-cancelled',
    reason: 'cadmium-rejected',
  });

  const r3 = await p3;
  assert.equal(r3.status, 'cancelled');
  assert.equal(r3.reason, 'cadmium-rejected');
});

test('NetflixClock resume() resolves immediately when already playing and detects manual user seeks', async () => {
  const { clock, video, posted } = createHarness();
  let userSeekEvent = null;
  clock.onUserSeek((ev) => {
    userSeekEvent = ev;
  });

  // Already playing (video.paused === false) -> resume() must not hang
  await clock.resume();
  assert.ok(posted.some((m) => m.type === 'command' && m.command === 'resume'));

  // Manual user scrub triggers seeking without active extension seek
  video.currentTime = 120.0;
  video.emit('seeking');
  assert.ok(userSeekEvent);
  assert.equal(userSeekEvent.owner, 'user');
  assert.equal(userSeekEvent.targetTime, 120.0);
});

test('NetflixClock reverse seek does not prematurely settle on slight forward playback drift (+0.12s)', async () => {
  const { clock, video, posted, advance } = createHarness();
  video.currentTime = 1320.0;

  let settled = false;
  const seekPromise = clock.seek(300.0).then((res) => {
    settled = true;
    return res;
  });

  const seekCmd = posted.find((m) => m.type === 'command' && m.command === 'seek');
  assert.ok(seekCmd);
  assert.equal(seekCmd.time, 300.0);

  // Bridge accepts seek, but playback still ticks forward slightly (+0.12s) before jumping backward
  clock.ingestBridgeMessage({
    type: 'command-result',
    requestId: seekCmd.requestId,
    ok: true,
    targetTime: 300.0,
  });

  video.currentTime = 1320.12;
  advance(60);
  advance(60);
  await Promise.resolve();
  assert.equal(settled, false, 'Must NOT settle while time drifted forward during reverse seek');

  // Now video actually lands at 300.0s
  video.currentTime = 300.0;
  advance(60);
  advance(60);
  const res = await seekPromise;
  assert.equal(res.status, 'settled');
  assert.equal(res.landedTime, 300.0);
});

test('NetflixClock classifies delayed Cadmium seeking events after an extension seek as timeline (not user) so bookmark clip playback is not cancelled', async () => {
  const { clock, video, posted, advance } = createHarness();
  const seekEvents = [];
  clock.onUserSeek((ev) => seekEvents.push(ev));

  video.currentTime = 1242.62;
  const p = clock.seek(1080.45);
  const seekCmd = posted.find((m) => m.type === 'command' && m.command === 'seek');

  video.currentTime = 1080.45;
  clock.ingestBridgeMessage({
    type: 'command-result',
    requestId: seekCmd.requestId,
    ok: true,
    targetTime: 1080.45,
  });
  advance(60);
  advance(60);
  const res = await p;
  assert.equal(res.status, 'settled');

  // Cadmium fires a secondary preciseSeeking DOM 'seeking' event right at 1080.45s (200ms later)
  advance(200);
  video.emit('seeking');
  assert.equal(seekEvents.length, 1);
  assert.equal(seekEvents[0].owner, 'timeline');
  assert.equal(seekEvents[0].targetTime, 1080.45);

  // After the 3.5s grace window passes, a manual scrub is still classified as owner: 'user'
  advance(4000);
  video.currentTime = 600.0;
  video.emit('seeking');
  assert.equal(seekEvents.length, 2);
  assert.equal(seekEvents[1].owner, 'user');
  assert.equal(seekEvents[1].targetTime, 600.0);
});
