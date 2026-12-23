import test from 'node:test';
import assert from 'node:assert/strict';
import { HotkeyManager, NON_REPEATABLE_ACTIONS, REPEAT_THROTTLE_MS } from '../src/content/hotkeys.js';
import {
  DEFAULT_HOTKEYS,
  DEFAULT_SETTINGS,
  formatKeyCode,
  sanitizeSettings,
} from '../src/storage/settings.js';
import { NetflixSubtitleAdapter } from '../src/netflix/adapter.js';
import { computeNonOverlappingUpperBottomPx } from '../src/ui/overlay.js';
import { attachSidePanelPointerAutoBlur } from '../src/sidepanel/focus-guard.js';

function createFakeTarget() {
  let listener = null;
  return {
    addEventListener(type, fn, opts) {
      if (type === 'keydown') {
        assert.equal(opts.capture, true);
        listener = fn;
      }
    },
    removeEventListener() {
      listener = null;
    },
    dispatch(event) {
      if (listener) listener(event);
    },
  };
}

function makeKeyEvent(code, overrides = {}) {
  let prevented = false;
  let stopped = false;
  return {
    code,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    target: { tagName: 'DIV', isContentEditable: false },
    composedPath: () => [{ tagName: 'DIV', isContentEditable: false }],
    preventDefault() {
      prevented = true;
    },
    stopImmediatePropagation() {
      stopped = true;
    },
    get prevented() {
      return prevented;
    },
    get stopped() {
      return stopped;
    },
    ...overrides,
  };
}

test('HotkeyManager intercepts ONLY the enabled hotkeys by event.code and never blocks Netflix defaults', () => {
  const actions = [];
  const target = createFakeTarget();
  const mgr = new HotkeyManager({
    getHotkeys: () => DEFAULT_HOTKEYS,
    isActive: () => true,
    onAction: (action) => actions.push(action),
  });
  mgr.attach(target);

  // Match all 16 default hotkeys (3 seek + 2 bookmark + 1 AI chunk + 1 rhythm + 2 hide toggle + 2 vertical pos + 5 sync) regardless of IME key value
  const eComma = makeKeyEvent('Comma', { key: 'Process' });
  const eSlash = makeKeyEvent('Slash', { key: '/' });
  const ePeriod = makeKeyEvent('Period', { key: '.' });
  const eBookmark = makeKeyEvent('KeyB', { key: 'ㅠ' });
  const eBookmarkFilter = makeKeyEvent('KeyV', { key: 'ㅍ' });
  const eChunk = makeKeyEvent('KeyC', { key: 'ㅊ' });
  const eRhythm = makeKeyEvent('KeyN', { key: 'ㅜ' });
  const eSemi = makeKeyEvent('Semicolon', { key: ';' });
  const eQuote = makeKeyEvent('Quote', { key: "'" });
  const eUp = makeKeyEvent('KeyO', { key: 'ㅐ' });
  const eDown = makeKeyEvent('KeyL', { key: 'ㅣ' });
  const eBLeft = makeKeyEvent('BracketLeft', { key: '[' });
  const eBRight = makeKeyEvent('BracketRight', { key: ']' });
  const eMinus = makeKeyEvent('Minus', { key: '-' });
  const eEqual = makeKeyEvent('Equal', { key: '=' });
  const eReset = makeKeyEvent('Backslash', { key: '\\' });
  for (const ev of [eComma, eSlash, ePeriod, eBookmark, eBookmarkFilter, eChunk, eRhythm, eSemi, eQuote, eUp, eDown, eBLeft, eBRight, eMinus, eEqual, eReset]) {
    target.dispatch(ev);
    assert.equal(ev.prevented, true);
    assert.equal(ev.stopped, true);
  }

  assert.deepEqual(actions, [
    'previous',
    'repeat',
    'next',
    'toggleBookmark',
    'toggleBookmarkFilter',
    'toggleChunk',
    'toggleRhythm',
    'togglePrimaryHide',
    'toggleSecondaryHide',
    'moveSubtitlesUp',
    'moveSubtitlesDown',
    'syncBack01',
    'syncForward01',
    'syncBack001',
    'syncForward001',
    'syncReset',
  ]);

  // Must NEVER block Space, ArrowLeft, ArrowRight, KeyF, KeyM
  for (const netflixKey of ['Space', 'ArrowLeft', 'ArrowRight', 'KeyF', 'KeyM']) {
    const ev = makeKeyEvent(netflixKey);
    target.dispatch(ev);
    assert.equal(ev.prevented, false, `Must not preventDefault on ${netflixKey}`);
    assert.equal(ev.stopped, false, `Must not stopImmediatePropagation on ${netflixKey}`);
  }
  assert.equal(actions.length, 16);

  // Ignore Shadow DOM <input> inside composedPath
  const shadowInputEvent = makeKeyEvent('Comma', {
    target: { tagName: 'DIV', isContentEditable: false },
    composedPath: () => [{ tagName: 'INPUT', isContentEditable: false }],
  });
  target.dispatch(shadowInputEvent);
  assert.equal(shadowInputEvent.prevented, false);
  assert.equal(actions.length, 16);

  // Ignore while recording mode is active
  mgr.setRecording(true);
  const recEvent = makeKeyEvent('BracketLeft');
  target.dispatch(recEvent);
  assert.equal(recEvent.prevented, false);
  assert.equal(actions.length, 16);
});

