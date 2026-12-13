// Top-right 2-button vertical floating stack aligned and opacity-synced with
// Netflix's native top-right flag control inside [data-uia="player"]:
//   1) Settings button (opens Chrome Side Panel)
//   2) AI Chunk toggle button (bold speech-bubble SVG, Netflix Red active glow)
// Uses ResizeObserver + 60fps 500ms settle window with 2-frame lock (0% idle CPU).

import { t } from '../core/i18n.js';

const ISOLATED_EVENTS = ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'wheel', 'contextmenu'];
const DEFAULT_SVG_SIZE = 32;
const MIN_SVG_SIZE = 26;
const MAX_SVG_SIZE = 38;
const BUTTON_PADDING_PX = 10;
const VERTICAL_GAP_BELOW_ANCHOR = 12;
const VERTICAL_GAP_BELOW_SVG = 16;
const FALLBACK_IDLE_MS = 3000;
const TRANSITION_WATCH_MS = 700;
const RESIZE_SETTLE_MS = 500;
const STABLE_FRAMES_TO_LOCK = 2;

function findPlayerRoot(cachedPlayer = null) {
  if (cachedPlayer && cachedPlayer.isConnected) return cachedPlayer;
  return (
    document.querySelector('[data-uia="player"]') ||
    document.querySelector('.watch-video--player-view') ||
    null
  );
}

function findTopRightAnchor(playerEl, cachedBtn = null) {
  if (cachedBtn && cachedBtn.isConnected) return cachedBtn;

  const scope = playerEl || document;
  const direct =
    scope.querySelector('[data-uia="control-flag"]') ||
    scope.querySelector('button[data-uia*="flag"]') ||
    scope.querySelector('.watch-video--flag-container button') ||
    scope.querySelector('.watch-video--flag-container');
  if (direct) return direct;

  if (!playerEl) return null;

  const videoCanvas = playerEl.querySelector('[data-uia="video-canvas"]');
  const buttons = playerEl.querySelectorAll('button');
  let best = null;
  let bestScore = -Infinity;

  for (const btn of buttons) {
    if (videoCanvas && videoCanvas.contains(btn)) continue;
    if (!btn.querySelector('svg')) continue;
    const r = btn.getBoundingClientRect();
    if (
      r.width >= 20 &&
      r.width <= 96 &&
      r.height >= 20 &&
      r.height <= 96 &&
      r.top >= 4 &&
      r.top <= 160 &&
      r.right >= window.innerWidth * 0.72 &&
      r.right <= window.innerWidth + 4
    ) {
      const score = r.right - r.top * 2;
      if (score > bestScore) {
        bestScore = score;
        best = btn;
      }
    }
  }

  return best;
}

function measureEffectiveOpacity(node) {
  let effectiveOpacity = 1;
  let cur = node;
  while (cur && cur.nodeType === 1) {
    const cs = window.getComputedStyle(cur);
    if (cs.display === 'none' || cs.visibility === 'hidden') {
      return 0;
    }
    const op = Number(cs.opacity);
    if (Number.isFinite(op)) {
      effectiveOpacity *= op;
    }
    if (effectiveOpacity <= 0.005) {
      return 0;
    }
    cur = cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
  }
  return effectiveOpacity;
}

function hasActiveTransform(node, stopEl = null) {
  let cur = node;
  while (cur && cur.nodeType === 1) {
    const tf = window.getComputedStyle(cur).transform;
    if (
      tf &&
      tf !== 'none' &&
      tf !== 'matrix(1, 0, 0, 1, 0, 0)' &&
      tf !== 'matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)'
    ) {
      return true;
    }
    if (cur === stopEl) break;
    cur = cur.parentElement;
  }
  return false;
}

