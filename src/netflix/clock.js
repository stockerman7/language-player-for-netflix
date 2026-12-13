// Netflix playback clock & seek controller (ISOLATED World).
// Drop-in interface compatible with ContentClock:
// - Read-only <video> observation (currentTime, paused, seeking, duration) — NEVER writes to <video>
// - Routes Seek / Play / Pause exclusively to MAIN World netflix-bridge (Cadmium API)
// - 2-slot serialized seek queue (activeSeek + pendingSeek)
// - 10s seek watchdog + immediate seek-cancelled recovery
// - 1s <video> replacement resilience & user-seek detection

const PLAYER_CHANNEL = 'nlp:player-bridge';
const VIDEO_POLL_MS = 1000;
const SETTLE_POLL_MS = 50;
const STABLE_NON_TRANSITION_MS = 100;
const SETTLE_FALLBACK_MS = 3500;
const EXTENSION_SEEK_GRACE_MS = 3500;
const SEEK_TIMEOUT_MS = 10_000;

export class NetflixClock {
  constructor(options = {}) {
    this._win = options.windowRef || (typeof window !== 'undefined' ? window : null);
    this._doc = options.documentRef || (typeof document !== 'undefined' ? document : null);
    this._now = options.now || (() => Date.now());
    this._setInterval = options.setInterval || ((fn, ms) => setInterval(fn, ms));
    this._clearInterval = options.clearInterval || ((id) => clearInterval(id));
    this._setTimeout = options.setTimeout || ((fn, ms) => setTimeout(fn, ms));
    this._clearTimeout = options.clearTimeout || ((id) => clearTimeout(id));
    this._getPathname =
      options.getPathname || (() => (this._win && this._win.location ? this._win.location.pathname : ''));
    this._getOrigin =
      options.getOrigin || (() => (this._win && this._win.location ? this._win.location.origin : ''));
    this._postMessage =
      options.postMessage ||
      ((msg) => {
        if (this._win && typeof this._win.postMessage === 'function') {
          this._win.postMessage(msg, this._getOrigin());
        }
      });

    this._video = null;
    this._videoListeners = [];
    this._videoPollTimer = null;

    this._netflixReady = false;
    this._sessionId = null;
    this._movieId = null;
    this._lastObservedTime = null;
    this._lastObservedAt = 0;

    // 2-slot serialized seek queue: activeSeek + pendingSeek
    this._activeSeek = null;
    this._pendingSeek = null;
    this._lastExtensionSeek = { targetTime: null, initialTime: null, at: 0 };
    this._requestSeq = 0;

    this._listeners = new Set();
    this._userSeekListeners = new Set();
    this._videoChangeListeners = new Set();
    this._boundOnMessage = this._onMessage.bind(this);
    this._started = false;
  }

  start() {
    if (this._started) return;
    this._started = true;
    if (this._win && typeof this._win.addEventListener === 'function') {
      this._win.addEventListener('message', this._boundOnMessage);
    }
    this._detectAndBindVideo();
    this._videoPollTimer = this._setInterval(() => this._detectAndBindVideo(), VIDEO_POLL_MS);
    this.requestSync();
  }

  destroy() {
    if (!this._started) return;
    this._started = false;
    if (this._win && typeof this._win.removeEventListener === 'function') {
      this._win.removeEventListener('message', this._boundOnMessage);
    }
    if (this._videoPollTimer) {
      this._clearInterval(this._videoPollTimer);
      this._videoPollTimer = null;
    }
    this._unbindVideo();
    this._cancelAllSeeks('destroyed');
    this._listeners.clear();
    this._userSeekListeners.clear();
    this._videoChangeListeners.clear();
  }

  requestSync() {
    const requestId = `nlp-ready-${++this._requestSeq}`;
    this._postMessage({
      channel: PLAYER_CHANNEL,
      direction: 'to-main',
      type: 'query-ready',
      requestId,
      pathname: this._getPathname(),
    });
  }

  getVideo() {
    return this._video;
  }

  getSnapshot() {
    const time = this.getTime();
    const duration =
      this._video && Number.isFinite(this._video.duration) && this._video.duration > 0
        ? this._video.duration
        : null;
    return {
      time,
      duration,
      rawTime: time,
      videoId: this._movieId,
      paused: this.isPaused(),
      seeking: this.isSeeking(),
      state: this.isSeeking() ? 'SEEKING' : this.isPaused() ? 'PAUSED' : 'PLAYING',
      sampledAt: this._now(),
      hasSession: this._netflixReady,
      interpolatedTime: time,
      activeSeekTarget: this._activeSeek ? this._activeSeek.targetTime : null,
      pendingSeekTarget: this._pendingSeek ? this._pendingSeek.targetTime : null,
    };
  }

