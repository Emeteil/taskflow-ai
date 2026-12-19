class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new DataView(new ArrayBuffer(4096));
    this.offset = 0;
    this.port.onmessage = () => {
      this.finished = true;
      if (this.offset)
        this.port.postMessage(this.samples.buffer.slice(0, this.offset));
      this.port.postMessage("finish");
    };
  }

  process(inputs) {
    if (this.finished) return false;
    for (const sample of inputs[0][0] || []) {
      const value = Math.max(-1, Math.min(1, sample));
      this.samples.setInt16(this.offset, value * 32767, true);
      this.offset += 2;
      if (this.offset === this.samples.byteLength) {
        this.port.postMessage(this.samples.buffer, [this.samples.buffer]);
        this.samples = new DataView(new ArrayBuffer(4096));
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("voice-capture", VoiceCapture);
