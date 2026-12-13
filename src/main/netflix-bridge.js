// Netflix MAIN-world bridge (runs at document_start, world: MAIN).
// Zero network/JSON hooking: uses window.netflix Cadmium Player API directly,
// iterative DFS over state tree for timedtext URLs, serialized on-demand 'lazy'
// track resolution, preciseSeeking Proxy, and stateless Seek/Play/Pause control.

(() => {
  'use strict';

  if (window.__NLP_NETFLIX_BRIDGE_INSTALLED__) return;
  window.__NLP_NETFLIX_BRIDGE_INSTALLED__ = true;

  const PLAYER_CHANNEL = 'nlp:player-bridge';
  const SUBTITLE_CHANNEL = 'nlp:subtitle-bridge';

  const API_READY_TIMEOUT_MS = 30_000;
  const API_READY_POLL_MS = 1_000;
  const MOVIE_SYNC_TIMEOUT_MS = 5_000;
  const MOVIE_SYNC_POLL_MS = 200;
  const LAZY_URL_TIMEOUT_MS = 10_000;
  const LAZY_URL_POLL_MS = 500;
  const DFS_MAX_DEPTH = 20;

  const PRECISE_SEEKING_FLAGS = new Set([
    'preciseSeeking',
    'preciseseeking',
    'preciseseekingontwocoredevice',
  ]);

  // 1. Force preciseSeeking so Netflix Cadmium seeks to exact milliseconds rather than keyframes.
  try {
    const origApply = Function.prototype.apply;
    Function.prototype.apply = new Proxy(origApply, {
      apply(target, thisArg, args) {
        try {
          if (args && args.length >= 2) {
            const argList = args[1];
            if (
              argList &&
              typeof argList === 'object' &&
              typeof argList[0] === 'string' &&
              PRECISE_SEEKING_FLAGS.has(argList[0])
            ) {
              return true;
            }
          }
        } catch {
          // Never interfere with host function calls
        }
        return Reflect.apply(target, thisArg, args);
      },
    });
  } catch {
    // Ignore if Function.prototype.apply cannot be proxied
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function extractWatchMovieId(pathname) {
    const m = String(pathname || location.pathname || '').match(/(?:^|\/)watch\/(\d+)(?:\/|$)/i);
    return m && m[1] ? m[1] : '';
  }

  function postToIsolated(channel, payload) {
    window.postMessage(
      {
        channel,
        direction: 'to-isolated',
        pathname: location.pathname,
        ...payload,
      },
      location.origin
    );
  }

  // 2. Stateless active player & session resolution (always picks the last session ID).
  function getVideoPlayerApi() {
    try {
      return window.netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer || null;
    } catch {
      return null;
    }
  }

  function getActiveSessionInfo() {
    const videoPlayer = getVideoPlayerApi();
    if (!videoPlayer) return null;

    try {
      const sessionIds = videoPlayer.getAllPlayerSessionIds?.() || [];
      if (!Array.isArray(sessionIds) || sessionIds.length === 0) return null;

      const sessionId = sessionIds[sessionIds.length - 1];
      if (!sessionId) return null;

      const player = videoPlayer.getVideoPlayerBySessionId?.(sessionId) || null;
      if (!player) return null;

      let movieId = '';
      try {
        const raw = player.getMovieId?.();
        if (raw !== undefined && raw !== null) movieId = String(raw);
      } catch {
        // Ignore transient getMovieId error
      }

      return { sessionId, player, movieId };
    } catch {
      return null;
    }
  }

  function findActiveVideo() {
    try {
      const videos = document.querySelectorAll('video');
      let best = null;
      for (const v of videos) {
        if (v.readyState > 0 || v.currentSrc || v.src) {
          if (!v.paused) return v;
          if (!best) best = v;
        }
      }
      return best || videos[0] || null;
    } catch {
      return null;
    }
  }

  function getDurationMs(player) {
    try {
      const pDur = player?.getDuration?.();
      if (typeof pDur === 'number' && Number.isFinite(pDur) && pDur > 0) {
        return pDur;
      }
    } catch {
      // Ignore
    }
    const video = findActiveVideo();
    if (video && Number.isFinite(video.duration) && video.duration > 0) {
      return video.duration * 1000;
    }
    return null;
  }

  function clampMediaTimestampMs(ms, durationMs) {
    const safe = Number(ms);
    if (!Number.isFinite(safe)) return 0;
    const floored = Math.max(0, Math.round(safe));
    if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0) {
      return Math.min(floored, Math.floor(durationMs));
    }
    return floored;
  }

  // 3. Structural Iterative DFS over Cadmium state tree for timedtext download URLs.
  function collectTimedTextUrls(sessionId) {
    const urls = new Map();
    if (!sessionId) return urls;

    let root = null;
    try {
      root =
        window.netflix?.appContext?.state?.playerApp?.getState?.()?.videoPlayer
          ?.cadmiumPlayerRepository?.playersById?.[sessionId] || null;
    } catch {
      return urls;
    }
    if (!root || typeof root !== 'object') return urls;

    const visited = new WeakSet();
    const stack = [{ node: root, depth: 0 }];

    while (stack.length > 0) {
      const { node, depth } = stack.pop();
      if (!node || typeof node !== 'object') continue;
      if (node instanceof ArrayBuffer || ArrayBuffer.isView(node)) continue;
      if (visited.has(node)) continue;
      visited.add(node);

      try {
        if (
          node.type === 'timedtext' &&
          typeof node.trackId === 'string' &&
          Array.isArray(node.urls) &&
          node.urls.length > 0 &&
          typeof node.urls[0]?.url === 'string' &&
          !urls.has(node.trackId)
        ) {
          urls.set(node.trackId, node.urls[0].url);
        }
      } catch {
        // Ignore inaccessible getter properties
      }

      if (depth >= DFS_MAX_DEPTH) continue;

      let keys;
      try {
        keys = Object.keys(node);
      } catch {
        continue;
      }
      for (let i = 0; i < keys.length; i++) {
        let child;
        try {
          child = node[keys[i]];
        } catch {
          continue;
        }
        if (child && typeof child === 'object') {
          stack.push({ node: child, depth: depth + 1 });
        }
      }
    }

    return urls;
  }

  function normalizeTrackList(player, sessionId) {
    let rawList = [];
    try {
      rawList = player.getTimedTextTrackList?.() || [];
    } catch {
      rawList = [];
    }
    if (!Array.isArray(rawList) || rawList.length === 0) return [];

    let currentTrackId = '';
    try {
      const current = player.getTimedTextTrack?.();
      if (current && typeof current.trackId === 'string') {
        currentTrackId = current.trackId;
      }
    } catch {
      // Ignore
    }

    const urlMap = collectTimedTextUrls(sessionId);
    const tracks = [];

    for (const track of rawList) {
      if (!track || typeof track !== 'object') continue;
      if (!track.bcp47) continue;
      if (track.isNoneTrack) continue;
      if (track.isForcedNarrative) continue;
      if (track.isImageBased) continue;

      const bcp47 = String(track.bcp47).trim();
      const isClosedCaptions = track.rawTrackType === 'CLOSEDCAPTIONS';
      const language = isClosedCaptions ? `${bcp47.toLowerCase()}-cc` : bcp47.toLowerCase();
      const displayName = String(track.displayName || bcp47).trim();
      const label = isClosedCaptions ? `${displayName} [CC]` : displayName;
      const trackId = String(track.trackId || '');
      const url = (trackId && urlMap.get(trackId)) || 'lazy';

      tracks.push({
        trackId,
        bcp47,
        language,
        label,
        url,
        forced: false,
        default: Boolean(currentTrackId && trackId === currentTrackId),
        isSDH: isClosedCaptions,
        extension: 'nfimsc',
      });
    }

    return tracks;
  }

  async function waitForMatchingSession(expectedMovieId, timeoutMs = MOVIE_SYNC_TIMEOUT_MS) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() <= deadline) {
      const info = getActiveSessionInfo();
      if (info) {
        if (!expectedMovieId || !info.movieId || info.movieId === expectedMovieId) {
          let list = [];
          try {
            list = info.player.getTimedTextTrackList?.() || [];
          } catch {
            list = [];
          }
          if (Array.isArray(list) && list.length > 0) {
            return info;
          }
        }
      }
      await sleep(MOVIE_SYNC_POLL_MS);
    }
    return getActiveSessionInfo();
  }

  // 4. Serialized on-demand 'lazy' URL resolver queue (prevents setTimedTextTrack races).
  let lazyResolveQueue = Promise.resolve();

  function enqueueLazyResolve(msg) {
    lazyResolveQueue = lazyResolveQueue
      .catch(() => {})
      .then(() => executeLazyResolve(msg));
  }

  async function executeLazyResolve(msg) {
    const { requestId, trackId, language, expectedMovieId } = msg;
    const reply = (payload) => {
      postToIsolated(SUBTITLE_CHANNEL, {
        type: 'lazy-url-result',
        requestId,
        trackId,
        language,
        ...payload,
      });
    };

    const startSession = getActiveSessionInfo();
    if (!startSession) {
      reply({ ok: false, error: 'no-active-session' });
      return;
    }

    const urlMovieId = expectedMovieId || extractWatchMovieId(location.pathname);
    if (urlMovieId && startSession.movieId && startSession.movieId !== urlMovieId) {
      reply({ ok: false, error: 'episode-changed' });
      return;
    }

    let rawList = [];
    try {
      rawList = startSession.player.getTimedTextTrackList?.() || [];
    } catch {
      rawList = [];
    }

    const targetTrack = rawList.find((t) => {
      if (!t || t.isNoneTrack || t.isForcedNarrative || t.isImageBased || !t.bcp47) return false;
      if (trackId && String(t.trackId || '') === String(trackId)) return true;
      if (!trackId && language) {
        const isCC = t.rawTrackType === 'CLOSEDCAPTIONS';
        const normLang = isCC ? `${String(t.bcp47).toLowerCase()}-cc` : String(t.bcp47).toLowerCase();
        return normLang === String(language).toLowerCase();
      }
      return false;
    });

    if (!targetTrack) {
      reply({ ok: false, error: 'track-not-found' });
      return;
    }

    const resolvedTrackId = String(targetTrack.trackId || '');

    // Fast path: URL already populated in Cadmium state tree
    const existingUrl = collectTimedTextUrls(startSession.sessionId).get(resolvedTrackId);
    if (existingUrl) {
      reply({
        ok: true,
        url: existingUrl,
        trackId: resolvedTrackId,
        movieId: startSession.movieId,
      });
      return;
    }

    let previousTrack = null;
    try {
      previousTrack = startSession.player.getTimedTextTrack?.() || null;
    } catch {
      previousTrack = null;
    }

    let foundUrl = null;
    let failureReason = '';

    try {
      await Promise.resolve(startSession.player.setTimedTextTrack?.(targetTrack));

      const deadline = Date.now() + LAZY_URL_TIMEOUT_MS;
      while (Date.now() <= deadline) {
        const current = getActiveSessionInfo();
        if (
          !current ||
          current.sessionId !== startSession.sessionId ||
          (startSession.movieId && current.movieId && current.movieId !== startSession.movieId)
        ) {
          failureReason = 'episode-changed';
          break;
        }

        const urlMap = collectTimedTextUrls(startSession.sessionId);
        const candidate = urlMap.get(resolvedTrackId);
        if (candidate) {
          foundUrl = candidate;
          break;
        }
        await sleep(LAZY_URL_POLL_MS);
      }

      if (!foundUrl && !failureReason) {
        failureReason = 'lazy-url-timeout';
      }
    } catch (err) {
      failureReason = String(err && err.message ? err.message : err);
    } finally {
      // Restore previousTrack ONLY if the session & episode have not changed mid-flight.
      try {
        const after = getActiveSessionInfo();
        const sameSession =
          after &&
          after.sessionId === startSession.sessionId &&
          (!startSession.movieId || !after.movieId || after.movieId === startSession.movieId);
        if (sameSession && previousTrack) {
          await Promise.resolve(after.player.setTimedTextTrack?.(previousTrack));
        }
      } catch {
        // Ignore restore errors
      }
    }

    if (foundUrl) {
      reply({
        ok: true,
        url: foundUrl,
        trackId: resolvedTrackId,
        movieId: startSession.movieId,
      });
    } else {
      reply({
        ok: false,
        error: failureReason || 'lazy-url-unavailable',
        movieId: startSession.movieId,
      });
    }
  }

  // 5. Subtitle message handler (get-tracks, resolve-lazy-url)
  async function handleSubtitleMessage(msg) {
    if (msg.type === 'get-tracks') {
      const { requestId, expectedMovieId } = msg;
      const targetMovieId = expectedMovieId || extractWatchMovieId(location.pathname);

      const session = await waitForMatchingSession(targetMovieId, MOVIE_SYNC_TIMEOUT_MS);
      if (!session) {
        postToIsolated(SUBTITLE_CHANNEL, {
          type: 'tracks-data',
          requestId,
          ok: false,
          movieId: '',
          tracks: [],
          error: 'no-active-session',
        });
        return;
      }

      const tracks = normalizeTrackList(session.player, session.sessionId);
      postToIsolated(SUBTITLE_CHANNEL, {
        type: 'tracks-data',
        requestId,
        ok: true,
        sessionId: session.sessionId,
        movieId: session.movieId,
        tracks,
      });
      return;
    }

    if (msg.type === 'resolve-lazy-url') {
      enqueueLazyResolve(msg);
    }
  }

  // 6. Player control message handler (query-ready, seek, pause, resume)
  async function handlePlayerMessage(msg) {
    if (msg.type === 'query-ready') {
      const { requestId } = msg;
      const deadline = Date.now() + API_READY_TIMEOUT_MS;
      while (Date.now() <= deadline) {
        const info = getActiveSessionInfo();
        if (info) {
          postToIsolated(PLAYER_CHANNEL, {
            type: 'ready',
            requestId,
            enabled: true,
            sessionId: info.sessionId,
            movieId: info.movieId,
          });
          return;
        }
        await sleep(API_READY_POLL_MS);
      }
      postToIsolated(PLAYER_CHANNEL, {
        type: 'ready',
        requestId,
        enabled: false,
      });
      return;
    }

    if (msg.type !== 'command') return;

    const { requestId, command } = msg;
    const reply = (ok, extra = {}) => {
      postToIsolated(PLAYER_CHANNEL, {
        type: 'command-result',
        requestId,
        command,
        ok,
        ...extra,
      });
    };

    const session = getActiveSessionInfo();
    if (!session) {
      if (command === 'pause' || command === 'resume') {
        const video = findActiveVideo();
        if (video) {
          try {
            if (command === 'pause' && typeof video.pause === 'function') {
              video.pause();
              reply(true, { fallback: 'video' });
              return;
            }
            if (command === 'resume' && typeof video.play === 'function') {
              await Promise.resolve(video.play());
              reply(true, { fallback: 'video' });
              return;
            }
          } catch {
            // Fall through to error reply
          }
        }
      }
      reply(false, {
        error: command === 'seek' ? 'seek-cancelled' : 'no-active-session',
        reason: 'no-active-session',
      });
      return;
    }

    const { player } = session;

    try {
      if (command === 'seek') {
        if (typeof player.seek !== 'function') {
          reply(false, { error: 'seek-cancelled', reason: 'seek-unavailable' });
          return;
        }
        const timeSec = Number(msg.time);
        if (!Number.isFinite(timeSec) || timeSec < 0) {
          reply(false, { error: 'seek-cancelled', reason: 'invalid-time' });
          return;
        }

        const durationMs = getDurationMs(player);
        const clampedMs = clampMediaTimestampMs(timeSec * 1000, durationMs);

        await Promise.resolve(player.seek(clampedMs));
        reply(true, {
          targetMs: clampedMs,
          targetTime: clampedMs / 1000,
          movieId: session.movieId,
        });
      } else if (command === 'pause') {
        try {
          if (typeof player.pause !== 'function') throw new Error('pause-unavailable');
          await Promise.resolve(player.pause());
          reply(true, { movieId: session.movieId });
        } catch (pauseErr) {
          const video = findActiveVideo();
          if (video && typeof video.pause === 'function') {
            video.pause();
            reply(true, { movieId: session.movieId, fallback: 'video' });
            return;
          }
          throw pauseErr;
        }
      } else if (command === 'resume') {
        try {
          if (typeof player.play !== 'function') throw new Error('play-unavailable');
          await Promise.resolve(player.play());
          reply(true, { movieId: session.movieId });
        } catch (playErr) {
          const video = findActiveVideo();
          if (video && typeof video.play === 'function') {
            await Promise.resolve(video.play());
            reply(true, { movieId: session.movieId, fallback: 'video' });
            return;
          }
          throw playErr;
        }
      } else {
        reply(false, { error: 'unknown-command' });
      }
    } catch (err) {
      const reason = String(err && err.message ? err.message : err);
      reply(false, {
        error: command === 'seek' ? 'seek-cancelled' : reason,
        reason,
      });
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (event.origin !== location.origin) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.direction !== 'to-main') return;

    if (msg.channel === SUBTITLE_CHANNEL) {
      handleSubtitleMessage(msg);
    } else if (msg.channel === PLAYER_CHANNEL) {
      handlePlayerMessage(msg);
    }
  });
})();
