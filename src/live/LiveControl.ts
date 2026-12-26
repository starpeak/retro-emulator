// Lets another program use the computer in the tab while the user watches. Runs next to the core, without DOM; the clock
// belongs to the tab, so this only waits for its frames.
import type { LibretroCore } from '../core/libretro/LibretroCore';
import type { DebugController } from '../debug/DebugController';
import type { DebugEvent, Entries, StopCause } from '../debug/protocol';
import type { Keyboard } from '../input/Keyboard';
import { KEY_FRAMES, parseKeys, unknownCharacter } from '../input/typing';
import { t } from '../l10n';
import type { LivePicture, LiveRequest, LiveState, RunResult } from './protocol';

const STEP_LIMIT = 1000;

/** The tab. Its pause button and the debugger can both halt the computer. */
export interface LiveTab {
  core(): LibretroCore | null;
  keyboard(): Keyboard;
  paused(): boolean;
  setPaused(paused: boolean): void;
  loading(): boolean;
}

interface Waiting { left: number; halt: boolean; result: RunResult; resolve(r: RunResult): void; reject(e: Error): void }

export class LiveControl {
  private waiting: Waiting | undefined;
  private starts = 0;
  private readonly located = new Map<number, Entries>();
  private readonly joy = [0, 0];
  private readonly snapshots = new Map<string, { data: Uint8Array; basicSp: number }>();

  constructor(private readonly debug: DebugController, private readonly tab: LiveTab) {}

  /** Somebody waits for frames: the computer has to run on, also behind another tab. */
  get busy(): boolean { return this.waiting !== undefined; }
  joystick(port: 1 | 2): number { return this.joy[port - 1]; }

  // --- From the tab

  /** Another program or computer has started. */
  started(): void {
    this.starts++;
    this.snapshots.clear();
    this.located.clear();
    this.joy.fill(0);
    this.end(new Error(t('Another program was started in the tab.')));
  }

  /** After every frame. */
  frame(): void {
    const w = this.waiting;
    if (!w) return;
    w.result.frames++;
    if (--w.left > 0) return;
    this.finish();
    if (w.halt) this.debug.pause();
  }

  sound(pcm: Int16Array): void {
    if (!this.waiting) return;
    let peak = 0;
    for (const v of pcm) peak = Math.max(peak, Math.abs(v));
    this.waiting.result.peak = Math.max(this.waiting.result.peak, peak / 32768);
  }

  event(e: DebugEvent): void {
    if (e.event === 'stopped') this.finish(e.reason, e.access, e.copper);
    if (e.event === 'section') this.located.set(e.index, e.entries);
    if (e.event !== 'log' || !this.waiting) return;
    this.waiting.result.log.push(...e.lines.map((l) => l.text), ...(e.dropped ? [`… ${e.dropped} more in this frame`] : []));
  }

  /** The user has pressed the pause button. */
  userPaused(): void { this.finish('pause'); }

  /** Whoever was connected is gone. */
  release(): void {
    this.joy.fill(0);
    this.end(new Error(t('The connection has ended.')));
  }

  // --- Requests

  handle(r: LiveRequest): unknown {
    switch (r.op) {
      case 'info': return this.state();
      case 'run': return this.run(r.frames);
      case 'step': {
        if (!this.debug.stopped) this.halt();
        const done = this.wait(STEP_LIMIT, true);
        try { this.debug.handle(r.request); } catch (e) { this.end(e as Error); }
        return done;
      }
      case 'type': return this.type(r.text);
      case 'joystick': this.joy[r.port - 1] = r.state; return;
      case 'mouse': return this.mouse(r.dx, r.dy, r.buttons, r.frames);
      case 'halt': return this.halt();
      case 'continue': return this.go();
      case 'pictures': return this.core.shown.flatMap((of): LivePicture[] => {
        const p = this.core.picture(of);
        return p ? [{ width: p.width, height: p.height, data: p.data.slice() }] : [];
      });
      case 'save': {
        const data = this.core.saveSnapshot();
        this.snapshots.set(r.name, { data, basicSp: this.debug.basicSp });
        return data.length;
      }
      case 'load': {
        const saved = this.snapshots.get(r.name);
        if (!saved) throw new Error(`No snapshot "${r.name}". Available: ${[...this.snapshots.keys()].join(', ') || 'none'}`);
        this.core.loadSnapshot(saved.data);
        this.debug.basicSp = saved.basicSp;
      }
    }
  }

