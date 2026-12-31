// Drives the core while debugging. Runs next to the core (webview or headless) so that steps do not
// need a message per instruction. No dependency on Node, VS Code or the DOM.
import { t } from '../l10n';
import type { LibretroCore } from '../core/libretro/LibretroCore';
import type { MemoryAccess, Registers } from '../core/EmulatorCore';
import { sized, Z80 } from './cpu';
import { evaluateExpression, type Expr } from './expression';
import { Script, type ScriptFailure, type ScriptStep } from '../test/script';
import { basicPlaces, digits, isReady, located, markOf, NOWHERE, numberIn, statementAt, unlocated } from './interpreter';
import type { BasicProgram, BreakpointSpec, CallFrame, DataBreakpointSpec, DebugEvent, DebugRequest, DebugState, Entries, Signature, StepMode, StopCause } from './protocol';

/** Single steps per frame before the caller gets control again. */
const STEP_BUDGET = 20000;
/** Log lines per frame; a logpoint in a tight loop must not flood the console. */
const LOG_LIMIT = 100;
/** A program without a known start: frames after the autostart until the test begins. */
const START_FRAMES = 25;
/** Without anything to load: frames until the BASIC prompt is there. */
const BOOT_FRAMES = 150;

interface Goal {
  mode: StepMode;
  range?: [number, number];
  code?: [number, number][];
  /** GOSUBs at the start of a step in BASIC. */
  basic?: number;
  /** At full speed to this address, but only at the same stack depth (recursion). */
  until?: { pc: number; sp: number };
}

const inside = (pc: number, r: [number, number]) => pc >= r[0] && pc <= r[1];

export class DebugController {
  private core: LibretroCore | null = null;
  /** Breakpoints of the copper or in the display list of ANTIC, which of them the core knows, and the one that is to stop the computer. */
  private copper = new Map<number, BreakpointSpec & { hits: number }>();
  private copperSet: number[] = [];
  private copperAt: number | undefined;
  private readonly user = new Map<number, BreakpointSpec & { hits: number }>();
  private data: (DataBreakpointSpec & { hits: number })[] = [];
  /** The core watches memory for them. */
  private watching = false;
  /** How to recognise the parts of the program, if the operating system decides where they are. */
  private sections: Signature[] = [];
  private sectionsLeft = new Set<number>();
  /** The program that the operating system is loading, how to recognise it, and when to give up. */
  private awaited: { program: Signature; frames: number; limit: number; reached: boolean } | null = null;
  /** Halted at the entry of a part until whoever has the symbols has placed its breakpoints: 'told', then 'located'. */
  private locating: 'told' | 'located' | null = null;
  private hold = true;
  /** Data breakpoints take effect at this address of a newly loaded program. */
  private start: number | undefined;
  /** Program is loading: data breakpoints are off. */
  private loading: { frames: number; ready: number; seen: boolean } | null = null;
  /** The access that stops the computer. */
  private access: MemoryAccess | undefined;
  private logged: { addr: number; text: string }[] = [];
  private dropped = 0;
  private entry: number | undefined;
  private basic: BasicProgram | null = null;
  /** markOf() at the last statement of BASIC. */
  basicSp = 0xff;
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

  /**
   * New core (program loaded): take over the breakpoints, it starts running.
   * awaited: the operating system loads this program first, which takes at most that many frames.
   */
  setCore(core: LibretroCore, awaited?: { program: Signature; limit: number }): void {
    this.core = core;
    this.awaited = awaited && core.canDebug ? { ...awaited, frames: 0, reached: false } : null;
    this.goal = null;
    if (!core.canDebug) this.start = undefined;
    for (const b of this.user.values()) {
      b.hits = 0;
      if (core.canDebug) core.setBreakpoint(b.addr);
    }
    if (this.entry !== undefined && core.canDebug) core.setBreakpoint(this.entry);
    if (this.basic && core.canDebug) this.setBasic({ ...this.basic, interpreter: unlocated(this.basic.interpreter) });
    this.basicSp = 0xff;
    for (const b of [...this.data, ...this.copper.values()]) b.hits = 0;
    this.copperAt = undefined;
    this.copperSet = [];
    this.watching = false;
    this.access = undefined;
    this.loading = { frames: 0, ready: 0, seen: false };
    if (this.start !== undefined) core.setBreakpoint(this.start);
    this.lookForSections();
    this.script = null;
    this.failedLine = undefined;
    this.watched = new Set();
    this.pending = this.steps && { frames: 0, ready: 0 };
    this.resume();
  }