test('HotkeyManager blocks OS auto-repeat on toggle actions and throttles repeatable seek/nudge actions', () => {
  let now = 1000;
  const actions = [];
  const target = createFakeTarget();
  const mgr = new HotkeyManager({
    getHotkeys: () => DEFAULT_HOTKEYS,
    isActive: () => true,
    onAction: (action) => actions.push(action),
    now: () => now,
  });
  mgr.attach(target);

  assert.equal(NON_REPEATABLE_ACTIONS.has('toggleRhythm'), true);
  assert.equal(NON_REPEATABLE_ACTIONS.has('toggleChunk'), true);

  // First press of toggleRhythm succeeds; OS key-repeat is swallowed (preventDefault=true, onAction NOT fired)
  target.dispatch(makeKeyEvent('KeyN', { repeat: false }));
  const repeatedToggle = makeKeyEvent('KeyN', { repeat: true });
  target.dispatch(repeatedToggle);
  assert.equal(repeatedToggle.prevented, true);
  assert.deepEqual(actions, ['toggleRhythm']);

  // Repeatable seek (Comma) fires on initial press, throttles within REPEAT_THROTTLE_MS, fires again after threshold
  target.dispatch(makeKeyEvent('Comma', { repeat: false }));
  now += REPEAT_THROTTLE_MS - 50;
  const throttled = makeKeyEvent('Comma', { repeat: true });
  target.dispatch(throttled);
  assert.equal(throttled.prevented, true);
  assert.deepEqual(actions, ['toggleRhythm', 'previous']);

  now += 60;
  target.dispatch(makeKeyEvent('Comma', { repeat: true }));
  assert.deepEqual(actions, ['toggleRhythm', 'previous', 'previous']);
});

test('Settings sanitization clamps ranges, normalizes HEX, and formats key codes', () => {
  const sanitized = sanitizeSettings({
    primary: {
      hidden: true,
      verticalPos: 150,
      scale: 9.9,
      color: '#abc',
      weightLevel: 99,
      shadowLevel: -5,
      bgOpacity: 120,
      lineWrap: 'single',
    },
  });

  assert.equal(sanitized.enabled, true);
  assert.equal(sanitizeSettings({ enabled: false }).enabled, false);
  assert.equal(sanitized.primary.hidden, true);
  assert.equal(sanitized.primary.verticalPos, 90);
  assert.equal(sanitized.primary.scale, 2.5);
  assert.equal(sanitized.primary.color, '#aabbcc');
  assert.equal(sanitized.primary.weightLevel, 5);
  assert.equal(sanitized.primary.shadowLevel, 0);
  assert.equal(sanitized.primary.bgOpacity, 100);
  assert.equal(sanitized.primary.lineWrap, 'single');
  assert.equal(sanitized.secondary.scale, DEFAULT_SETTINGS.secondary.scale);
  assert.equal(sanitized.listTextSize, 2);
  assert.equal(sanitizeSettings({ listTextSize: 0 }).listTextSize, 1);
  assert.equal(sanitizeSettings({ listTextSize: 9 }).listTextSize, 3);
  assert.equal(sanitized.chunkFilter.preset, 'immersion');
  assert.equal(sanitized.hotkeys.toggleChunk.code, 'KeyC');
  assert.equal(formatKeyCode('Comma'), ',');
  assert.equal(formatKeyCode('KeyJ'), 'J');
  assert.equal(formatKeyCode('Digit3'), '3');
});

