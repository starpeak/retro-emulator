// Debug Adapter Protocol for all machines with a debugger. No dependency on VS Code: also runs in tests.
import { xexEntry } from '../core/libretro/xex';
import { computerFor, isBasicStart, type MachineKind } from '../core/libretro/machines';
import { t } from '../l10n';
import { resolveProgram } from '../manifest';
import * as fs from 'fs';
import * as path from 'path';
import type { DebugProtocol as DAP } from '@vscode/debugprotocol';
import { compileSteps, StepError } from '../test/compile';
import { parseTestFile, type Step } from '../test/format';
import { describeFormatError, describeState, type TestEvent } from '../test/runner';
import type { ScriptFailure } from '../test/script';
import { describeAccess } from './access';
import { basicProgram, BasicTable, conditionsFromBasic } from './basicProgram';
import { arrayName, BasicVariables } from './basicVariables';
import { ACCESS_NAMES, parseConditions } from './conditions';
import { bytesOf, cpuOf, MOS6502, numberFrom, sized, type Cpu, type Size } from './cpu';
import { bytesFrom, find, isScalar, load, numberOf, open, partsOf, show, type Cell } from './ctypes';
import { hex, type Instruction } from './disasm6502';
import { parseExpression, parseNumber, type Expr } from './expression';
import type { Level } from './frames';
import { shortName, type Variable } from './interpreter';
import type { AttachedTo, Blits, BreakpointSpec, DataBreakpointSpec, DebugEvent, DebugState, DebugTarget, DisassembledCode, Entries, StepMode, StopCause } from './protocol';
import type { HardwareValue } from './vic';
import { blitLines } from './blitter';
import { copperAt } from './copper';
import { displayListAt } from './displayList';
import { isListing, type ShownLine } from './listing';
import { banksOf, CHIP_NAMES, describeVideo } from './video';
import { findSymbolFile, loadSymbols, SymbolTable } from './symbols';

export interface LaunchArguments {
  program?: string;
  symbols?: string;
  /** variant of the retro.json, otherwise its first one */
  configuration?: string;
  stopOnEntry?: boolean;
  /** Plays this test of a *.c64test file; program and symbols then come from the file. */
  test?: { file: string; name: string };
}

/** Our own event with the result of the test, body: TestEvent. */
export const TEST_EVENT = 'retroEmulator.test';
/** Frame of the test in the call list. */
const TEST_FRAME = 1000;

const THREAD = 1;
const SCOPE = { registers: 1, symbols: 2, video: 3, sprites: 4, video2: 5, basic: 6 };
/** From here on: locals, structures and arrays of a C program, valid until it continues. */
const FIRST_PART = 1000;
const READ_ONLY = { presentationHint: { attributes: ['readOnly'] } };
/** From here on: arrays of BASIC. */
const FIRST_ARRAY = 1_000_000;
/** Longer arrays are opened in pieces. */
const PAGE = 100;

/** path: the expression for it in C */
interface Item { name: string; cell: Cell; path: string }
interface Parts { count: number; items(start?: number, count?: number): Promise<Item[]> }
const reasonText = (r: StopCause) => ({ entry: t('Program start'), breakpoint: t('Breakpoint'), step: t('Step'), pause: t('Paused'), test: t('Test failed'), data: t('Data breakpoint'), copper: t('Copper') })[r];

const ref = (addr: number) => '0x' + hex(addr, 4);

/** Text of the computer as in a listing, control codes as {$93}. */

