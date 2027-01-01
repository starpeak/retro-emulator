// Plays the steps of a test on the core, frame by frame. Runs next to the core (webview or headless) as
// part of the DebugController, so that a test behaves the same in the test run and in the debugger.
// No dependency on Node, VS Code or the DOM.
import { checkButtons } from '../input/joystick';
import { assign, basicPlaces, digits, gosub, markOf, numberIn, statementAt, textIn } from '../debug/interpreter';
import type { BasicProgram } from '../debug/protocol';
import type { LibretroCore } from '../core/libretro/LibretroCore';
import { MACHINES, machineName } from '../core/libretro/machines';
import { bytesOf, type Size } from '../debug/cpu';
import { hex } from '../debug/disasm6502';
import { evaluateExpression, type Expr } from '../debug/expression';
import { screenRows } from '../debug/screen';
import { Keyboard, type KeyInput } from '../input/Keyboard';
import { KEY_FRAMES, unknownCharacter } from '../input/typing';
import { t } from '../l10n';

/** Steps with labels resolved (compile.ts); text is what the user wrote, for messages. */
export type ScriptStep = { line: number } & (
  | { do: 'run'; frames: number }
  /** basic: to a line of the program */
  | { do: 'runTo'; at: Expr[]; text: string; frames: number; basic?: true }
  | { do: 'runUntil'; condition: Expr; text: string; frames: number }
  | { do: 'call'; at: Expr; text: string; registers: [string, Expr, string][]; frames: number; /** a GOSUB */ basic?: true }
  | { do: 'setRegister'; name: string; value: Expr; text: string }
  | { do: 'setVariable'; name: string; indices?: Expr[]; value: Expr; text: string }
  | { do: 'expectText'; name: string; indices?: Expr[]; value: string; equal: boolean; text: string }
  | { do: 'setMemory'; at: Expr; size: Size; value: Expr; text: string }
  | { do: 'setBytes'; at: Expr; bytes: number[] }
  | { do: 'type'; keys: KeyInput[] }
  | { do: 'joystick'; port?: 1 | 2; bits: number; frames: number }
  | { do: 'expect'; condition: Expr; text: string }
  | { do: 'expectBytes'; at: Expr; text: string; bytes: number[] }
  | { do: 'expectScreen'; text: string; present: boolean }
);

export interface ScriptFailure { line: number; message: string; expected?: string; actual?: string }

class Unexpected extends Error {
  constructor(message: string, readonly expected?: string, readonly actual?: string) { super(message); }
}

/** A step that takes time: ends at an address or decides after every frame. */
interface Wait {
  addrs: ReadonlySet<number>;
  /** only at this stack depth: the return of a call, not a visit of the same address */
  sp?: number;
  /** addrs are statements of BASIC. depth: only with this many GOSUBs open. begin: at the next statement, whichever it is, start the call. at: what the call needs when the CPU is there. */
  basic?: { depth?: number; begin?: () => void; at?: { addr: number; run: () => void } };
  /** After a frame: true ends the step, an exception fails the test. */
  frame(): boolean;
}

export interface ScriptHost {
  /** Stop the CPU at these addresses and call arrived(). */
  watch(addrs: ReadonlySet<number>): void;
  /** Halt before the current step, for a breakpoint or a step in the test file. */
  stop(reason: 'breakpoint' | 'step'): void;
  /** The user is stepping through the program: do not run on behind their back. */
  stepping(): boolean;
  /** The CPU was sent to another address and is about to run; the core does not report a breakpoint there. */
  moved(): void;
  done(failure?: ScriptFailure): void;
}

const NONE: ReadonlySet<number> = new Set();
const show = (v: number) => (v < 0 ? String(v) : `$${hex(v, v > 0xffff ? 8 : v > 0xff ? 4 : 2)} (${v})`);
const showBytes = (b: ArrayLike<number>) => Array.from(b, (v) => `$${hex(v, 2)}`).join(' ');

