// Zero-dependency Chrome i18n wrapper (chrome.i18n.getMessage)
// with graceful fallback for Node unit tests.

function applyFallbackSubstitutions(template, substitutions) {
  let out = String(template || '');
  if (substitutions === undefined || substitutions === null) return out;
  const arr = Array.isArray(substitutions) ? substitutions : [substitutions];
  for (let i = 0; i < arr.length; i++) {
    out = out.replaceAll(`$${i + 1}`, String(arr[i] ?? ''));
  }
  return out;
}

export function getUiLanguage() {
  try {
    if (
      typeof chrome !== 'undefined' &&
      chrome.i18n &&
      typeof chrome.i18n.getUILanguage === 'function'
    ) {
      return String(chrome.i18n.getUILanguage() || 'en');
    }
  } catch {
    // Non-extension runtime
  }
  return 'en';
}

export function t(key, substitutions, fallback = '') {
  try {
    if (
      typeof chrome !== 'undefined' &&
      chrome.i18n &&
      typeof chrome.i18n.getMessage === 'function'
    ) {
      let subs;
      if (substitutions === undefined || substitutions === null) {
        subs = undefined;
      } else if (Array.isArray(substitutions)) {
        subs = substitutions.length > 0 ? substitutions.map((v) => String(v ?? '')) : undefined;
      } else {
        subs = String(substitutions);
      }
      const msg = chrome.i18n.getMessage(key, subs);
      if (msg) return msg;
    }
  } catch {
    // Fallback below
  }
  return applyFallbackSubstitutions(fallback || key, substitutions);
}

export function applyDocumentI18n(root = document) {
  if (!root || typeof root.querySelectorAll !== 'function') return;

  try {
    const lang = getUiLanguage().toLowerCase().startsWith('ko') ? 'ko' : 'en';
    if (root.documentElement) {
      root.documentElement.lang = lang;
    }
  } catch {
    // Ignore
  }

  for (const el of root.querySelectorAll('[data-i18n]')) {
    const key = el.getAttribute('data-i18n');
    if (key) {
      const msg = t(key, undefined, el.textContent);
      if (msg) el.textContent = msg;
    }
  }
  for (const el of root.querySelectorAll('[data-i18n-title]')) {
    const key = el.getAttribute('data-i18n-title');
    if (key) {
      const msg = t(key, undefined, el.getAttribute('title') || '');
      if (msg) el.setAttribute('title', msg);
    }
  }
  for (const el of root.querySelectorAll('[data-i18n-aria-label]')) {
    const key = el.getAttribute('data-i18n-aria-label');
    if (key) {
      const msg = t(key, undefined, el.getAttribute('aria-label') || '');
      if (msg) el.setAttribute('aria-label', msg);
    }
  }
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) {
    const key = el.getAttribute('data-i18n-placeholder');
    if (key) {
      const msg = t(key, undefined, el.getAttribute('placeholder') || '');
      if (msg) el.setAttribute('placeholder', msg);
    }
  }
}

export const localizeDocument = applyDocumentI18n;
