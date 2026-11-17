class PcmProcessor extends AudioWorkletProcessor {
  constructor() { super(); this.frame = new Int16Array(1600); this.offset = 0; this.energy = 0; }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel) for (const value of channel) {
      const sample = Math.max(-1, Math.min(1, value));
      this.frame[this.offset++] = Math.round(sample * (sample < 0 ? 32768 : 32767));
      this.energy += sample * sample;
      if (this.offset === 1600) {
        const buffer = this.frame.buffer;
        this.port.postMessage({ pcm: buffer, rms: Math.sqrt(this.energy / 1600) }, [buffer]);
        this.frame = new Int16Array(1600); this.offset = 0; this.energy = 0;
      }
    }
    return true;
  }
}
registerProcessor('pcm-16k', PcmProcessor);
