// Drives the core while debugging. Runs next to the core (webview or headless) so that steps do not
// need a message per instruction. No dependency on Node, VS Code or the DOM.
import { t } from '../l10n';
import type { LibretroCore } from '../core/libretro/LibretroCore';
import type { Registers } from '../core/EmulatorCore';
import { evaluateExpression, type Expr } from './expression';
import { Script, type ScriptFailure, type ScriptStep } from '../test/script';
import type { BreakpointSpec, CallFrame, DebugEvent, DebugRequest, DebugState, StepMode, StopCause } from './protocol';

const JSR = 0x20;
/** Single steps per frame before the caller gets control again. */
const STEP_BUDGET = 20000;
/** Log lines per frame; a logpoint in a tight loop must not flood the console. */
const LOG_LIMIT = 100;
/** A program without a known start: frames after the autostart until the test begins. */
const START_FRAMES = 25;
/** What an instruction does to the stack pointer; needed to detect interrupts. */
const SP_DELTA: Record<number, number> = { 0x20: -2, 0x60: 2, 0x40: 3, 0x48: -1, 0x08: -1, 0x68: 1, 0x28: 1 };

interface Goal {
  mode: StepMode;
  range?: [number, number];
  code?: [number, number][];
  /** At full speed to this address, but only at the same stack depth (recursion). */
  until?: { pc: number; sp: number };
}

const inside = (pc: number, r: [number, number]) => pc >= r[0] && pc <= r[1];

export class DebugController {
  private core: LibretroCore | null = null;
  private readonly user = new Map<number, BreakpointSpec & { hits: number }>();
  private logged: { addr: number; text: string }[] = [];
  private dropped = 0;
  private entry: number | undefined;
  private goal: Goal | null = null;
  private steps: ScriptStep[] | null = null;
  private breakLines: ReadonlySet<number> = new Set();
  private script: Script | null = null;
  /** The test waits for the program: frames so far, and frames since the autostart ended. */
  private pending: { frames: number; ready: number } | null = null;
  private failedLine: number | undefined;
  private watched: ReadonlySet<number> = new Set();
  attached = false;
  stopped = false;

  constructor(private readonly emit: (e: DebugEvent) => void) {}

  /** New core (program loaded): take over the breakpoints, it starts running. */
  setCore(core: LibretroCore): void {
    this.core = core;
    this.goal = null;
    for (const b of this.user.values()) {
      b.hits = 0;
      core.setBreakpoint(b.addr);
    }
    if (this.entry !== undefined) core.setBreakpoint(this.entry);
    this.script = null;
    this.failedLine = undefined;
    this.watched = new Set();
    this.pending = this.steps && { frames: 0, ready: 0 };
    this.resume();
  }

  handle(req: DebugRequest): unknown {
    switch (req.op) {
      case 'attach':
        this.attached = true;
        return;
      case 'detach':
        this.setBreakpoints([], null);
        this.setUntil(undefined);
        this.goal = null;
        this.endScript();
        this.stopped = false;
        this.attached = false;
        return;
      case 'breakpoints': return this.setBreakpoints(req.list, req.entry);
      case 'continue': return this.resume();
      case 'pause': return this.pause();
      case 'step': return this.step(req);
      case 'script':
        this.endScript();
        this.steps = req.steps;
        if (req.now) {
          this.halted();
          this.stopped = false;
          this.startScript();
        }
        return;
      case 'scriptBreakpoints':
        this.breakLines = new Set(req.lines);
        if (this.script) this.script.breakLines = this.breakLines;
        return;
      case 'state': return this.state();
      case 'read': return this.running().readMemory(req.addr, req.len, req.bank);
      case 'write': return this.running().writeMemory(req.addr, req.data, 'cpu');
      case 'register':
        this.halted().writeRegister(req.name, req.value);
        return;
    }
  }

  /** Instead of core.runFrame(). Returns true if the C64 is halted afterwards. */
  runFrame(): boolean {
    const stopped = this.frame();
    this.flushLog();
    return stopped;
  }

  private frame(): boolean {
    const core = this.running();
    if (this.stopped) return true;
    if (this.script?.isParked) {
      this.script.proceed();
      if (this.stopped) return true;
    }
    for (;;) {
      if (this.goal && !this.goal.until) {
        this.advance(this.goal);
        if (this.stopped) return true;
        if (this.goal && !this.goal.until) return false; // rest with the next frame
      }
      if (!core.runFrame()) return this.frameDone();
      const { pc, sp } = core.readRegisters();
      if (this.checkBreakpoint(pc)) return true;
      const until = this.goal?.until;
      if (until && pc === until.pc && sp === until.sp) {
        this.setUntil(undefined);
        if (this.goal!.mode === 'out' || this.leaves(this.goal!, pc)) { this.stop('step'); return true; }
      }
      // Otherwise: helper breakpoint at another call depth, continue within the same frame.
    }
  }

