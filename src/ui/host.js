// Shadow DOM host manager with dynamic fullscreen reparenting.

import { getStyles } from './styles.js';

const HOST_ID = 'dlp-shadow-host';

export class ShadowHost {
  constructor() {
    this._host = null;
    this._shadow = null;
    this._root = null;
    this._onFullscreenBound = this._ensureMounted.bind(this);
  }

  mount() {
    if (this._host) {
      this._ensureMounted();
      return this._root;
    }

    const existing = document.getElementById(HOST_ID);
    if (existing) existing.remove();

    this._host = document.createElement('div');
    this._host.id = HOST_ID;
    // Inline !important styles prevent host-page CSS from overriding :host rules
    this._host.style.cssText = [
      'position: fixed !important',
      'inset: 0 !important',
      'width: 100vw !important',
      'height: 100vh !important',
      'margin: 0 !important',
      'padding: 0 !important',
      'border: 0 !important',
      'display: block !important',
      'pointer-events: none !important',
      'z-index: 2147483647 !important',
      'background: transparent !important',
    ].join(';');
    this._shadow = this._host.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = getStyles();
    this._shadow.appendChild(styleEl);

    this._root = document.createElement('div');
    this._root.className = 'dlp-root';
    this._shadow.appendChild(this._root);

    this._ensureMounted();

    document.addEventListener('fullscreenchange', this._onFullscreenBound);
    document.addEventListener('webkitfullscreenchange', this._onFullscreenBound);

    return this._root;
  }

  getMountTarget() {
    return (
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.body ||
      document.documentElement
    );
  }

  _ensureMounted() {
    if (!this._host) return;
    const target = this.getMountTarget();
    if (!target) return;
    if (this._host.parentNode !== target) {
      target.appendChild(this._host);
    }
  }

  ensureAttached() {
    this._ensureMounted();
  }

  setVisible(visible) {
    if (!this._root) return;
    this._ensureMounted();
    this._root.classList.toggle('is-visible', Boolean(visible));
  }

  getRoot() {
    return this._root;
  }

  destroy() {
    document.removeEventListener('fullscreenchange', this._onFullscreenBound);
    document.removeEventListener('webkitfullscreenchange', this._onFullscreenBound);
    if (this._host && this._host.parentNode) {
      this._host.parentNode.removeChild(this._host);
    }
    this._host = null;
    this._shadow = null;
    this._root = null;
  }
}
