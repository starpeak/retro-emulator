// A computer without a window that only runs when told to. Between calls it is halted, so results do not
// depend on the clock.
import * as fs from 'fs/promises';
import * as path from 'path';
import { LibretroCore } from '../core/libretro/LibretroCore';
import { computerFor, machineName, MACHINES, type Computer, type Cores, type Emulation, type MachineKind } from '../core/libretro/machines';
import { coreOptions } from '../core/libretro/coreOptions';
import { DebugController } from '../debug/DebugController';
import { ACCESS_NAMES, parseConditions, type ConditionInput } from '../debug/conditions';
import { entryPoint } from '../debug/DebugSession';
import { basicProgram, BasicTable, conditionsFromBasic } from '../debug/basicProgram';
import { BasicVariables } from '../debug/basicVariables';
import type { LineRange } from '../debug/symbols';
import type { MemoryAccess } from '../core/EmulatorCore';
import type { BreakpointSpec, DataAccess, DataBreakpointSpec, DebugState, DisassembledCode, Entries, StepMode, StopCause } from '../debug/protocol';
import { evaluateExpression, parseExpression, type Expr, type Scope } from '../debug/expression';
import { find, isScalar, load, numberOf, show, type Cell } from '../debug/ctypes';
import type { Level } from '../debug/frames';
import { findSymbolFile, loadSymbols, SymbolTable } from '../debug/symbols';
import { Keyboard } from '../input/Keyboard';
import { KEY_FRAMES, parseKeys, unknownCharacter } from '../input/typing';
import { t } from '../l10n';
import { findKickstart } from '../kickstart';
import { resolveProgram } from '../manifest';
import type { ScriptFailure, ScriptStep } from '../test/script';

const BOOT_FRAMES: Partial<Record<MachineKind, number>> = { c128: 300, amiga: 650 }; // the C128 also looks for a boot disk
const OTHER_BOOT_FRAMES = 150;
const LOAD_LIMIT = 5000; // frames; a big program from a real drive takes a while
const START_FRAMES = 25;
const STEP_LIMIT = 1000;

export interface RunResult {
  frames: number;
  /** missing if the requested time passed without a stop */
  stop?: StopCause;
  /** reason 'data': the access that stopped it */
  access?: MemoryAccess;
  log: string[];
  /** loudest sample, 0 to 1 */
  peak: number;
}

export interface Breakpoints { list: BreakpointSpec[]; data: DataBreakpointSpec[] }

export class Machine {
  private stop: StopCause | undefined;
  private access: MemoryAccess | undefined;
  private log: string[] = [];
  private scriptEnd: { failure?: ScriptFailure } | undefined;
  private readonly controller = new DebugController((e) => {
    if (e.event === 'stopped') { this.stop = e.reason; this.access = e.access; }
    else if (e.event === 'section') this.sectionReached(e.index, e.entries);
    else if (e.event === 'script') this.scriptEnd = { failure: e.failure };
    else if (e.event === 'log') {
      this.log.push(...e.lines.map((l) => l.text));
      if (e.dropped) this.log.push(`… ${e.dropped} more in this frame`);
    }
  });
  private keyboard = new Keyboard(() => {});
  private readonly snapshots = new Map<string, Uint8Array>();
  /** What to do while the operating system loads the program, see start. */
  private loading: { entry: boolean | 'try'; breakpoints?: () => Breakpoints; error?: Error } | undefined;
  symbols = new SymbolTable();
  symbolFile: string | undefined;
  program: string | undefined;
  /** the variant of the retro.json that runs */
  configuration: string | undefined;

  private constructor(readonly core: LibretroCore) {
    this.symbols = new SymbolTable([], [], { cpu: core.cpu });
  }

  get computer(): Computer { return this.core.computer; }