test('NetflixSubtitleAdapter resolves composite language|label|forced preference keys accurately', async () => {
  const adapter = new NetflixSubtitleAdapter({
    windowRef: { addEventListener() {}, removeEventListener() {} },
    documentRef: null,
    getPathname: () => '/watch/81000099',
    getHref: () => 'https://www.netflix.com/watch/81000099',
    getOrigin: () => 'https://www.netflix.com',
    postMessage: () => {},
    fetchResource: async () =>
      '<?xml version="1.0"?><tt ttp:tickRate="10000000"><body><div><p begin="10000000t" end="30000000t">Hello world</p></div></body></tt>',
  });

  adapter.setPreferences({ primary: 'en-cc|English [CC]|', secondary: 'none' });
  adapter.start();
  adapter.ingestBridgeMessage({
    type: 'tracks-data',
    ok: true,
    movieId: '81000099',
    tracks: [
      {
        trackId: 'T:en',
        bcp47: 'en',
        language: 'en',
        label: 'English',
        url: 'https://ipv4-c001.nflxvideo.net/en.xml',
        forced: false,
        isSDH: false,
        extension: 'nfimsc',
      },
      {
        trackId: 'T:en-cc',
        bcp47: 'en',
        language: 'en-cc',
        label: 'English [CC]',
        url: 'https://ipv4-c001.nflxvideo.net/en_cc.xml',
        forced: false,
        isSDH: true,
        extension: 'nfimsc',
      },
    ],
  });

  await new Promise((r) => setTimeout(r, 25));
  const state = adapter.getState();
  assert.equal(state.primary.track.label, 'English [CC]');
  assert.equal(state.primary.cues.length, 1);
  assert.equal(state.secondary.track, null);
});

test('computeNonOverlappingUpperBottomPx pushes upper subtitle above lower subtitle with clean gap', () => {
  // Viewport height = 1000px
  // Already spaced by 20px (>= 10px min gap): no adjustment needed
  assert.equal(
    computeNonOverlappingUpperBottomPx({
      viewportHeight: 1000,
      lowerTop: 820,
      upperBottom: 800,
      upperHeight: 40,
    }),
    null
  );

  // Overlapping (upperBottom 850 > lowerTop 820): push upper bottom to 1000 - 820 + 10 = 190px
  assert.equal(
    computeNonOverlappingUpperBottomPx({
      viewportHeight: 1000,
      lowerTop: 820,
      upperBottom: 850,
      upperHeight: 40,
    }),
    190
  );

  // Clamp near top of viewport so upper subtitle never overflows off-screen
  assert.equal(
    computeNonOverlappingUpperBottomPx({
      viewportHeight: 1000,
      lowerTop: 40,
      upperBottom: 60,
      upperHeight: 50,
    }),
    938 // 1000 - 50 - 12
  );
});

