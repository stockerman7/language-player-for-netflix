// Shared Web Audio 16kHz mono WAV + 10ms (0.01s) RMS energy envelope recorder.
// Used by both Side Panel (direct getDisplayMedia) and Offscreen Document (tabCapture).

import { t } from './i18n.js';

export const TARGET_SAMPLE_RATE = 16000;
export const ENVELOPE_STEP_SEC = 0.01; // 10ms bins
export const DEFAULT_CAPTURE_DURATION_MS = 8500;

/**
 * Lightweight 2nd-order biquad filter (pure JS, zero dependencies).
 */
function applyBiquad(samples, b0, b1, b2, a1, a2) {
  const out = new Float32Array(samples.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < samples.length; i++) {
    const x0 = samples[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

/**
 * Isolate human speech band (300Hz–3400Hz) using cascaded 2nd-order Butterworth
 * high-pass (300Hz) and low-pass (3400Hz) filters so bass BGM and high hiss do not
 * corrupt the 10ms RMS onset/offset energy envelope.
 */
export function bandpassVoice(samples, sampleRate = TARGET_SAMPLE_RATE) {
  if (!samples || samples.length === 0 || !Number.isFinite(sampleRate) || sampleRate <= 8000) {
    return samples;
  }

  const Q = Math.SQRT1_2; // 0.7071 Butterworth

  // 1. High-pass at 300 Hz (attenuates bass BGM, explosions, rumble)
  const wHp = (2 * Math.PI * 300) / sampleRate;
  const cosHp = Math.cos(wHp);
  const alphaHp = Math.sin(wHp) / (2 * Q);
  const a0Hp = 1 + alphaHp;
  const hp = applyBiquad(
    samples,
    (1 + cosHp) / (2 * a0Hp),
    -(1 + cosHp) / a0Hp,
    (1 + cosHp) / (2 * a0Hp),
    (-2 * cosHp) / a0Hp,
    (1 - alphaHp) / a0Hp
  );

  // 2. Low-pass at 3400 Hz (attenuates cymbals, hiss, high-freq SFX)
  const wLp = (2 * Math.PI * 3400) / sampleRate;
  const cosLp = Math.cos(wLp);
  const alphaLp = Math.sin(wLp) / (2 * Q);
  const a0Lp = 1 + alphaLp;
  return applyBiquad(
    hp,
    (1 - cosLp) / (2 * a0Lp),
    (1 - cosLp) / a0Lp,
    (1 - cosLp) / (2 * a0Lp),
    (-2 * cosLp) / a0Lp,
    (1 - alphaLp) / a0Lp
  );
}

export function downsampleMono(chunks, inputRate, outputRate) {
  let totalLen = 0;
  for (const c of chunks) totalLen += c.length;
  const merged = new Float32Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }

  if (inputRate === outputRate) return merged;

  const ratio = inputRate / outputRate;
  const outLen = Math.max(1, Math.floor(merged.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(merged.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    const count = Math.max(1, end - start);
    for (let j = start; j < end; j++) {
      sum += merged[j];
    }
    out[i] = sum / count;
  }
  return out;
}

export function computeRmsEnvelope(samples, sampleRate, stepSec = ENVELOPE_STEP_SEC) {
  const binSize = Math.max(1, Math.round(sampleRate * stepSec));
  const bins = Math.floor(samples.length / binSize);
  const env = new Array(bins);
  for (let b = 0; b < bins; b++) {
    let sumSq = 0;
    const base = b * binSize;
    for (let i = 0; i < binSize; i++) {
      const s = samples[base + i];
      sumSq += s * s;
    }
    env[b] = Math.round(Math.sqrt(sumSq / binSize) * 10000) / 10000;
  }
  return env;
}

export function encodeWav16kMono(samples, sampleRate) {
  const dataBytes = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeStr = (pos, str) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(pos + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  let pos = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(pos, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    pos += 2;
  }

  return new Uint8Array(buffer);
}

export function uint8ToBase64(bytes) {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    binary += String.fromCharCode.apply(null, slice);
  }
  return btoa(binary);
}

/**
 * Record an audio MediaStream for `durationMs` and return 16kHz mono WAV Base64
 * + voice-bandpassed (300–3400Hz) 10ms RMS envelope.
 *
 * Fires `onRecordingStart({ chunkLeadSec, perfMs, startupLagSec })` the exact instant
 * the first AudioWorklet PCM quantum arrives so the caller can synchronize contentTime
 * with zero AudioContext/Worklet startup bias.
 *
 * Pass `stopTracks: false` to keep a session audio stream alive for automatic next-episode sync.
 */
export async function recordAudioStreamClip(
  stream,
  durationMs = DEFAULT_CAPTURE_DURATION_MS,
  { routeToSpeakers = false, stopTracks = true, onRecordingStart = null } = {}
) {
  let audioCtx = null;

  try {
    const audioTracks = stream.getAudioTracks().filter((t) => t.readyState === 'live');
    if (audioTracks.length === 0) {
      return {
        ok: false,
        error: t(
          'errNoTabAudio',
          undefined,
          "No tab audio detected. Please select the tab with 'Share tab audio' enabled."
        ),
      };
    }

    const setupStartedPerfMs = performance.now();
    audioCtx = new AudioContext();
    const workletUrl =
      typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL
        ? chrome.runtime.getURL('src/core/pcm-worklet.js')
        : new URL('./pcm-worklet.js', import.meta.url).href;
    await audioCtx.audioWorklet.addModule(workletUrl);

    const audioOnlyStream = new MediaStream(audioTracks);
    const source = audioCtx.createMediaStreamSource(audioOnlyStream);

    if (routeToSpeakers) {
      source.connect(audioCtx.destination);
    }

    const workletNode = new AudioWorkletNode(audioCtx, 'dlp-pcm-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 2,
    });
    const silentGain = audioCtx.createGain();
    silentGain.gain.value = 0;

    const pcmChunks = [];
    let firstChunkReceived = false;
    let firstChunkPerfMs = 0;
    let startupLagSec = 0;

    await new Promise((resolve) => {
      let recordingTimer = null;
      let fallbackTimer = null;

      const finish = () => {
        if (recordingTimer) clearTimeout(recordingTimer);
        if (fallbackTimer) clearTimeout(fallbackTimer);
        resolve();
      };

      // Safety fallback if stream emits no PCM frames at all
      fallbackTimer = setTimeout(finish, durationMs + 2500);

      workletNode.port.onmessage = (event) => {
        if (!(event.data instanceof Float32Array)) return;
        const chunk = event.data;
        pcmChunks.push(chunk);

        if (!firstChunkReceived) {
          firstChunkReceived = true;
          firstChunkPerfMs = performance.now();
          const chunkLeadSec = chunk.length / audioCtx.sampleRate;
          startupLagSec = Math.max(0, (firstChunkPerfMs - setupStartedPerfMs) / 1000 - chunkLeadSec);

          if (typeof onRecordingStart === 'function') {
            try {
              onRecordingStart({
                chunkLeadSec,
                perfMs: firstChunkPerfMs,
                startupLagSec,
              });
            } catch {
              // Isolate callback error
            }
          }

          if (fallbackTimer) {
            clearTimeout(fallbackTimer);
            fallbackTimer = null;
          }
          recordingTimer = setTimeout(finish, durationMs);
        }
      };

      source.connect(workletNode);
      workletNode.connect(silentGain);
      silentGain.connect(audioCtx.destination);
    });

    const actualMs = firstChunkReceived
      ? performance.now() - firstChunkPerfMs
      : performance.now() - setupStartedPerfMs;

    workletNode.port.onmessage = null;
    workletNode.disconnect();
    silentGain.disconnect();
    source.disconnect();

    const pcm16k = downsampleMono(pcmChunks, audioCtx.sampleRate, TARGET_SAMPLE_RATE);
    const wavBytes = encodeWav16kMono(pcm16k, TARGET_SAMPLE_RATE);
    const wavBase64 = uint8ToBase64(wavBytes);

    // Compute 10ms RMS envelope on voice-bandpassed (300–3400Hz) signal for sharp BGM-resistant snapping
    const voicePcm = bandpassVoice(pcm16k, TARGET_SAMPLE_RATE);
    const envelope = computeRmsEnvelope(voicePcm, TARGET_SAMPLE_RATE, ENVELOPE_STEP_SEC);

    return {
      ok: true,
      wavBase64,
      mimeType: 'audio/wav',
      envelope,
      durationSec: Math.round((pcm16k.length / TARGET_SAMPLE_RATE) * 1000) / 1000,
      actualMs: Math.round(actualMs),
      startupLagSec: Math.round(startupLagSec * 1000) / 1000,
    };
  } catch (err) {
    return {
      ok: false,
      error: String(err && err.message ? err.message : err),
    };
  } finally {
    if (stopTracks && stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
    }
    if (audioCtx) {
      try {
        await audioCtx.close();
      } catch {
        // Ignore
      }
    }
  }
}
