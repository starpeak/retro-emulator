// Audio output of the webview: AudioContext with AudioWorklet, fed with the samples of the core.
// The browser allows sound only after a user action; until then push() drops the samples.

import { t } from '../l10n';
import type { WorkletIn, WorkletOut } from './audio-worklet';

export type AudioStats = Omit<WorkletOut, 'type'>;

export class AudioOutput {
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private starting: Promise<void> | null = null;
  private inRate = 48000;
  private lastStats: AudioStats | null = null;

  constructor(private readonly workletUrl: string, private readonly onError: (msg: string) => void) {}

  /** Call on click or key press; starts the sound the first time. */
  start(): void {
    if (this.ctx) { void this.ctx.resume(); return; }
    if (this.starting) return;
    this.starting = (async () => {
      try {
        const ctx = new AudioContext({ latencyHint: 'interactive' });
        await ctx.audioWorklet.addModule(this.workletUrl);
        const node = new AudioWorkletNode(ctx, 'emulator-audio', { numberOfInputs: 0, outputChannelCount: [2] });
        node.port.onmessage = (e: MessageEvent<WorkletOut>) => {
          if (e.data.type === 'stats') { const { type: _t, ...s } = e.data; this.lastStats = s; }
        };
        node.connect(ctx.destination);
        this.ctx = ctx;
        this.node = node;
        this.post({ type: 'config', inRate: this.inRate });
      } catch (e) {
        this.onError(t('Sound is not available: {0}', (e as Error).message));
      } finally {
        this.starting = null;
      }
    })();
  }

  /** Pauses the sound; start() resumes it. */
  stop(): void {
    this.reset();
    void this.ctx?.suspend();
  }

  /** New core or new sample rate: clear the buffer, let the controller settle again. */
  configure(inRate: number): void {
    this.inRate = inRate;
    this.post({ type: 'config', inRate });
  }

  /** Clears the buffer, for example after a pause or when the tab was in the background. */
  reset(): void {
    this.post({ type: 'reset' });
  }

  push(pcm: Int16Array): void {
    if (pcm.length === 0 || !this.node || this.ctx?.state !== 'running') return;
    this.node.port.postMessage({ type: 'samples', pcm } satisfies WorkletIn, [pcm.buffer]);
  }

  get running(): boolean {
    return this.ctx?.state === 'running';
  }

  /** Last report from the audio thread (about once per second). */
  get stats(): AudioStats | null {
    return this.lastStats;
  }

  private post(msg: WorkletIn): void {
    this.node?.port.postMessage(msg);
  }
}