  /** Returns true if the C64 is halted afterwards. */
  private frameDone(): boolean {
    this.script?.frame();
    if (this.pending && this.entry === undefined) {
      const p = this.pending;
      p.ready = ++p.frames > 20 && !this.core!.autostartBusy ? p.ready + 1 : 0;
      if (p.ready > START_FRAMES) this.startScript();
    }
    return this.stopped;
  }

  // --- Test

  /** A test is playing keys and joystick; the user's joystick would interfere. */
  get scripted(): boolean { return this.script !== null; }

  private startScript(): void {
    this.pending = null;
    const script = new Script(this.core!, this.steps!, {
      watch: (addrs) => {
        const old = this.watched;
        this.watched = addrs;
        for (const a of old) if (!this.wanted(a)) this.core!.clearBreakpoint(a);
        for (const a of addrs) this.core!.setBreakpoint(a);
      },
      stop: (reason) => this.stop(reason),
      stepping: () => this.goal !== null,
      moved: () => {
        const b = this.user.get(this.core!.readRegisters().pc);
        if (b && this.hits(b)) this.stop('breakpoint');
      },
      done: (failure) => this.scriptDone(failure),
    });
    script.breakLines = this.breakLines;
    this.script = script;
    script.proceed();
  }

  private scriptDone(failure?: ScriptFailure): void {
    this.script = null;
    this.failedLine = failure?.line;
    this.emit({ event: 'script', failure });
    if (failure) this.stop('test');
  }

  private endScript(): void {
    this.script?.dispose();
    this.script = this.pending = this.steps = null;
    this.failedLine = undefined;
  }

  pause(): void {
    if (this.stopped) return;
    this.running().halt();
    this.stop('pause');
  }

  resume(): void {
    if (!this.stopped) return;
    this.failedLine = undefined;
    if (this.script) this.script.stopNext = false;
    this.stopped = false;
    this.emit({ event: 'continued' });
  }

  private step(req: { mode: StepMode; range?: [number, number]; code?: [number, number][] }): void {
    this.halted();
    if (this.script?.isParked) { this.stepScript(req.mode); return; }
    this.goal = { mode: req.mode, range: req.range, code: req.code };
    if (req.mode === 'out') {
      const frame = this.calls()[0];
      if (!frame) { this.goal = null; throw new Error(t('There is no return to a caller on the stack.')); }
      this.setUntil({ pc: frame.ret, sp: frame.sp });
    }
    this.stopped = false; // runFrame does the rest, a short step is already done here
    if (req.mode !== 'out') this.advance(this.goal);
  }

  /** Halted in the test file: one step of the test, or into the program that it runs. */
  private stepScript(mode: StepMode): void {
    const script = this.script!;
    script.stopNext = true;
    this.stopped = false; // the next frame does the rest
    if (mode !== 'in') return;
    script.proceed();
    if (this.stopped || !script.isWaiting) return;
    script.stopNext = false;
    this.stop('step');
  }

  /** Instruction by instruction until the goal is reached or a stretch has to run at full speed. */
  private advance(goal: Goal): void {
    const core = this.core!;
    for (let n = 0; n < STEP_BUDGET; n++) {
      const before = core.readRegisters();
      const op = core.readMemory(before.pc, 1)[0];
      if (op === JSR) {
        const target = this.word(before.pc + 1);
        if (goal.mode === 'over' || (goal.code && !goal.code.some((r) => inside(target, r)))) {
          this.setUntil({ pc: (before.pc + 3) & 0xffff, sp: before.sp });
          return;
        }
      }
      core.step();
      const after = core.readRegisters();
      if (this.checkBreakpoint(after.pc)) return;
      const back = this.interrupted(op, before, after);
      if (back) { this.setUntil(back); return; }
      if (this.leaves(goal, after.pc, before.pc)) { this.stop('step'); return; }
    }
  }

  /** Did an interrupt arrive instead of the next instruction? Then the goal after its RTI. */
  private interrupted(op: number, before: Registers, after: Registers): { pc: number; sp: number } | undefined {
    if (op === 0x00) return undefined; // BRK goes there by itself
    const sp = op === 0x9a ? before.x : (before.sp + (SP_DELTA[op] ?? 0)) & 0xff;
    if (after.sp !== ((sp - 3) & 0xff)) return undefined;
    if (after.pc !== this.word(0xfffe) && after.pc !== this.word(0xfffa)) return undefined;
    const stack = this.core!.readMemory(0x100, 0x100, 'ram');
    return { pc: stack[(after.sp + 2) & 0xff] | (stack[(after.sp + 3) & 0xff] << 8), sp };
  }

  /** A source line ends when execution leaves it or goes backwards within it (loop). */
  private leaves(goal: Goal, pc: number, from = -1): boolean {
    return !goal.range || !inside(pc, goal.range) || pc <= from;
  }

