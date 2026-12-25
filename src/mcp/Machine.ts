// A C64 without a window that only runs when told to. Between calls it is halted, so results do not
// depend on the clock.
import * as fs from 'fs/promises';
import * as path from 'path';
import { JOY, LibretroCore, type CoreFactory } from '../core/libretro/LibretroCore';
import { viceOptions } from '../core/libretro/viceOptions';
import { DebugController } from '../debug/DebugController';
import { entryPoint } from '../debug/DebugSession';
import type { BreakpointSpec, DebugState, StepMode, StopCause } from '../debug/protocol';
import { findSymbolFile, loadSymbols, SymbolTable } from '../debug/symbols';
import { C64Keyboard } from '../input/C64Keyboard';

const BOOT_FRAMES = 150;
const LOAD_LIMIT = 5000; // frames; a big program from a real drive takes a while
const START_FRAMES = 25;
const STEP_LIMIT = 1000;

/** Special keys for {@link Machine.type} as browser key codes, see keymap.ts. */
const KEYS: Record<string, string> = {
  RETURN: 'Enter', RUNSTOP: 'Escape', RESTORE: 'PageUp', HOME: 'Home', DEL: 'Backspace', SPACE: 'Space', CTRL: 'Tab', CBM: 'ControlLeft',
  UP: 'ArrowUp', DOWN: 'ArrowDown', LEFT: 'ArrowLeft', RIGHT: 'ArrowRight',
  ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`F${n}`, `F${n}`])),
};
export const KEY_NAMES = Object.keys(KEYS);
export const DIRECTIONS: Record<string, number> = { up: JOY.UP, down: JOY.DOWN, left: JOY.LEFT, right: JOY.RIGHT, fire: JOY.B };

export interface RunResult {
  frames: number;
  /** missing if the requested time passed without a stop */
  stop?: StopCause;
  log: string[];
  /** loudest sample, 0 to 1 */
  peak: number;
}

export class Machine {
  private stop: StopCause | undefined;
  private log: string[] = [];
  private readonly controller = new DebugController((e) => {
    if (e.event === 'stopped') this.stop = e.reason;
    else if (e.event === 'log') {
      this.log.push(...e.lines.map((l) => l.text));
      if (e.dropped) this.log.push(`… ${e.dropped} more in this frame`);
    }
  });
  private keyboard = new C64Keyboard(() => {});
  private readonly snapshots = new Map<string, Uint8Array>();
  symbols = new SymbolTable();
  symbolFile: string | undefined;
  program: string | undefined;

  private constructor(readonly core: LibretroCore) {}

  /**
   * Starts and runs to the BASIC prompt, until the program is loaded or to the first stop.
   * breakpoints is called once the symbols are loaded.
   */
  static async start(factory: CoreFactory, opts: { program?: string; symbols?: string; entry?: boolean; breakpoints?: (m: Machine) => BreakpointSpec[] }): Promise<{ machine: Machine; result: RunResult }> {
    const name = opts.program && path.basename(opts.program);
    const data = opts.program ? new Uint8Array(await fs.readFile(opts.program)) : undefined;
    const core = await LibretroCore.create(factory, { ...viceOptions(name), content: name && data ? { name, data } : undefined });
    const m = new Machine(core);
    m.program = opts.program;
    m.symbolFile = opts.symbols ?? (opts.program && findSymbolFile(opts.program));
    if (m.symbolFile) m.symbols = loadSymbols(m.symbolFile);
    m.keyboard = new C64Keyboard((k, down) => core.key(k, down));
    let entry: number | undefined;
    if (opts.entry) {
      entry = data && /\.prg$/i.test(name!) ? entryPoint(data) : undefined;
      if (entry === undefined) throw new Error('No program start found: stop_at_entry needs a PRG with a SYS line or machine code.');
    }
    m.controller.setCore(core);
    m.controller.handle({ op: 'breakpoints', list: opts.breakpoints?.(m) ?? [], entry: entry ?? null });
    let started = false;
    let ready = 0;
    const result = m.advance(data ? LOAD_LIMIT : BOOT_FRAMES, (frame) => {
      if (!data) return false;
      started ||= core.autostartBusy;
      // Wait for the autostart to begin and to end, then give the program a moment to start.
      ready = frame > 20 && !core.autostartBusy ? ready + 1 : 0;
      return entry === undefined && ready > START_FRAMES;
    });
    if (data && !started) result.log.push('Note: the autostart did not begin. Does the program have the right format?');
    return { machine: m, result };
  }