  /**
   * Read-only canonical playback time in seconds directly from <video>.currentTime.
   */
  getTime() {
    if (this._video && Number.isFinite(this._video.currentTime)) {
      return this._video.currentTime;
    }
    return 0;
  }

  /**
   * Netflix subtitle timestamps match <video>.currentTime directly (offset = 0).
   */
  getContentToRawOffset() {
    return 0;
  }

  isPaused() {
    if (this._video && typeof this._video.paused === 'boolean') {
      return this._video.paused;
    }
    return true;
  }

  isSeeking() {
    return Boolean(this._video && this._video.seeking);
  }

  onUpdate(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  onUserSeek(fn) {
    this._userSeekListeners.add(fn);
    return () => this._userSeekListeners.delete(fn);
  }

  onVideoChange(fn) {
    this._videoChangeListeners.add(fn);
    return () => this._videoChangeListeners.delete(fn);
  }

  /**
   * Enqueue a subtitle seek into the 2-slot serialized queue (activeSeek + pendingSeek).
   * Clamps targetTime to [0, video.duration] and routes to MAIN World netflixPlayer.seek(ms).
   */
  seek(targetTime, options = {}) {
    const rawTarget = Number(targetTime);
    if (!Number.isFinite(rawTarget)) {
      return Promise.resolve({ status: 'failed', targetTime: 0, reason: 'invalid-time' });
    }

    let clampedTarget = Math.max(0, rawTarget);
    if (this._video && Number.isFinite(this._video.duration) && this._video.duration > 0) {
      clampedTarget = Math.min(clampedTarget, this._video.duration);
    }

    const resume =
      typeof options.resume === 'boolean' ? options.resume : !this.isPaused();

    return new Promise((resolve) => {
      const job = {
        requestId: `nlp-seek-${++this._requestSeq}`,
        targetTime: clampedTarget,
        resume,
        cueId: options.cueId || null,
        startedAt: 0,
        acceptedAt: 0,
        accepted: false,
        initialTime: this.getTime(),
        sawTransition: false,
        stableSince: null,
        settleTimer: null,
        timeoutTimer: null,
        resolve,
      };

      if (this._activeSeek) {
        if (this._pendingSeek) {
          const prev = this._pendingSeek;
          this._pendingSeek = null;
          prev.resolve({
            status: 'superseded',
            targetTime: prev.targetTime,
            landedTime: this.getTime(),
          });
        }
        this._pendingSeek = job;
        return;
      }

      this._startSeekJob(job);
    });
  }

  pause() {
    const requestId = `nlp-pause-${++this._requestSeq}`;
    this._postMessage({
      channel: PLAYER_CHANNEL,
      direction: 'to-main',
      type: 'command',
      command: 'pause',
      requestId,
      pathname: this._getPathname(),
    });
  }

  /**
   * Resume playback via Netflix Cadmium API with immediate-resolve guard
   * if <video> is already playing (prevents hang per spec §4.3 (3)).
   */
  resume() {
    const video = this._video;
    const requestId = `nlp-resume-${++this._requestSeq}`;

    return new Promise((resolve) => {
      let settled = false;
      let fallbackTimer = null;

      const finish = () => {
        if (settled) return;
        settled = true;
        if (fallbackTimer) {
          this._clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
        if (video && typeof video.removeEventListener === 'function') {
          video.removeEventListener('play', finish);
          video.removeEventListener('playing', finish);
        }
        resolve();
      };

      if (video && typeof video.addEventListener === 'function') {
        video.addEventListener('play', finish);
        video.addEventListener('playing', finish);
      }

      this._postMessage({
        channel: PLAYER_CHANNEL,
        direction: 'to-main',
        type: 'command',
        command: 'resume',
        requestId,
        pathname: this._getPathname(),
      });

      // Guard: if already playing, DOM play/playing will not re-fire -> resolve immediately
      if (!video || !video.paused) {
        finish();
        return;
      }

      fallbackTimer = this._setTimeout(finish, 3000);
    });
  }

  /**
   * Direct ingestion helper (also used by unit tests).
   */
  ingestBridgeMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ready') {
      this._netflixReady = Boolean(msg.enabled);
      if (msg.sessionId) this._sessionId = msg.sessionId;
      if (msg.movieId) this._movieId = String(msg.movieId);
      this._emitUpdate();
    } else if (msg.type === 'command-result') {
      this._handleCommandResult(msg);
    } else if (msg.type === 'seek-cancelled') {
      this._handleSeekCancelled(msg);
    } else if (msg.type === 'user-seek') {
      this._handleUserSeek(msg);
    }
  }

