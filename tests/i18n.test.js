import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyDocumentI18n, getUiLanguage, t } from '../src/core/i18n.js';
import { CHUNK_MODELS, GEMINI_MODELS } from '../src/storage/settings.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadLocale(lang) {
  const filePath = path.join(ROOT_DIR, '_locales', lang, 'messages.json');
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function walkFiles(dir, exts) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (exts.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

function extractPlaceholders(str) {
  return Array.from(new Set(String(str || '').match(/\$\d+/g) || [])).sort();
}

test('t() formats fallback strings and positional substitutions outside Chrome', () => {
  const prevChrome = globalThis.chrome;
  try {
    delete globalThis.chrome;
    assert.equal(getUiLanguage(), 'en');
    assert.equal(t('unknownKey', undefined, 'Fallback text'), 'Fallback text');
    assert.equal(t('unknownKey', ['AI', '10', '20'], '$1 ($2 / $3)'), 'AI (10 / 20)');
    assert.equal(t('unknownKey', '42', 'Count: $1'), 'Count: 42');
  } finally {
    if (prevChrome !== undefined) globalThis.chrome = prevChrome;
  }
});

test('t() and settings model getters dynamically switch between English and Korean via chrome.i18n', () => {
  const en = loadLocale('en');
  const ko = loadLocale('ko');
  const prevChrome = globalThis.chrome;

  const mockChromeFor = (catalog, uiLang) => {
    globalThis.chrome = {
      i18n: {
        getUILanguage: () => uiLang,
        getMessage: (key, subs) => {
          const entry = catalog[key];
          if (!entry) return '';
          let msg = entry.message;
          if (subs !== undefined && subs !== null) {
            const arr = Array.isArray(subs) ? subs : [subs];
            for (let i = 0; i < arr.length; i++) {
              msg = msg.replaceAll(`$${i + 1}`, String(arr[i]));
            }
          }
          return msg;
        },
      },
    };
  };

  try {
    mockChromeFor(en, 'en-US');
    assert.equal(getUiLanguage(), 'en-US');
    assert.equal(t('tabSubtitles'), 'Subtitles');
    assert.ok(GEMINI_MODELS[0].label.includes('Default'));
    assert.ok(CHUNK_MODELS[0].label.includes('Fast & low cost'));

    mockChromeFor(ko, 'ko');
    assert.equal(getUiLanguage(), 'ko');
    assert.equal(t('tabSubtitles'), '자막');
    assert.ok(GEMINI_MODELS[0].label.includes('기본'));
    assert.ok(CHUNK_MODELS[0].label.includes('초고속'));
  } finally {
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

test('applyDocumentI18n hydrates text, title, aria-label, placeholder, and <html lang>', () => {
  const ko = loadLocale('ko');
  const prevChrome = globalThis.chrome;

  globalThis.chrome = {
    i18n: {
      getUILanguage: () => 'ko-KR',
      getMessage: (key) => ko[key]?.message || '',
    },
  };

  const makeEl = (attrs) => {
    const map = new Map(Object.entries(attrs));
    return {
      textContent: '',
      getAttribute: (k) => map.get(k) ?? null,
      setAttribute: (k, v) => map.set(k, v),
    };
  };

  const elText = makeEl({ 'data-i18n': 'tabStyle' });
  const elTitle = makeEl({ 'data-i18n-title': 'headerAiChunkTitle' });
  const elAria = makeEl({ 'data-i18n-aria-label': 'navMenuAria' });
  const elPlaceholder = makeEl({ 'data-i18n-placeholder': 'subFindPlaceholder' });

  const mockDoc = {
    documentElement: { lang: 'en' },
    querySelectorAll: (sel) => {
      if (sel === '[data-i18n]') return [elText];
      if (sel === '[data-i18n-title]') return [elTitle];
      if (sel === '[data-i18n-aria-label]') return [elAria];
      if (sel === '[data-i18n-placeholder]') return [elPlaceholder];
      return [];
    },
  };

  try {
    applyDocumentI18n(mockDoc);
    assert.equal(mockDoc.documentElement.lang, 'ko');
    assert.equal(elText.textContent, '스타일');
    assert.equal(elTitle.getAttribute('title'), ko.headerAiChunkTitle.message);
    assert.equal(elAria.getAttribute('aria-label'), ko.navMenuAria.message);
    assert.equal(elPlaceholder.getAttribute('placeholder'), ko.subFindPlaceholder.message);
  } finally {
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

test('locale catalogs have 1:1 key & placeholder parity, valid MessageBundle syntax, and cover every referenced key', () => {
  const en = loadLocale('en');
  const ko = loadLocale('ko');
  const enKeys = Object.keys(en).sort();
  const koKeys = Object.keys(ko).sort();

  assert.deepEqual(enKeys, koKeys, 'en and ko locale catalogs must have identical key sets');
  assert.ok(enKeys.length >= 300, `expected >= 300 locale keys, got ${enKeys.length}`);

  // Unified brand name in both locales
  assert.equal(en.extName.message, 'Language Player for Netflix');
  assert.equal(ko.extName.message, 'Language Player for Netflix');

  // Verify placeholder parity and Chromium MessageBundle adjacent-placeholder prohibition ($2$3)
  for (const key of enKeys) {
    const enMsg = en[key]?.message;
    const koMsg = ko[key]?.message;
    assert.equal(typeof enMsg, 'string', `en.${key}.message must be a string`);
    assert.equal(typeof koMsg, 'string', `ko.${key}.message must be a string`);
    assert.ok(enMsg.length > 0, `en.${key}.message must not be empty`);
    assert.ok(koMsg.length > 0, `ko.${key}.message must not be empty`);

    assert.equal(
      /\$\d+\$/.test(enMsg),
      false,
      `en.${key} has adjacent MessageBundle placeholders (e.g. $2$3): ${enMsg}`
    );
    assert.equal(
      /\$\d+\$/.test(koMsg),
      false,
      `ko.${key} has adjacent MessageBundle placeholders (e.g. $2$3): ${koMsg}`
    );

    assert.deepEqual(
      extractPlaceholders(enMsg),
      extractPlaceholders(koMsg),
      `Placeholder mismatch for key "${key}"`
    );
  }

  // Every key referenced in manifest.json and src/ must exist in both locales
  const referenced = new Set();
  const files = [
    path.join(ROOT_DIR, 'manifest.json'),
    ...walkFiles(path.join(ROOT_DIR, 'src'), new Set(['.js', '.html'])),
  ];

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    for (const m of content.matchAll(/\bt\(\s*['"]([A-Za-z0-9_]+)['"]/g)) {
      referenced.add(m[1]);
    }
    for (const m of content.matchAll(/data-i18n(?:-[a-z-]+)?=['"]([A-Za-z0-9_]+)['"]/g)) {
      referenced.add(m[1]);
    }
    for (const m of content.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) {
      referenced.add(m[1]);
    }
  }

  const missingInEn = Array.from(referenced).filter((k) => !(k in en));
  const missingInKo = Array.from(referenced).filter((k) => !(k in ko));
  assert.deepEqual(missingInEn, [], `Keys missing in _locales/en/messages.json: ${missingInEn.join(', ')}`);
  assert.deepEqual(missingInKo, [], `Keys missing in _locales/ko/messages.json: ${missingInKo.join(', ')}`);
});