export class Script {
  private index = 0;
  private wait: Wait | null = null;
  private startedAt = 0;
  /** CPU cycles of the last run or call */
  private cycles = 0;
  /** Halted before this step; it is executed when the computer continues. */
  private parked = -1;
  /** A step changed the pc since the computer last ran. */
  private moved = false;
  private readonly keyboard: Keyboard;
  /** Breakpoints in the test file. */
  breakLines: ReadonlySet<number> = NONE;
  /** Halt before the next step. */
  stopNext = false;

  constructor(private readonly core: LibretroCore, private readonly steps: readonly ScriptStep[], private readonly host: ScriptHost, private readonly basic: BasicProgram | null = null) {
    this.keyboard = new Keyboard((k, down) => core.key(k, down), core.computer);
  }

  get line(): number { return this.steps[Math.min(this.index, this.steps.length - 1)]?.line ?? 1; }
  get isParked(): boolean { return this.parked === this.index; }
  /** Stack pointer after the return of the running call. */
  get callSp(): number | undefined { return this.wait?.sp; }
  /** GOSUBs that were open when the running call began. */
  get callDepth(): number | undefined { return this.wait?.basic?.depth; }
  /** Does the current step let the computer run? */
  get isWaiting(): boolean { return this.wait !== null; }

  /** Executes steps until one takes time, the user wants to stop or the test is over. */
  proceed(): void {
    for (;;) {
      const s = this.steps[this.index];
      if (!s) { this.end(); return; }
      if (this.parked !== this.index && (this.stopNext || this.breakLines.has(s.line))) {
        this.park(this.stopNext ? 'step' : 'breakpoint');
        return;
      }
      this.parked = -1;
      this.startedAt = this.core.cycles();
      try {
        this.wait = this.begin(s);
      } catch (e) { this.end(e as Error); return; }
      if ((s.do === 'call' && !this.wait?.basic?.begin) || (s.do === 'setRegister' && s.name === 'pc')) this.moved = true;
      if (this.wait) {
        this.host.watch(this.wait.addrs);
        if (this.moved) { this.moved = false; this.host.moved(); }
        return;
      }
      this.index++;
    }
  }

  /** After every full frame. */
  frame(): void {
    this.keyboard.frame();
    if (!this.wait) return;
    try {
      if (!this.wait.frame()) return;
    } catch (e) { this.end(e as Error); return; }
    this.complete();
  }

  /** The CPU is at pc. True if the step ends here. */
  arrives(pc: number, sp: number): boolean {
    if (this.wait?.basic?.at?.addr === pc) this.wait.basic.at.run();
    return Boolean(this.wait && !this.wait.basic && this.wait.addrs.has(pc) && (this.wait.sp === undefined || this.wait.sp === sp));
  }

  /** BASIC begins a statement: does the step end here, or did its call begin, so that another statement is next? */
  statement(text: number, depth: number): 'arrived' | 'moved' | undefined {
    const { basic, addrs } = this.wait ?? {};
    if (basic?.begin) {
      basic.begin();
      this.host.moved();
      return 'moved';
    }
    return basic && addrs!.has(text) && (basic.depth === undefined || basic.depth === depth) ? 'arrived' : undefined;
  }

  /** After arrives(). userStop: there is a breakpoint of the user here, too. */
  arrived(userStop: boolean): void {
    this.complete(userStop && this.wait!.sp === undefined && this.wait!.basic?.depth === undefined);
  }

  /** Releases keys and joysticks. */
  dispose(): void {
    this.wait = null;
    this.keyboard.releaseAll();
    this.core.joystick(1, 0);
    this.core.joystick(2, 0);
    this.host.watch(NONE);
  }

  private complete(userStop = false): void {
    const { do: kind } = this.steps[this.index];
    if (kind !== 'joystick') this.cycles = this.core.cycles() - this.startedAt; // measures itself, before the release
    this.wait = null;
    this.host.watch(NONE);
    this.index++;
    if (userStop && this.steps[this.index]) { this.park('breakpoint'); return; }
    if (this.host.stepping()) this.stopNext = true;
    this.proceed();
  }

  private park(reason: 'breakpoint' | 'step'): void {
    this.parked = this.index;
    this.stopNext = false;
    this.host.stop(reason);
  }

