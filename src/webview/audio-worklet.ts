// AudioWorklet: runs in the audio thread, pulls from the AudioQueue. A bundle of its own
// (out/webview/audio-worklet.js), loaded with audioWorklet.addModule.

import { AudioQueue } from '../audio/AudioQueue';

// Global names of the AudioWorkletGlobalScope; not in lib.dom.d.ts.
declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

export type WorkletIn =
  | { type: 'config'; inRate: number }
  | { type: 'samples'; pcm: Int16Array }
  | { type: 'reset' };

export type WorkletOut = { type: 'stats'; fill: number; underruns: number; dropped: number; adjust: number };

class EmulatorAudio extends AudioWorkletProcessor {
  private queue: AudioQueue | null = null;
  private blocks = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<WorkletIn>) => {
      const msg = e.data;
      if (msg.type === 'config') this.queue = new AudioQueue({ inRate: msg.inRate, outRate: sampleRate });
      else if (msg.type === 'samples') this.queue?.push(msg.pcm);
      else if (msg.type === 'reset') this.queue?.reset();
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const [l, r] = outputs[0];
    if (this.queue) this.queue.pull(l, r ?? new Float32Array(l.length));
    else l.fill(0);
    // Report the state about once per second (375 blocks of 128 at 48 kHz).
    if (this.queue && ++this.blocks % 375 === 0) {
      this.port.postMessage({ type: 'stats', ...this.queue.stats() } satisfies WorkletOut);
    }
    return true;
  }
}

registerProcessor('emulator-audio', EmulatorAudio);
