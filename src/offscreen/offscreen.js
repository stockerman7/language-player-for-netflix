// Offscreen document: handles zero-dialog tabCapture audio recording (when invoked via shortcut).

import { DEFAULT_CAPTURE_DURATION_MS, recordAudioStreamClip } from '../core/audio-capture.js';

async function captureTabAudioClip(streamId, durationMs = DEFAULT_CAPTURE_DURATION_MS, tabId = null) {
  let stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId,
        },
      },
      video: false,
    });
    // tabCapture mutes the tab unless routed back to speakers
    return await recordAudioStreamClip(stream, durationMs, {
      routeToSpeakers: true,
      onRecordingStart: ({ chunkLeadSec }) => {
        if (typeof tabId === 'number') {
          try {
            const p = chrome.runtime.sendMessage({
              type: 'DLP_OFFSCREEN_CAPTURE_STARTED',
              tabId,
              chunkLeadSec,
            });
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch {
            // Ignore
          }
        }
      },
    });
  } catch (err) {
    if (stream) {
      for (const t of stream.getTracks()) {
        try {
          t.stop();
        } catch {
          // Ignore
        }
      }
    }
    return {
      ok: false,
      error: String(err && err.message ? err.message : err),
    };
  }
}

function safeSendResponse(sendResponse, payload) {
  try {
    sendResponse(payload);
  } catch {
    // Sender or message channel may already be closed
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== 'DLP_OFFSCREEN_CAPTURE_AUDIO') return;
  (async () => {
    try {
      const result = await captureTabAudioClip(
        message.streamId,
        message.durationMs || DEFAULT_CAPTURE_DURATION_MS,
        typeof message.tabId === 'number' ? message.tabId : null
      );
      safeSendResponse(sendResponse, result);
    } catch (err) {
      safeSendResponse(sendResponse, {
        ok: false,
        error: String(err && err.message ? err.message : err),
      });
    }
  })();
  return true;
});