  private get core(): LibretroCore {
    const core = this.tab.core();
    if (!core) throw new Error(t('No computer is running in the tab.'));
    return core;
  }

  private get halted(): boolean { return this.tab.paused() || this.debug.stopped; }

  private state(): LiveState {
    const core = this.tab.core();
    if (!core) return { start: this.starts, fps: 50, canDebug: false, shown: [], chips: [], halted: true, loading: false, basic: false, located: [] };
    if (this.tab.paused() && core.canDebug) this.halt(); // paused by the user: only the debugger can show registers then
    return { computer: core.computer, start: this.starts, fps: core.av.fps, canDebug: core.canDebug, shown: [...core.shown], chips: [...core.chips], halted: this.halted, loading: this.tab.loading(), basic: this.debug.knowsBasic, located: [...this.located] };
  }

  /** The debugger takes over a manual pause, so that there is only one. */
  private halt(): void {
    void this.core;
    if (this.tab.paused()) this.tab.setPaused(false);
    this.debug.pause();
  }

  private go(): void {
    void this.core;
    if (this.tab.paused()) this.tab.setPaused(false);
    this.debug.resume();
  }

  private run(frames: number, halt = this.halted): Promise<RunResult> {
    const done = this.wait(frames, halt);
    this.go();
    return done;
  }

  private wait(frames: number, halt: boolean): Promise<RunResult> {
    void this.core;
    if (this.waiting) throw new Error('Another call is still waiting for the computer.');
    return new Promise((resolve, reject) => { this.waiting = { left: frames, halt, result: { frames: 0, log: [], peak: 0 }, resolve, reject }; });
  }

  private finish(stop?: StopCause, access?: RunResult['access'], copper?: number): void {
    const w = this.waiting;
    this.waiting = undefined;
    w?.resolve({ ...w.result, stop, access, copper });
  }

  private end(e: Error): void {
    const w = this.waiting;
    this.waiting = undefined;
    w?.reject(e);
  }

  private async type(text: string): Promise<RunResult & { typed: number }> {
    const keys = parseKeys(text);
    const { halted } = this;
    const total: RunResult & { typed: number } = { frames: 0, log: [], peak: 0, typed: 0 };
    const run = async () => {
      const r = await this.run(KEY_FRAMES, false);
      total.frames += r.frames;
      total.log.push(...r.log);
      total.peak = Math.max(total.peak, r.peak);
      total.stop = r.stop;
    };
    try {
      for (const k of keys) {
        if (!this.tab.keyboard().press(k)) throw unknownCharacter(k.key, total.typed);
        try { await run(); } finally { this.tab.keyboard().release(k.code); }
        if (!total.stop) await run();
        if (total.stop) break;
        total.typed++;
      }
    } finally {
      if (halted && !this.halted && this.tab.core()) this.halt();
    }
    return total;
  }

  private async mouse(dx: number, dy: number, buttons: number, frames: number): Promise<RunResult> {
    const { halted, core } = this;
    let r: RunResult = { frames: 0, log: [], peak: 0 };
    try {
      for (let i = 0; i < frames && !r.stop; i++) {
        core.mouse(dx / frames, dy / frames, buttons);
        const next = await this.run(1, false);
        r = { ...next, frames: r.frames + next.frames, log: [...r.log, ...next.log], peak: Math.max(r.peak, next.peak) };
      }
    } finally {
      core.mouse(0, 0, 0);
      if (halted && !this.halted && this.tab.core()) this.halt();
    }
    return r;
  }
}