  private checkBreakpoint(pc: number): boolean {
    if (pc === this.entry) {
      this.entry = undefined;
      if (!this.user.has(pc)) this.core!.clearBreakpoint(pc);
      if (!this.pending) { this.stop('entry'); return true; }
      this.startScript();
      // The test may already have sent the CPU somewhere else.
      if (this.stopped || this.script?.callSp !== undefined || this.core!.readRegisters().pc !== pc) return this.stopped;
    } else if (this.script?.arrives(pc, this.core!.readRegisters().sp)) {
      const b = this.user.get(pc);
      this.script.arrived(b !== undefined && this.hits(b));
      return this.stopped;
    }
    const b = this.user.get(pc);
    if (!b || !this.hits(b)) return false;
    this.stop('breakpoint');
    return true;
  }

  /** Checks condition and counter; logpoints write and never stop. */
  private hits(b: BreakpointSpec & { hits: number }): boolean {
    if (!b.condition && !b.hit && !b.log) return true;
    const core = this.core!;
    const regs = core.readRegisters();
    const value = (e: Expr) => evaluateExpression(e, { reg: (n) => regs[n], byte: (a) => core.readMemory(a, 1)[0] });
    if (b.condition && !value(b.condition)) return false;
    b.hits++;
    if (b.hit?.from !== undefined && b.hits < b.hit.from) return false;
    if (b.hit?.every !== undefined && b.hits % b.hit.every) return false;
    if (!b.log) return true;
    if (this.logged.length >= LOG_LIMIT) this.dropped++;
    else {
      const show = (v: number) => (v < 0 ? String(v) : `$${v.toString(16).toUpperCase().padStart(v > 0xff ? 4 : 2, '0')}`);
      this.logged.push({ addr: b.addr, text: b.log.map((p) => (typeof p === 'string' ? p : show(value(p)))).join('') });
    }
    return false;
  }

  private flushLog(): void {
    if (!this.logged.length) return;
    this.emit({ event: 'log', lines: this.logged, dropped: this.dropped });
    this.logged = [];
    this.dropped = 0;
  }

  private stop(reason: StopCause): void {
    this.setUntil(undefined);
    this.goal = null;
    this.flushLog();
    this.stopped = true;
    this.emit({ event: 'stopped', reason });
  }

  private setBreakpoints(list: BreakpointSpec[], entry?: number | null): void {
    const old = [...this.user.keys(), ...(this.entry === undefined ? [] : [this.entry])];
    const hits = new Map([...this.user].map(([a, b]) => [a, b.hits]));
    this.user.clear();
    for (const b of list) this.user.set(b.addr, { ...b, hits: hits.get(b.addr) ?? 0 });
    if (entry !== undefined) this.entry = entry ?? undefined;
    if (!this.core) return; // setCore catches up
    for (const a of old) if (!this.wanted(a)) this.core.clearBreakpoint(a);
    for (const a of this.user.keys()) this.core.setBreakpoint(a);
    if (this.entry !== undefined) this.core.setBreakpoint(this.entry);
  }

  private setUntil(until: Goal['until']): void {
    const old = this.goal?.until;
    if (this.goal) this.goal.until = until;
    if (old && !this.wanted(old.pc)) this.core?.clearBreakpoint(old.pc);
    if (until) this.core!.setBreakpoint(until.pc);
  }

  private wanted(addr: number): boolean {
    return this.user.has(addr) || this.entry === addr || this.goal?.until?.pc === addr || this.watched.has(addr);
  }

  private state(): DebugState {
    const core = this.halted();
    const line = this.failedLine ?? this.script?.line;
    return {
      registers: core.readRegisters(), cycles: core.cycles(), calls: this.calls(),
      ...(line !== undefined && { test: { line, before: this.failedLine !== undefined || this.script!.isParked, callSp: this.script?.callSp } }),
    };
  }

  /**
   * Return addresses on the stack: two bytes that point behind a JSR. The 6502 has no stack frames;
   * values pushed with PHA can look like this by chance.
   */
  private calls(): CallFrame[] {
    const mem = this.core!.readMemory(0, 0x10000);
    const out: CallFrame[] = [];
    for (let i = this.core!.readRegisters().sp + 1; i < 0xff; i++) {
      const last = mem[0x100 + i] | (mem[0x101 + i] << 8); // points to the last byte of the JSR
      if (last < 2 || mem[last - 2] !== JSR) continue;
      out.push({ call: last - 2, target: mem[last - 1] | (mem[last] << 8), ret: (last + 1) & 0xffff, sp: i + 1 });
      i++;
    }
    return out;
  }

  private word(addr: number): number {
    const at = (a: number) => this.core!.readMemory(a & 0xffff, 1)[0];
    return at(addr) | (at(addr + 1) << 8);
  }

  private running(): LibretroCore {
    if (!this.core) throw new Error(t('The C64 is still starting.'));
    return this.core;
  }

  private halted(): LibretroCore {
    if (!this.stopped) throw new Error(t('The C64 is running; pause it first.'));
    return this.running();
  }
}