function inspectControlAnchor(playerEl, cachedBtn = null) {
  const btn = findTopRightAnchor(playerEl, cachedBtn);
  if (!btn || typeof btn.getBoundingClientRect !== 'function') {
    return {
      found: false,
      visible: false,
      opacity: 0,
      rect: null,
      isSvgRect: false,
      svgSize: null,
      btn: null,
    };
  }

  const effectiveOpacity = measureEffectiveOpacity(btn);
  const visible = effectiveOpacity >= 0.05;
  const isHovered = typeof btn.matches === 'function' && btn.matches(':hover');
  let rect = null;
  let isSvgRect = false;
  let svgSize = null;

  const canMeasure =
    !isHovered && (effectiveOpacity >= 0.99 || !hasActiveTransform(btn, playerEl));

  if (canMeasure) {
    const vpW = document.documentElement.clientWidth || window.innerWidth;
    const btnRect = btn.getBoundingClientRect();
    const svgEl = btn.querySelector('svg');
    const svgRect =
      svgEl && typeof svgEl.getBoundingClientRect === 'function'
        ? svgEl.getBoundingClientRect()
        : null;
    const useSvg = Boolean(svgRect && svgRect.width >= 16 && svgRect.height >= 16);
    const visualRect = useSvg ? svgRect : btnRect;

    if (
      visualRect.width > 0 &&
      visualRect.height > 0 &&
      visualRect.top >= 4 &&
      visualRect.top <= 160 &&
      visualRect.right >= vpW * 0.5 &&
      visualRect.right <= vpW + 4
    ) {
      rect = visualRect;
      isSvgRect = useSvg;
      const maxDim = Math.max(visualRect.width, visualRect.height);
      if (Number.isFinite(maxDim) && maxDim >= 18) {
        svgSize = Math.max(MIN_SVG_SIZE, Math.min(MAX_SVG_SIZE, Math.round(maxDim * 0.88)));
      }
    }
  }

  return {
    found: true,
    visible,
    opacity: effectiveOpacity,
    rect,
    isSvgRect,
    svgSize,
    btn,
  };
}

function createSettingsIconSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.35');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');

  const segments = [
    ['3', '6.5', '6.3', '6.5'],
    ['10.7', '6.5', '21', '6.5'],
    ['3', '12', '13.3', '12'],
    ['17.7', '12', '21', '12'],
    ['3', '17.5', '8.3', '17.5'],
    ['12.7', '17.5', '21', '17.5'],
  ];
  for (const [x1, y1, x2, y2] of segments) {
    const l = document.createElementNS(ns, 'line');
    l.setAttribute('x1', x1);
    l.setAttribute('y1', y1);
    l.setAttribute('x2', x2);
    l.setAttribute('y2', y2);
    svg.appendChild(l);
  }

  const circles = [
    ['8.5', '6.5', '2.2'],
    ['15.5', '12', '2.2'],
    ['10.5', '17.5', '2.2'],
  ];
  for (const [cx, cy, r] of circles) {
    const c = document.createElementNS(ns, 'circle');
    c.setAttribute('cx', cx);
    c.setAttribute('cy', cy);
    c.setAttribute('r', r);
    svg.appendChild(c);
  }
  return svg;
}

/**
 * Bold speech-bubble SVG (stroke-width 2.1 + 2 inner dialogue lines) for AI Chunk toggle.
 */
function createChunkBubbleIconSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.1');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');

  const bubble = document.createElementNS(ns, 'path');
  bubble.setAttribute(
    'd',
    'M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z'
  );

  const line1 = document.createElementNS(ns, 'line');
  line1.setAttribute('x1', '8.5');
  line1.setAttribute('y1', '10.2');
  line1.setAttribute('x2', '15.5');
  line1.setAttribute('y2', '10.2');

  const line2 = document.createElementNS(ns, 'line');
  line2.setAttribute('x1', '8.5');
  line2.setAttribute('y1', '14.2');
  line2.setAttribute('x2', '13.2');
  line2.setAttribute('y2', '14.2');

  svg.append(bubble, line1, line2);
  return svg;
}

