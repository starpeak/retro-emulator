// Debug Adapter Protocol for the C64. Does not depend on VS Code: also runs in the test.
import * as path from 'path';
import type { DebugProtocol as DAP } from '@vscode/debugprotocol';
import { disassembleRange, hex, type Instruction } from './disasm6502';
import { evaluateExpression, parseExpression, type Expr } from './expression';
import type { BreakpointSpec, DebugEvent, DebugState, DebugTarget, StepMode } from './protocol';
import { describeVic, type HardwareValue } from './vic';
import { findSymbolFile, loadSymbols, SymbolTable } from './symbols';

export interface LaunchArguments {
  program?: string;
  symbols?: string;
  stopOnEntry?: boolean;
}

const THREAD = 1;
const SCOPE = { registers: 1, symbols: 2, vic: 3, sprites: 4 };
const REGISTERS = ['pc', 'a', 'x', 'y', 'sp', 'p'];
const FLAGS = 'NV-BDIZC';
const REASONS: Record<string, string> = { entry: 'Program start', breakpoint: 'Breakpoint', step: 'Step', pause: 'Paused' };

const ref = (addr: number) => '0x' + hex(addr, 4);
const flags = (p: number) => [...FLAGS].map((f, i) => (p & (0x80 >> i) ? f : f.toLowerCase())).join('');