  private end(e?: Error): void {
    const { line } = this;
    this.dispose();
    this.host.done(e && { line, message: e.message, ...(e instanceof Unexpected && { expected: e.expected, actual: e.actual }) });
  }

  private begin(s: ScriptStep): Wait | null {
    const { core } = this;
    let left = 'frames' in s ? s.frames : 0;
    const limit = (message: () => string) => () => { if (--left <= 0) throw new Error(message()); return false; };
    switch (s.do) {
      case 'run': return { addrs: NONE, frame: () => --left <= 0 };
      case 'runTo': return { ...(s.basic && { basic: {} }), addrs: new Set(s.at.map((e) => this.address(e, s.text))), frame: limit(() => t('{0} was not reached within {1} frames.', s.text, s.frames)) };
      case 'runUntil': {
        if (this.value(s.condition)) { this.cycles = 0; return null; }
        const tick = limit(() => t('Not true within {0} frames: {1}', s.frames, s.text));
        return { addrs: NONE, frame: () => Boolean(this.value(s.condition)) || tick() };
      }
      case 'call': {
        if (s.basic) return this.gosub(this.address(s.at, s.text), limit(() => t('{0} did not return within {1} frames.', s.text, s.frames)));
        // As if a call stood at the current place.
        const addr = this.address(s.at, s.text);
        const registers = s.registers.map(([name, e, text]): [string, number] => [name, this.fits(e, text, core.cpu.registers[name])]);
        const before = core.readRegisters();
        const { pc, sp } = before;
        core.cpu.push(core, before, pc);
        for (const [name, v] of registers) core.writeRegister(name, v);
        core.writeRegister('pc', addr);
        // A call may set sp itself; the RTS then comes back higher.
        const own = registers.find(([name]) => name === 'sp' || name === 'a7');
        return { addrs: new Set([pc]), sp: own ? core.cpu.returned(own[1]) : sp, frame: limit(() => t('{0} did not return within {1} frames.', s.text, s.frames)) };
      }
      case 'setRegister': core.writeRegister(s.name, s.name === 'pc' ? this.address(s.value, s.text) : this.fits(s.value, s.text, core.cpu.registers[s.name])); return null;
      case 'setMemory': core.writeMemory(this.address(s.at, s.text), bytesOf(core.cpu, this.fits(s.value, s.text, s.size), s.size), 'cpu'); return null;
      case 'setVariable': {
        const done = assign(core, this.basic!.interpreter, s.name, s.indices?.map((e) => this.value(e)), this.value(s.value));
        if (done === 'missing') throw new Error(s.indices ? t('There is no element {0}.', s.text) : t('The variable {0} does not exist yet.', s.text));
        if (done === 'range') throw new Error(t('{0} does not fit into {1}.', this.show(this.value(s.value)), s.text));
        return null;
      }
      case 'expectText': {
        const actual = textIn(core, this.basic!.interpreter, s.name, s.indices?.map((e) => this.value(e)));
        // As on the screen, case does not count.
        if ((actual.toLowerCase() === s.value.toLowerCase()) === s.equal) return null;
        throw new Unexpected(t('{0}: is {1}', s.text, `"${actual}"`), ...(s.equal ? [`"${s.value}"`, `"${actual}"`] : []));
      }
      case 'setBytes': core.writeMemory(this.address(s.at, ''), Uint8Array.from(s.bytes), 'cpu'); return null;
      case 'type': return this.type(s.keys);
      case 'joystick': {
        const { ports } = MACHINES[core.computer.machine];
        const port = s.port ?? ports[0];
        if (!ports.includes(port)) throw new Error(ports.length ? t('The {0} has only joystick port {1}.', machineName(core.computer), ports.join(', ')) : t('The {0} has no joystick port.', machineName(core.computer)));
        checkButtons(core.computer, s.bits);
        core.joystick(port, s.bits);
        return {
          addrs: NONE,
          frame: () => {
            if (--left === 0) { this.cycles = core.cycles() - this.startedAt; core.joystick(port, 0); }
            return left < 0; // the core reads the joystick once per frame, so the release takes one more
          },
        };
      }
      case 'expect': this.expect(s.condition, s.text); return null;
      case 'expectBytes': {
        const start = this.address(s.at, s.text);
        const [expected, actual] = [showBytes(s.bytes), showBytes(core.readMemory(start, Math.min(s.bytes.length, core.cpu.memory - start)))];
        if (expected !== actual) throw new Unexpected(t('{0}: is {1}', s.text, actual), expected, actual);
        return null;
      }
      case 'expectScreen': {
        const rows = core.shown.flatMap((of) => screenRows(core, of)).map((r) => r.trimEnd());
        // Most machines start with upper case only, so case does not count.
        const found = rows.some((r) => r.toLowerCase().includes(s.text.toLowerCase()));
        if (found === s.present) return null;
        throw new Error(`${s.present ? t('Not on the screen: {0}', s.text) : t('On the screen: {0}', s.text)}\n${rows.join('\n').replace(/\n+$/, '')}`);
      }
    }
  }

