// Ultralight MV3 ISOLATED-world entry loader for ES Modules.
(async () => {
  'use strict';
  if (window.__DLP_ISOLATED_LOADED__) return;
  window.__DLP_ISOLATED_LOADED__ = true;

  try {
    const entryUrl = chrome.runtime.getURL('src/content/index.js');
    await import(entryUrl);
  } catch (err) {
    console.error('[DLP] Failed to bootstrap content module:', err);
  }
})();
