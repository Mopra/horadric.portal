// The microphone's side of talking to the Hireling, run as an AudioWorklet:
// whatever rate the phone records at comes out as 16 kHz mono s16le in
// frames of 40 ms, which is what the PC's speech model takes. Resampling
// here keeps the main thread free and sends a quarter of the bytes or less.
'use strict';

const OUT_RATE = 16000;
const FRAME = 640; // 40 ms at 16 kHz

// Linear interpolation is enough for speech going down to 16 kHz, and the
// fractional position is carried across blocks so no seam clicks.
class Downsampler {
  constructor(inRate) {
    this.step = inRate / OUT_RATE;
    this.pos = 0; // where the next output sample falls, in input samples past `last`
    this.last = 0; // the input sample just before the current block
    this.frame = new Int16Array(FRAME);
    this.fill = 0;
  }

  // Takes one block of float samples and returns the whole frames it
  // completed, each a fresh Int16Array of FRAME samples.
  push(input) {
    const out = [];
    let pos = this.pos;
    // Index -1 is the last sample of the block before, so a point that
    // falls between two blocks is still interpolated.
    const at = (i) => (i < 0 ? this.last : input[i]);
    while (Math.floor(pos) + 1 < input.length) {
      const i = Math.floor(pos);
      const f = pos - i;
      const s = Math.max(-1, Math.min(1, at(i) * (1 - f) + at(i + 1) * f));
      this.frame[this.fill++] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
      if (this.fill === FRAME) {
        out.push(this.frame);
        this.frame = new Int16Array(FRAME);
        this.fill = 0;
      }
      pos += this.step;
    }
    this.last = input.length ? input[input.length - 1] : this.last;
    this.pos = pos - input.length;
    return out;
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor(
    'hireling-mic',
    class extends AudioWorkletProcessor {
      constructor() {
        super();
        // `sampleRate` is the worklet scope's own: the context's rate,
        // which the microphone's stream is converted to before it comes here.
        this.down = new Downsampler(sampleRate);
        this.rate = sampleRate;
      }
      process(inputs) {
        // Read again on every block, as iOS may move the rate under a
        // context once the microphone is open.
        if (sampleRate !== this.rate) {
          this.down = new Downsampler(sampleRate);
          this.rate = sampleRate;
        }
        const ch = inputs[0] && inputs[0][0];
        if (ch) for (const f of this.down.push(ch)) this.port.postMessage(f.buffer, [f.buffer]);
        return true;
      }
    },
  );
}

if (typeof module === 'object' && module.exports) module.exports = { Downsampler, OUT_RATE, FRAME };