  run(frames: number): RunResult {
    this.controller.resume();
    return this.advance(frames);
  }

  /** Runs for a number of frames, until done or to a stop; the C64 is always halted afterwards. */
  private advance(frames: number, done: (frame: number) => boolean = () => false): RunResult {
    this.stop = undefined;
    this.log = [];
    let n = 0;
    while (n < frames && !this.controller.runFrame()) {
      this.keyboard.frame();
      n++;
      if (done(n)) break;
    }
    const stop = this.stop;
    if (!this.controller.stopped) this.controller.pause();
    let peak = 0;
    for (const v of this.core.takeAudio()) peak = Math.max(peak, Math.abs(v));
    return { frames: n, stop, log: this.log, peak: peak / 32768 };
  }

  step(mode: StepMode, instruction: boolean): RunResult {
    const line = instruction ? undefined : this.symbols.lineAt(this.state().registers.pc);
    this.stop = undefined;
    this.controller.handle({ op: 'step', mode, range: line && [line.start, line.end], code: line && this.symbols.code() });
    if (this.controller.stopped) return { frames: 0, stop: this.stop, log: [], peak: 0 };
    return this.advance(STEP_LIMIT);
  }

  setBreakpoints(list: BreakpointSpec[]): void {
    this.controller.handle({ op: 'breakpoints', list });
  }

  state(): DebugState {
    return this.controller.handle({ op: 'state' }) as DebugState;
  }

  /** {F1} and other special keys in braces, a line break is RETURN. */
  type(text: string): RunResult & { typed: number } {
    const keys = [...text.matchAll(/\{(\w+)\}|\r?\n|[^]/gu)].map((m) => {
      if (m[1] !== undefined) {
        const code = KEYS[m[1].toUpperCase()];
        if (!code) throw new Error(`Unknown key ${m[0]}. Available: ${KEY_NAMES.join(', ')}`);
        return { code, key: code };
      }
      if (m[0].endsWith('\n')) return { code: 'Enter', key: 'Enter' };
      const key = m[0].toLowerCase(); // upper case is the normal case on the C64
      return { code: `char ${key}`, key };
    });
    this.controller.resume();
    const total: RunResult & { typed: number } = { frames: 0, log: [], peak: 0, typed: 0 };
    const run = (frames: number) => {
      const r = this.advance(frames);
      total.frames += r.frames;
      total.log.push(...r.log);
      total.peak = Math.max(total.peak, r.peak);
      total.stop = r.stop;
      if (!r.stop) this.controller.resume();
    };
    for (const k of keys) {
      if (!this.keyboard.press(k)) { this.controller.pause(); throw new Error(`The C64 has no character "${k.key}" (${total.typed} keys typed).`); }
      run(4);
      this.keyboard.release(k.code);
      if (!total.stop) run(4);
      if (total.stop) break;
      total.typed++;
    }
    this.keyboard.releaseAll();
    this.controller.pause();
    return total;
  }

  joystick(port: 1 | 2, state: number): void {
    this.core.joystick(port, state);
  }

  saveSnapshot(name: string): number {
    const data = this.core.saveSnapshot();
    this.snapshots.set(name, data);
    return data.length;
  }

  loadSnapshot(name: string): void {
    const data = this.snapshots.get(name);
    if (!data) throw new Error(`No snapshot "${name}". Available: ${[...this.snapshots.keys()].join(', ') || 'none'}`);
    this.core.loadSnapshot(data);
  }
}
