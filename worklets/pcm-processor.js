class PcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunks = [];
    this.length = 0;
    this.targetLength = 2048;
  }

  process(inputs) {
    const input = inputs[0];
    if (input && input.length > 0 && input[0].length > 0) {
      const channelCount = input.length;
      const frameCount = input[0].length;
      const mono = new Float32Array(frameCount);
      for (let c = 0; c < channelCount; c++) {
        const channel = input[c];
        for (let i = 0; i < frameCount; i++) {
          mono[i] += channel[i] / channelCount;
        }
      }
      this.chunks.push(mono);
      this.length += frameCount;

      if (this.length >= this.targetLength) {
        const merged = new Float32Array(this.length);
        let offset = 0;
        for (const chunk of this.chunks) {
          merged.set(chunk, offset);
          offset += chunk.length;
        }
        this.port.postMessage(merged, [merged.buffer]);
        this.chunks = [];
        this.length = 0;
      }
    }
    return true;
  }
}

registerProcessor('pcm-processor', PcmProcessor);
