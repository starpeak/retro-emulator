// The computer in the emulator tab, for the tools of the MCP server. It belongs to the user: it runs on between calls, and
// they can start, halt and debug something at any time. So refresh() asks before every tool.
import * as fs from 'fs';
import type { Columns } from '../core/libretro/LibretroCore';
import type { Computer, VideoChip } from '../core/libretro/machines';
import { basicProgram, BasicTable, conditionsFromBasic } from '../debug/basicProgram';
import { ACCESS_NAMES, parseConditions, type ConditionInput } from '../debug/conditions';
import { cpuOf, type Cpu } from '../debug/cpu';
import type { Registers } from '../core/EmulatorCore';
import { parseExpression, type Expr } from '../debug/expression';
import { Inspector, type Breakpoints } from '../debug/Inspector';
import type { BreakpointSpec, DataAccess, DataBreakpointSpec, DebugRequest, DebugState, DisassembledCode, Entries, StepMode } from '../debug/protocol';
import { findSymbolFile, loadSymbols, SymbolTable } from '../debug/symbols';
import { t } from '../l10n';
import { resolveProgram } from '../manifest';
import { TabLink } from './client';
import type { LiveInfo, LivePicture, LiveRequest, LiveStart, RunResult } from './protocol';

const START_LIMIT = 90_000; // ms; an Amiga with a slow drive takes a while
const DEBUGGING = 'The user is debugging in VS Code, the breakpoints there are theirs. Ask them to end the session, or use step, run and evaluate.';

export class TabMachine extends Inspector {
  private info: LiveInfo | undefined;
  /** the start that the symbols belong to */
  private known: number | undefined;
  /** the start that this has asked for */
  private own: number | undefined;
  symbolFile: string | undefined;
  program: string | undefined;

  private constructor(private readonly link: TabLink) { super(); }

  static async connect(cwd: string): Promise<TabMachine> {
    return new TabMachine(await TabLink.find(cwd));
  }

  get connected(): boolean { return !this.link.closed; }
  get folders(): readonly string[] { return this.link.folders; }
  close(): void { this.link.close(); }

  // --- What runs

  private get now(): LiveInfo & { computer: Computer } {
    if (!this.info?.computer) throw new Error('Nothing is running in the tab yet. Call start with tab: true, or ask the user.');
    return this.info as LiveInfo & { computer: Computer };
  }
  get computer(): Computer { return this.now.computer; }
  private registers: Registers | undefined;
  /** As of the last state: the C128 has two. */
  get cpu(): Cpu { return cpuOf(this.computer.machine, this.registers); }
  get fps(): number { return this.now.fps; }
  get canDebug(): boolean { return this.now.canDebug; }
  get shown(): Columns[] { return this.now.shown; }
  get chips(): VideoChip[] { return this.now.chips; }
  get halted(): boolean { return this.now.halted; }
  get debugging(): boolean { return this.now.debugging; }
  get configuration(): string | undefined { return this.now.configuration; }

  async refresh(): Promise<void> {
    this.info = await this.link.call<LiveInfo>({ method: 'info' });
    if (!this.info.computer) return;
    const other = this.info.start !== this.known;
    if (other) this.readSymbols();
    this.known = this.info.start;
    if (!this.canDebug) return;
    const basic = this.symbols instanceof BasicTable ? this.symbols.basic : null;
    // Also without one: the tab may still know that of the program before.
    if (!this.debugging && (other || (basic && !this.info.basic))) await this.request({ op: 'basic', program: basic });
    const { signatures } = this.symbols;
    if (other && !this.debugging) await this.request({ op: 'sections', signatures, hold: false }); // also none: forget the old ones
    if (!signatures.length) return;
    // While a program is being loaded, its bytes are also in buffers. The CPU only reaches the right ones; memory is searched
    // for programs that somebody else has started, and that may have been running for long.
    if (!this.symbols.complete && this.own !== this.known) {
      const found = (await this.request({ op: 'find', signatures })) as (Entries | null)[];
      found.forEach((entries, i) => { if (entries) this.symbols = this.symbols.located(i, entries); });
    }
    for (const [i, entries] of this.info.located) if (i < signatures.length) this.symbols = this.symbols.located(i, entries);
  }

  private readSymbols(): void {
    const { file, configuration } = this.now;
    this.program = file;
    this.symbolFile = file && (resolveProgram(file, configuration).manifest?.symbols ?? findSymbolFile(file));
    const basic = file && !this.symbolFile && this.canDebug ? basicProgram(file, new Uint8Array(fs.readFileSync(file)), this.computer) : undefined;
    this.symbols = this.symbolFile ? loadSymbols(this.symbolFile) : basic ?? new SymbolTable([], [], { cpu: cpuOf(this.computer.machine) });
  }