  /** Only between two statements; if a frame ended within one, from the next one on. */
  private gosub(target: number, frame: () => boolean): Wait {
    const { core } = this;
    const basic = this.basic!;
    const begin = () => {
      const text = statementAt(core, basic)!;
      const depth = basicPlaces(core, basic, markOf(core, basic))!.length - 1;
      const at = gosub(core, basic, target);
      this.wait = { addrs: new Set(at ? [text, at.addr] : [text]), basic: { depth, at }, frame };
      return this.wait;
    };
    return core.readRegisters().pc === basic.interpreter.statement && statementAt(core, basic) !== undefined ? begin() : { addrs: NONE, basic: { begin }, frame };
  }

  private type(keys: readonly KeyInput[]): Wait | null {
    let n = 0;
    let frames = 0;
    const press = () => { if (!this.keyboard.press(keys[n])) throw unknownCharacter(keys[n].key, n); };
    if (!keys.length) return null;
    press();
    return {
      addrs: NONE,
      frame: () => {
        frames++;
        if (frames === KEY_FRAMES) this.keyboard.release(keys[n].code);
        if (frames < 2 * KEY_FRAMES) return false;
        frames = 0;
        if (++n === keys.length) return true;
        press();
        return false;
      },
    };
  }

  private expect(e: Expr, text: string): void {
    if (this.value(e)) return;
    // For a comparison the actual value says more than "false".
    if (e.t === 'bin' && e.op === '==') {
      const [actual, expected] = [this.show(this.value(e.a)), this.show(this.value(e.b))];
      throw new Unexpected(t('{0}: is {1}', text, actual), expected, actual);
    }
    const sides = e.t === 'bin' && /^([<>]=?|!=)$/.test(e.op) ? `${this.show(this.value(e.a))} ${e.op} ${this.show(this.value(e.b))}` : this.show(this.value(e));
    throw new Error(t('{0}: is {1}', text, sides));
  }

  /** Numbers of BASIC have no use for hexadecimal. */
  private show(v: number): string { return this.basic ? digits(this.basic.interpreter, v) : show(v); }

  private value(e: Expr): number {
    const regs = this.core.readRegisters();
    return evaluateExpression(e, { reg: (n) => (n === 'cycles' ? this.cycles : regs[n]), read: (a, len) => this.core.readMemory(a, len), variable: (name, indices) => (this.basic ? numberIn(this.core, this.basic.interpreter, name, indices) : 0) }, this.core.cpu);
  }

  private address(e: Expr, text: string): number {
    const v = this.value(e);
    if (v < 0 || v >= this.core.cpu.memory) throw new Error(t('Outside of memory: {0}', text));
    return v;
  }

  /** size: of the register or memory; unknown registers are reported when they are written */
  private fits(e: Expr, text: string, size: Size = 4): number {
    const v = this.value(e);
    if (size === 4 && v >= -0x80000000 && v < 0x100000000) return v >>> 0; // -1 is a useful value for a register with 32 bits
    if (v >= 0 && v < 256 ** size) return v;
    throw new Error(size === 1 ? t('{0} does not fit into a byte.', text) : size === 2 ? t('{0} does not fit into a word.', text) : t('{0} does not fit into a longword.', text));
  }
}