/** $FF, 0xFF, #$FF, %1010 or decimal. */
export function parseNumber(text: string): number | undefined {
  const t = text.trim().replace(/^#/, '');
  const m = /^(?:\$|0x)([0-9a-f]+)$/i.exec(t);
  if (m) return parseInt(m[1], 16);
  if (/^%[01]+$/.test(t)) return parseInt(t.slice(1), 2);
  return /^\d+$/.test(t) ? Number(t) : undefined;
}

/** Address from the BASIC line "SYS 2061" at the start of a PRG. */
export function entryPoint(prg: Uint8Array): number | undefined {
  if (prg.length < 3) return undefined;
  const start = prg[0] | (prg[1] << 8);
  if (start !== 0x0801) return start; // machine code without a BASIC part: usually starts at the beginning
  const sys = prg.indexOf(0x9e, 6);
  if (sys < 0 || sys > 40) return undefined;
  const digits = /^[\s(]*(\d+)/.exec(String.fromCharCode(...prg.subarray(sys + 1, sys + 12)));
  return digits ? Number(digits[1]) & 0xffff : undefined;
}

export class DebugSession {
  private seq = 1;
  private symbols = new SymbolTable();
  private args: LaunchArguments = {};
  private launched = false;
  private configured = false;
  private ended = false;
  private entry: number | undefined;
  private readonly requested = new Map<string, DAP.SourceBreakpoint[]>();
  private readonly sourceBreakpoints = new Map<string, BreakpointSpec[]>();
  private instructionBreakpoints: BreakpointSpec[] = [];
  private state: Promise<DebugState> | null = null;

  constructor(
    private readonly target: DebugTarget,
    private readonly send: (msg: DAP.ProtocolMessage) => void,
    private readonly readFile: (file: string) => Promise<Uint8Array>,
    /** Stopped at a place without source. */
    private readonly onNoSource: () => void = () => {}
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
      if (e.dropped) this.log(`… ${e.dropped} more log lines skipped in this frame`);
      return;
    }
    this.state = null;
    if (e.event === 'continued') this.event('continued', { threadId: THREAD, allThreadsContinued: true });
    else this.event('stopped', { reason: e.reason, description: REASONS[e.reason], threadId: THREAD, allThreadsStopped: true });
  }

  private async dispatch(command: string, a: any): Promise<{ body?: unknown; after?: () => void } | void> {
    switch (command) {
      case 'initialize':
        return {
          body: {
            supportsConfigurationDoneRequest: true,
            supportsDisassembleRequest: true,
            supportsInstructionBreakpoints: true,
            supportsConditionalBreakpoints: true,
            supportsHitConditionalBreakpoints: true,
            supportsLogPoints: true,
            supportsSteppingGranularity: true,
            supportsReadMemoryRequest: true,
            supportsWriteMemoryRequest: true,
            supportsSetVariable: true,
            supportsEvaluateForHovers: true,
            supportsRestartRequest: true,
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
          for (const [file, list] of this.requested) this.resolveBreakpoints(file, list);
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
      case 'setExceptionBreakpoints': return;
      case 'threads': return { body: { threads: [{ id: THREAD, name: '6510' }] } };
      case 'stackTrace': return this.stackTrace(a);
      case 'scopes':
        return {
          body: {
            scopes: [
              { name: 'Registers', presentationHint: 'registers', variablesReference: SCOPE.registers, expensive: false },
              ...(this.symbols.labels.size ? [{ name: 'Symbols', variablesReference: SCOPE.symbols, expensive: false }] : []),
              { name: 'VIC-II', variablesReference: SCOPE.vic, expensive: false },
            ],
          },
        };
      case 'variables':
        return { body: { variables: await this.variables(a.variablesReference) } };
      case 'setVariable': return { body: await this.setVariable(a) };
      case 'inlineValues': return { body: await this.inlineValues(a.labels) }; // our own request, see editor.ts
      case 'evaluate': return { body: await this.evaluate(a.expression) };
      case 'continue':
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
        throw new Error(`Not supported: ${command}`);
    }
  }

  private async start(launch: boolean, args: LaunchArguments): Promise<void> {
    this.args = args;
    this.launched = launch;
    if (launch) {
      if (!args.program) throw new Error('"program" is missing in the launch configuration.');
      const data = await this.readFile(args.program).catch(() => { throw new Error(`Program not found: ${args.program}`); });
      if (args.stopOnEntry) {
        this.entry = /\.prg$/i.test(args.program) ? entryPoint(data) : undefined;
        if (this.entry === undefined) this.log('No program start found (no SYS line), the C64 will not stop at entry.');
      }
    }
    this.readSymbols();
    await this.target.request({ op: 'attach' });
  }

  private readSymbols(): void {
    const file = this.args.symbols ?? (this.args.program && findSymbolFile(this.args.program));
    if (!file) { this.log('No symbol file found: breakpoints only in the disassembly.'); return; }
    this.symbols = loadSymbols(file);
    this.log(`Symbols from ${path.basename(file)}: ${this.symbols.labels.size} labels, ${new Set(this.symbols.ranges.map((r) => r.file)).size} source files with lines.`);
  }

  // --- Breakpoints

  /** Load first, then set breakpoints: otherwise they would hit the previous program. */
  private async run(): Promise<void> {
    if (this.launched) await this.target.load(this.args.program!);
    await this.applyBreakpoints(this.entry ?? null);
  }

  private async applyBreakpoints(entry?: number | null): Promise<void> {
    if (!this.configured) return;
    // Same address twice: the source breakpoint wins, it may have a condition.
    const list = [...new Map([this.instructionBreakpoints, ...this.sourceBreakpoints.values()].flat().map((b) => [b.addr, b])).values()];
    await this.target.request({ op: 'breakpoints', list, entry });
  }

  private async setBreakpoints(a: DAP.SetBreakpointsArguments): Promise<DAP.Breakpoint[]> {
    const result = this.resolveBreakpoints(a.source.path ?? '', a.breakpoints ?? []);
    await this.applyBreakpoints();
    return result;
  }

  private resolveBreakpoints(file: string, list: DAP.SourceBreakpoint[]): DAP.Breakpoint[] {
    this.requested.set(file, list);
    const specs: BreakpointSpec[] = [];
    this.sourceBreakpoints.set(file, specs);
    return list.map((b): DAP.Breakpoint => {
      const found = this.symbols.addressesFor(file, b.line);
      if (!found) return { verified: false, message: 'The symbol file has no code for this line.' };
      try {
        const extra = this.conditions(b);
        specs.push(...found.addrs.map((addr) => ({ addr, ...extra })));
      } catch (e) {
        return { verified: false, line: found.line, message: (e as Error).message };
      }
      return { verified: true, line: found.line, instructionReference: ref(found.addrs[0]) };
    });
  }

  private async setInstructionBreakpoints(a: DAP.SetInstructionBreakpointsArguments): Promise<DAP.Breakpoint[]> {
    const specs: BreakpointSpec[] = [];
    const result = a.breakpoints.map((b): DAP.Breakpoint => {
      const addr = (Number(b.instructionReference) + (b.offset ?? 0)) & 0xffff;
      try {
        specs.push({ addr, ...this.conditions(b) });
        return { verified: true, instructionReference: ref(addr) };
      } catch (e) {
        return { verified: false, message: (e as Error).message };
      }
    });
    this.instructionBreakpoints = specs;
    await this.applyBreakpoints();
    return result;
  }

  private conditions(b: { condition?: string; hitCondition?: string; logMessage?: string }): Omit<BreakpointSpec, 'addr'> {
    const out: Omit<BreakpointSpec, 'addr'> = {};
    if (b.condition?.trim()) out.condition = this.parse(b.condition);
    if (b.hitCondition?.trim()) {
      const m = /^\s*(>=|%)?\s*(\d+)\s*$/.exec(b.hitCondition);
      if (!m || !Number(m[2])) throw new Error('Hit count: 5 (from the fifth time on) or % 50 (every fiftieth time).');
      out.hit = m[1] === '%' ? { every: Number(m[2]) } : { from: Number(m[2]) };
    }
    if (b.logMessage) {
      out.log = b.logMessage.split(/(\{[^}]*\})/).filter(Boolean).map((p) => (/^\{.*\}$/.test(p) ? this.parse(p.slice(1, -1)) : p));
    }
    return out;
  }

  private parse(text: string): Expr {
    return parseExpression(text, this.symbols.labels);
  }

  // --- Running

  private resumed(): void {
    this.state = null;
  }

  private async step(mode: StepMode, a: { granularity?: DAP.SteppingGranularity }): Promise<{ after: () => void }> {
    const { pc } = (await this.current()).registers;
    const line = a.granularity === 'instruction' ? undefined : this.symbols.lineAt(pc);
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
      });
    } finally {
      this.emit = emit;
    }
    return { after: () => held.forEach((m) => this.emit(m)) };
  }

  // --- View while stopped

  private current(): Promise<DebugState> {
    return (this.state ??= this.target.request({ op: 'state' }) as Promise<DebugState>);
  }

  private async memory(addr = 0, len = 0x10000): Promise<Uint8Array> {
    return (await this.target.request({ op: 'read', addr, len })) as Uint8Array;
  }

  private async write(addr: number, data: Uint8Array): Promise<void> {
    await this.target.request({ op: 'write', addr, data: new Uint8Array(data) });
  }

  private async stackTrace(a: DAP.StackTraceArguments): Promise<{ body: unknown; after: () => void }> {
    const { registers, calls } = await this.current();
    // Per frame: the instruction and the routine it is in (target of the JSR that led there).
    const places = [registers.pc, ...calls.map((c) => c.call)];
    const frames = places.map((addr, i): DAP.StackFrame => {
      const line = this.symbols.lineAt(addr);
      const routine = calls[i]?.target;
      const name = this.symbols.nearest(addr) ?? (routine !== undefined ? this.symbols.labelAt(routine) ?? '$' + hex(routine, 4) : '$' + hex(addr, 4));
      return {
        id: i + 1,
        name,
        line: line?.line ?? 0,
        column: line ? 1 : 0,
        source: line && { name: path.basename(line.file), path: line.file },
        instructionPointerReference: ref(addr),
      };
    });
    const from = a.startFrame ?? 0;
    return {
      body: { stackFrames: frames.slice(from, from + (a.levels || frames.length)), totalFrames: frames.length },
      after: () => { if (from === 0 && !frames[0].source) this.onNoSource(); },
    };
  }

  private async registers(): Promise<DAP.Variable[]> {
    const { registers: r, cycles } = await this.current();
    const variable = (name: string, value: string, extra: Partial<DAP.Variable> = {}): DAP.Variable => ({ name, value, variablesReference: 0, ...extra });
    const readOnly = { presentationHint: { attributes: ['readOnly'] } };
    return [
      variable('PC', '$' + hex(r.pc, 4), { memoryReference: ref(r.pc) }),
      ...['a', 'x', 'y'].map((n) => variable(n.toUpperCase(), `$${hex(r[n], 2)} (${r[n]})`)),
      variable('SP', '$' + hex(r.sp, 2), { memoryReference: ref(0x100 + r.sp) }),
      variable('P', `$${hex(r.p, 2)} ${flags(r.p)}`),
      variable('Raster line', String(r.rasterLine), readOnly),
      variable('Cycle in line', String(r.rasterCycle), readOnly),
      variable('Total cycles', String(cycles), readOnly),
    ];
  }

  private async variables(scope: number): Promise<DAP.Variable[]> {
    if (scope === SCOPE.registers) return this.registers();
    if (scope === SCOPE.symbols) return this.symbolValues();
    const io = (await this.target.request({ op: 'read', addr: 0xd000, len: 0x1000, bank: 'io' })) as Uint8Array;
    const ram = (await this.target.request({ op: 'read', addr: 0, len: 0x10000, bank: 'ram' })) as Uint8Array;
    const vic = describeVic(io, ram);
    const show = (v: HardwareValue): DAP.Variable => ({
      name: v.name, value: v.value, type: '$' + hex(v.addr, 4), variablesReference: 0, memoryReference: ref(v.addr), presentationHint: { attributes: ['readOnly'] },
    });
    if (scope === SCOPE.sprites) return vic.sprites.map(show);
    const on = vic.sprites.filter((v) => v.value.startsWith('on')).length;
    return [...vic.general.map(show), { name: 'Sprites', value: `${on} on`, variablesReference: SCOPE.sprites }];
  }

  /** For the values at the end of the line: registers and the byte at each label. */
  private async inlineValues(labels: string[]): Promise<{ registers: string; labels: Record<string, string> }> {
    const { registers: r } = await this.current();
    const mem = await this.memory();
    const known = labels.flatMap((l): [string, string][] => {
      const addr = this.symbols.labels.get(l);
      return addr === undefined || addr > 0xffff ? [] : [[l, '$' + hex(mem[addr], 2)]];
    });
    return { registers: `A $${hex(r.a, 2)}  X $${hex(r.x, 2)}  Y $${hex(r.y, 2)}  ${flags(r.p)}`, labels: Object.fromEntries(known) };
  }

  private async symbolValues(): Promise<DAP.Variable[]> {
    const mem = await this.memory();
    return [...this.symbols.labels]
      .filter(([, addr]) => addr >= 0 && addr <= 0xffff)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([name, addr]) => this.cell(name, addr, mem));
  }

  private cell(name: string, addr: number, mem: Uint8Array): DAP.Variable {
    const v = mem[addr];
    return { name, value: `$${hex(v, 2)} (${v})`, type: '$' + hex(addr, 4), variablesReference: 0, memoryReference: ref(addr) };
  }

  private async setVariable(a: DAP.SetVariableArguments): Promise<{ value: string }> {
    const value = parseNumber(a.value);
    if (value === undefined) throw new Error(`Not a number: ${a.value} (allowed: $FF, 0xFF, %1010, 255)`);
    if (a.variablesReference === SCOPE.registers) {
      const name = a.name.toLowerCase();
      if (!REGISTERS.includes(name)) throw new Error(`${a.name} cannot be changed.`);
      if (value > (name === 'pc' ? 0xffff : 0xff)) throw new Error(`${a.value} does not fit into ${a.name}.`);
      await this.target.request({ op: 'register', name, value });
      this.state = null;
      return { value: (await this.registers()).find((v) => v.name === a.name)!.value };
    }
    if (value > 0xff) throw new Error(`${a.value} does not fit into a byte.`);
    const addr = this.symbols.labels.get(a.name);
    if (addr === undefined) throw new Error(`Unknown symbol: ${a.name}`);
    await this.write(addr, Uint8Array.of(value));
    return { value: this.cell(a.name, addr, await this.memory()).value };
  }

  /** Register, label or address. For addresses byte and word as the CPU sees them. */
  private async evaluate(expression: string): Promise<DAP.EvaluateResponse['body']> {
    const text = expression.trim();
    // Label first: a program may use "x" as a name, then the source means the label.
    const addr = this.symbols.labels.get(text) ?? parseNumber(text);
    if (addr === undefined && REGISTERS.includes(text.toLowerCase())) {
      const v = (await this.registers()).find((r) => r.name === text.toUpperCase())!;
      return { result: v.value, variablesReference: 0, memoryReference: v.memoryReference };
    }
    if (addr === undefined && !text.startsWith('#')) return this.compute(text);
    if (addr === undefined) throw new Error(`Unknown: ${text}`);
    if (text.startsWith('#')) return { result: `$${hex(addr, 2)} (${addr})`, variablesReference: 0 };
    if (addr > 0xffff) throw new Error(`Outside of memory: ${text}`);
    const mem = await this.memory();
    const word = mem[addr] | (mem[(addr + 1) & 0xffff] << 8);
    return { result: `$${hex(addr, 4)}: $${hex(mem[addr], 2)} (${mem[addr]}), word $${hex(word, 4)}`, variablesReference: 0, memoryReference: ref(addr) };
  }

  private async compute(text: string): Promise<DAP.EvaluateResponse['body']> {
    const e = this.parse(text);
    const needsRegisters = JSON.stringify(e).includes('"reg"');
    const regs = needsRegisters ? (await this.current()).registers : undefined;
    const mem = await this.memory();
    const v = evaluateExpression(e, { reg: (n) => regs![n], byte: (a) => mem[a] });
    const at = e.t === 'mem' && e.at.t === 'num' ? ref(e.at.v) : undefined;
    return { result: v < 0 ? String(v) : `$${hex(v, v > 0xff ? 4 : 2)} (${v})`, variablesReference: 0, memoryReference: at };
  }

  private async disassemble(a: DAP.DisassembleArguments): Promise<DAP.DisassembledInstruction[]> {
    const mem = await this.memory();
    const addr = (Number(a.memoryReference) + (a.offset ?? 0)) & 0xffff;
    let last: string | undefined;
    return disassembleRange(mem, addr, a.instructionOffset ?? 0, a.instructionCount).map((i) => {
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
    const start = Math.min(Math.max(addr, 0), 0x10000);
    const len = Math.max(0, Math.min(a.count - (start - addr), 0x10000 - start));
    const data = len ? await this.memory(start, len) : new Uint8Array();
    return { address: ref(start), data: Buffer.from(data).toString('base64'), unreadableBytes: a.count - len };
  }
}

