// Scoped Shadow DOM stylesheet — Dark Charcoal + Netflix Red modern UI.

export function getStyles() {
  return `
    :host {
      all: initial;
      position: fixed;
      inset: 0;
      z-index: 2147483640;
      pointer-events: none;
      color-scheme: dark;
      font-family: -apple-system, BlinkMacSystemFont, "Pretendard", "Segoe UI", Roboto, "Noto Sans KR", sans-serif;
      --bg-base: #111315;
      --bg-surface: #181b1f;
      --bg-elevated: #20242b;
      --bg-hover: #262b33;
      --border: #2a2f36;
      --border-strong: #373e47;
      --accent: #e50914;
      --accent-bright: #ff4b55;
      --accent-soft: rgba(229, 9, 20, 0.16);
      --accent-border: rgba(255, 75, 85, 0.5);
      --text-primary: #f3f4f6;
      --text-secondary: #9ca3af;
      --text-muted: #6b7280;
      --danger: #fb923c;
      --danger-soft: rgba(251, 146, 60, 0.14);
      --warn: #fbbf24;
    }

    *, *::before, *::after {
      box-sizing: border-box;
    }

    .dlp-root {
      position: fixed;
      inset: 0;
      pointer-events: none;
      display: none;
    }

    .dlp-root.is-visible {
      display: block;
    }

    .dlp-root.is-disabled .dlp-trigger-stack,
    .dlp-root.is-disabled .dlp-trigger,
    .dlp-root.is-disabled .dlp-chunk-popup,
    .dlp-root.is-disabled .dlp-drawer,
    .dlp-root.is-disabled .dlp-overlay-container {
      display: none !important;
    }

    /* ============ Top-right 2-Button Vertical Floating Stack ============ */
    /* Aligned below Netflix native flag icon: settings + AI chunk speech-bubble toggle */
    .dlp-trigger-stack {
      position: fixed;
      top: 86px;
      right: 26px;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
      pointer-events: none;
      opacity: 0;
      z-index: 30;
    }

    .dlp-trigger {
      position: relative;
      width: 42px;
      height: 42px;
      border-radius: 10px;
      border: 1px solid transparent;
      background: transparent;
      color: #ffffff;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      filter: drop-shadow(0 1px 4px rgba(0, 0, 0, 0.78));
      transition: transform 160ms ease, color 160ms ease, background-color 160ms ease, border-color 160ms ease, box-shadow 160ms ease;
      padding: 0;
    }

    .dlp-trigger-stack.is-controls-visible .dlp-trigger:hover,
    .dlp-trigger:focus-visible,
    .dlp-trigger.is-open {
      transform: scale(1.08);
      outline: none;
    }

    .dlp-trigger.is-open {
      color: var(--accent-bright);
    }

    .dlp-chunk-trigger.is-active {
      color: var(--accent-bright);
      background: rgba(229, 9, 20, 0.22);
      border-color: var(--accent-border);
      box-shadow: 0 0 12px rgba(229, 9, 20, 0.45);
    }

    .dlp-trigger svg {
      width: 32px;
      height: 32px;
      display: block;
    }

    /* ============ Transient Sync Feedback Toast ============ */
    .dlp-toast {
      position: fixed;
      top: 24px;
      left: 50%;
      transform: translateX(-50%) translateY(-6px);
      background: rgba(17, 19, 21, 0.9);
      border: 1px solid var(--accent-border);
      color: var(--accent-bright);
      font-size: 12.5px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      padding: 6px 14px;
      border-radius: 8px;
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
      pointer-events: none;
      opacity: 0;
      transition: opacity 150ms ease, transform 150ms ease;
      z-index: 35;
      white-space: nowrap;
    }

    .dlp-toast.is-visible {
      opacity: 1;
      transform: translateX(-50%) translateY(0);
    }

    /* ============ Custom Dual Subtitle Overlay ============ */
    .dlp-overlay-container {
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 10;
      overflow: hidden;
    }

    .dlp-sub-layer {
      position: fixed;
      left: 50%;
      transform: translateX(-50%);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      text-align: center;
      pointer-events: none;
      max-width: 88vw;
      transition: opacity 100ms ease;
      user-select: none;
    }

    .dlp-sub-layer.is-hidden {
      display: none;
    }

    /* Draw drag box via ::before pseudo-element so entering/exiting drag mode adds ZERO padding/border layout shift! */
    .dlp-sub-layer.is-draggable {
      pointer-events: auto;
      cursor: ns-resize;
      z-index: 25;
      touch-action: none;
    }

    .dlp-sub-layer.is-draggable::before {
      content: "";
      position: absolute;
      inset: -8px -14px;
      border-radius: 10px;
      border: 1.5px dashed var(--accent-bright);
      background: rgba(17, 19, 21, 0.65);
      backdrop-filter: blur(6px);
      -webkit-backdrop-filter: blur(6px);
      z-index: -1;
      pointer-events: auto;
    }

    .dlp-drag-badge {
      display: none;
      position: absolute;
      bottom: calc(100% + 14px);
      left: 50%;
      transform: translateX(-50%);
      font-size: 11px;
      font-weight: 600;
      color: var(--accent-bright);
      background: rgba(17, 19, 21, 0.92);
      border: 1px solid var(--accent-border);
      padding: 2px 8px;
      border-radius: 999px;
      letter-spacing: 0.02em;
      white-space: nowrap;
      pointer-events: none;
    }

    .dlp-sub-layer.is-draggable .dlp-drag-badge {
      display: inline-block;
    }

    .dlp-sub-text {
      line-height: 1.38;
      border-radius: 6px;
      transition: background-color 120ms ease;
      word-break: keep-all;
      overflow-wrap: anywhere;
    }

    .dlp-sub-text.is-single {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 90vw;
    }

    .dlp-sub-text.is-multi {
      white-space: pre-wrap;
      max-width: 82vw;
    }

    /* ============ AI Chunk Interactive Overlay & Left-Click Replay ============ */
    .dlp-sub-layer.is-replay-clickable .dlp-sub-text {
      pointer-events: auto;
      cursor: pointer;
    }

    .dlp-sub-layer.is-chunk-interactive {
      pointer-events: auto;
      cursor: pointer;
      z-index: 20;
    }

    /* Invisible extended hover cushion pauses playback before line advances away */
    .dlp-sub-layer.is-chunk-interactive::after {
      content: "";
      position: absolute;
      inset: -18px -28px;
      z-index: -1;
      pointer-events: auto;
    }

    .dlp-tok {
      border-radius: 0;
      transition: background-color 110ms ease, text-decoration-color 110ms ease;
    }

    .dlp-tok.is-chunk-member {
      text-decoration: underline;
      text-decoration-style: dotted;
      text-decoration-color: rgba(255, 75, 85, 0.72);
      text-underline-offset: 5px;
      text-decoration-thickness: 2.2px;
      cursor: pointer;
    }

    .dlp-tok.is-hover-active {
      background-color: rgba(229, 9, 20, 0.24);
      border-radius: 4px;
      text-decoration: underline;
      text-decoration-style: solid;
      text-decoration-color: var(--accent-bright);
      text-underline-offset: 5px;
      text-decoration-thickness: 2.5px;
    }

    .dlp-tok.is-hover-active.is-chunk-join-left {
      border-top-left-radius: 0;
      border-bottom-left-radius: 0;
    }

    .dlp-tok.is-hover-active.is-chunk-join-right {
      border-top-right-radius: 0;
      border-bottom-right-radius: 0;
    }

    .dlp-tok.is-word-hover {
      background-color: rgba(255, 75, 85, 0.22);
      border-radius: 3px;
      box-shadow: 0 0 0 1px rgba(255, 75, 85, 0.45);
    }

    /* ============ Rhythm & Prosody Visualization (Zero-Reflow Transform Only) ============ */
    .dlp-sub-layer.is-rhythm-clickable {
      pointer-events: auto;
      cursor: pointer;
      z-index: 20;
    }

    .dlp-sub-layer.is-rhythm-clickable .dlp-sub-text {
      pointer-events: auto;
      cursor: pointer;
    }

    /* Lightweight inline-block word span (no permanent will-change or ::before layer bloat) */
    .dlp-tok.is-rhythm-word {
      display: inline-block;
      line-height: normal;
      transform-origin: center 65%;
      border-radius: 4px;
      transition:
        background-color var(--dlp-rhythm-transition-ms, 95ms) ease-out,
        opacity var(--dlp-rhythm-transition-ms, 95ms) ease-out,
        transform var(--dlp-rhythm-transition-ms, 95ms) cubic-bezier(0.22, 1, 0.36, 1),
        color var(--dlp-rhythm-transition-ms, 95ms) ease;
    }

    .dlp-sub-layer.is-rhythm-active .dlp-tok.is-rhythm-word.is-stress-unstressed:not(.is-hover-active):not(.is-word-hover) {
      opacity: var(--dlp-rhythm-unstressed-opacity, 0.62);
    }

    /* Unified borderless Netflix Red highlight matching chunk hover (minus the solid underline) */
    .dlp-sub-layer.is-rhythm-active .dlp-tok.is-rhythm-word.is-stress-primary.is-active-beat:not(.is-hover-active):not(.is-word-hover) {
      background-color: rgba(229, 9, 20, var(--dlp-rhythm-box-alpha, 0.26));
    }

    .dlp-sub-layer.is-rhythm-active .dlp-tok.is-rhythm-word.is-stress-secondary.is-active-beat:not(.is-hover-active):not(.is-word-hover) {
      background-color: rgba(229, 9, 20, var(--dlp-rhythm-box-alpha-secondary, 0.16));
    }

    /* Mode C micro-pulse: strictly GPU transform: scale() on the single active word — zero reflow */
    .dlp-sub-layer.is-rhythm-active.is-rhythm-pulse:not(.is-rhythm-hover-paused) .dlp-tok.is-rhythm-word.is-stress-primary.is-active-beat:not(.is-hover-active):not(.is-word-hover) {
      transform: scale(var(--dlp-rhythm-scale, 1.05));
    }

    .dlp-sub-layer.is-rhythm-active.is-rhythm-pulse:not(.is-rhythm-hover-paused) .dlp-tok.is-rhythm-word.is-stress-secondary.is-active-beat:not(.is-hover-active):not(.is-word-hover) {
      transform: scale(var(--dlp-rhythm-scale-secondary, 1.0275));
    }

    /* Pause pulse cleanly and revert to exact inline box while hovering a chunk so multi-word joins have zero notch */
    .dlp-sub-layer.is-rhythm-hover-paused .dlp-tok.is-rhythm-word.is-active-beat {
      transform: none;
    }

    .dlp-tok.is-rhythm-word.is-hover-active {
      display: inline;
      transform: none;
    }

    /* ============ Chunk Hover Speech-Bubble Popup (Netflix Red Theme) ============ */
    .dlp-chunk-popup {
      position: fixed;
      z-index: 45;
      display: none;
      flex-direction: column;
      pointer-events: auto;
      user-select: text;
    }

    .dlp-chunk-popup.is-visible {
      display: flex;
    }

    .dlp-chunk-popup-card {
      width: max-content;
      min-width: 260px;
      max-width: 360px;
      background: #14171b;
      border: 1px solid rgba(255, 75, 85, 0.48);
      border-radius: 11px;
      padding: 10px 12px;
      box-shadow: 0 14px 32px rgba(0, 0, 0, 0.68), 0 0 0 1px rgba(229, 9, 20, 0.1);
      display: flex;
      flex-direction: column;
      gap: 8px;
      color: var(--text-primary);
    }

    .dlp-chunk-popup-tail {
      position: relative;
      height: 10px;
      margin-top: -1px;
      width: 18px;
      pointer-events: none;
    }

    .dlp-chunk-popup.is-below .dlp-chunk-popup-tail {
      display: none;
    }

    .dlp-chunk-popup-tail-svg {
      display: block;
    }

    .dlp-chunk-popup-bridge {
      width: 100%;
      height: 14px;
      margin-top: -10px;
      pointer-events: auto;
    }

    .dlp-chunk-head {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .dlp-chunk-term {
      font-size: 14px;
      font-weight: 700;
      color: var(--accent-bright);
      letter-spacing: -0.01em;
      line-height: 1.25;
    }

    .dlp-chunk-meaning {
      font-size: 12px;
      line-height: 1.4;
      color: #d1d5db;
    }

    .dlp-chunk-meaning.is-muted {
      color: var(--text-secondary);
    }

    .dlp-chunk-meaning.is-loading {
      font-style: italic;
    }

    .dlp-chunk-rows {
      display: flex;
      flex-direction: column;
      gap: 5px;
      padding-top: 8px;
      border-top: 1px solid rgba(255, 255, 255, 0.08);
    }

    .dlp-chunk-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      min-width: 0;
      padding: 4px 5px 4px 9px;
      border-radius: 7px;
      background: rgba(255, 255, 255, 0.04);
      border: none;
    }

    .dlp-chunk-row:first-child {
      background: rgba(229, 9, 20, 0.11);
    }

    .dlp-chunk-row-term {
      font-size: 12.5px;
      font-weight: 650;
      color: var(--text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
      flex: 1;
    }

    .dlp-chunk-row-actions {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }

    .dlp-chunk-action-btn {
      height: 24px;
      padding: 0 8px;
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(255, 255, 255, 0.04);
      color: #e5e7eb;
      font-size: 11px;
      font-weight: 600;
      font-family: inherit;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
    }

    .dlp-chunk-action-btn:hover {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-bright);
    }

    .dlp-chunk-means-btn svg {
      width: 12.5px;
      height: 12.5px;
      display: block;
      flex-shrink: 0;
    }

    .dlp-chunk-img-btn {
      width: 26px;
      padding: 0;
    }

    .dlp-chunk-img-btn svg {
      width: 13.5px;
      height: 13.5px;
      display: block;
    }

    /* ============ Right Slide-in Drawer ============ */
    .dlp-drawer {
      position: fixed;
      top: 0;
      right: 0;
      bottom: 0;
      width: 372px;
      max-width: calc(100vw - 16px);
      background: var(--bg-base);
      border-left: 1px solid var(--border);
      color: var(--text-primary);
      display: flex;
      flex-direction: column;
      transform: translateX(100%);
      transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
      pointer-events: none;
      box-shadow: -12px 0 36px rgba(0, 0, 0, 0.55);
      z-index: 40;
      overscroll-behavior: contain;
    }

    .dlp-drawer.is-open {
      transform: translateX(0);
      pointer-events: auto;
    }

    .dlp-drawer-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 14px 16px 12px;
      border-bottom: 1px solid var(--border);
      background: var(--bg-surface);
      flex-shrink: 0;
    }

    .dlp-drawer-brand {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13.5px;
      font-weight: 650;
      letter-spacing: -0.01em;
      color: var(--text-primary);
    }

    .dlp-brand-dot {
      width: 8px;
      height: 8px;
      border-radius: 999px;
      background: var(--accent-bright);
      box-shadow: 0 0 8px rgba(229, 9, 20, 0.72);
    }

    .dlp-close-btn {
      width: 28px;
      height: 28px;
      border-radius: 8px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      font-size: 18px;
      line-height: 1;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
    }

    .dlp-close-btn:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
      border-color: var(--border);
    }

    /* ============ Tab Navigation ============ */
    .dlp-tabs {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 4px;
      padding: 8px 12px;
      background: var(--bg-surface);
      border-bottom: 1px solid var(--border);
      flex-shrink: 0;
    }

    .dlp-tab-btn {
      height: 32px;
      border: 1px solid transparent;
      border-radius: 8px;
      background: transparent;
      color: var(--text-secondary);
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
      transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
    }

    .dlp-tab-btn:hover {
      color: var(--text-primary);
      background: var(--bg-hover);
    }

    .dlp-tab-btn.is-active {
      color: var(--accent-bright);
      background: var(--accent-soft);
      border-color: var(--accent-border);
    }

    /* ============ Tab Panels ============ */
    .dlp-drawer-body {
      flex: 1;
      min-height: 0;
      position: relative;
      display: flex;
      flex-direction: column;
    }

    .dlp-panel {
      display: none;
      flex: 1;
      min-height: 0;
      flex-direction: column;
      overflow: hidden;
    }

    .dlp-panel.is-active {
      display: flex;
    }

    .dlp-scroll {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
      scrollbar-width: thin;
      scrollbar-color: var(--border-strong) transparent;
    }

    .dlp-scroll::-webkit-scrollbar {
      width: 6px;
    }

    .dlp-scroll::-webkit-scrollbar-thumb {
      background: var(--border-strong);
      border-radius: 999px;
    }

    /* ============ [Subtitles] Tab ============ */
    .dlp-sub-toolbar {
      display: flex;
      flex-direction: column;
      gap: 7px;
      padding: 10px 12px;
      border-bottom: 1px solid var(--border);
      background: var(--bg-base);
      flex-shrink: 0;
    }

    .dlp-sub-toolbar-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .dlp-status-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      font-weight: 500;
      color: var(--text-secondary);
      background: var(--bg-surface);
      border: 1px solid var(--border);
      padding: 4px 9px;
      border-radius: 8px;
      max-width: 220px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .dlp-sync-bar {
      display: none;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 5px 9px;
      border-radius: 8px;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      font-size: 11.5px;
      color: var(--accent-bright);
    }

    .dlp-sync-bar.is-visible {
      display: flex;
    }

    .dlp-sync-bar-text {
      font-variant-numeric: tabular-nums;
      font-weight: 600;
    }

    .dlp-sync-reset-btn {
      border: 1px solid var(--accent-border);
      background: rgba(17, 19, 21, 0.55);
      color: var(--accent-bright);
      border-radius: 6px;
      padding: 2px 8px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      transition: background-color 140ms ease;
    }

    .dlp-sync-reset-btn:hover {
      background: rgba(17, 19, 21, 0.85);
    }

    .dlp-status-dot {
      width: 6px;
      height: 6px;
      border-radius: 999px;
      background: var(--text-muted);
      flex-shrink: 0;
    }

    .dlp-status-dot.is-ok {
      background: var(--accent-bright);
    }

    .dlp-status-dot.is-est {
      background: var(--warn);
    }

    .dlp-status-dot.is-loading {
      background: var(--accent);
      animation: dlp-pulse 1.1s infinite ease-in-out;
    }

    @keyframes dlp-pulse {
      0%, 100% { opacity: 0.35; }
      50% { opacity: 1; }
    }

    .dlp-mini-toggle {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      font-weight: 500;
      color: var(--text-secondary);
      background: var(--bg-surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 4px 8px;
      cursor: pointer;
      transition: border-color 140ms ease, color 140ms ease, background-color 140ms ease;
      white-space: nowrap;
    }

    .dlp-mini-toggle.is-on {
      color: var(--accent-bright);
      border-color: var(--accent-border);
      background: var(--accent-soft);
    }

    .dlp-cue-list {
      padding: 8px 12px 24px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .dlp-cue-row {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid transparent;
      background: transparent;
      text-align: left;
      width: 100%;
      color: var(--text-primary);
      transition: background-color 140ms ease, border-color 140ms ease;
    }

    .dlp-cue-row:hover {
      background: var(--bg-surface);
      border-color: var(--border);
    }

    /* Matches .dlp-tab-btn.is-active design consistently (clean 8px radius, uniform 1px mint border, no extra left bar) */
    .dlp-cue-row.is-active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
    }

    .dlp-cue-main {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      flex: 1;
      min-width: 0;
      border: none;
      background: transparent;
      padding: 0;
      margin: 0;
      text-align: left;
      color: inherit;
      cursor: pointer;
      font: inherit;
    }

    .dlp-cue-sync-btn {
      flex-shrink: 0;
      align-self: center;
      height: 24px;
      padding: 0 7px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--bg-surface);
      color: var(--text-secondary);
      font-size: 10.5px;
      font-weight: 600;
      cursor: pointer;
      opacity: 0;
      transition: opacity 140ms ease, background-color 140ms ease, border-color 140ms ease, color 140ms ease;
    }

    .dlp-cue-row:hover .dlp-cue-sync-btn,
    .dlp-cue-row.is-active .dlp-cue-sync-btn,
    .dlp-cue-sync-btn:focus-visible {
      opacity: 1;
    }

    .dlp-cue-sync-btn:hover {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-bright);
    }

    .dlp-cue-row.is-active .dlp-cue-sync-btn {
      border-color: var(--accent-border);
      color: var(--accent-bright);
      background: rgba(17, 19, 21, 0.45);
    }

    .dlp-cue-row.is-active .dlp-cue-sync-btn:hover {
      background: var(--accent-soft);
    }

    .dlp-section-heading {
      font-size: 11px;
      font-weight: 650;
      letter-spacing: 0.04em;
      color: var(--text-muted);
      padding: 2px 2px 0;
      text-transform: uppercase;
    }

    .dlp-cue-time {
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      color: var(--text-muted);
      padding-top: 2px;
      min-width: 38px;
      flex-shrink: 0;
    }

    .dlp-cue-row.is-active .dlp-cue-time {
      color: var(--accent-bright);
      font-weight: 600;
    }

    .dlp-cue-texts {
      display: flex;
      flex-direction: column;
      gap: 3px;
      min-width: 0;
      flex: 1;
    }

    .dlp-cue-primary {
      font-size: 13px;
      line-height: 1.42;
      color: var(--text-primary);
      white-space: pre-wrap;
      word-break: keep-all;
    }

    .dlp-cue-secondary {
      font-size: 11.5px;
      line-height: 1.38;
      color: var(--text-secondary);
      white-space: pre-wrap;
      word-break: keep-all;
    }

    .dlp-empty {
      padding: 40px 20px;
      text-align: center;
      color: var(--text-secondary);
      font-size: 12.5px;
      line-height: 1.6;
    }

    /* ============ [Settings] & [Hotkeys] Cards ============ */
    .dlp-section-list {
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .dlp-card {
      background: var(--bg-surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 13px 14px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .dlp-card-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding-bottom: 9px;
      border-bottom: 1px solid var(--border);
    }

    .dlp-card-title {
      font-size: 13.5px;
      font-weight: 650;
      color: var(--text-primary);
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .dlp-card-tag {
      font-size: 10.5px;
      font-weight: 600;
      color: var(--accent-bright);
      background: var(--accent-soft);
      padding: 2px 6px;
      border-radius: 5px;
    }

    .dlp-switch-wrap {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      cursor: pointer;
      user-select: none;
    }

    .dlp-switch-label {
      font-size: 11.5px;
      color: var(--text-secondary);
      font-weight: 500;
    }

    .dlp-switch {
      position: relative;
      width: 34px;
      height: 19px;
      border-radius: 999px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-strong);
      cursor: pointer;
      padding: 0;
      transition: background-color 160ms ease, border-color 160ms ease;
      flex-shrink: 0;
    }

    .dlp-switch::after {
      content: "";
      position: absolute;
      top: 2px;
      left: 2px;
      width: 13px;
      height: 13px;
      border-radius: 999px;
      background: var(--text-secondary);
      transition: transform 160ms ease, background-color 160ms ease;
    }

    .dlp-switch[aria-checked="true"] {
      background: var(--accent);
      border-color: var(--accent-bright);
    }

    .dlp-switch[aria-checked="true"]::after {
      transform: translateX(15px);
      background: #ffffff;
    }

    .dlp-field {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .dlp-field-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .dlp-field-label {
      font-size: 12px;
      color: var(--text-secondary);
      font-weight: 500;
    }

    .dlp-field-val {
      font-size: 11.5px;
      font-variant-numeric: tabular-nums;
      color: var(--accent-bright);
      font-weight: 600;
    }

    .dlp-select {
      width: 100%;
      height: 34px;
      background: var(--bg-elevated);
      color: var(--text-primary);
      border: 1px solid var(--border-strong);
      border-radius: 8px;
      padding: 0 10px;
      font-size: 12.5px;
      outline: none;
      cursor: pointer;
    }

    .dlp-select:focus {
      border-color: var(--accent-bright);
    }

    .dlp-range {
      width: 100%;
      height: 5px;
      accent-color: var(--accent);
      cursor: pointer;
      margin: 2px 0;
    }

    .dlp-btn {
      height: 30px;
      padding: 0 10px;
      border-radius: 8px;
      border: 1px solid var(--border-strong);
      background: var(--bg-elevated);
      color: var(--text-primary);
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
    }

    .dlp-btn:hover {
      background: var(--bg-hover);
    }

    .dlp-btn.is-active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-bright);
    }

    .dlp-color-row {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .dlp-color-picker {
      width: 34px;
      height: 30px;
      padding: 2px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-strong);
      border-radius: 7px;
      cursor: pointer;
    }

    .dlp-hex-input {
      flex: 1;
      height: 30px;
      background: var(--bg-elevated);
      color: var(--text-primary);
      border: 1px solid var(--border-strong);
      border-radius: 7px;
      padding: 0 10px;
      font-size: 12px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      outline: none;
    }

    .dlp-hex-input:focus {
      border-color: var(--accent-bright);
    }

    .dlp-segmented {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: 4px;
      background: var(--bg-base);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 3px;
    }

    .dlp-segmented.dlp-segmented-3 {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }

    .dlp-seg-btn {
      height: 28px;
      min-width: 0;
      padding: 0 6px;
      border: 1px solid transparent;
      border-radius: 6px;
      background: transparent;
      color: var(--text-secondary);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      transition: all 140ms ease;
    }

    .dlp-seg-btn:hover:not(.is-active) {
      background: var(--bg-hover);
      color: var(--text-primary);
    }

    .dlp-seg-btn.is-active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-bright);
      font-weight: 600;
    }

    .dlp-seg-btn.is-active:hover {
      background: rgba(229, 9, 20, 0.24);
    }

    .dlp-hidden-note {
      font-size: 11px;
      color: var(--text-muted);
      margin-top: -4px;
    }

    /* ============ [Hotkeys] Tab ============ */
    .dlp-hotkey-card {
      background: var(--bg-surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 13px 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .dlp-hotkey-card.is-recording {
      border-color: var(--accent-bright);
      box-shadow: 0 0 0 2px rgba(229, 9, 20, 0.25);
    }

    .dlp-hotkey-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }

    .dlp-hotkey-info {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .dlp-key-badge {
      min-width: 38px;
      height: 34px;
      padding: 0 10px;
      border-radius: 8px;
      background: var(--bg-base);
      border: 1px solid var(--border-strong);
      color: var(--accent-bright);
      font-size: 14px;
      font-weight: 700;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      box-shadow: inset 0 -2px 0 rgba(0, 0, 0, 0.35);
    }

    .dlp-hotkey-name {
      font-size: 13px;
      font-weight: 600;
      color: var(--text-primary);
    }

    .dlp-hotkey-code {
      font-size: 11px;
      color: var(--text-muted);
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }

    .dlp-hotkey-actions {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .dlp-hotkey-actions .dlp-btn {
      flex: 1;
    }

    .dlp-hotkey-error {
      font-size: 11.5px;
      color: var(--danger);
      background: var(--danger-soft);
      border: 1px solid rgba(251, 146, 60, 0.32);
      border-radius: 7px;
      padding: 6px 9px;
      display: none;
    }

    .dlp-hotkey-error.is-visible {
      display: block;
    }

    .dlp-tip-box {
      font-size: 11.5px;
      line-height: 1.55;
      color: var(--text-secondary);
      background: var(--bg-surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 11px 12px;
    }

    .dlp-tip-box strong {
      color: var(--text-primary);
    }

    /* ============ Rewatch Cached Chunk Confirmation Mini-Modal ============ */
    .dlp-cache-prompt-backdrop {
      position: fixed;
      inset: 0;
      z-index: 60;
      display: none;
      align-items: center;
      justify-content: center;
      padding: 16px;
      background: rgba(11, 13, 16, 0.56);
      backdrop-filter: blur(4px);
      -webkit-backdrop-filter: blur(4px);
      pointer-events: none;
    }

    .dlp-cache-prompt-backdrop.is-visible {
      display: flex;
      pointer-events: auto;
    }

    .dlp-cache-prompt-card {
      width: min(350px, calc(100vw - 32px));
      padding: 16px 18px 14px;
      border-radius: 12px;
      background: rgba(24, 27, 31, 0.96);
      border: 1px solid var(--border-strong);
      box-shadow: 0 18px 44px rgba(0, 0, 0, 0.62);
      display: flex;
      flex-direction: column;
      gap: 12px;
      color: var(--text-primary);
      font-family: -apple-system, BlinkMacSystemFont, "Pretendard", "Segoe UI", Roboto, "Noto Sans KR", sans-serif;
    }

    .dlp-cache-prompt-header {
      display: flex;
      align-items: center;
      gap: 7px;
    }

    .dlp-cache-prompt-icon {
      width: 15px;
      height: 15px;
      color: var(--accent-bright);
      flex-shrink: 0;
    }

    .dlp-cache-prompt-title {
      font-size: 13.5px;
      font-weight: 650;
      letter-spacing: -0.01em;
      color: var(--text-primary);
    }

    .dlp-cache-prompt-body {
      margin: 0;
      font-size: 12.5px;
      line-height: 1.55;
      color: var(--text-secondary);
      white-space: pre-line;
      word-break: keep-all;
    }

    .dlp-cache-prompt-actions {
      display: flex;
      flex-direction: column;
      gap: 7px;
    }

    .dlp-cache-prompt-sub-actions {
      display: flex;
      align-items: center;
      gap: 7px;
    }

    .dlp-cache-prompt-btn {
      flex: 1;
      height: 32px;
      padding: 0 12px;
      border-radius: 8px;
      border: 1px solid var(--border-strong);
      background: var(--bg-elevated);
      color: var(--text-primary);
      font-family: inherit;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
    }

    .dlp-cache-prompt-btn.is-full {
      flex: none;
      width: 100%;
    }

    .dlp-cache-prompt-btn:hover {
      background: var(--bg-hover);
      border-color: var(--text-muted);
    }

    .dlp-cache-prompt-btn.is-primary {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-bright);
    }

    .dlp-cache-prompt-btn.is-primary:hover {
      background: rgba(229, 9, 20, 0.24);
      border-color: var(--accent-bright);
    }

    .dlp-cache-prompt-check {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-size: 11.5px;
      color: var(--text-muted);
      cursor: pointer;
      user-select: none;
      padding-top: 2px;
    }

    .dlp-cache-prompt-check:hover {
      color: var(--text-secondary);
    }

    .dlp-cache-prompt-checkbox {
      width: 13px;
      height: 13px;
      margin: 0;
      accent-color: var(--accent);
      cursor: pointer;
      flex-shrink: 0;
    }

    .dlp-cache-prompt-hint {
      margin: -4px 0 0;
      font-size: 11px;
      line-height: 1.45;
      color: var(--text-muted);
    }
  `;
}