export class FloatingTrigger {
  constructor({ root, onClick, onToggleChunk, onRestorePlayerFocus = null }) {
    this._onRestorePlayerFocus = onRestorePlayerFocus;
    this._lastTriggerPos = '';
    this._lockedViewport = '';
    this._candidatePosKey = '';
    this._stableFrames = 0;
    this._settleUntil = 0;
    this._appliedSvgSize = DEFAULT_SVG_SIZE;
    this._cachedPlayer = null;
    this._cachedBtn = null;
    this._playerObserver = null;
    this._playerResizeObserver = null;
    this._hovered = false;
    this._chunkEnabled = false;
    this._appliedOpacity = -1;
    this._appliedInteractive = false;
    this._lastActivityAt = Date.now();
    this._syncRafId = 0;
    this._destroyed = false;

    // 2-button vertical stack container
    this._stack = document.createElement('div');
    this._stack.className = 'dlp-trigger-stack';

    this._trigger = document.createElement('button');
    this._trigger.type = 'button';
    this._trigger.className = 'dlp-trigger';
    const openSidePanelLabel = t('triggerOpenSidePanel', undefined, 'Open Language Player Side Panel');
    this._trigger.title = openSidePanelLabel;
    this._trigger.setAttribute('aria-label', openSidePanelLabel);
    this._svg = createSettingsIconSvg();
    this._trigger.appendChild(this._svg);

    this._chunkBtn = document.createElement('button');
    this._chunkBtn.type = 'button';
    this._chunkBtn.className = 'dlp-trigger dlp-chunk-trigger';
    this._chunkBtn.title = t('triggerChunkOff', undefined, 'AI Chunk Mode OFF (Click to enable)');
    this._chunkBtn.setAttribute('aria-label', t('triggerChunkAria', undefined, 'Toggle AI Chunk Mode'));
    this._chunkBtn.setAttribute('aria-pressed', 'false');
    this._chunkSvg = createChunkBubbleIconSvg();
    this._chunkBtn.appendChild(this._chunkSvg);

    this._stack.append(this._trigger, this._chunkBtn);

    for (const ev of ISOLATED_EVENTS) {
      this._stack.addEventListener(ev, (e) => {
        e.stopPropagation();
      });
    }

    this._stack.addEventListener('pointerenter', () => {
      this._hovered = true;
      this._lastActivityAt = Date.now();
      if (this._appliedOpacity > 0.05) {
        this._applyVisualOpacity(1, true);
      }
    });

    this._stack.addEventListener('pointerleave', () => {
      this._hovered = false;
      this._lastActivityAt = Date.now();
      this._syncOnceAndSchedule();
    });

    // Prevent floating buttons from stealing keyboard focus so Space always controls video playback
    const preventFocusSteal = (e) => {
      e.preventDefault();
    };
    this._trigger.addEventListener('mousedown', preventFocusSteal);
    this._chunkBtn.addEventListener('mousedown', preventFocusSteal);

    this._trigger.addEventListener('click', () => {
      this._trigger.blur();
      if (onClick) onClick();
      if (this._onRestorePlayerFocus) this._onRestorePlayerFocus();
    });

    this._chunkBtn.addEventListener('click', () => {
      this._chunkBtn.blur();
      if (onToggleChunk) onToggleChunk(!this._chunkEnabled);
      if (this._onRestorePlayerFocus) this._onRestorePlayerFocus();
    });

    this._onUserActivity = () => {
      this._lastActivityAt = Date.now();
      this._ensureSyncLoop();
    };

    window.addEventListener('pointermove', this._onUserActivity, { passive: true });
    window.addEventListener('pointerdown', this._onUserActivity, { passive: true });
    window.addEventListener('keydown', this._onUserActivity, { passive: true });

    root.appendChild(this._stack);
    this._ensurePlayerObserver();
    this.updateTriggerPosition({ force: true });
  }

  setChunkEnabled(enabled) {
    this._chunkEnabled = Boolean(enabled);
    this._chunkBtn.classList.toggle('is-active', this._chunkEnabled);
    this._chunkBtn.setAttribute('aria-pressed', String(this._chunkEnabled));
    this._chunkBtn.title = this._chunkEnabled
      ? t('triggerChunkOn', undefined, 'AI Chunk Mode ON (Click to disable)')
      : t('triggerChunkOff', undefined, 'AI Chunk Mode OFF (Click to enable)');
  }