  /**
   * Starts and runs to the BASIC prompt, until the program is loaded or to the first stop.
   * breakpoints is called once the symbols are loaded; if the operating system decides where the program is, once its
   * last part is in memory, or earlier if the breakpoints need no labels from there.
   */
  static async start(cores: Cores, opts: { program?: string; /** variant of the retro.json */ configuration?: string; /** beats the retro.json */ emulation?: Emulation; symbols?: string; /** 'try': where tests begin; without a known program start just run */ entry?: boolean | 'try'; breakpoints?: (m: Machine) => Breakpoints }): Promise<{ machine: Machine; result: RunResult }> {
    const { program, manifest } = opts.program ? resolveProgram(opts.program, opts.configuration) : { program: undefined, manifest: undefined };
    const { program: _p, symbols: _s, configuration, configurations: _c, ...emulation } = manifest ?? {};
    const name = program && path.basename(program);
    const data = program ? new Uint8Array(await fs.readFile(program)) : undefined;
    const computer = computerFor(name, data, { ...emulation, ...opts.emulation });
    const core = await LibretroCore.create(await cores(computer.machine), coreOptions(computer, name && data ? { name, data } : undefined, findKickstart(process.env.RETRO_EMULATOR_KICKSTARTS, computer)));
    const m = new Machine(core);
    if (computer.columns) core.show(computer.columns);
    m.program = program;
    m.configuration = configuration;
    m.symbolFile = opts.symbols ?? manifest?.symbols ?? (program && findSymbolFile(program));
    if (m.symbolFile) m.symbols = loadSymbols(m.symbolFile);
    const basic = !m.symbolFile && program && data && core.canDebug ? basicProgram(program, data, computer) : undefined;
    if (basic) m.symbols = basic;
    m.keyboard = new Keyboard((k, down) => core.key(k, down), core.computer);
    const parts = core.canDebug ? m.symbols.sections : [];
    const programStart = !basic && data && /\.prg$/i.test(name!) ? entryPoint(data) : undefined;
    let entry: number | undefined;
    if (opts.entry) {
      if (!core.canDebug && opts.entry !== 'try') throw new Error(t('There is no debugger for the {0} yet.', machineName(computer)));
      entry = basic ? basic.basic.first : core.canDebug ? programStart : undefined;
      if (entry === undefined && opts.entry !== 'try' && !parts.length) throw new Error('No program start found: stop_at_entry needs a PRG with a SYS line or machine code, on the Amiga an executable or a disk with a file for the debugger.');
    }
    m.controller.setCore(core);
    if (basic) m.controller.handle({ op: 'basic', program: basic.basic });
    if (parts.length) {
      m.loading = { entry: opts.entry ?? false, breakpoints: opts.breakpoints && (() => opts.breakpoints!(m)) };
      m.controller.handle({ op: 'sections', signatures: m.symbols.signatures });
    }
    m.controller.handle({ op: 'breakpoints', ...((!parts.length && opts.breakpoints?.(m)) || { list: [], data: [] }), entry: entry ?? null, start: (core.canDebug ? programStart : undefined) ?? null });
    let started = false;
    let ready = 0;
    const boot = BOOT_FRAMES[computer.machine] ?? OTHER_BOOT_FRAMES;
    const autostart = data !== undefined && computer.machine !== 'amiga'; // the Amiga starts disks by itself
    const result = m.advance(autostart || parts.length ? LOAD_LIMIT : boot, (frame) => {
      if (parts.length) {
        if (m.loading?.error) throw m.loading.error;
        ready = m.symbols.complete ? ready + 1 : 0;
        return ready > START_FRAMES;
      }
      if (!autostart) return false;
      started ||= core.autostartBusy;
      // Wait for the autostart to begin and to end, then give the program a moment to start.
      ready = frame > 20 && !core.autostartBusy ? ready + 1 : 0;
      return entry === undefined && ready > START_FRAMES;
    });
    if (m.loading?.error) throw m.loading.error;
    if (parts.length && !result.stop && !m.symbols.complete) result.log.push('Note: the program did not start. Does the file for the debugger belong to this disk?');
    if (autostart && !started) result.log.push('Note: the autostart did not begin. Does the program have the right format?');
    return { machine: m, result };
  }

  /** The CPU is at the first instruction of a part of the program: from now on its labels have addresses. */
  private sectionReached(index: number, entries: Entries): void {
    this.symbols = this.symbols.located(index, entries);
    const { loading } = this;
    const { complete } = this.symbols;
    let set: Breakpoints = { list: [], data: [] };
    if (loading?.breakpoints) {
      try {
        set = loading.breakpoints();
      } catch (e) {
        if (complete) loading.error = e as Error; // otherwise a label may still follow
      }
    }
    const begin = loading !== undefined && (loading.entry === 'try' ? complete : loading.entry && index === 0);
    if (loading && (loading.breakpoints || begin)) this.controller.handle({ op: 'breakpoints', ...set, ...(begin && { entry: this.symbols.main ?? entries[0]! }) });
    if (complete && !loading?.error) this.loading = undefined;
    this.controller.handle({ op: 'located' });
  }

