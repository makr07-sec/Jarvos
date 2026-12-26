// Runs on the audio thread: collects the microphone's sound into steps of 512
// samples for src/conversation/capture.ts. There, nothing is lost while the
// window is busy drawing.
/* global AudioWorkletProcessor, registerProcessor */
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = new Float32Array(512);
    this.filled = 0;
  }

  process(inputs) {
    const sound = inputs[0]?.[0];
    if (!sound) return true;
    for (const sample of sound) {
      this.step[this.filled++] = sample;
      if (this.filled === this.step.length) {
        this.port.postMessage(this.step);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor("jarvos-capture", Capture);