  /** Returns once the program runs. */
  async start(what: LiveStart): Promise<void> {
    const before = await this.link.call<LiveInfo>({ method: 'info' }).then((i) => i.start, () => 0); // the tab may still be closed
    await this.link.call({ method: 'start', params: what });
    for (const end = Date.now() + START_LIMIT; ;) {
      const i = await this.link.call<LiveInfo>({ method: 'info' });
      if (i.computer && i.start !== before) {
        this.own = i.start;
        await this.refresh(); // before the program is reached
        if (!i.loading) return;
      }
      if (Date.now() > end) throw new Error('The program did not start in time. A screenshot shows what the tab is doing.');
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  // --- Requests

  request(r: DebugRequest): Promise<unknown> { return this.link.call({ method: 'debug', params: r }); }
  private live<T>(r: LiveRequest): Promise<T> { return this.link.call<T>({ method: 'live', params: r }); }

  async state(): Promise<DebugState> {
    const state = (await this.request({ op: 'state' })) as DebugState;
    this.registers = state.registers;
    return state;
  }
  run(frames: number): Promise<RunResult> { return this.live({ op: 'run', frames }); }
  halt(): Promise<void> { return this.live({ op: 'halt' }); }
  continue(): Promise<void> { return this.live({ op: 'continue' }); }
  type(text: string): Promise<RunResult & { typed: number }> { return this.live({ op: 'type', text }); }
  joystick(port: 1 | 2, state: number): Promise<void> { return this.live({ op: 'joystick', port, state }); }
  moveMouse(dx: number, dy: number, buttons: number, frames: number): Promise<RunResult> { return this.live({ op: 'mouse', dx, dy, buttons, frames }); }
  pictures(): Promise<LivePicture[]> { return this.live({ op: 'pictures' }); }
  saveSnapshot(name: string): Promise<number> { return this.live({ op: 'save', name }); }
  loadSnapshot(name: string): Promise<void> { return this.live({ op: 'load', name }); }

  async step(mode: StepMode, instruction: boolean): Promise<RunResult> {
    const { pc } = (await this.state()).registers;
    const basic = instruction ? undefined : (await this.basicLines())?.[0].line;
    const line = instruction ? undefined : basic ?? this.symbols.lineAt(pc);
    return this.live({ op: 'step', request: { op: 'step', mode, range: line && [line.start, line.end], code: line && this.symbols.code(), basic: basic !== undefined } });
  }

  async setBreakpoints(b: Breakpoints): Promise<void> {
    if (this.debugging) throw new Error(DEBUGGING);
    await this.request({ op: 'breakpoints', ...b });
  }

  disassemble(addr: number, offset: number, count: number): Promise<DisassembledCode> {
    return this.request({ op: 'disassemble', addr, offset, count, starts: this.symbols.startsBefore(addr, -offset) }) as Promise<DisassembledCode>;
  }

  // --- Places. As in Machine, but every value comes from the tab.

  async evaluate(text: string, values?: ReadonlyMap<string, Expr>): Promise<number> {
    const { labels, constants, cpu } = this.symbols;
    return ((await this.request({ op: 'evaluate', list: [parseExpression(text, { labels, constants, cpu, values })] })) as number[])[0];
  }

  async address(at: string): Promise<number[]> {
    const line = this.symbols.sourceLine(at);
    if (line) return line;
    const v = await this.evaluate(at);
    if (v < 0 || v >= this.cpu.memory) throw new Error(t('Outside of memory: {0}', at));
    return [v];
  }

  async breakpoint(at: string, conditions: ConditionInput = {}): Promise<BreakpointSpec[]> {
    const { symbols } = this;
    if (symbols instanceof BasicTable) {
      const line = symbols.addressOf(at);
      return (line !== undefined ? [line] : await this.address(at)).map((addr) => ({ addr, ...conditionsFromBasic(conditions, symbols) }));
    }
    return (await this.address(at)).map((addr) => ({ addr, ...parseConditions(conditions, this.scopeAt(addr)) }));
  }

  async dataBreakpoint(at: string, access: DataAccess, len: number, conditions: ConditionInput = {}): Promise<DataBreakpointSpec> {
    const [addr] = await this.address(at);
    if (addr + len > this.cpu.memory) throw new Error(t('Outside of memory: {0}', at));
    return { addr, len, access, ...parseConditions(conditions, this.symbols, ACCESS_NAMES) };
  }
}
