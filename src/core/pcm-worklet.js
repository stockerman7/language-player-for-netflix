// AudioWorkletProcessor that mixes incoming stereo/mono frames to mono Float32 PCM chunks
// on the dedicated audio thread (replaces deprecated ScriptProcessorNode).

class DlpPcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input.length > 0 && input[0] && input[0].length > 0) {
      const ch0 = input[0];
      const ch1 = input.length > 1 ? input[1] : null;
      const mono = new Float32Array(ch0.length);
      if (ch1) {
        for (let i = 0; i < ch0.length; i++) {
          mono[i] = (ch0[i] + ch1[i]) * 0.5;
        }
      } else {
        mono.set(ch0);
      }
      this.port.postMessage(mono, [mono.buffer]);
    }
    return true;
  }
}

registerProcessor('dlp-pcm-capture', DlpPcmCaptureProcessor);
