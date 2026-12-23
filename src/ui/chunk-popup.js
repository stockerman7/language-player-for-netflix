// Shadow DOM SVG speech-bubble hover popup for AI Chunks & Opt+Hover single-word lookups.
// Pure DOM API (Trusted Types safe).

import { buildGoogleSearchUrl } from '../core/chunk-engine.js';
import { t } from '../core/i18n.js';

const ISOLATED_EVENTS = ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'wheel', 'contextmenu'];
const EDGE_MARGIN_PX = 12;
const TAIL_WIDTH = 18;
const TAIL_HEIGHT = 10;
const BRIDGE_GAP_PX = 14;

export function buildEnglishSearchUrl(term, mode = 'means') {
  return buildGoogleSearchUrl(term, mode);
}

function createBubbleTailSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'dlp-chunk-popup-tail-svg');
  svg.setAttribute('viewBox', '0 0 18 10');
  svg.setAttribute('width', String(TAIL_WIDTH));
  svg.setAttribute('height', String(TAIL_HEIGHT));
  svg.setAttribute('aria-hidden', 'true');

  // Seamless fill matching dark card background (#14171b)
  const fill = document.createElementNS(ns, 'polygon');
  fill.setAttribute('points', '1,0 17,0 9,9');
  fill.setAttribute('fill', '#14171b');

  // Netflix Red chevron stroke matching card border
  const stroke = document.createElementNS(ns, 'polyline');
  stroke.setAttribute('points', '1,0.5 9,8.8 17,0.5');
  stroke.setAttribute('fill', 'none');
  stroke.setAttribute('stroke', 'rgba(255, 75, 85, 0.48)');
  stroke.setAttribute('stroke-width', '1.15');
  stroke.setAttribute('stroke-linejoin', 'round');

  svg.append(fill, stroke);
  return svg;
}

function createHelpCircleIconSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const circle = document.createElementNS(ns, 'circle');
  circle.setAttribute('cx', '12');
  circle.setAttribute('cy', '12');
  circle.setAttribute('r', '9.5');

  const q = document.createElementNS(ns, 'path');
  q.setAttribute('d', 'M9.3 9.2a2.8 2.8 0 0 1 5.4.9c0 1.8-2.7 2.4-2.7 3.7');

  const dot = document.createElementNS(ns, 'circle');
  dot.setAttribute('cx', '12');
  dot.setAttribute('cy', '17.2');
  dot.setAttribute('r', '0.7');
  dot.setAttribute('fill', 'currentColor');

  svg.append(circle, q, dot);
  return svg;
}

function createImageIconSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const rect = document.createElementNS(ns, 'rect');
  rect.setAttribute('x', '3');
  rect.setAttribute('y', '4');
  rect.setAttribute('width', '18');
  rect.setAttribute('height', '16');
  rect.setAttribute('rx', '2');

  const circle = document.createElementNS(ns, 'circle');
  circle.setAttribute('cx', '8.5');
  circle.setAttribute('cy', '9.5');
  circle.setAttribute('r', '1.5');

  const poly = document.createElementNS(ns, 'polyline');
  poly.setAttribute('points', '21 15 16 10 5 20');

  svg.append(rect, circle, poly);
  return svg;
}