  _onMessage(event) {
    if (this._win && event.source !== this._win) return;
    if (this._getOrigin() && event.origin !== this._getOrigin()) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.channel !== PLAYER_CHANNEL || msg.direction !== 'to-isolated') return;
    this.ingestBridgeMessage(msg);
  }

  _startSeekJob(job) {
    this._activeSeek = job;
    job.startedAt = this._now();
    job.initialTime = this.getTime();
    this._lastExtensionSeek = {
      targetTime: job.targetTime,
      initialTime: job.initialTime,
      at: job.startedAt,
    };

    job.timeoutTimer = this._setTimeout(() => {
      if (this._activeSeek !== job) return;
      this._finishActiveSeek({
        status: 'timeout',
        targetTime: job.targetTime,
        landedTime: this.getTime(),
      });
    }, SEEK_TIMEOUT_MS);

    this._postMessage({
      channel: PLAYER_CHANNEL,
      direction: 'to-main',
      type: 'command',
      command: 'seek',
      requestId: job.requestId,
      time: job.targetTime,
      resume: job.resume,
      pathname: this._getPathname(),
    });
  }

  _handleCommandResult(msg) {
    const job = this._activeSeek;
    if (!job || msg.requestId !== job.requestId) return;

    if (!msg.ok) {
      const isCancelled = msg.error === 'seek-cancelled' || msg.error === 'superseded-by-user';
      this._finishActiveSeek({
        status: isCancelled ? 'cancelled' : 'failed',
        targetTime: job.targetTime,
        landedTime: this.getTime(),
        reason: msg.reason || msg.error || 'command-rejected',
      });
      return;
    }

    if (msg.movieId) {
      this._movieId = String(msg.movieId);
    }
    job.accepted = true;
    job.acceptedAt = this._now();

    if (this._activeSeek === job) {
      job.settleTimer = this._setInterval(() => this._evaluateSettlement(), SETTLE_POLL_MS);
      this._evaluateSettlement();
    }
  }

  _handleSeekCancelled(msg) {
    const job = this._activeSeek;
    if (!job) return;
    this._finishActiveSeek({
      status: 'cancelled',
      targetTime: job.targetTime,
      landedTime: this.getTime(),
      reason: (msg && msg.reason) || 'seek-cancelled',
    });
  }

  _evaluateSettlement() {
    const job = this._activeSeek;
    if (!job || !job.accepted) return;

    const now = this._now();
    const transitioning = this.isSeeking();

    if (transitioning) {
      job.sawTransition = true;
      job.stableSince = null;
      return;
    }

    if (job.stableSince === null) {
      job.stableSince = now;
      return;
    }

    if (now - job.stableSince < STABLE_NON_TRANSITION_MS) {
      return;
    }

    const currentTime = this.getTime();
    const nearTarget = Math.abs(currentTime - job.targetTime) < 0.35;
    const deltaFromInitial = currentTime - job.initialTime;
    const targetDelta = job.targetTime - job.initialTime;
    // Prevent normal forward playback (+0.1s) during a reverse seek from falsely triggering settled
    const movedTowardTarget =
      Math.abs(targetDelta) <= 0.35
        ? Math.abs(deltaFromInitial) > 0.05
        : targetDelta > 0
          ? deltaFromInitial > 0.05 &&
            currentTime >= job.initialTime + Math.min(0.5, targetDelta * 0.5)
          : deltaFromInitial < -0.05;
    const fallbackElapsed = now - job.acceptedAt >= SETTLE_FALLBACK_MS;
    const transitionedNearTarget =
      job.sawTransition && Math.abs(currentTime - job.targetTime) < 2.0;

    if (nearTarget || movedTowardTarget || transitionedNearTarget || fallbackElapsed) {
      this._finishActiveSeek({
        status: 'settled',
        targetTime: job.targetTime,
        landedTime: currentTime,
      });
    }
  }

  _finishActiveSeek(result) {
    const job = this._activeSeek;
    if (!job) return;
    this._activeSeek = null;

    if (job.settleTimer) {
      this._clearInterval(job.settleTimer);
      job.settleTimer = null;
    }
    if (job.timeoutTimer) {
      this._clearTimeout(job.timeoutTimer);
      job.timeoutTimer = null;
    }

    const finishedAt = this._now();
    this._lastObservedTime = this.getTime();
    this._lastObservedAt = finishedAt;
    if (result && result.status !== 'cancelled') {
      this._lastExtensionSeek = {
        targetTime: job.targetTime,
        initialTime: job.initialTime,
        at: finishedAt,
      };
    }

    job.resolve(result);

    if (this._pendingSeek && result.status !== 'cancelled') {
      const nextJob = this._pendingSeek;
      this._pendingSeek = null;
      this._startSeekJob(nextJob);
    }
  }

  _handleUserSeek(msg) {
    this._cancelAllSeeks('user-seek');
    for (const fn of this._userSeekListeners) {
      try {
        fn(msg);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  _cancelAllSeeks(reason) {
    if (this._pendingSeek) {
      const pending = this._pendingSeek;
      this._pendingSeek = null;
      pending.resolve({
        status: 'cancelled',
        targetTime: pending.targetTime,
        landedTime: this.getTime(),
        reason,
      });
    }
    if (this._activeSeek) {
      const active = this._activeSeek;
      this._activeSeek = null;
      if (active.settleTimer) this._clearInterval(active.settleTimer);
      if (active.timeoutTimer) this._clearTimeout(active.timeoutTimer);
      active.resolve({
        status: 'cancelled',
        targetTime: active.targetTime,
        landedTime: this.getTime(),
        reason,
      });
    }
  }

  _findBestVideo() {
    if (!this._doc || typeof this._doc.querySelectorAll !== 'function') return null;
    const videos = this._doc.querySelectorAll('video');
    let best = null;
    for (const video of videos) {
      const connected = video.isConnected !== false;
      if (!connected) continue;
      if (video.readyState > 0 || video.currentSrc || video.src) {
        best = video;
        if (!video.paused) return video;
      }
    }
    return best || (videos[0] && videos[0].isConnected !== false ? videos[0] : null);
  }

  _detectAndBindVideo() {
    const nextVideo = this._findBestVideo();
    if (nextVideo === this._video) return;

    this._unbindVideo();
    this._cancelAllSeeks('video-replaced');
    this._video = nextVideo;
    this._lastObservedTime = nextVideo && Number.isFinite(nextVideo.currentTime) ? nextVideo.currentTime : null;
    this._lastObservedAt = this._now();

    if (nextVideo && typeof nextVideo.addEventListener === 'function') {
      const onPause = () => this._emitUpdate();
      const onPlay = () => this._emitUpdate();
      const onSeeking = () => {
        if (this._activeSeek) {
          this._activeSeek.sawTransition = true;
          this._activeSeek.stableSince = null;
        } else {
          const now = this._now();
          const cur = this.getTime();
          const lastExt = this._lastExtensionSeek;
          const withinExtGrace =
            lastExt && lastExt.at > 0 && now - lastExt.at < EXTENSION_SEEK_GRACE_MS;

          if (withinExtGrace) {
            // Delayed start of our own seek while currentTime is still at initialTime -> ignore
            if (
              typeof lastExt.initialTime === 'number' &&
              Math.abs(cur - lastExt.initialTime) <= 1.5
            ) {
              this._emitUpdate();
              return;
            }
            // Cadmium 2-phase preciseSeeking / MSE settle near target -> emit as 'timeline' (not 'user')
            // so bookmark clip tracker keeps running on target landing while cancelling far user scrubs
            this._handleUserSeek({ owner: 'timeline', targetTime: cur });
          } else {
            this._handleUserSeek({ owner: 'user', targetTime: cur });
          }
        }
        this._emitUpdate();
      };
      const onSeeked = () => {
        if (this._activeSeek && this._activeSeek.accepted) {
          this._evaluateSettlement();
        }
        this._lastObservedTime = this.getTime();
        this._lastObservedAt = this._now();
        this._emitUpdate();
      };
      const onTimeUpdate = () => {
        const now = this._now();
        const cur = this.getTime();
        if (
          !this._activeSeek &&
          !this._pendingSeek &&
          this._lastObservedTime !== null &&
          this._lastObservedAt > 0
        ) {
          const elapsedSec = Math.max(0, (now - this._lastObservedAt) / 1000);
          const rate = Number.isFinite(nextVideo.playbackRate) ? Math.abs(nextVideo.playbackRate) : 1;
          const delta = cur - this._lastObservedTime;
          if (delta < -0.5 || delta > elapsedSec * rate + 1.5) {
            this._handleUserSeek({ owner: 'timeline', targetTime: cur });
          }
        }
        this._lastObservedTime = cur;
        this._lastObservedAt = now;
      };

      const bindings = [
        ['pause', onPause],
        ['play', onPlay],
        ['seeking', onSeeking],
        ['seeked', onSeeked],
        ['timeupdate', onTimeUpdate],
      ];
      for (const [ev, handler] of bindings) {
        nextVideo.addEventListener(ev, handler);
        this._videoListeners.push([ev, handler]);
      }
    }

    for (const fn of this._videoChangeListeners) {
      try {
        fn(this._video);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  _unbindVideo() {
    if (this._video && typeof this._video.removeEventListener === 'function') {
      for (const [ev, handler] of this._videoListeners) {
        this._video.removeEventListener(ev, handler);
      }
    }
    this._videoListeners = [];
    this._video = null;
  }

  _emitUpdate() {
    const snap = this.getSnapshot();
    for (const fn of this._listeners) {
      try {
        fn(snap);
      } catch {
        // Isolate subscriber errors
      }
    }
  }
}

export { NetflixClock as ContentClock };
