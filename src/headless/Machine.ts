// A computer without a window that only runs when told to. Between calls it is halted, so results do not
// depend on the clock.
import * as fs from 'fs/promises';
import * as path from 'path';
import { LibretroCore, type Columns, type Picture } from '../core/libretro/LibretroCore';
import { computerFor, familyOf, machineName, MACHINES, type Computer, type Cores, type Emulation, type MachineKind, type VideoChip } from '../core/libretro/machines';
import { coreOptions } from '../core/libretro/coreOptions';
import { isSaved } from '../atariBasic';
import { DebugController } from '../debug/DebugController';
import { ACCESS_NAMES, parseConditions, type ConditionInput } from '../debug/conditions';
import { programEntry } from '../debug/DebugSession';
import { basicProgram, BasicTable, conditionsFromBasic } from '../debug/basicProgram';
import type { MemoryAccess } from '../core/EmulatorCore';
import { cpuOf, type Cpu } from '../debug/cpu';
import { Inspector, type Breakpoints } from '../debug/Inspector';
import type { BreakpointSpec, DataAccess, DataBreakpointSpec, DebugRequest, DebugState, DisassembledCode, Entries, StepMode, StopCause } from '../debug/protocol';
import { evaluateExpression, parseExpression, type Expr } from '../debug/expression';
import type { RunResult } from '../live/protocol';
import { findSymbolFile, loadSymbols, SymbolTable } from '../debug/symbols';
import { Keyboard } from '../input/Keyboard';
import { KEY_FRAMES, parseKeys, unknownCharacter } from '../input/typing';
import { t } from '../l10n';
import { customRoms, ownRomsFromEnvironment, withOwnRoms } from '../customRoms';
import { findKickstart } from '../kickstart';
import { resolveProgram } from '../manifest';
import type { ScriptFailure, ScriptStep } from '../test/script';

const BOOT_FRAMES: Partial<Record<MachineKind, number>> = { c128: 300, amiga: 650 }; // the C128 also looks for a boot disk
const OTHER_BOOT_FRAMES = 150;
const LOAD_LIMIT = 5000; // frames; a big program from a real drive takes a while
const START_FRAMES = 25;
const STEP_LIMIT = 1000;

export type { RunResult };

export class Machine extends Inspector {
  private stop: StopCause | undefined;
  private access: MemoryAccess | undefined;
  private copper: number | undefined;
  private log: string[] = [];
  private scriptEnd: { failure?: ScriptFailure } | undefined;
  private readonly controller = new DebugController((e) => {
    if (e.event === 'stopped') { this.stop = e.reason; this.access = e.access; this.copper = e.copper; }
    else if (e.event === 'section') this.sectionReached(e.index, e.entries);
    else if (e.event === 'script') this.scriptEnd = { failure: e.failure };
    else if (e.event === 'log') {
      this.log.push(...e.lines.map((l) => l.text));
      if (e.dropped) this.log.push(`… ${e.dropped} more in this frame`);
    }
  });
  private keyboard = new Keyboard(() => {});
  private readonly snapshots = new Map<string, { data: Uint8Array; basicSp: number }>();
  /** What to do while the operating system loads the program, see start. */
  private loading: { entry: boolean | 'try'; breakpoints?: () => Breakpoints; error?: Error } | undefined;
  symbolFile: string | undefined;
  program: string | undefined;
  /** the variant of the retro.json that runs */
  configuration: string | undefined;

  private constructor(readonly core: LibretroCore) {
    super();
    this.symbols = new SymbolTable([], [], { cpu: cpuOf(core.computer.machine) });
  }

  get computer(): Computer { return this.core.computer; }