export class ChunkHoverPopup {
  constructor({ root, onOpenSearch, onPointerEnter, onPointerLeave }) {
    this._onOpenSearch = onOpenSearch;
    this._onPointerEnter = onPointerEnter;
    this._onPointerLeave = onPointerLeave;
    this._pointerInside = false;
    this._visible = false;
    this._lastAnchorRect = null;

    this._el = document.createElement('div');
    this._el.className = 'dlp-chunk-popup';
    this._el.setAttribute('role', 'tooltip');
    this._el.setAttribute('aria-label', t('popupAria', undefined, 'Chunk meaning and lookup popup'));

    this._card = document.createElement('div');
    this._card.className = 'dlp-chunk-popup-card';

    this._head = document.createElement('div');
    this._head.className = 'dlp-chunk-head';
    this._termEl = document.createElement('div');
    this._termEl.className = 'dlp-chunk-term';
    this._meaningEl = document.createElement('div');
    this._meaningEl.className = 'dlp-chunk-meaning';
    this._head.append(this._termEl, this._meaningEl);

    this._rowsEl = document.createElement('div');
    this._rowsEl.className = 'dlp-chunk-rows';

    this._card.append(this._head, this._rowsEl);

    this._tailWrap = document.createElement('div');
    this._tailWrap.className = 'dlp-chunk-popup-tail';
    this._tailWrap.appendChild(createBubbleTailSvg());

    // 14px transparent hover bridge prevents premature dismiss while sliding cursor to popup
    this._bridge = document.createElement('div');
    this._bridge.className = 'dlp-chunk-popup-bridge';

    this._el.append(this._card, this._tailWrap, this._bridge);

    for (const ev of ISOLATED_EVENTS) {
      this._el.addEventListener(ev, (e) => {
        e.stopPropagation();
      });
    }

    this._el.addEventListener('pointerenter', () => {
      this._pointerInside = true;
      if (this._onPointerEnter) this._onPointerEnter();
    });

    this._el.addEventListener('pointerleave', () => {
      this._pointerInside = false;
      if (this._onPointerLeave) this._onPointerLeave();
    });

    root.appendChild(this._el);
  }

  isVisible() {
    return this._visible;
  }

  isPointerInside() {
    return this._pointerInside;
  }

  showLoading(word, anchorRect) {
    const cleanWord = String(word || '').trim();
    this._head.style.display = '';
    this._rowsEl.style.borderTop = '';
    this._rowsEl.style.paddingTop = '';
    this._termEl.textContent = cleanWord;
    this._meaningEl.textContent = t('popupLoadingMeaning', undefined, 'Looking up meaning...');
    this._meaningEl.classList.add('is-muted', 'is-loading');
    this._renderSearchRows(cleanWord ? [cleanWord] : []);
    this._openAt(anchorRect);
  }

  /**
   * Compact single-row Google lookup fallback (matches Disney+ v1.3.5 / LingFlower):
   * hides the definition header so no localized error text or stray divider appears,
   * while keeping instant English "means" and Google Image lookup buttons available.
   */
  showWordFallback(word, anchorRect) {
    const cleanWord = String(word || '').trim();
    if (!cleanWord) {
      this.hide();
      return;
    }
    this._head.style.display = 'none';
    this._rowsEl.style.borderTop = 'none';
    this._rowsEl.style.paddingTop = '0';
    this._termEl.textContent = cleanWord;
    this._meaningEl.textContent = '';
    this._meaningEl.classList.remove('is-loading', 'is-muted');
    this._renderSearchRows([cleanWord]);
    this._openAt(anchorRect);
  }

  showError(word, _message, anchorRect) {
    this.showWordFallback(word, anchorRect);
  }

  showChunk(chunk, anchorRect) {
    if (!chunk) {
      this.hide();
      return;
    }

    const baseForm = String(chunk.baseForm || chunk.surface || '').trim();
    const meaningEn = String(chunk.meaningEn || '').trim();
    const subChunks = Array.isArray(chunk.subChunks) ? chunk.subChunks : [];

    if (!meaningEn) {
      this.showWordFallback(baseForm, anchorRect);
      return;
    }

    this._head.style.display = '';
    this._rowsEl.style.borderTop = '';
    this._rowsEl.style.paddingTop = '';
    this._termEl.textContent = baseForm;
    this._meaningEl.textContent = meaningEn;
    this._meaningEl.classList.remove('is-muted', 'is-loading');

    // Multi-level search list (max 3 rows: baseForm + up to 2 subChunks)
    const terms = [];
    const seen = new Set();
    for (const item of [baseForm, ...subChunks]) {
      const clean = String(item || '').trim();
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      terms.push(clean);
      if (terms.length >= 3) break;
    }

    this._renderSearchRows(terms);
    this._openAt(anchorRect);
  }