  _beginResizeSettle() {
    this._lockedViewport = '';
    this._candidatePosKey = '';
    this._stableFrames = 0;
    const now = Date.now();
    this._settleUntil = Math.max(this._settleUntil, now + RESIZE_SETTLE_MS);
    this._lastActivityAt = now;
  }

  _ensurePlayerObserver() {
    const playerEl = findPlayerRoot(this._cachedPlayer);
    if (playerEl === this._cachedPlayer) return playerEl;

    if (this._playerObserver) {
      this._playerObserver.disconnect();
      this._playerObserver = null;
    }
    if (this._playerResizeObserver) {
      this._playerResizeObserver.disconnect();
      this._playerResizeObserver = null;
    }

    this._cachedPlayer = playerEl;
    this._cachedBtn = null;

    if (playerEl && typeof MutationObserver === 'function') {
      this._playerObserver = new MutationObserver(() => {
        this._lastActivityAt = Date.now();
        this.updateTriggerPosition();
      });
      this._playerObserver.observe(playerEl, {
        attributes: true,
        attributeFilter: ['class', 'style'],
        childList: true,
        subtree: true,
      });
    }

    if (playerEl && typeof ResizeObserver === 'function') {
      this._playerResizeObserver = new ResizeObserver(() => {
        this._beginResizeSettle();
        this.updateTriggerPosition();
      });
      this._playerResizeObserver.observe(playerEl);
    }
    return playerEl;
  }

  _applyIconSize(svgSize) {
    const size = Number.isFinite(svgSize)
      ? Math.max(MIN_SVG_SIZE, Math.min(MAX_SVG_SIZE, Math.round(svgSize)))
      : DEFAULT_SVG_SIZE;
    if (size === this._appliedSvgSize) return;
    this._appliedSvgSize = size;
    const btnSize = size + BUTTON_PADDING_PX;
    for (const svg of [this._svg, this._chunkSvg]) {
      svg.style.width = `${size}px`;
      svg.style.height = `${size}px`;
    }
    for (const btn of [this._trigger, this._chunkBtn]) {
      btn.style.width = `${btnSize}px`;
      btn.style.height = `${btnSize}px`;
    }
  }

  _applyVisualOpacity(opacity, interactive) {
    const clamped = Math.max(0, Math.min(1, Math.round(opacity * 1000) / 1000));
    if (Math.abs(clamped - this._appliedOpacity) >= 0.005) {
      this._appliedOpacity = clamped;
      this._stack.style.opacity = String(clamped);
    }
    const nextInteractive = Boolean(interactive);
    if (nextInteractive !== this._appliedInteractive) {
      this._appliedInteractive = nextInteractive;
      this._stack.style.pointerEvents = nextInteractive ? 'auto' : 'none';
      this._stack.classList.toggle('is-controls-visible', nextInteractive);
    }
  }

  _ensureSyncLoop() {
    if (this._destroyed || this._syncRafId) return;
    const step = () => {
      this._syncRafId = 0;
      if (this._destroyed) return;
      const keepGoing = this._syncOnce();
      if (keepGoing) {
        this._syncRafId = requestAnimationFrame(step);
      }
    };
    this._syncRafId = requestAnimationFrame(step);
  }

  _syncOnceAndSchedule() {
    if (this._syncOnce()) {
      this._ensureSyncLoop();
    }
  }