/** Address from the BASIC line "SYS 2061" at the start of a PRG. */
export function entryPoint(prg: Uint8Array): number | undefined {
  if (prg.length < 3) return undefined;
  const start = prg[0] | (prg[1] << 8);
  if (!isBasicStart(start)) return start; // machine code without a BASIC part: usually starts at the beginning
  const sys = prg.indexOf(0x9e, 6);
  if (sys < 0 || sys > 40) return undefined;
  const digits = /^[\s(]*(\d+)/.exec(String.fromCharCode(...prg.subarray(sys + 1, sys + 12)));
  return digits ? Number(digits[1]) & 0xffff : undefined;
}

/** Where a snapshot of the ZX Spectrum goes on: with 48K on the stack, with 128K behind the memory. */
function snaEntry(sna: Uint8Array): number | undefined {
  const at = sna.length === 49179 ? (sna[23] | (sna[24] << 8)) - 0x4000 + 27 : 49179;
  return at >= 27 && at + 1 < sna.length ? sna[at] | (sna[at + 1] << 8) : undefined;
}

/** Where a program begins, by its file. */
export const programEntry = (name: string, data: Uint8Array): number | undefined => (/\.prg$/i.test(name) ? entryPoint(data) : /\.xex$/i.test(name) ? xexEntry(data) : /\.sna$/i.test(name) ? snaEntry(data) : CARTRIDGES.test(name) ? cartridgeEntry(name, data) : undefined);
const CARTRIDGES = /\.a(26|52|78)$/i;
/** The last bytes of a cartridge have the address of its start: of the 2600 and 7800 as the vector of the CPU for the reset, of the 5200 for its BIOS. */
function cartridgeEntry(name: string, data: Uint8Array): number | undefined {
  const at = data.length - (/52$/.test(name) ? 2 : 4);
  return at >= 0 ? data[at] | (data[at + 1] << 8) : undefined;
}

export class DebugSession {
  private seq = 1;
  private cpu: Cpu = MOS6502;
  private machine: MachineKind | undefined;
  /** the program that was launched, if it is one in BASIC with its source */
  private basic: (() => BasicTable | undefined) | undefined;
  private basicArrays: Variable[] = [];
  private symbols = new SymbolTable();
  /** Numbers of breakpoints, to report later that they are in place. */
  private readonly ids = new WeakMap<object, number>();
  private lastId = 0;
  private args: LaunchArguments = {};
  private launched = false;
  private configured = false;
  private ended = false;
  private entry: number | undefined;
  private programStart: number | undefined;
  private dataRequested: DAP.DataBreakpoint[] = [];
  private dataBreakpoints: DataBreakpointSpec[] = [];
  /** by document */
  private readonly copperBreakpoints = new Map<string, BreakpointSpec[]>();
  private readonly requested = new Map<string, DAP.SourceBreakpoint[]>();
  private readonly sourceBreakpoints = new Map<string, BreakpointSpec[]>();
  private instructionBreakpoints: BreakpointSpec[] = [];
  private state: Promise<DebugState> | null = null;
  /** The functions of the call list, by the number of their frame; undefined: not C. */
  private levels: (Level | undefined)[] = [];
  private parts: Parts[] = [];
  private steps: Step[] = [];
  private failure: ScriptFailure | undefined;
  private testStarted = 0;

  constructor(
    private readonly target: DebugTarget,
    private readonly send: (msg: DAP.ProtocolMessage) => void,
    private readonly readFile: (file: string) => Promise<Uint8Array>,
    /** Stopped at a place without source. */
    private readonly onNoSource: () => void = () => {},
    /** What is in a line of a document with the copper list, the display list or the blits. */
    private readonly listedAt: (path: string, line: number) => ShownLine | undefined = () => undefined
  ) {
    target.onEvent((e) => this.onEvent(e));
    target.onEnd(() => this.terminate());
  }

  async handle(msg: DAP.ProtocolMessage): Promise<void> {
    if (msg.type !== 'request') return;
    const req = msg as DAP.Request;
    const response = { seq: 0, type: 'response', request_seq: req.seq, command: req.command, success: true } as DAP.Response;
    let after: void | (() => void) = undefined;
    try {
      const result = await this.dispatch(req.command, req.arguments ?? {});
      response.body = result?.body;
      after = result?.after;
    } catch (e) {
      response.success = false;
      response.message = (e as Error).message;
      response.body = { error: { id: 1, format: (e as Error).message.replace(/[{}]/g, ''), showUser: true } };
    }
    this.emit(response);
    after?.();
  }

  private emit(msg: DAP.ProtocolMessage): void {
    this.send({ ...msg, seq: this.seq++ });
  }

  private event(event: string, body?: unknown): void {
    this.emit({ type: 'event', event, body } as DAP.Event);
  }

  private log(text: string): void {
    this.event('output', { category: 'console', output: text + '\n' });
  }

  private terminate(): void {
    if (this.ended) return;
    this.ended = true;
    this.event('terminated');
  }

  private onEvent(e: DebugEvent): void {
    if (e.event === 'log') {
      for (const { addr, text } of e.lines) {
        const line = this.symbols.lineAt(addr);
        this.event('output', { category: 'stdout', output: text + '\n', ...(line && { line: line.line, source: { name: path.basename(line.file), path: line.file } }) });
      }
      if (e.dropped) this.log(t('… {0} more log lines skipped in this frame', e.dropped));
      return;
    }
    if (e.event === 'section') { void this.sectionReached(e.index, e.entries); return; }
    if (e.event === 'script') {
      this.failure = e.failure;
      if (e.failure) return; // the stop follows and shows it
      this.result({ event: 'passed', name: this.args.test!.name, ms: Date.now() - this.testStarted, last: true });
      this.log(`✓ ${this.args.test!.name}`);
      this.terminate();
      return;
    }
    this.resumed();
    if (e.event === 'stopped' && e.reason === 'test') { void this.testFailed(); return; }
    if (e.event === 'stopped' && e.access) {
      const text = describeAccess(e.access, this.symbols);
      const line = this.symbols.lineAt(e.access.pc);
      // The computer is already behind the instruction, so say where it was.
      this.event('output', { category: 'console', output: text + '\n', ...(line && { line: line.line, source: { name: path.basename(line.file), path: line.file } }) });
      this.event('stopped', { reason: 'data breakpoint', description: reasonText('data'), text, threadId: THREAD, allThreadsStopped: true });
      return;
    }
    if (e.event === 'stopped' && e.copper !== undefined) { void this.copperStopped(e.copper); return; }
    if (e.event === 'continued') this.event('continued', { threadId: THREAD, allThreadsContinued: true });
    else this.event('stopped', { reason: e.reason, description: reasonText(e.reason), threadId: THREAD, allThreadsStopped: true });
  }

  private async copperStopped(addr: number): Promise<void> {
    const amiga = this.cpu.bigEndian;
    const name = amiga ? reasonText('copper') : t('Display list');
    const text = await (amiga ? copperAt : displayListAt)((r) => this.target.request(r) as Promise<Uint8Array>, addr).catch(() => `$${hex(addr, amiga ? 6 : 4)}`);
    this.log(`${name}: ${text}`);
    this.event('stopped', { reason: 'breakpoint', description: `${name}: ${text}`, text, threadId: THREAD, allThreadsStopped: true });
  }

  private result(e: TestEvent): void {
    this.event(TEST_EVENT, e);
  }

  /** Halts at the failing line; the program stays as it is, to look around. */
  private async testFailed(): Promise<void> {
    const state = await this.current();
    const { name } = this.args.test!;
    this.result({ event: 'failed', name, ms: Date.now() - this.testStarted, ...this.failure!, state: describeState(state, this.symbols) });
    this.log(`✗ ${name}\n${this.failure!.message}`);
    this.event('stopped', { reason: 'exception', description: reasonText('test'), text: this.failure!.message, threadId: THREAD, allThreadsStopped: true });
  }

  private async dispatch(command: string, a: any): Promise<{ body?: unknown; after?: () => void } | void> {
    switch (command) {
      case 'initialize':
        return {
          body: {
            supportsConfigurationDoneRequest: true,
            supportsDisassembleRequest: true,
            supportsInstructionBreakpoints: true,
            supportsDataBreakpoints: true,
            supportsDataBreakpointBytes: true,
            supportsConditionalBreakpoints: true,
            supportsHitConditionalBreakpoints: true,
            supportsLogPoints: true,
            supportsSteppingGranularity: true,
            supportsReadMemoryRequest: true,
            supportsWriteMemoryRequest: true,
            supportsSetVariable: true,
            supportsEvaluateForHovers: true,
            supportsRestartRequest: true,
            supportsExceptionInfoRequest: true,
          } satisfies DAP.Capabilities,
        };
      case 'launch':
      case 'attach':
        await this.start(command === 'launch', a);
        // Only now VS Code sends the breakpoints; the lines are already known.
        return { after: () => this.event('initialized') };
      case 'configurationDone':
        this.configured = true;
        return this.run();
      case 'restart':
        if (this.launched) {
          this.readSymbols(); // maybe rebuilt
          this.failure = undefined;
          if (this.args.test) { this.readTest(); if (this.symbols.complete) await this.sendTest(); }
          this.resolveAll();
          await this.run();
        }
        return;
      case 'disconnect':
      case 'terminate':
        this.ended = true;
        await this.target.request({ op: 'detach' }).catch(() => {}); // the tab may already be closed
        this.target.dispose();
        return;
      case 'setBreakpoints': return { body: { breakpoints: await this.setBreakpoints(a) } };
      case 'setInstructionBreakpoints': return { body: { breakpoints: await this.setInstructionBreakpoints(a) } };
      case 'dataBreakpointInfo': return { body: await this.dataBreakpointInfo(a) };
      case 'blits': { // of our own, for the document with the blits
        const custom = (await this.target.request({ op: 'read', addr: 0, len: 4, bank: 'chipregs' })) as Uint8Array;
        return { body: { lines: blitLines((await this.target.request({ op: 'blits' })) as Blits, this.symbols, Boolean(custom[2] & 0x40)) } };
      }
      case 'setDataBreakpoints': {
        this.dataRequested = a.breakpoints;
        const breakpoints = this.resolveData();
        await this.applyBreakpoints();
        return { body: { breakpoints } };
      }
      case 'setExceptionBreakpoints': return;
      case 'exceptionInfo': {
        const { message, expected } = this.failure ?? { message: '' };
        return { body: { exceptionId: t('Test failed'), description: expected === undefined ? message : `${message}\n${t('expected: {0}', expected)}`, breakMode: 'always' } };
      }
      case 'threads': return { body: { threads: [{ id: THREAD, name: this.cpu.name }] } };
      case 'stackTrace': return this.stackTrace(a);
      case 'scopes': {
        const { chips } = await this.current();
        const level = await this.level(a.frameId);
        return {
          body: {
            scopes: [
              ...(this.symbols instanceof BasicTable ? [{ name: t('BASIC variables'), presentationHint: 'locals', variablesReference: SCOPE.basic, expensive: false }] : []),
              ...(level ? [{ name: t('Locals'), presentationHint: 'locals', variablesReference: this.keep({ count: level.variables.length, items: async () => this.locals((await this.level(a.frameId)) ?? level) }), expensive: false }] : []),
              { name: t('Registers'), presentationHint: 'registers', variablesReference: SCOPE.registers, expensive: false },
              ...(this.symbols.labels.size ? [{ name: t('Symbols'), variablesReference: SCOPE.symbols, expensive: false }] : []),
              ...chips.map((chip, i) => ({ name: CHIP_NAMES[chip], variablesReference: i ? SCOPE.video2 : SCOPE.video, expensive: false })),
            ],
          },
        };
      }
      case 'variables':
        return { body: { variables: await this.variables(a.variablesReference, a.start, a.count) } };
      case 'setVariable': return { body: await this.setVariable(a) };
      case 'inlineValues': return { body: await this.inlineValues(a.expressions) }; // our own request, see editor.ts
      case 'basicValues': return { body: await this.basicValues(a.names) }; // our own request, see editor.ts
      case 'cValues': return { body: await this.cValues(a.frameId, a.names) }; // our own request, see editor.ts
      case 'evaluate': return { body: await this.evaluate(a.expression, a.frameId) };
      case 'continue':
        if (this.failure) return { after: () => this.terminate() }; // the test is over
        this.resumed();
        await this.target.request({ op: 'continue' });
        return { body: { allThreadsContinued: true } };
      case 'pause':
        await this.target.request({ op: 'pause' });
        return;
      case 'next': return this.step('over', a);
      case 'stepIn': return this.step('in', a);
      case 'stepOut': return this.step('out', a);
      case 'disassemble': return { body: { instructions: await this.disassemble(a) } };
      case 'readMemory': return { body: await this.readMemory(a) };
      case 'writeMemory': {
        const data = Buffer.from(a.data, 'base64');
        await this.write(Number(a.memoryReference) + (a.offset ?? 0), data);
        return { body: { bytesWritten: data.length } };
      }
      default:
        throw new Error(t('Not supported: {0}', command));
    }
  }

  private async start(launch: boolean, args: LaunchArguments): Promise<void> {
    this.args = args = { ...args };
    if (args.test) this.readTest();
    this.launched = launch;
    if (launch) {
      if (!args.program) throw new Error(t('"program" is missing in the launch configuration.'));
      const { program, manifest } = resolveProgram(args.program, args.configuration);
      args.program = program;
      args.symbols ??= manifest?.symbols;
      const data = await this.readFile(program).catch(() => { throw new Error(t('Program not found: {0}', args.program!)); });
      const computer = computerFor(path.basename(program), data, manifest);
      this.machine = computer.machine;
      this.cpu = cpuOf(computer.machine);
      const basic = !args.symbols && !findSymbolFile(program) ? () => basicProgram(program, fs.readFileSync(program), computer) : undefined;
      if (basic?.()) this.basic = basic;
      this.programStart = this.basic ? undefined : programEntry(args.program, data);
      if (args.stopOnEntry || args.test) {
        this.entry = this.programStart;
      }
    }
    const machine = (await this.target.request({ op: 'attach' })) as AttachedTo;
    if (!launch && machine) this.cpu = cpuOf(this.machine = machine);
    this.readSymbols();
    if ((args.stopOnEntry || args.test) && this.symbols instanceof BasicTable) this.entry = this.symbols.basic.first;
    this.entry = this.symbols.entry(this.cpu, this.entry);
    if (args.stopOnEntry && this.entry === undefined && !this.symbols.sections.length) this.log(t('No program start found (no SYS line), the program will not stop at entry.'));
    if (args.test && this.symbols.complete) await this.sendTest(); // reports unknown labels before anything starts
    if (!launch && this.symbols.sections.length) {
      const found = (await this.target.request({ op: 'sections', signatures: this.symbols.signatures, running: true })) as (Entries | null)[];
      found.forEach((entries, i) => { if (entries) this.symbols = this.symbols.located(i, entries); });
      if (!this.symbols.complete) this.log(t('The program is not in memory yet; its breakpoints wait until it is.'));
    }
  }

  // --- Programs that the operating system loads somewhere

  /** The CPU is at the first instruction of a part of the program, and waits: now its addresses are known. */
  private async sectionReached(index: number, entries: Entries): Promise<void> {
    try {
      this.state = null;
      this.symbols = this.symbols.located(index, entries);
      this.resolveAll();
      const { test, stopOnEntry } = this.args;
      const begin = test ? this.symbols.complete : stopOnEntry && index === 0;
      if (test && begin) await this.sendTest();
      await this.applyBreakpoints(begin ? this.symbols.main ?? entries[0]! : undefined);
    } catch (e) { // a label that does not exist in a test
      this.log((e as Error).message);
      this.terminate();
    }
    await this.target.request({ op: 'located' }).catch(() => {}); // the tab may be closed
  }

  /** Again, with new addresses. VS Code learns which breakpoints are in place now. */
  private resolveAll(): void {
    const all = [...[...this.requested].flatMap(([file, list]) => this.resolveBreakpoints(file, list)), ...this.resolveData()];
    if (this.symbols.sections.length) for (const breakpoint of all) this.event('breakpoint', { reason: 'changed', breakpoint });
  }

  private idOf(b: object): number {
    let id = this.ids.get(b);
    if (!id) this.ids.set(b, id = ++this.lastId);
    return id;
  }

  private readTest(): void {
    const test = this.args.test!;
    const parsed = parseTestFile(fs.readFileSync(test.file, 'utf8'));
    if (parsed.errors.length) throw new Error(`${path.basename(test.file)}:${parsed.errors[0].line}: ${describeFormatError(parsed.errors[0])}`);
    const found = parsed.tests.find((x) => x.name === test.name);
    if (!found) throw new Error(t('There is no test "{0}".', test.name));
    const near = (f: string) => path.resolve(path.dirname(test.file), f);
    this.args.program = near(parsed.program!);
    this.args.symbols = parsed.symbols && near(parsed.symbols);
    this.steps = [...parsed.setup, ...found.steps];
  }

  /** Hands the test to the controller, it starts with the next program. */
  private async sendTest(): Promise<void> {
    this.testStarted = Date.now();
    let steps;
    try {
      steps = compileSteps(this.steps, this.symbols);
    } catch (e) {
      const { name } = this.args.test!;
      const failure = e instanceof StepError ? e.failure : { line: 1, message: (e as Error).message };
      this.result({ event: 'failed', name, ms: 0, ...failure, state: '' });
      throw new Error(`${path.basename(this.args.test!.file)}:${failure.line}: ${failure.message}`);
    }
    await this.target.request({ op: 'script', steps });
  }

  private readSymbols(): void {
    const basic = this.basic?.();
    if (basic) {
      this.symbols = basic;
      this.log(t('BASIC: {0} lines with source.', basic.ranges.length));
      return;
    }
    const file = this.args.symbols ?? (this.args.program && findSymbolFile(this.args.program));
    if (!file) this.symbols = new SymbolTable([], [], { cpu: this.cpu });
    if (!file) { this.log(t('No symbol file found: breakpoints only in the disassembly.')); return; }
    this.symbols = loadSymbols(file);
    if (this.symbols.sections.length) this.log(t('Symbols from {0}. Labels and lines get their addresses once the program is loaded.', path.basename(file)));
    else this.log(t('Symbols from {0}: {1} labels, {2} source files with lines.', path.basename(file), this.symbols.labels.size, new Set(this.symbols.ranges.map((r) => r.file)).size));
  }

  // --- Breakpoints

  /** Load first, then set breakpoints: otherwise they would hit the previous program. */
  private async run(): Promise<void> {
    const parts = this.launched && this.symbols.sections.length > 0;
    if (parts) await this.target.request({ op: 'sections', signatures: this.symbols.signatures });
    if (this.launched) await this.target.request({ op: 'basic', program: this.symbols instanceof BasicTable ? this.symbols.basic : null });
    if (this.launched) await this.target.load(this.args.program!, this.args.configuration);
    await this.applyBreakpoints(parts ? undefined : this.entry ?? null);
  }

  private async applyBreakpoints(entry?: number | null): Promise<void> {
    if (!this.configured) return;
    // Same address twice: the source breakpoint wins, it may have a condition.
    const list = [...new Map([this.instructionBreakpoints, ...this.sourceBreakpoints.values()].flat().map((b) => [b.addr, b])).values()];
    await this.target.request({ op: 'breakpoints', list, entry, data: this.dataBreakpoints, copper: [...new Map([...this.copperBreakpoints.values()].flat().map((b) => [b.addr, b])).values()], start: this.programStart ?? null });
  }

  /** What the user clicked: a variable, an address or an expression such as [counter] or w[$0314]. */
  private async dataBreakpointInfo(a: DAP.DataBreakpointInfoArguments & { asAddress?: boolean; bytes?: number }): Promise<DAP.DataBreakpointInfoResponse['body']> {
    const none = (why: string) => ({ dataId: null, description: why });
    let name = a.name.trim();
    let len = a.bytes ?? (this.symbols.sizeOf(name) || 1);
    if (a.variablesReference && !a.asAddress) {
      if (a.variablesReference === SCOPE.registers) return none(t('{0} is not in memory.', a.name));
      const item = await this.item(a.variablesReference, a.name);
      if (item) {
        if (item.cell.at === undefined) return none(t('{0} is not in memory.', a.name));
        name = this.cpu.address(item.cell.at);
        len = a.bytes ?? (item.cell.type.size || 1);
      } else if (a.variablesReference !== SCOPE.symbols) {
        const at = (await this.variables(a.variablesReference)).find((v) => v.name === a.name)?.memoryReference;
        if (!at) return none(t('{0} is not in memory.', a.name));
        name = this.cpu.address(Number(at));
      }
    } else if (!this.symbols.labels.has(name) && parseNumber(name) === undefined) {
      try {
        const e = this.parse(name);
        if (e.t !== 'mem') return none(t('{0} is not in memory.', a.name));
        name = this.cpu.address((await this.compute([e.at]))[0]);
        len = e.size;
      } catch (e) { return none((e as Error).message); }
    }
    const addr = this.dataAddress(name);
    if (addr === undefined || addr + len > this.cpu.memory) return none(t('Outside of memory: {0}', a.name));
    const label = this.symbols.labels.has(name);
    // With the label in the id, the breakpoint moves along when the program is rebuilt.
    const id = label ? name : this.cpu.address(addr);
    return { dataId: `${id}:${len}`, description: `${label ? `${name} (${this.cpu.address(addr)})` : id}${len > 1 ? t(', {0} bytes', len) : ''}`, accessTypes: ['write', 'read', 'readWrite'], canPersist: true };
  }

  private dataAddress(name: string): number | undefined {
    const addr = this.symbols.labels.get(name) ?? parseNumber(name);
    return addr === undefined || addr < 0 || addr >= this.cpu.memory ? undefined : addr;
  }

  private resolveData(): DAP.Breakpoint[] {
    this.dataBreakpoints = [];
    return this.dataRequested.map((b): DAP.Breakpoint => {
      const [, name, len] = /^(.*):(\d+)$/.exec(b.dataId) ?? [, b.dataId, '1'];
      const addr = this.dataAddress(name!);
      const id = this.idOf(b);
      if (addr === undefined) return { id, verified: false, message: this.symbols.complete ? t('Unknown: {0}', name!) : t('Waits until the program is loaded.') };
      try {
        this.dataBreakpoints.push({ addr, len: Number(len), access: b.accessType ?? 'write', ...parseConditions(b, this.symbols, ACCESS_NAMES) });
        return { id, verified: true };
      } catch (e) {
        return { id, verified: false, message: (e as Error).message };
      }
    });
  }

  private async setBreakpoints(a: DAP.SetBreakpointsArguments): Promise<DAP.Breakpoint[]> {
    if (this.args.test && this.isTestFile(a.source.path)) return this.setTestBreakpoints(a.breakpoints ?? []);
    if (isListing(a.source.path)) return this.setListedBreakpoints(a.source.path!, a.breakpoints ?? []);
    const result = this.resolveBreakpoints(a.source.path ?? '', a.breakpoints ?? []);
    await this.applyBreakpoints();
    return result;
  }

  /** In a document that shows the copper list, the display list or the blits. The address counts, also when the document changes. */
  private async setListedBreakpoints(file: string, list: DAP.SourceBreakpoint[]): Promise<DAP.Breakpoint[]> {
    const [cpu, copper]: BreakpointSpec[][] = [[], []];
    this.sourceBreakpoints.set(file, cpu);
    this.copperBreakpoints.set(file, copper);
    const result = list.map((b): DAP.Breakpoint => {
      const { addr, copper: ofCopper } = this.listedAt(file, b.line) ?? {};
      if (addr === undefined) return { verified: false, message: t('There is no instruction in this line.') };
      try {
        (ofCopper ? copper : cpu).push({ addr, ...parseConditions(b, this.symbols) });
        return { verified: true, line: b.line };
      } catch (e) {
        return { verified: false, message: (e as Error).message };
      }
    });
    await this.applyBreakpoints();
    return result;
  }

  private isTestFile(file = ''): boolean {
    return path.relative(this.args.test!.file, file) === '';
  }

  /** At the step itself or the next one of this test. */
  private async setTestBreakpoints(list: DAP.SourceBreakpoint[]): Promise<DAP.Breakpoint[]> {
    const lines = this.steps.map((s) => s.line).sort((a, b) => a - b);
    const found = list.map((b) => (b.line < lines[0] ? undefined : lines.find((l) => l >= b.line)));
    await this.target.request({ op: 'scriptBreakpoints', lines: found.filter((l) => l !== undefined) });
    return found.map((line) => (line ? { verified: true, line } : { verified: false, message: t('This line does not belong to the running test.') }));
  }

  private resolveBreakpoints(file: string, list: DAP.SourceBreakpoint[]): DAP.Breakpoint[] {
    this.requested.set(file, list);
    const specs: BreakpointSpec[] = [];
    this.sourceBreakpoints.set(file, specs);
    return list.map((b): DAP.Breakpoint => {
      const id = this.idOf(b);
      const found = this.symbols.addressesFor(file, b.line);
      const expected = this.symbols.expects(file, b.line);
      // The next line with code may belong to a part that is not in memory yet.
      if (expected !== undefined && expected !== found?.line) return { id, verified: false, line: expected, message: t('Waits until the program is loaded.') };
      if (!found) return { id, verified: false, message: t('The symbol file has no code for this line.') };
      try {
        // In C a variable may be somewhere else at every address.
        const { labels, constants, cpu, program } = this.symbols;
        if (this.symbols instanceof BasicTable) {
          const conditions = conditionsFromBasic(b, this.symbols);
          specs.push(...found.addrs.map((addr) => ({ addr, ...conditions })));
          return { id, verified: true, line: found.line };
        }
        specs.push(...found.addrs.map((addr) => ({ addr, ...parseConditions(b, { labels, constants, cpu, values: program?.formulas(addr) }) })));
      } catch (e) {
        return { id, verified: false, line: found.line, message: (e as Error).message };
      }
      return { id, verified: true, line: found.line, instructionReference: ref(found.addrs[0]) };
    });
  }

  private async setInstructionBreakpoints(a: DAP.SetInstructionBreakpointsArguments): Promise<DAP.Breakpoint[]> {
    const specs: BreakpointSpec[] = [];
    const result = a.breakpoints.map((b): DAP.Breakpoint => {
      const addr = (Number(b.instructionReference) + (b.offset ?? 0)) % this.cpu.memory;
      try {
        specs.push({ addr, ...parseConditions(b, this.symbols) });
        return { verified: true, instructionReference: ref(addr) };
      } catch (e) {
        return { verified: false, message: (e as Error).message };
      }
    });
    this.instructionBreakpoints = specs;
    await this.applyBreakpoints();
    return result;
  }

  private parse(text: string, values?: ReadonlyMap<string, Expr>): Expr {
    const { labels, constants, cpu } = this.symbols;
    return parseExpression(text, { labels, constants, cpu, values });
  }

  // --- Running

  private resumed(): void {
    this.state = null;
    this.levels = [];
    this.parts = [];
    this.basicArrays = [];
  }

  private async step(mode: StepMode, a: { granularity?: DAP.SteppingGranularity }): Promise<{ after: () => void }> {
    const { registers: { pc }, basic } = await this.current();
    const place = this.symbols instanceof BasicTable && basic ? this.symbols.lineOf(basic[0]) : undefined;
    const line = a.granularity === 'instruction' ? undefined : place ?? this.symbols.lineAt(pc);
    this.resumed();
    // After a short step the stop must be reported only after the response.
    const held: DAP.ProtocolMessage[] = [];
    const emit = this.emit;
    this.emit = (m) => { if (m.type === 'event') held.push(m); else emit.call(this, m); };
    try {
      await this.target.request({
        op: 'step', mode,
        range: line && [line.start, line.end],
        code: line && this.symbols.code(),
        basic: place !== undefined && line === place,
      });
    } finally {
      this.emit = emit;
    }
    return { after: () => held.forEach((m) => this.emit(m)) };
  }

  // --- View while stopped

  private current(): Promise<DebugState> {
    return (this.state ??= (this.target.request({ op: 'state' }) as Promise<DebugState>).then((state) => { if (this.machine) this.cpu = cpuOf(this.machine, state.registers); return state; }));
  }

  private async write(addr: number, data: Uint8Array): Promise<void> {
    await this.target.request({ op: 'write', addr, data: new Uint8Array(data) });
  }

  private testFrame(line: number, pc: number): DAP.StackFrame {
    const { file, name } = this.args.test!;
    return { id: TEST_FRAME, name: `test "${name}"`, line, column: 1, source: { name: path.basename(file), path: file }, instructionPointerReference: ref(pc) };
  }

  private async stackTrace(a: DAP.StackTraceArguments): Promise<{ body: unknown; after: () => void }> {
    const { registers, calls, test, basic } = await this.current();
    if (this.symbols instanceof BasicTable && basic) {
      const { symbols } = this;
      const frames = basic.map((place, i): DAP.StackFrame => {
        const line = symbols.lineOf(place);
        return { id: i + 1, name: t('Line {0}', place.number), line: line?.line ?? 0, column: line ? 1 : 0, source: line && { name: path.basename(line.file), path: line.file }, instructionPointerReference: ref(registers.pc) };
      });
      if (test && this.args.test) {
        const frame = this.testFrame(test.line, registers.pc);
        // The place that our GOSUB returns to is the test.
        if (test.before) frames.unshift(frame);
        else if (test.callDepth === undefined) frames.push(frame);
        else frames.splice(Math.max(1, frames.length - 1 - test.callDepth), 1, frame);
      }
      const from = a.startFrame ?? 0;
      return { body: { stackFrames: frames.slice(from, from + (a.levels || frames.length)), totalFrames: frames.length }, after: () => {} };
    }
    const { program } = this.symbols;
    // Per frame: the instruction and the routine it is in (target of the JSR that led there). C tells more about its functions.
    const places: { addr: number; routine?: number; level?: Level }[] = program && test?.callSp === undefined
      ? (await program.walk(registers, calls, this.read)).flatMap(({ addr, target, frame }): { addr: number; routine?: number; level?: Level }[] =>
        (frame ? program.levels(frame, this.symbols.lineAt(addr)).map((level) => ({ addr, level })) : [{ addr, routine: target }]))
      : [registers.pc, ...calls.map((c) => c.call)].map((addr, i) => ({ addr, routine: calls[i]?.target }));
    this.levels = places.map((p) => p.level);
    const frames = places.map(({ addr, routine, level }, i): DAP.StackFrame => {
      const line = level ? level.line : this.symbols.lineAt(addr);
      const name = level?.name ?? this.symbols.nearest(addr) ?? (routine !== undefined ? this.symbols.labelAt(routine) ?? this.cpu.address(routine) : this.cpu.address(addr));
      return {
        id: i + 1,
        name,
        line: line?.line ?? 0,
        column: line ? 1 : 0,
        source: line && { name: path.basename(line.file), path: line.file },
        instructionPointerReference: ref(addr),
      };
    });
    if (test && this.args.test) {
      const frame = this.testFrame(test.line, registers.pc);
      // In front of a step the test is on top. During a call it is the caller; otherwise the program runs by itself.
      const { callSp } = test;
      if (test.before) frames.unshift(frame);
      else if (callSp === undefined) frames.push(frame);
      else {
        const inside = calls.filter((c) => c.sp < callSp).length;
        const pushed = calls.filter((c) => c.sp === callSp).length; // our return address, if it looks like one
        frames.splice(1 + inside, pushed, frame);
      }
    }
    const from = a.startFrame ?? 0;
    return {
      body: { stackFrames: frames.slice(from, from + (a.levels || frames.length)), totalFrames: frames.length },
      after: () => { if (from === 0 && !frames[0].source) this.onNoSource(); },
    };
  }

  private async registers(): Promise<DAP.Variable[]> {
    const { registers: r, cycles } = await this.current();
    const readOnly = (name: string, value: string): DAP.Variable => ({ name, value, variablesReference: 0, presentationHint: { attributes: ['readOnly'] } });
    return [
      ...this.cpu.describe(r).map(({ name, value, address }): DAP.Variable => ({
        name, value, variablesReference: 0,
        ...(address !== undefined && { memoryReference: ref(address) }),
        ...(!(name.toLowerCase() in this.cpu.registers) && { presentationHint: { attributes: ['readOnly'] } }),
      })),
      readOnly(t('Raster line'), String(r.rasterLine)),
      readOnly(t('Cycle in line'), String(r.rasterCycle)),
      readOnly(t('Total cycles'), String(cycles)),
    ];
  }

  // --- Variables of BASIC

  /** undefined: no program in BASIC */
  private get basicVariables(): BasicVariables | undefined {
    return this.symbols instanceof BasicTable ? new BasicVariables(this.symbols, (r) => this.target.request(r)) : undefined;
  }

  private async basicScope(): Promise<DAP.Variable[]> {
    const variables = this.basicVariables!;
    return Promise.all((await variables.all()).map(async (v): Promise<DAP.Variable> => {
      if (!v.array) return { name: v.name, value: await variables.value(v), evaluateName: v.name, variablesReference: 0, ...(v.kind === 'text' && READ_ONLY) };
      const { count } = v.array;
      return { name: arrayName(v), value: t('{0} elements', count), variablesReference: FIRST_ARRAY + this.basicArrays.push(v) - 1, ...(count > PAGE && { indexedVariables: count }), ...READ_ONLY };
    }));
  }

  private async basicElements(v: Variable, start?: number, count?: number): Promise<DAP.Variable[]> {
    return (await this.basicVariables!.elements(v, start, count)).map((e) => ({ ...e, evaluateName: e.name, variablesReference: 0, ...(v.kind === 'text' && READ_ONLY) }));
  }

  private async basicValues(names: string[]): Promise<Record<string, string>> {
    const variables = this.basicVariables;
    const all = (await variables?.all()) ?? [];
    const values: Record<string, string> = {};
    for (const name of names) {
      const v = all.find((x) => !x.array && x.name === shortName(variables!.interpreter, name));
      if (v) values[name] = await variables!.value(v);
    }
    return values;
  }

  // --- Variables of C

  private readonly read = async (addr: number, len: number): Promise<Uint8Array> =>
    (len <= 0 || addr + len > this.cpu.memory ? new Uint8Array(Math.max(0, len)) : (await this.target.request({ op: 'read', addr, len })) as Uint8Array);

  /** The function that is selected in the call list, otherwise the current one. */
  private async level(frameId?: number): Promise<Level | undefined> {
    if (!this.symbols.program) return undefined;
    if (!this.levels.length) await this.stackTrace({ threadId: THREAD });
    return this.levels[(frameId ?? 1) - 1];
  }

  private locals({ variables, frame }: Level): Promise<Item[]> {
    return Promise.all(variables.map(async (v) => ({ name: v.name, path: v.name, cell: await this.symbols.program!.locate(v, frame, this.read) })));
  }

  private keep(parts: Parts): number {
    return FIRST_PART + this.parts.push(parts) - 1;
  }

  private partsOf({ cell, path }: Item): Parts {
    const inner = /^[*&]/.test(path) ? `(${path})` : path;
    const { kind } = cell.type;
    return {
      count: partsOf(cell),
      items: async (start, count) => (await open(cell, this.read, start, count)).map(({ name, cell: part }) => ({
        name, cell: part, path: kind === 'struct' ? `${inner}.${name}` : kind === 'array' ? `${inner}${name}` : name === '*' ? `*${inner}` : `${inner}->${name}`,
      })),
    };
  }

  /** What the variables view shows under this name. */
  private async item(reference: number, name: string): Promise<Item | undefined> {
    if (reference === SCOPE.symbols) {
      const global = this.symbols.program?.globals.get(name);
      return global && { name, path: name, cell: { type: global.type, at: global.addr } };
    }
    const parts = this.parts[reference - FIRST_PART];
    const index = /^\[(\d+)\]$/.exec(name);
    return (await parts?.items(index ? Number(index[1]) : 0, index ? 1 : undefined))?.find((x) => x.name === name);
  }

  private async variable(item: Item): Promise<DAP.Variable> {
    const { name, cell, path } = item;
    const { type } = cell;
    const known = cell.at !== undefined || cell.bytes !== undefined;
    const pointer = known && type.kind === 'pointer' ? numberOf(type, (await load(cell, this.read))!) : undefined;
    const parts = known && pointer !== 0 ? this.partsOf(item) : undefined;
    return {
      name, value: await show(cell, this.read), type: type.name, evaluateName: path,
      variablesReference: parts?.count ? this.keep(parts) : 0,
      ...(type.kind === 'array' && parts && parts.count > PAGE && { indexedVariables: parts.count }),
      ...((pointer || cell.at !== undefined) && { memoryReference: ref(pointer || cell.at!) }),
      ...(!(known && isScalar(type) && (cell.at !== undefined || cell.register)) && { presentationHint: { attributes: ['readOnly'] } }),
    };
  }

  /** Looks up a name as C does: in the function, then in the whole program. */
  private readonly named = (level: Level | undefined) => async (name: string): Promise<Cell | undefined> => {
    const { program } = this.symbols;
    const local = level?.variables.find((v) => v.name === name);
    if (local) return program!.locate(local, level!.frame, this.read);
    const global = program?.globals.get(name);
    return global && { type: global.type, at: global.addr };
  };

  /** For the values at the end of the lines: only what fits there. */
  private async cValues(frameId: number, names: string[]): Promise<{ from?: number; values: Record<string, string> }> {
    const level = await this.level(frameId);
    const values: Record<string, string> = {};
    if (level) {
      for (const name of names) {
        const cell = await this.named(level)(name);
        if (cell && isScalar(cell.type) && (cell.at !== undefined || cell.bytes)) values[name] = await show(cell, this.read);
      }
    }
    return { from: level?.declared, values };
  }

  private async change({ cell, name }: Item, text: string): Promise<void> {
    const { type, at, register, bits } = cell;
    const label = [...(type.values ?? [])].find(([, n]) => n === text.trim())?.[0];
    const value = label ?? (type.kind === 'float' ? Number(text) : /^\s*-\d+\s*$/.test(text) ? Number(text) : /^\s*NULL\s*$/.test(text) ? 0 : parseNumber(text));
    if (value === undefined || Number.isNaN(value)) throw new Error(t('Not a number: {0} (allowed: $FF, 0xFF, %1010, 255)', text));
    if (!isScalar(type) || (at === undefined && !register)) throw new Error(t('{0} cannot be changed.', name));
    const width = bits?.width ?? type.size * 8;
    // $FFFF is a pattern of bits, 65535 a number.
    if (type.kind !== 'float' && (value >= 2 ** (type.signed && /^\s*\d+\s*$/.test(text) ? width - 1 : width) || value < (type.signed ? -(2 ** (width - 1)) : 0))) throw new Error(t('{0} does not fit into {1}.', text, name));
    let bytes = bytesFrom(type, value);
    if (bits) {
      const old = (await load(cell, this.read))!;
      const shift = old.length * 8 - bits.first - width;
      const rest = old.reduce((v, b) => v * 256n + BigInt(b), 0n) & ~(((1n << BigInt(width)) - 1n) << BigInt(shift));
      const all = rest | (BigInt.asUintN(width, BigInt(value)) << BigInt(shift));
      bytes = Uint8Array.from(old, (_, i) => Number((all >> BigInt(8 * (old.length - 1 - i))) & 255n));
    }
    if (at !== undefined) { await this.write(at, bytes); return; }
    // The upper part of the register belongs to nobody, but it stays as it is.
    const keep = 2 ** (type.size * 8);
    const old = (await this.current()).registers[register!];
    await this.target.request({ op: 'register', name: register!, value: Math.floor(old / keep) * keep + numberOf({ ...type, kind: 'integer', signed: false }, bytes) });
    this.state = null;
    this.levels = [];
  }

  private async variables(scope: number, start?: number, count?: number): Promise<DAP.Variable[]> {
    const parts = this.parts[scope - FIRST_PART];
    if (parts) return Promise.all((await parts.items(start, count)).map((i) => this.variable(i)));
    if (scope === SCOPE.registers) return this.registers();
    if (scope === SCOPE.basic) return this.basicScope();
    const array = this.basicArrays[scope - FIRST_ARRAY];
    if (array) return this.basicElements(array, start, count);
    if (scope === SCOPE.symbols) return this.symbolValues();
    const { chips } = await this.current();
    const chip = scope === SCOPE.video2 ? chips[1] : chips[0];
    const banks = await Promise.all(banksOf(chip).map((view) => this.target.request({ op: 'read', ...view }) as Promise<Uint8Array>));
    const video = describeVideo(chip, banks);
    const show = (v: HardwareValue): DAP.Variable => ({
      name: v.name, value: v.value, variablesReference: 0, presentationHint: { attributes: ['readOnly'] },
      ...(v.addr === undefined ? { type: v.register } : { type: this.cpu.address(v.addr), memoryReference: ref(v.addr) }),
    });
    if (scope === SCOPE.sprites) return video.sprites!.map(show);
    return [...video.general.map(show), ...(video.sprites ? [{ name: 'Sprites', value: t('{0} on', video.spritesOn!), variablesReference: SCOPE.sprites }] : [])];
  }

  /** For the values at the end of the line: registers and what the editor found, [label] or w[frame(a5)]. */
  private async inlineValues(expressions: string[]): Promise<{ registers: string; values: Record<string, string> }> {
    const { registers } = await this.current();
    const known = expressions.flatMap((text): { text: string; e: Expr }[] => {
      try { return [{ text, e: this.parse(text) }]; } catch { return []; } // no label of this program
    });
    const values = await this.compute(known.map((k) => k.e));
    return {
      registers: this.cpu.line(registers, true),
      values: Object.fromEntries(known.map(({ text, e }, i) => [text, sized(values[i], e.t === 'mem' ? e.size : 1)])),
    };
  }

  /** Labels with what is there; labels of 68000 code with their address. */
  private async symbolValues(): Promise<DAP.Variable[]> {
    const list = [...this.symbols.labels].filter(([, addr]) => addr >= 0 && addr < this.cpu.memory).sort((a, b) => a[0].localeCompare(b[0]));
    const cells = await this.cells(list.map(([name, addr]) => [addr, this.symbols.sizeOf(name)]));
    const globals = this.symbols.program?.globals;
    return Promise.all(list.map(([name, addr], i) => {
      const global = globals?.get(name);
      return global ? this.variable({ name, path: name, cell: { type: global.type, at: global.addr } }) : this.cell(name, addr, cells[i]);
    }));
  }

  private cell(name: string, addr: number, bytes: Uint8Array): DAP.Variable {
    const v = numberFrom(this.cpu, bytes);
    const place = this.cpu.address(addr);
    return { name, value: bytes.length ? `${sized(v, bytes.length as Size)} (${v})` : place, type: place, variablesReference: 0, memoryReference: ref(addr) };
  }

  private async setVariable(a: DAP.SetVariableArguments): Promise<{ value: string }> {
    if (a.variablesReference === SCOPE.basic || a.variablesReference >= FIRST_ARRAY) return { value: await this.basicVariables!.change((await this.basicVariables!.find(a.name))!, a.value) };
    const item = await this.item(a.variablesReference, a.name);
    if (item) {
      await this.change(item, a.value);
      const { cell } = item;
      return { value: await show(cell.register ? { ...cell, bytes: bytesFrom({ ...cell.type, kind: 'integer' }, (await this.current()).registers[cell.register]) } : cell, this.read) };
    }
    const value = parseNumber(a.value);
    if (value === undefined) throw new Error(t('Not a number: {0} (allowed: $FF, 0xFF, %1010, 255)', a.value));
    if (a.variablesReference === SCOPE.registers) {
      const name = a.name.toLowerCase();
      const size = Object.hasOwn(this.cpu.registers, name) ? this.cpu.registers[name] : undefined;
      if (!size) throw new Error(t('{0} cannot be changed.', a.name));
      if (value >= 256 ** size) throw new Error(t('{0} does not fit into {1}.', a.value, a.name));
      await this.target.request({ op: 'register', name, value });
      this.state = null;
      this.levels = [];
      return { value: (await this.registers()).find((v) => v.name === a.name)!.value };
    }
    const addr = this.symbols.labels.get(a.name);
    if (addr === undefined) throw new Error(t('Unknown symbol: {0}', a.name));
    const size = this.symbols.sizeOf(a.name);
    if (!size) throw new Error(t('{0} cannot be changed.', a.name));
    if (value >= 256 ** size) throw new Error(size === 1 ? t('{0} does not fit into a byte.', a.value) : t('{0} does not fit into {1}.', a.value, a.name));
    await this.write(addr, bytesOf(this.cpu, value, size));
    return { value: this.cell(a.name, addr, (await this.cells([[addr, size]]))[0]).value };
  }

  /** Register, label or address. For addresses byte and word as the CPU sees them. */
  private async evaluate(expression: string, frameId?: number): Promise<DAP.EvaluateResponse['body']> {
    const text = expression.trim();
    const values = new Map<string, Expr>();
    const basic = parseNumber(text) === undefined ? this.basicVariables : undefined;
    if (basic) return { result: await basic.evaluate(text), variablesReference: 0 };
    if (this.symbols.program) {
      const name = this.named(await this.level(frameId));
      const cell = /^\d/.test(text) ? undefined : await find(text, name, this.read);
      if (cell) {
        const { value, name: _n, evaluateName: _e, ...rest } = await this.variable({ name: text, path: text, cell });
        return { result: value, ...rest };
      }
      for (const [word] of text.matchAll(/(?<![\w$.])[a-z_]\w*/gi)) {
        const found = await name(word);
        const bytes = found && isScalar(found.type) && found.type.kind !== 'float' ? await load(found, this.read) : undefined;
        if (bytes) values.set(word, { t: 'num', v: numberOf(found!.type, bytes) });
      }
    }
    const number = (v: number) => (v < 0 ? String(v) : `${sized(v, v > 0xffff ? 4 : v > 0xff ? 2 : 1)} (${v})`);
    // Label first: a program may use "x" as a name, then the source means the label.
    let addr = this.symbols.labels.get(text) ?? parseNumber(text);
    if (addr === undefined && text.toLowerCase() in this.cpu.registers) {
      const name = text.toLowerCase() === 'sp' && this.cpu.bigEndian ? 'A7' : text.toUpperCase();
      const v = (await this.registers()).find((r) => r.name === name)!;
      return { result: v.value, variablesReference: 0, memoryReference: v.memoryReference };
    }
    if (addr === undefined && text.startsWith('#')) throw new Error(t('Unknown: {0}', text));
    if (addr !== undefined && text.startsWith('#')) return { result: number(addr), variablesReference: 0 };
    if (addr === undefined) {
      const e = this.parse(text, values);
      const [v] = await this.compute([e]);
      if (e.t !== 'bin' || !e.address) return { result: number(v), variablesReference: 0, memoryReference: e.t === 'mem' && e.at.t === 'num' ? ref(e.at.v) : undefined };
      addr = v >>> 0; // frame(a5)
    }
    if (addr >= this.cpu.memory) throw new Error(t('Outside of memory: {0}', text));
    const [byte, word, long] = await this.compute(([1, 2, 4] as const).map((size): Expr => ({ t: 'mem', at: { t: 'num', v: addr! }, size })));
    const more = this.cpu.bigEndian ? `, ${t('long')} ${sized(long, 4)}` : '';
    return { result: `${this.cpu.address(addr)}: ${sized(byte, 1)} (${byte}), ${t('word')} ${sized(word, 2)}${more}`, variablesReference: 0, memoryReference: ref(addr) };
  }

  /** The controller computes: only it knows the memory. */
  private async compute(list: Expr[]): Promise<number[]> {
    return list.length ? (await this.target.request({ op: 'evaluate', list })) as number[] : [];
  }

  private async cells(list: [number, number][]): Promise<Uint8Array[]> {
    return list.length ? (await this.target.request({ op: 'cells', list })) as Uint8Array[] : [];
  }

  private async disassemble(a: DAP.DisassembleArguments): Promise<DAP.DisassembledInstruction[]> {
    const addr = (Number(a.memoryReference) + (a.offset ?? 0)) % this.cpu.memory;
    const offset = a.instructionOffset ?? 0;
    let last: string | undefined;
    const code = (await this.target.request({ op: 'disassemble', addr, offset, count: a.instructionCount, starts: this.symbols.startsBefore(addr, -offset) })) as DisassembledCode;
    return code.map((i) => {
      if (!i) return { address: '-1', instruction: '', presentationHint: 'invalid' }; // VS Code skips -1
      const line = this.symbols.lineAt(i.addr);
      const key = line && `${line.file}:${line.line}`;
      const changed = key !== last;
      last = key;
      return {
        address: ref(i.addr),
        instructionBytes: i.bytes.map((b) => hex(b, 2)).join(' '),
        instruction: this.text(i),
        symbol: this.symbols.labelAt(i.addr),
        ...(line && changed ? { location: { name: path.basename(line.file), path: line.file }, line: line.line } : {}),
      };
    });
  }

  private text(i: Instruction): string {
    const label = i.target !== undefined && this.symbols.labelAt(i.target);
    return label ? `${i.text}  ; ${label}` : i.text;
  }

  private async readMemory(a: DAP.ReadMemoryArguments): Promise<DAP.ReadMemoryResponse['body']> {
    const addr = Number(a.memoryReference) + (a.offset ?? 0);
    const start = Math.min(Math.max(addr, 0), this.cpu.memory);
    const len = Math.max(0, Math.min(a.count - (start - addr), this.cpu.memory - start));
    const data = len ? (await this.target.request({ op: 'read', addr: start, len })) as Uint8Array : new Uint8Array();
    return { address: ref(start), data: Buffer.from(data).toString('base64'), unreadableBytes: a.count - len };
  }
}