  _renderSearchRows(terms) {
    this._rowsEl.textContent = '';
    if (Array.isArray(terms) && terms.length > 0) {
      this._rowsEl.style.display = 'flex';
      for (const term of terms) {
        const row = document.createElement('div');
        row.className = 'dlp-chunk-row';

        const label = document.createElement('span');
        label.className = 'dlp-chunk-row-term';
        label.textContent = term;
        label.title = term;

        const actions = document.createElement('div');
        actions.className = 'dlp-chunk-row-actions';

        const meansBtn = document.createElement('button');
        meansBtn.type = 'button';
        meansBtn.className = 'dlp-chunk-action-btn dlp-chunk-means-btn';
        const meansText = document.createElement('span');
        meansText.textContent = 'means';
        meansBtn.append(createHelpCircleIconSvg(), meansText);
        meansBtn.title = t('popupMeansTitle', [term], `Google English meaning search: "${term} means"`);
        meansBtn.setAttribute('aria-label', t('popupMeansAria', [term], `Search English meaning for ${term}`));
        meansBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (this._onOpenSearch) {
            this._onOpenSearch({
              term,
              mode: 'means',
              url: buildEnglishSearchUrl(term, 'means'),
            });
          }
        });

        const imgBtn = document.createElement('button');
        imgBtn.type = 'button';
        imgBtn.className = 'dlp-chunk-action-btn dlp-chunk-img-btn';
        imgBtn.title = t('popupImageTitle', [term], `Google English image search: "${term}"`);
        imgBtn.setAttribute('aria-label', t('popupImageAria', [term], `Search images for ${term}`));
        imgBtn.appendChild(createImageIconSvg());
        imgBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (this._onOpenSearch) {
            this._onOpenSearch({
              term,
              mode: 'image',
              url: buildEnglishSearchUrl(term, 'image'),
            });
          }
        });

        actions.append(meansBtn, imgBtn);
        row.append(label, actions);
        this._rowsEl.appendChild(row);
      }
    } else {
      this._rowsEl.style.display = 'none';
    }
  }

  _openAt(anchorRect) {
    const rect = anchorRect || this._lastAnchorRect;
    if (!rect) return;
    this._lastAnchorRect = rect;
    this._visible = true;
    this._el.classList.add('is-visible');

    const vpW = document.documentElement.clientWidth || window.innerWidth || 1280;
    const vpH = document.documentElement.clientHeight || window.innerHeight || 720;

    // Measure card dimensions while visible
    const cardRect = this._card.getBoundingClientRect();
    const cardW = cardRect.width || 280;
    const cardH = cardRect.height || 100;

    const anchorCenterX = rect.left + rect.width / 2;
    const leftPx = Math.max(
      EDGE_MARGIN_PX,
      Math.min(vpW - cardW - EDGE_MARGIN_PX, Math.round(anchorCenterX - cardW / 2))
    );

    const totalHeight = cardH + BRIDGE_GAP_PX;
    let topPx = Math.round(rect.top - totalHeight);
    if (topPx < EDGE_MARGIN_PX) {
      // Fallback below subtitle if subtitle is near the very top edge
      topPx = Math.min(vpH - cardH - EDGE_MARGIN_PX, Math.round(rect.bottom + 10));
      this._el.classList.add('is-below');
    } else {
      this._el.classList.remove('is-below');
    }

    const tailX = Math.max(
      14,
      Math.min(cardW - 14, Math.round(anchorCenterX - leftPx))
    );

    this._el.style.left = `${leftPx}px`;
    this._el.style.top = `${topPx}px`;
    this._tailWrap.style.left = `${tailX - TAIL_WIDTH / 2}px`;
  }

  hide() {
    if (!this._visible) return;
    this._visible = false;
    this._pointerInside = false;
    this._el.classList.remove('is-visible', 'is-below');
  }

  destroy() {
    this.hide();
    if (this._el && this._el.parentNode) {
      this._el.parentNode.removeChild(this._el);
    }
  }
}