  run(frames: number): RunResult {
    this.controller.resume();
    return this.advance(frames);
  }

  /** Runs for a number of frames, until done or to a stop; the computer is always halted afterwards. */
  private advance(frames: number, done: (frame: number) => boolean = () => false): RunResult {
    this.stop = this.access = undefined;
    this.log = [];
    let n = 0;
    while (n < frames && !this.controller.runFrame()) {
      this.keyboard.frame();
      n++;
      if (done(n)) break;
    }
    const { stop, access } = this;
    if (!this.controller.stopped) this.controller.pause();
    let peak = 0;
    for (const v of this.core.takeAudio()) peak = Math.max(peak, Math.abs(v));
    return { frames: n, stop, access, log: this.log, peak: peak / 32768 };
  }

  step(mode: StepMode, instruction: boolean): RunResult {
    const basic = this.basicLines()?.[0].line;
    const line = instruction ? undefined : basic ?? this.symbols.lineAt(this.state().registers.pc);
    this.stop = this.access = undefined;
    this.controller.handle({ op: 'step', mode, range: line && [line.start, line.end], code: line && this.symbols.code(), basic: line !== undefined && line === basic });
    if (this.controller.stopped) return { frames: 0, stop: this.stop, access: this.access, log: [], peak: 0 };
    return this.advance(STEP_LIMIT);
  }

  setBreakpoints(b: Breakpoints): void {
    if (this.loading) this.loading.breakpoints = undefined;
    this.controller.handle({ op: 'breakpoints', ...b });
  }

  disassemble(addr: number, offset: number, count: number): DisassembledCode {
    return this.controller.handle({ op: 'disassemble', addr, offset, count, starts: this.symbols.startsBefore(addr, -offset) }) as DisassembledCode;
  }

  state(): DebugState {
    return this.controller.handle({ op: 'state' }) as DebugState;
  }

  // --- Programs in BASIC

  /** undefined: no program in BASIC with its source */
  get basic(): BasicVariables | undefined {
    return this.symbols instanceof BasicTable ? new BasicVariables(this.symbols, (r) => this.controller.handle(r)) : undefined;
  }

  /** The current line and the GOSUBs that led there; undefined: no program in BASIC is running. */
  basicLines(): { name: string; line?: LineRange }[] | undefined {
    const { symbols } = this;
    return symbols instanceof BasicTable ? this.state().basic?.map((p) => ({ name: symbols.nameOf(p), line: symbols.lineOf(p) })) : undefined;
  }

  // --- Programs in C

  private readonly read = (addr: number, len: number): Promise<Uint8Array> =>
    Promise.resolve(len <= 0 || addr + len > this.core.cpu.memory ? new Uint8Array(Math.max(0, len)) : this.core.readMemory(addr, len));

  /** The call list as the source has it; undefined: no program in C. */
  async levels(): Promise<{ addr: number; level?: Level }[] | undefined> {
    const { program } = this.symbols;
    if (!program) return undefined;
    const { registers, calls } = this.state();
    return (await program.walk(registers, calls, this.read)).flatMap(({ addr, frame }): { addr: number; level?: Level }[] =>
      (frame ? program.levels(frame, this.symbols.lineAt(addr)).map((level) => ({ addr, level })) : [{ addr }]));
  }

  locals({ variables, frame }: Level): Promise<{ name: string; type: string; value: string }[]> {
    return Promise.all(variables.map(async (v) => ({ name: v.name, type: v.type.name, value: await show(await this.symbols.program!.locate(v, frame, this.read), this.read) })));
  }

  private readonly named = (level: Level | undefined) => async (name: string): Promise<Cell | undefined> => {
    const { program } = this.symbols;
    const local = level?.variables.find((v) => v.name === name);
    const global = program?.globals.get(name);
    return local ? program!.locate(local, level!.frame, this.read) : global && { type: global.type, at: global.addr };
  };