  /** After a reset the program is loaded again, maybe somewhere else. */
  reloaded(): void {
    if (this.awaited) Object.assign(this.awaited, { frames: 0, reached: false });
    this.lookForSections();
  }

  /** The operating system is still loading the program: frames so far. undefined: it runs, or nobody knows. */
  get loadingFrames(): number | undefined {
    return this.awaited && !this.awaited.reached ? this.awaited.frames : undefined;
  }

  private lookForSections(): void {
    this.locating = null;
    this.sectionsLeft = new Set(this.core?.canDebug ? this.sections.keys() : []);
    if (!this.core?.canDebug || !this.core.cpu.bigEndian) return;
    // The first part that the debugger looks for is reached at the same moment as the program.
    const program = this.awaited && !this.awaited.reached ? [this.awaited.program] : [];
    this.core.findSections(this.sections.length ? this.sections : program);
  }

  /** The CPU is at the first instruction of a part of the program. */
  private sectionReached(pc: number): void {
    const index = this.core!.sectionFound();
    this.sectionsLeft.delete(index);
    this.locating = this.hold ? 'told' : 'located';
    this.emit({ event: 'section', index, entries: this.entriesOf(this.sections[index], pc) });
  }

  /** AmigaDOS puts two longwords before every hunk: its size with them, and where the next one is, divided by 4. */
  private entriesOf({ hunks }: Signature, first: number): Entries {
    if (!hunks) return [first];
    let next = first;
    return hunks.map((size, i) => {
      if (!next || !this.isHunk(next, size)) return i ? null : first;
      const at = next;
      next = this.long(at - 4) * 4;
      if (next) next += 4;
      return at;
    });
  }

  private isHunk(addr: number, size: number): boolean {
    const more = this.long(addr - 8) - 8 - size;
    return more >= 0 && more < 16; // rounded up
  }

  private long(addr: number): number {
    try {
      return new DataView(this.core!.readMemory(addr, 4).slice().buffer).getUint32(0);
    } catch { // no memory there: not the list of AmigaDOS
      return 0;
    }
  }

  /** In a program that already runs. */
  private findEntries(signature: Signature): Entries | null {
    for (let at = this.core!.find(signature); at !== undefined; at = this.core!.find(signature, at + 2)) {
      // The buffer of the disk drive has the same bytes.
      if (!signature.hunks || this.isHunk(at, signature.hunks[0])) return this.entriesOf(signature, at);
    }
    return null;
  }

  /** Now that the breakpoints are in place: do they concern the current instruction? */
  private sectionLocated(): void {
    this.locating = null;
    if (!this.sectionsLeft.size) this.dataReady();
    const { pc } = this.core!.readRegisters();
    if (this.checkBreakpoint(pc)) return;
    if (this.goal && !this.goal.until && this.leaves(this.goal, pc)) this.stop('step');
  }