  _applyAnchorGeometry(anchor) {
    const vpW = document.documentElement.clientWidth || window.innerWidth;
    const vpH = document.documentElement.clientHeight || window.innerHeight;
    const vpKey = `${vpW}x${vpH}`;
    const now = Date.now();

    // If viewport changed since last lock, start a 500ms 60fps settle window
    if (this._lockedViewport && this._lockedViewport !== vpKey) {
      this._beginResizeSettle();
    }

    if (this._lockedViewport === vpKey && now > this._settleUntil) {
      return false; // locked -> 0% idle CPU
    }

    const rect = anchor && anchor.rect;
    if (!rect) {
      if (!this._lastTriggerPos) {
        const defaultTop = 86;
        const defaultRight = 26;
        this._lastTriggerPos = `${defaultTop}:${defaultRight}`;
        this._stack.style.top = `${defaultTop}px`;
        this._stack.style.right = `${defaultRight}px`;
      }
      return now < this._settleUntil;
    }

    if (anchor.svgSize) {
      this._applyIconSize(anchor.svgSize);
    }

    const btnSize = this._appliedSvgSize + BUTTON_PADDING_PX;
    const centerX = rect.left + rect.width / 2;
    const gapBelow = anchor.isSvgRect ? VERTICAL_GAP_BELOW_SVG : VERTICAL_GAP_BELOW_ANCHOR;
    const topPx = Math.round(rect.bottom + gapBelow);
    const rightPx = Math.max(8, Math.round(vpW - centerX - btnSize / 2));

    const posKey = `${topPx}:${rightPx}:${btnSize}`;
    if (posKey !== this._lastTriggerPos) {
      this._lastTriggerPos = posKey;
      this._stack.style.top = `${topPx}px`;
      this._stack.style.right = `${rightPx}px`;
    }

    if (posKey === this._candidatePosKey) {
      this._stableFrames += 1;
    } else {
      this._candidatePosKey = posKey;
      this._stableFrames = 1;
    }

    // Lock only after 2 consecutive identical frames AND settle window finished (or settled post-reflow)
    if (this._stableFrames >= STABLE_FRAMES_TO_LOCK && now >= this._settleUntil) {
      this._lockedViewport = vpKey;
      return false;
    }

    return true;
  }

  _syncOnce(precomputedAnchor = null) {
    const playerEl = this._ensurePlayerObserver();
    const anchor = precomputedAnchor || inspectControlAnchor(playerEl, this._cachedBtn);
    if (anchor.btn) {
      this._cachedBtn = anchor.btn;
    } else if (this._cachedBtn && !this._cachedBtn.isConnected) {
      this._cachedBtn = null;
    }

    const needsGeometrySettle = this._applyAnchorGeometry(anchor);

    if (this._hovered && this._appliedOpacity > 0.05) {
      this._applyVisualOpacity(1, true);
      return true;
    }

    if (anchor.found) {
      const targetOp = anchor.opacity <= 0.005 ? 0 : anchor.opacity;
      this._applyVisualOpacity(targetOp, targetOp >= 0.15);

      const isMidFade = targetOp > 0.005 && targetOp < 0.995;
      const recentlyActive = Date.now() - this._lastActivityAt < TRANSITION_WATCH_MS;
      return needsGeometrySettle || isMidFade || recentlyActive;
    }

    if (playerEl) {
      this._applyVisualOpacity(0, false);
      return needsGeometrySettle || Date.now() - this._lastActivityAt < TRANSITION_WATCH_MS;
    }

    const recentlyMoved = Date.now() - this._lastActivityAt < FALLBACK_IDLE_MS;
    this._applyVisualOpacity(recentlyMoved ? 1 : 0, recentlyMoved);
    return needsGeometrySettle || recentlyMoved;
  }

  updateTriggerPosition({ force = false } = {}) {
    if (force) {
      this._beginResizeSettle();
    }
    const playerEl = this._ensurePlayerObserver();
    const anchor = inspectControlAnchor(playerEl, this._cachedBtn);
    if (anchor.btn) {
      this._cachedBtn = anchor.btn;
    } else if (this._cachedBtn && !this._cachedBtn.isConnected) {
      this._cachedBtn = null;
    }

    if (this._syncOnce(anchor)) {
      this._ensureSyncLoop();
    }
  }

  destroy() {
    this._destroyed = true;
    if (this._playerObserver) {
      this._playerObserver.disconnect();
      this._playerObserver = null;
    }
    if (this._playerResizeObserver) {
      this._playerResizeObserver.disconnect();
      this._playerResizeObserver = null;
    }
    if (this._syncRafId) {
      cancelAnimationFrame(this._syncRafId);
      this._syncRafId = 0;
    }
    window.removeEventListener('pointermove', this._onUserActivity);
    window.removeEventListener('pointerdown', this._onUserActivity);
    window.removeEventListener('keydown', this._onUserActivity);
  }
}