  /** A variable or a part of one; undefined: the text is something else. */
  async cValue(text: string): Promise<{ type: string; value: string } | undefined> {
    const levels = await this.levels();
    const cell = levels && !/^\s*\d/.test(text) ? await find(text, this.named(levels[0].level), this.read) : undefined;
    return cell && { type: cell.type.name, value: await show(cell, this.read) };
  }

  /** Values of the names of C in an expression. */
  async cNumbers(text: string): Promise<Map<string, Expr>> {
    const out = new Map<string, Expr>();
    const levels = await this.levels();
    if (!levels) return out;
    const name = this.named(levels[0].level);
    for (const [word] of text.matchAll(/(?<![\w$.])[a-z_]\w*/gi)) {
      const cell = await name(word);
      const bytes = cell && isScalar(cell.type) && cell.type.kind !== 'float' ? await load(cell, this.read) : undefined;
      if (bytes) out.set(word, { t: 'num', v: numberOf(cell!.type, bytes) });
    }
    return out;
  }

  /** What an expression can use at an address. */
  private scopeAt(addr: number): Scope {
    const { labels, constants, cpu, program } = this.symbols;
    return { labels, constants, cpu, values: program?.formulas(addr) };
  }

  evaluate(text: string, values?: ReadonlyMap<string, Expr>): number {
    const regs = this.core.readRegisters(); // also before the first stop, for breakpoints at the start
    return evaluateExpression(parseExpression(text, { labels: this.symbols.labels, constants: this.symbols.constants, cpu: this.symbols.cpu, values }), { reg: (n) => regs[n], read: (a, len) => this.core.readMemory(a, len) }, this.core.cpu);
  }

  /** Label, $address, expression or source line (demo.asm:42); a line can have several addresses. */
  address(at: string): number[] {
    const line = this.symbols.sourceLine(at);
    if (line) return line;
    const v = this.evaluate(at);
    if (v < 0 || v >= this.core.cpu.memory) throw new Error(t('Outside of memory: {0}', at));
    return [v];
  }

  breakpoint(at: string, conditions: ConditionInput = {}): BreakpointSpec[] {
    if (this.symbols instanceof BasicTable) {
      const { symbols } = this;
      const number = /^(?:line\s*)?(\d+)$/i.exec(at.trim())?.[1];
      const line = number === undefined ? undefined : symbols.addressOf(Number(number));
      if (number !== undefined && line === undefined) throw new Error(`The program has no line ${number}.`);
      return (line !== undefined ? [line] : this.address(at)).map((addr) => ({ addr, ...conditionsFromBasic(conditions, symbols) }));
    }
    return this.address(at).map((addr) => ({ addr, ...parseConditions(conditions, this.scopeAt(addr)) }));
  }

  dataBreakpoint(at: string, access: DataAccess, len: number, conditions: ConditionInput = {}): DataBreakpointSpec {
    const [addr] = this.address(at);
    if (addr + len > this.core.cpu.memory) throw new Error(t('Outside of memory: {0}', at));
    return { addr, len, access, ...parseConditions(conditions, this.symbols, ACCESS_NAMES) };
  }

  /** Plays the steps of a test; returns the failure, if any. */
  runScript(steps: ScriptStep[]): ScriptFailure | undefined {
    this.scriptEnd = undefined;
    this.controller.handle({ op: 'script', steps, now: true });
    while (!this.scriptEnd) {
      this.controller.runFrame();
      this.core.takeAudio(); // nobody listens, but it would pile up
    }
    this.controller.pause();
    return (this.scriptEnd as { failure?: ScriptFailure }).failure;
  }

  /** {F1} and other special keys in braces, a line break is RETURN. */
  type(text: string): RunResult & { typed: number } {
    const keys = parseKeys(text);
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
      if (!this.keyboard.press(k)) { this.controller.pause(); throw unknownCharacter(k.key, total.typed); }
      run(KEY_FRAMES);
      this.keyboard.release(k.code);
      if (!total.stop) run(KEY_FRAMES);
      if (total.stop) break;
      total.typed++;
    }
    this.keyboard.releaseAll();
    this.controller.pause();
    return total;
  }

  mouse(dx: number, dy: number, buttons: number): void {
    if (!MACHINES[this.computer.machine].mouse) throw new Error('Only the Amiga has a mouse.');
    this.core.mouse(dx, dy, buttons);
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