  handle(req: DebugRequest): unknown {
    switch (req.op) {
      case 'attach':
        this.attached = true;
        this.dataReady(); // whatever is running now has long been loaded
        return this.core?.computer.machine;
      case 'detach':
        this.setBreakpoints([], null, [], null, []);
        this.setUntil(undefined);
        this.goal = null;
        this.setBasic(null);
        this.endScript();
        this.sections = [];
        this.lookForSections();
        this.breakLines = new Set(); // the next session only sends lines if there are any
        this.stopped = false;
        this.attached = false;
        return;
      case 'breakpoints': return this.setBreakpoints(req.list, req.entry, req.data, req.start, req.copper);
      case 'sections':
        this.sections = req.signatures;
        this.hold = req.hold ?? true;
        this.lookForSections();
        if (!req.running || !this.core?.canDebug) return;
        return this.sections.map((s) => this.findEntries(s));
      case 'find': return req.signatures.map((s) => (this.core?.canDebug ? this.findEntries(s) : null));
      case 'basic': return this.setBasic(req.program);
      case 'located':
        if (this.locating) this.locating = 'located';
        return;
      case 'continue': return this.resume();
      case 'pause': return this.pause();
      case 'step': return this.step(req);
      case 'script':
        this.endScript();
        this.steps = req.steps;
        if (this.locating) this.pending = { frames: 0, ready: 0 }; // the labels became known just now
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
      case 'blits': return this.running().blits();
      case 'sprites': return this.running().sprites();
      case 'cells': return req.list.map(([addr, len]) => this.running().readMemory(addr, len));
      case 'evaluate': {
        let regs: Registers | undefined;
        return req.list.map((e) => this.evaluate(e, (n) => (regs ??= this.halted().readRegisters())[n]));
      }
      case 'disassemble': {
        const core = this.running();
        return core.cpu.disassemble(core, req.addr, req.offset, req.count, req.starts);
      }
      case 'write': return this.running().writeMemory(req.addr, req.data, req.bank ?? 'cpu');
      case 'register':
        this.halted().writeRegister(req.name, req.value);
        return;
    }
  }

  /** Instead of core.runFrame(). Returns true if the computer is halted afterwards. */
  runFrame(): boolean {
    const stopped = this.frame();
    this.flushLog();
    return stopped;
  }

  private frame(): boolean {
    const core = this.running();
    if (this.stopped || this.locating === 'told') return true;
    if (this.locating) {
      this.sectionLocated();
      if (this.stopped) return true;
    }
    if (this.basic?.interpreter.statement === NOWHERE) this.setBasic(this.basic); // the ROM may have appeared
    if (this.script?.isParked) {
      this.script.proceed();
      if (this.stopped) return true;
    }
    for (;;) {
      if (this.goal && !this.goal.until && this.goal.basic === undefined) {
        this.advance(this.goal);
        if (this.stopped || this.isLocating) return true;
        if (this.goal && !this.goal.until) return false; // rest with the next frame
      }
      const reason = core.runFrame();
      if (!reason) return this.frameDone();
      const { pc, sp } = core.readRegisters();
      if (reason === 'section') {
        if (this.awaited) this.awaited.reached = true;
        if (!this.sections.length) continue; // only the end of loading was of interest
        this.sectionReached(pc);
        if (this.isLocating) return true;
        this.sectionLocated();
        if (this.stopped) return true;
        continue;
      }
      this.checkData();
      this.checkCopper();
      if (this.checkBreakpoint(pc)) return true;
      const until = this.goal?.until;
      if (until && pc === until.pc && sp === until.sp) {
        this.setUntil(undefined);
        if (this.goal!.mode === 'out' || this.leaves(this.goal!, pc)) { this.stop('step'); return true; }
      }
      // Otherwise: helper breakpoint at another call depth, continue within the same frame.
    }
  }

  /** A method because the event above can change it. */
  private get isLocating(): boolean { return this.locating === 'told'; }

