// Auto-releases focus from pointer-activated Side Panel controls (buttons, switches,
// checkboxes, dropdowns, sliders) so playback hotkeys work immediately without clicking
// empty space, while preserving keyboard navigation (Tab / Enter / Arrow keys) and text inputs.

const CLICK_BLUR_SELECTOR =
  'button, input[type="checkbox"], input[type="radio"], input[type="button"], input[type="range"]';
const CHANGE_BLUR_SELECTOR =
  'select, input[type="checkbox"], input[type="radio"], input[type="range"], input[type="color"]';
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta']);

function matchControl(target, selector) {
  if (!target || typeof target !== 'object') return null;
  if (typeof target.closest === 'function') return target.closest(selector);
  if (target.parentElement && typeof target.parentElement.closest === 'function') {
    return target.parentElement.closest(selector);
  }
  return null;
}

function isRangeInput(el) {
  return (
    Boolean(el) &&
    String(el.tagName || '').toUpperCase() === 'INPUT' &&
    String(el.type || '').toLowerCase() === 'range'
  );
}

function blurIfActive(doc, el) {
  if (!el || doc.activeElement !== el || typeof el.blur !== 'function') return;
  try {
    el.blur();
  } catch {
    // Ignore focus release errors
  }
}

/**
 * Attaches delegated pointer auto-blur listeners to the Side Panel document/window.
 * @param {Document} doc
 * @param {Window} win
 * @returns {() => void} Cleanup function that detaches all listeners.
 */
export function attachSidePanelPointerAutoBlur(doc, win) {
  if (!doc || !win) return () => {};

  let lastInputModality = 'keyboard'; // 'pointer' | 'keyboard'

  const onPointerDown = () => {
    lastInputModality = 'pointer';
  };

  const onKeyDown = (e) => {
    if (!e || MODIFIER_KEYS.has(e.key)) return;
    lastInputModality = 'keyboard';
  };

  const onClick = (e) => {
    if (!e) return;
    const isPointerClick =
      (typeof e.detail === 'number' && e.detail > 0) || lastInputModality === 'pointer';
    if (!isPointerClick) return;
    const control = matchControl(e.target, CLICK_BLUR_SELECTOR);
    if (control) {
      blurIfActive(doc, control);
    }
  };

  const onChange = (e) => {
    if (!e || lastInputModality !== 'pointer') return;
    const control = matchControl(e.target, CHANGE_BLUR_SELECTOR);
    if (control) {
      blurIfActive(doc, control);
    }
  };

  const onPointerUp = () => {
    if (lastInputModality !== 'pointer') return;
    if (isRangeInput(doc.activeElement)) {
      blurIfActive(doc, doc.activeElement);
    }
  };

  doc.addEventListener('pointerdown', onPointerDown, true);
  doc.addEventListener('keydown', onKeyDown, true);
  doc.addEventListener('click', onClick, false);
  doc.addEventListener('change', onChange, false);
  win.addEventListener('pointerup', onPointerUp, false);

  return () => {
    doc.removeEventListener('pointerdown', onPointerDown, true);
    doc.removeEventListener('keydown', onKeyDown, true);
    doc.removeEventListener('click', onClick, false);
    doc.removeEventListener('change', onChange, false);
    win.removeEventListener('pointerup', onPointerUp, false);
  };
}
