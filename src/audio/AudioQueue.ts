// Audio buffer between emulator and sound card, without DOM: runs in the AudioWorklet and in tests.
//
// Emulator (clocked by requestAnimationFrame) and sound card (own crystal) never run at exactly the
// same speed. Uncorrected, the buffer eventually runs empty (crackling) or full (latency, drops).
// Hence dynamic rate control: the playback rate is adjusted to the fill level by at most maxAdjust.
// A PI controller works on the smoothed fill level: the P term reacts, the I term learns the lasting
// deviation of the clocks so that the fill level stays on target. Smoothing keeps the pitch from
// trembling in the rhythm of the frames, which arrive in bursts. ±0.5 % is inaudible.

export interface AudioQueueOptions {
  /** Sample rate of the core. */
  inRate: number;
  /** Sample rate of the sound card (AudioContext.sampleRate). */
  outRate: number;
  /** Target fill level in seconds; playback starts only once it is reached. */
  target?: number;
  /** Largest adjustment of the playback rate, 0.005 = ±0.5 %. 0 turns the correction off. */
  maxAdjust?: number;
  /** Capacity in seconds; beyond it the oldest samples are dropped. */
  capacity?: number;
  /** Controller gains, only for tests and tuning. */
  tuning?: Partial<Tuning>;
}

interface Tuning {
  /** Smoothing of the fill level per block of 128 (exponential filter). */
  smoothing: number;
  /** P term: adjustment at 100 % deviation, as a fraction of maxAdjust. */
  kp: number;
  /** I term: increase per block at 100 % deviation, as a fraction of maxAdjust. */
  ki: number;
}

export const DEFAULT_TUNING: Tuning = { smoothing: 0.01, kp: 1, ki: 0.002 };

export interface AudioQueueStats {
  /** Fill level in seconds. */
  fill: number;
  /** How often the buffer ran empty during playback. */
  underruns: number;
  /** Sample pairs skipped because too much had piled up. */
  dropped: number;
  /** Current adjustment of the playback rate, 0.001 = 0.1 % faster. */
  adjust: number;
}

const FADE = 64; // sample pairs for fading out and crossfading
// Beyond three times the target we jump instead of adjusting: ±0.5 % would need more than a minute
// for a backlog of 400 ms. Normally the fill level only goes up to about 1.5 times the target.
const SKIP_FACTOR = 3;

export class AudioQueue {
  private readonly left: Float32Array;
  private readonly right: Float32Array;
  private readonly size: number;
  private readPos = 0; // integer part of the read position
  private frac = 0; // fractional part for the interpolation
  private count = 0; // buffered sample pairs from readPos
  private primed = false;
  private lastL = 0;
  private lastR = 0;
  // After a jump: distance to the old signal, taken to zero over FADE samples.
  private jumped = false;
  private offsetL = 0;
  private offsetR = 0;
  private offsetLeft = 0;
  private readonly targetFrames: number;
  private readonly maxAdjust: number;
  private readonly baseRatio: number;
  private adjust = 0;
  private integral = 0;
  private smoothed = -1;
  private readonly tuning: Tuning;
  private underruns = 0;
  private dropped = 0;

  constructor(private readonly opts: AudioQueueOptions) {
    this.size = Math.ceil((opts.capacity ?? 0.5) * opts.inRate);
    this.left = new Float32Array(this.size);
    this.right = new Float32Array(this.size);
    this.targetFrames = (opts.target ?? 0.06) * opts.inRate;
    this.maxAdjust = opts.maxAdjust ?? 0.005;
    this.baseRatio = opts.inRate / opts.outRate;
    this.tuning = { ...DEFAULT_TUNING, ...opts.tuning };
  }

  /** Stereo samples of the core, 16 bit interleaved (L, R, L, R …). */
  push(pcm: Int16Array): void {
    const n = pcm.length >> 1;
    for (let i = 0; i < n; i++) {
      if (this.count >= this.size - 2) this.skip(1);
      const w = (this.readPos + this.count) % this.size;
      this.left[w] = pcm[i * 2] / 32768;
      this.right[w] = pcm[i * 2 + 1] / 32768;
      this.count++;
    }
    if (!this.primed && this.count >= this.targetFrames) this.primed = true;
  }

  /** Fills outL/outR completely; an underrun fades out instead of cutting off. */
  pull(outL: Float32Array, outR: Float32Array): void {
    const n = outL.length;
    if (!this.primed) { this.fadeOut(outL, outR, 0); return; }

    if (this.count > this.targetFrames * SKIP_FACTOR) {
      this.skip(this.count - Math.round(this.targetFrames));
      this.smoothed = -1;
    }

    // Control once per block: read faster above the target, slower below.
    // Smoothing over about 0.3 s (with blocks of 128 at 48 kHz: 1/100 per block).
    const { smoothing, kp, ki } = this.tuning;
    this.smoothed = this.smoothed < 0 ? this.count : this.smoothed + (this.count - this.smoothed) * smoothing;
    const error = (this.smoothed - this.targetFrames) / this.targetFrames;
    const max = this.maxAdjust;
    this.integral = Math.max(-max, Math.min(max, this.integral + error * max * ki));
    this.adjust = Math.max(-max, Math.min(max, error * max * kp + this.integral));
    const step = this.baseRatio * (1 + this.adjust);

    for (let i = 0; i < n; i++) {
      if (this.count < 2) {
        // Underrun: fade out the rest, continue only after buffering again.
        this.underruns++;
        this.primed = false;
        this.jumped = true; // fade in again after the underrun
        this.fadeOut(outL, outR, i);
        return;
      }
      const a = this.readPos;
      const b = (a + 1) % this.size;
      const t = this.frac;
      let l = this.left[a] + (this.left[b] - this.left[a]) * t;
      let r = this.right[a] + (this.right[b] - this.right[a]) * t;
      if (this.jumped) {
        this.jumped = false;
        this.offsetL = this.lastL - l;
        this.offsetR = this.lastR - r;
        this.offsetLeft = FADE;
      }
      if (this.offsetLeft > 0) {
        const k = this.offsetLeft-- / FADE;
        l += this.offsetL * k;
        r += this.offsetR * k;
      }
      outL[i] = this.lastL = l;
      outR[i] = this.lastR = r;
      this.frac += step;
      const whole = Math.floor(this.frac);
      this.frac -= whole;
      this.readPos = (this.readPos + whole) % this.size;
      this.count -= whole;
    }
  }

  reset(): void {
    this.readPos = this.count = 0;
    this.frac = 0;
    this.primed = false;
    this.jumped = true;
    this.smoothed = -1;
  }

  stats(): AudioQueueStats {
    return { fill: this.count / this.opts.inRate, underruns: this.underruns, dropped: this.dropped, adjust: this.adjust };
  }

  /** Drops the n oldest sample pairs. */
  private skip(n: number): void {
    this.readPos = (this.readPos + n) % this.size;
    this.count -= n;
    this.dropped += n;
    this.jumped = true;
  }

  private fadeOut(outL: Float32Array, outR: Float32Array, from: number): void {
    // Linear from the last output to zero; if the block is too short, the next one continues.
    let k = 1;
    for (let i = from; i < outL.length; i++) {
      k = Math.max(0, k - 1 / FADE);
      outL[i] = this.lastL * k;
      outR[i] = this.lastR * k;
    }
    this.lastL *= k;
    this.lastR *= k;
  }
}