  /** Returns true if the computer is halted afterwards. */
  private frameDone(): boolean {
    if (this.awaited && !this.awaited.reached && ++this.awaited.frames >= this.awaited.limit) this.awaited.reached = true; // something is wrong: show it
    if (this.loading && !this.sectionsLeft.size) {
      const l = this.loading;
      const busy = this.core!.autostartBusy;
      l.seen ||= busy;
      l.ready = ++l.frames > (l.seen ? 20 : BOOT_FRAMES) && !busy ? l.ready + 1 : 0;
      if (l.ready > START_FRAMES) this.dataReady();
    }
    this.script?.frame();
    if (this.pending && this.entry === undefined && !this.sectionsLeft.size) {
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
        const { pc } = this.core!.readRegisters();
        const b = this.user.get((pc === this.basic?.interpreter.statement ? statementAt(this.core!, this.basic) : undefined) ?? pc);
        if (b && this.hits(b)) this.stop('breakpoint');
      },
      done: (failure) => this.scriptDone(failure),
    }, this.basic);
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

  get knowsBasic(): boolean { return this.basic !== null; }

  pause(): void {
    if (this.stopped) return;
    const core = this.running();
    if (core.canDebug) core.halt(); // otherwise it stands still because nobody lets it run
    this.stop('pause');
  }

  resume(): void {
    if (!this.stopped) return;
    this.failedLine = undefined;
    if (this.script) this.script.stopNext = false;
    this.stopped = false;
    this.emit({ event: 'continued' });
  }

  private setBasic(program: BasicProgram | null): void {
    const old = this.basic?.interpreter.statement;
    this.basic = program && this.core?.canDebug ? { ...program, interpreter: located(this.core, program.interpreter) } : program;
    if (!this.core?.canDebug) return;
    if (old !== undefined && !this.wanted(old)) this.core.clearBreakpoint(old);
    const { statement } = this.basic?.interpreter ?? {};
    if (statement !== undefined && statement !== NOWHERE) this.core.setBreakpoint(statement);
  }

  /** The interpreter begins a statement. Outside of the program it is a command that somebody typed. */
  private statement(): boolean {
    const { core, basic, goal } = this;
    const text = statementAt(core!, basic!);
    if (text === undefined) return false;
    if (this.loading && text === basic!.first) this.dataReady();
    this.basicSp = markOf(core!, basic!);
    if (text === this.entry) {
      this.entry = undefined;
      if (!this.pending) { this.stop('entry'); return true; }
      this.startScript();
      if (this.stopped || statementAt(core!, basic!) !== text) return this.stopped; // the test may have begun with a call
    } else {
      const reached = this.script?.statement(text, this.gosubs());
      if (reached === 'moved') return this.stopped;
      if (reached) {
        const b = this.user.get(text);
        this.script!.arrived((b !== undefined && this.hits(b)) || this.access !== undefined);
        this.access = undefined;
        return this.stopped;
      }
    }
    const b = this.user.get(text);
    if (this.access || (b && this.hits(b))) { this.stop('breakpoint'); return true; }
    if (goal?.basic === undefined) return false;
    const depth = this.gosubs();
    if (goal.mode === 'out' ? depth >= goal.basic : (goal.mode === 'over' && depth > goal.basic) || (depth === goal.basic && inside(text, goal.range!) && text !== goal.range![0])) return false;
    this.stop('step');
    return true;
  }

  private gosubs(): number { return (basicPlaces(this.core!, this.basic!, this.basicSp)?.length ?? 1) - 1; }

  private step(req: { mode: StepMode; range?: [number, number]; code?: [number, number][]; basic?: boolean }): void {
    this.halted();
    if (this.script?.isParked) { this.stepScript(req.mode); return; }
    if (req.basic && this.basic) {
      const depth = this.gosubs();
      if (req.mode === 'out' && !depth) throw new Error(t('There is no return to a caller on the stack.'));
      this.goal = { mode: req.mode, range: req.range, basic: depth };
      this.stopped = false; // runFrame does the rest
      return;
    }
    this.goal = { mode: req.mode, range: req.range, code: req.code };
    if (req.mode === 'out') {
      const core = this.core!;
      const frame = core.cpu.calls(core, core.readRegisters())[0];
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
      const call = core.cpu.call(core, before);
      if (call && (goal.mode === 'over' || (goal.code && !goal.code.some((r) => call.target !== undefined && inside(call.target, r))))) {
        this.setUntil({ pc: call.ret, sp: before.sp });
        return;
      }
      const reason = core.step();
      const after = core.readRegisters();
      this.checkData();
      this.checkCopper();
      if (reason === 'section') {
        this.sectionReached(after.pc);
        if (this.isLocating) return;
        this.sectionLocated();
        if (this.stopped) return;
        continue;
      }
      if (this.checkBreakpoint(after.pc)) return;
      const back = core.cpu.interrupted(core, before, after);
      if (back) { this.setUntil(back); return; }
      if (this.leaves(goal, after.pc, before.pc)) { this.stop('step'); return; }
    }
  }

  /** A source line ends when execution leaves it or goes backwards within it (loop). */
  private leaves(goal: Goal, pc: number, from = -1): boolean {
    return !goal.range || !inside(pc, goal.range) || pc <= from;
  }

  private checkBreakpoint(pc: number): boolean {
    if (this.loading && pc === this.start) this.dataReady();
    if (this.basic && pc === this.basic.interpreter.statement && this.statement()) return true;
    if (pc === this.entry) {
      this.entry = undefined;
      if (!this.user.has(pc)) this.core!.clearBreakpoint(pc);
      if (!this.pending) { this.stop('entry'); return true; }
      this.startScript();
      // The test may already have sent the CPU somewhere else.
      if (this.stopped || this.script?.callSp !== undefined || this.core!.readRegisters().pc !== pc) return this.stopped;
    } else if (this.script?.arrives(pc, this.core!.readRegisters().sp)) {
      const b = this.user.get(pc);
      const own = b !== undefined && this.hits(b);
      this.script.arrived(own || this.access !== undefined || this.copperAt !== undefined);
      this.access = this.copperAt = undefined; // the return of a call goes on
      return this.stopped;
    }
    const b = this.user.get(pc);
    const own = b !== undefined && this.hits(b);
    if (!own && !this.access && this.copperAt === undefined) return false;
    this.stop('breakpoint');
    return true;
  }

  /** Accesses of the last instruction; remembers the first one that is to stop the computer. */
  private checkData(): void {
    if (!this.watching) return;
    for (const a of this.core!.takeAccesses()) {
      for (const b of this.data) {
        if (a.addr + a.size <= b.addr || a.addr >= b.addr + b.len || b.access === (a.write ? 'read' : 'write')) continue;
        if (this.hits(b, a)) this.access ??= a;
      }
    }
  }

  private checkCopper(): void {
    if (!this.copperSet.length) return;
    const at = this.core!.takeCopper();
    const b = at === undefined ? undefined : this.copper.get(at);
    if (b && this.hits(b)) this.copperAt ??= at;
  }

  private dataReady(): void {
    this.loading = null;
    if (this.core?.canDebug && this.start !== undefined && !this.wanted(this.start)) this.core.clearBreakpoint(this.start);
    this.watchData();
  }

  private watchData(): void {
    if (!this.core?.canDebug) return;
    // Like data: before the program is there, the system may have a list at the same address.
    const copper = this.loading ? [] : [...this.copper.keys()];
    for (const a of this.copperSet) if (!copper.includes(a)) this.core.setCopperBreakpoint(a, false);
    for (const a of copper) this.core.setCopperBreakpoint(a, true);
    this.copperSet = copper;
    const next = this.loading ? [] : this.data.map((b) => ({ addr: b.addr, len: b.len, read: b.access !== 'write', write: b.access !== 'read' }));
    if (next.length || this.watching) this.core.watch(next);
    this.watching = next.length > 0;
  }

  /** Checks condition and counter; logpoints write and never stop. */
  private hits(b: BreakpointSpec & { hits: number }, access?: MemoryAccess): boolean {
    if (!b.condition && !b.hit && !b.log) return true;
    const core = this.core!;
    const regs: Registers = { ...core.readRegisters(), ...(access && { new: access.value, old: access.old }) };
    const value = (e: Expr) => this.evaluate(e, (n) => regs[n]);
    if (b.condition && !value(b.condition)) return false;
    b.hits++;
    if (b.hit?.from !== undefined && b.hits < b.hit.from) return false;
    if (b.hit?.every !== undefined && b.hits % b.hit.every) return false;
    if (!b.log) return true;
    if (this.logged.length >= LOG_LIMIT) this.dropped++;
    else {
      const show = (v: number) => (this.basic ? digits(this.basic.interpreter, v) : v < 0 ? String(v) : sized(v, v > 0xff ? 2 : 1));
      this.logged.push({ addr: access?.pc ?? b.addr, text: b.log.map((p) => (typeof p === 'string' ? p : show(value(p)))).join('') });
    }
    return false;
  }

  private evaluate(e: Expr, reg: (name: string) => number): number {
    const core = this.running();
    return evaluateExpression(e, { reg, read: (a, len) => core.readMemory(a, len), variable: (name, indices) => (this.basic ? numberIn(core, this.basic.interpreter, name, indices) : 0) }, core.cpu);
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
    const { access, copperAt: copper } = this;
    this.access = this.copperAt = undefined;
    if (reason === 'breakpoint' && access) this.emit({ event: 'stopped', reason: 'data', access });
    else if (reason === 'breakpoint' && copper !== undefined) this.emit({ event: 'stopped', reason: 'copper', copper });
    else this.emit({ event: 'stopped', reason });
  }

  private setBreakpoints(list: BreakpointSpec[], entry?: number | null, data?: DataBreakpointSpec[], start?: number | null, copper?: BreakpointSpec[]): void {
    const old = [...this.user.keys(), this.entry, this.start].filter((a) => a !== undefined);
    const hits = new Map([...this.user].map(([a, b]) => [a, b.hits]));
    this.user.clear();
    for (const b of list) this.user.set(b.addr, { ...b, hits: hits.get(b.addr) ?? 0 });
    if (entry !== undefined) this.entry = entry ?? undefined;
    if (start !== undefined) this.start = start ?? undefined;
    if (copper) {
      this.copper = new Map(copper.map((b) => [b.addr, { ...b, hits: this.copper.get(b.addr)?.hits ?? 0 }]));
      if (!data) this.watchData();
    }
    if (data) {
      const same = (a: DataBreakpointSpec, b: DataBreakpointSpec) => a.addr === b.addr && a.len === b.len && a.access === b.access;
      this.data = data.map((b) => ({ ...b, hits: this.data.find((o) => same(o, b))?.hits ?? 0 }));
      this.watchData();
    }
    // setCore catches up. A SuperCPU without debugger may still be there while the next program loads.
    if (!this.core?.canDebug) return;
    for (const a of old) if (!this.wanted(a)) this.core.clearBreakpoint(a);
    for (const a of this.user.keys()) this.core.setBreakpoint(a);
    if (this.entry !== undefined) this.core.setBreakpoint(this.entry);
    if (this.loading && this.start !== undefined) this.core.setBreakpoint(this.start);
  }

  private setUntil(until: Goal['until']): void {
    const old = this.goal?.until;
    if (this.goal) this.goal.until = until;
    if (old && !this.wanted(old.pc)) this.core?.clearBreakpoint(old.pc);
    if (until) this.core!.setBreakpoint(until.pc);
  }

  private wanted(addr: number): boolean {
    return this.basic?.interpreter.statement === addr || this.user.has(addr) || this.entry === addr || this.goal?.until?.pc === addr || this.watched.has(addr) || (this.loading !== null && this.start === addr);
  }

  private state(): DebugState {
    const core = this.halted();
    const line = this.failedLine ?? this.script?.line;
    const registers = core.readRegisters();
    return {
      registers, cycles: core.cycles(), calls: core.cpu.calls(core, registers), chips: core.chips, basic: this.basic && core.cpu !== Z80 && !isReady(core, this.basic.interpreter, registers.sp) ? basicPlaces(core, this.basic, this.basicSp) : undefined,
      ...(line !== undefined && { test: { line, before: this.failedLine !== undefined || this.script!.isParked, callSp: this.script?.callSp, callDepth: this.script?.callDepth } }),
    };
  }

  private running(): LibretroCore {
    if (!this.core) throw new Error(t('The computer is still starting.'));
    return this.core;
  }

  private halted(): LibretroCore {
    if (!this.stopped) throw new Error(t('The computer is running; pause it first.'));
    return this.running();
  }
}