test('attachSidePanelPointerAutoBlur blurs pointer-activated controls while preserving keyboard nav and text inputs', () => {
  const createBus = () => {
    const map = new Map();
    return {
      addEventListener(type, fn, capture = false) {
        const key = `${type}:${Boolean(capture)}`;
        if (!map.has(key)) map.set(key, new Set());
        map.get(key).add(fn);
      },
      removeEventListener(type, fn, capture = false) {
        const key = `${type}:${Boolean(capture)}`;
        map.get(key)?.delete(fn);
      },
      emit(type, event = {}, capture = false) {
        const key = `${type}:${Boolean(capture)}`;
        for (const fn of map.get(key) || []) fn(event);
      },
    };
  };

  const docBus = createBus();
  const winBus = createBus();
  const doc = {
    activeElement: null,
    addEventListener: docBus.addEventListener,
    removeEventListener: docBus.removeEventListener,
  };
  const win = {
    addEventListener: winBus.addEventListener,
    removeEventListener: winBus.removeEventListener,
  };

  const makeEl = (tagName, type = '') => {
    const el = {
      tagName,
      type,
      blurred: 0,
      blur() {
        this.blurred += 1;
        if (doc.activeElement === this) doc.activeElement = null;
      },
      closest(selector) {
        const parts = selector.split(',').map((s) => s.trim().toLowerCase());
        const tag = tagName.toLowerCase();
        const t = type.toLowerCase();
        for (const part of parts) {
          if (part === tag) return el;
          const m = /^([a-z]+)\[type="([^"]+)"\]$/.exec(part);
          if (m && m[1] === tag && m[2] === t) return el;
        }
        return null;
      },
    };
    return el;
  };

  const detach = attachSidePanelPointerAutoBlur(doc, win);

  // 1) Mouse click on a button / switch blurs it immediately
  const switchBtn = makeEl('BUTTON', 'button');
  doc.activeElement = switchBtn;
  docBus.emit('pointerdown', {}, true);
  docBus.emit('click', { target: switchBtn, detail: 1 }, false);
  assert.equal(switchBtn.blurred, 1);
  assert.equal(doc.activeElement, null);

  // 2) Label-forwarded synthetic click (detail === 0 after pointerdown) blurs checkbox/switch
  const checkbox = makeEl('INPUT', 'checkbox');
  doc.activeElement = checkbox;
  docBus.emit('pointerdown', {}, true);
  docBus.emit('click', { target: checkbox, detail: 0 }, false);
  assert.equal(checkbox.blurred, 1);
  assert.equal(doc.activeElement, null);

  // 3) Keyboard Tab + Enter activation (detail === 0, keyboard modality) preserves focus
  const subTabBtn = makeEl('BUTTON', 'button');
  doc.activeElement = subTabBtn;
  docBus.emit('keydown', { key: 'Tab' }, true);
  docBus.emit('click', { target: subTabBtn, detail: 0 }, false);
  assert.equal(subTabBtn.blurred, 0);
  assert.equal(doc.activeElement, subTabBtn);

  // 4) Modifier-only key (Alt) before pointer click does NOT block auto-blur
  const starBtn = makeEl('BUTTON', 'button');
  doc.activeElement = starBtn;
  docBus.emit('pointerdown', {}, true);
  docBus.emit('keydown', { key: 'Alt' }, true);
  docBus.emit('click', { target: starBtn, detail: 0 }, false);
  assert.equal(starBtn.blurred, 1);

  // 5) <select> does NOT blur on click (keeps native menu open), blurs on pointer change,
  //    and preserves focus on keyboard change
  const langSelect = makeEl('SELECT');
  doc.activeElement = langSelect;
  docBus.emit('pointerdown', {}, true);
  docBus.emit('click', { target: langSelect, detail: 1 }, false);
  assert.equal(langSelect.blurred, 0);
  docBus.emit('change', { target: langSelect }, false);
  assert.equal(langSelect.blurred, 1);
  assert.equal(doc.activeElement, null);

  doc.activeElement = langSelect;
  docBus.emit('keydown', { key: 'ArrowDown' }, true);
  docBus.emit('change', { target: langSelect }, false);
  assert.equal(langSelect.blurred, 1);
  assert.equal(doc.activeElement, langSelect);

  // 6) Range slider blurs on pointerup release (even when dragged and returned to same value)
  const rangeInput = makeEl('INPUT', 'range');
  doc.activeElement = rangeInput;
  docBus.emit('pointerdown', {}, true);
  winBus.emit('pointerup', {}, false);
  assert.equal(rangeInput.blurred, 1);
  assert.equal(doc.activeElement, null);

  // 7) Text & password inputs are never auto-blurred
  const textInput = makeEl('INPUT', 'text');
  doc.activeElement = textInput;
  docBus.emit('pointerdown', {}, true);
  docBus.emit('click', { target: textInput, detail: 1 }, false);
  docBus.emit('change', { target: textInput }, false);
  winBus.emit('pointerup', {}, false);
  assert.equal(textInput.blurred, 0);
  assert.equal(doc.activeElement, textInput);

  // 8) Clicking a button that already moved focus to a text input does NOT blur the input
  const findBtn = makeEl('BUTTON', 'button');
  doc.activeElement = textInput;
  docBus.emit('pointerdown', {}, true);
  docBus.emit('click', { target: findBtn, detail: 1 }, false);
  assert.equal(findBtn.blurred, 0);
  assert.equal(textInput.blurred, 0);
  assert.equal(doc.activeElement, textInput);

  // 9) Detach cleanly removes listeners
  detach();
  const afterBtn = makeEl('BUTTON', 'button');
  doc.activeElement = afterBtn;
  docBus.emit('pointerdown', {}, true);
  docBus.emit('click', { target: afterBtn, detail: 1 }, false);
  assert.equal(afterBtn.blurred, 0);
});