  /**
   * Starts and runs to the BASIC prompt, until the program is loaded or to the first stop.
   * breakpoints is called once the symbols are loaded; if the operating system decides where the program is, once its
   * last part is in memory, or earlier if the breakpoints need no labels from there.
   */
  static async start(cores: Cores, opts: { program?: string; /** instead of what is in the file */ data?: Uint8Array; /** variant of the retro.json */ configuration?: string; /** beats the retro.json */ emulation?: Emulation; symbols?: string; /** 'try': where tests begin; without a known program start just run */ entry?: boolean | 'try'; breakpoints?: (m: Machine) => Breakpoints }): Promise<{ machine: Machine; result: RunResult }> {
    const { program, manifest } = opts.program ? resolveProgram(opts.program, opts.configuration) : { program: undefined, manifest: undefined };
    const { program: _p, symbols: _s, configuration, configurations: _c, ...emulation } = manifest ?? {};
    const name = program && path.basename(program);
    const data = opts.data ?? (program ? new Uint8Array(await fs.readFile(program)) : undefined);
    const wanted = computerFor(name, data, { ...emulation, ...opts.emulation });
    const computer = program ? wanted : withOwnRoms(wanted, ownRomsFromEnvironment());
    if (computer.machine !== (manifest?.machine ?? computer.machine)) delete computer.roms; // they are for the one in the retro.json
    const system = { ...(!computer.roms?.kickstart && findKickstart(process.env.RETRO_EMULATOR_KICKSTARTS, computer)), ...customRoms(computer) };
    const core = await LibretroCore.create(await cores(computer.machine), coreOptions(computer, name && data ? { name, data } : undefined, system));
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
    const programStart = !basic && data ? programEntry(name!, data) : undefined;
    let entry: number | undefined;
    if (opts.entry) {
      if (!core.canDebug && opts.entry !== 'try') throw new Error(t('There is no debugger for the {0} yet.', machineName(computer)));
      entry = basic ? basic.basic.first : core.canDebug ? m.symbols.entry(cpuOf(computer.machine), programStart) : undefined;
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
    const autostart = data !== undefined && (familyOf(computer.machine) === 'commodore' || /\.(xex|tap|tzx)$/i.test(name!) || isSaved(data)); // the others start disks by themselves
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
    if (autostart && !started && computer.machine !== 'spectrum') result.log.push('Note: the autostart did not begin. Does the program have the right format?');
    return { machine: m, result };
  }

  /** The CPU is at the first instruction of a part of the program: from now on its labels have addresses. */
  private sectionReached(index: number, entries: Entries): void {
    this.symbols = this.symbols.located(index, entries);
    const { loading } = this;
    const { complete } = this.symbols;
    let set: Breakpoints = { list: [], data: [], copper: [] };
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
    this.stop = this.access = this.copper = undefined;
    this.log = [];
    let n = 0;
    while (n < frames && !this.controller.runFrame()) {
      this.keyboard.frame();
      n++;
      if (done(n)) break;
    }
    const { stop, access, copper } = this;
    if (!this.controller.stopped) this.controller.pause();
    let peak = 0;
    for (const v of this.core.takeAudio()) peak = Math.max(peak, Math.abs(v));
    return { frames: n, stop, access, copper, log: this.log, peak: peak / 32768 };
  }

  step(mode: StepMode, instruction: boolean): RunResult {
    const place = this.symbols instanceof BasicTable ? this.state().basic?.[0] : undefined;
    const basic = place && (this.symbols as BasicTable).lineOf(place);
    const line = instruction ? undefined : basic ?? this.symbols.lineAt(this.state().registers.pc);
    this.stop = this.access = this.copper = undefined;
    this.controller.handle({ op: 'step', mode, range: line && [line.start, line.end], code: line && this.symbols.code(), basic: line !== undefined && line === basic });
    if (this.controller.stopped) return { frames: 0, stop: this.stop, access: this.access, copper: this.copper, log: [], peak: 0 };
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

  // --- For the tools of the MCP server, which can also use the computer in the tab

  get cpu(): Cpu { return this.core.cpu; }
  get fps(): number { return this.core.av.fps; }
  get canDebug(): boolean { return this.core.canDebug; }
  get shown(): Columns[] { return this.core.shown; }
  get chips(): VideoChip[] { return this.core.chips; }
  /** It only runs within a call. */
  readonly halted = true;
  refresh(): void { /* nobody else uses it */ }

  request(r: DebugRequest): unknown { return this.controller.handle(r); }
  pictures(): Picture[] { return this.core.shown.map((of) => this.core.picture(of)).filter((p) => p !== undefined); }

  moveMouse(dx: number, dy: number, buttons: number, frames: number): RunResult {
    for (let i = 0; i < frames; i++) { this.mouse(dx / frames, dy / frames, buttons); this.run(1); }
    this.mouse(0, 0, 0);
    return this.run(5);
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
      const line = symbols.addressOf(at);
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
    this.snapshots.set(name, { data, basicSp: this.controller.basicSp });
    return data.length;
  }

  loadSnapshot(name: string): void {
    const saved = this.snapshots.get(name);
    if (!saved) throw new Error(`No snapshot "${name}". Available: ${[...this.snapshots.keys()].join(', ') || 'none'}`);
    this.core.loadSnapshot(saved.data);
    this.controller.basicSp = saved.basicSp;
  }
}
