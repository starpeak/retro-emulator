// The functions of a C program that are active at a moment, and where their variables are: call frame information and
// location expressions of DWARF. Addresses of the debug information count through the whole program (link addresses).
import type { Registers } from '../core/EmulatorCore';
import type { Cell, Read, Type } from './ctypes';
import { Reader, type Scope, type Unwind, type Variable } from './dwarf';
import type { Expr } from './expression';
import type { CallFrame } from './protocol';

/** A register of a function: its value, if it is known, and where it is: still in the CPU or saved on the stack. */
interface Kept { value: number; at?: number; live?: string }
type RegisterSet = (Kept | undefined)[];

const NAMES = [...Array.from({ length: 8 }, (_, n) => `d${n}`), ...Array.from({ length: 8 }, (_, n) => `a${n}`)];
const SP = 15;
/** Every function may change these; the others it has to give back. */
const SCRATCH = [0, 1, 8, 9];
const MAX_FRAMES = 64;

/** A function that is active. */
export interface Frame {
  /** link address of the instruction, for calls inside of it */
  pc: number;
  /** stack pointer before the call that led here */
  cfa: number;
  registers: RegisterSet;
  /** where the registers of the caller and the return address are, relative to cfa */
  saved: number[];
  scope: Scope;
}

/** A place in the call list; without frame: no C, or nothing known about it. */
export interface Call { addr: number; target?: number; frame?: Frame }

/** A function as the source shows it. Inlined functions are levels of their own, though they have no frame. */
export interface Level { name: string; line?: { file: string; line: number }; declared?: number; frame: Frame; variables: Variable[] }

/** How to get from the registers of a function to those of its caller. */
interface Rules { cfa: { register: number; offset: number } | Uint8Array; saved: Map<number, number | null> }

export class Program {
  constructor(
    private readonly scopes: readonly Scope[],
    private readonly unwind: readonly Unwind[],
    /** variables with a fixed address, by name */
    readonly globals: ReadonlyMap<string, { type: Type; addr: number }>,
    /** from the addresses of the debug information to those in memory, and back; undefined: not loaded, not part of it */
    readonly toMemory: (link: number) => number | undefined,
    readonly toLink: (addr: number) => number | undefined
  ) {}

  private scopeAt(pc: number): Scope | undefined { return this.scopes.find((s) => inside(s, pc)); }

  /** The call list: exact where C tells how, otherwise what was found on the stack. */
  async walk(registers: Registers, calls: readonly CallFrame[], read: Read): Promise<Call[]> {
    const out: Call[] = [];
    let rest = [...calls];
    let kept: RegisterSet = NAMES.map((live) => ({ value: registers[live], live }));
    let at: { addr: number; target?: number } = { addr: registers.pc };
    let inner = registers.pc;
    let certain = true;
    while (out.length < MAX_FRAMES) {
      const step = await this.enter(inner, kept, read).catch(() => undefined);
      // A leftover on the stack may look like a call from a C function; its own return address then does not fit.
      const call = step && rest.find((c) => c.ret === step.ret && c.sp === step.frame.cfa);
      if (step && (certain || call)) {
        out.push({ ...at, frame: step.frame });
        rest = rest.filter((c) => c.sp > step.frame.cfa);
        if (!step.ret || step.ret & 1) break;
        at = { addr: call?.call ?? step.ret - 2, target: call?.target };
        inner = step.ret - 1;
        kept = step.caller;
        certain = this.toLink(inner) !== undefined && this.rulesAt(this.toLink(inner)!) !== undefined;
        if (certain || call) continue;
        break;
      }
      out.push(at);
      const next = rest.shift();
      if (!next) break;
      at = { addr: next.call, target: next.target };
      inner = next.ret - 1;
      certain = false;
      // What is not C may keep the registers anywhere.
      kept = NAMES.map((_, i) => (i === SP ? { value: next.sp } : undefined));
    }
    return out;
  }

  /** The function at this place, the return address and the registers of the caller. */
  private async enter(addr: number, kept: RegisterSet, read: Read): Promise<{ frame: Frame; ret: number; caller: RegisterSet } | undefined> {
    const pc = this.toLink(addr);
    const scope = pc === undefined ? undefined : this.scopeAt(pc);
    const found = scope && this.rulesAt(pc!);
    if (!found) return undefined;
    const { rules: { cfa: rule, saved }, returnColumn } = found;
    const cfa = rule instanceof Uint8Array ? (await this.run(rule, { registers: kept }, read)).value : need(kept[rule.register]) + rule.offset;
    const long = async (at: number) => (await read(at >>> 0, 4)).reduce((v, b) => v * 256 + b, 0);
    const ret = await long(cfa + (saved.get(returnColumn) ?? -4));
    const caller = await Promise.all(kept.map(async (r, i): Promise<Kept | undefined> => {
      if (i === SP) return { value: cfa };
      const offset = saved.get(i);
      if (offset === null) return undefined;
      if (offset !== undefined) return { value: await long(cfa + offset), at: cfa + offset };
      return SCRATCH.includes(i) ? undefined : r;
    }));
    return { frame: { pc: pc!, cfa, registers: kept, saved: places(saved), scope: scope! }, ret, caller };
  }

  private rulesAt(pc: number): { rules: Rules; returnColumn: number } | undefined {
    const u = this.unwind.find((x) => pc >= x.start && pc < x.end);
    const rules = u && rulesFor(u, pc);
    return rules && { rules, returnColumn: u.returnColumn };
  }

  /** The function of a frame and those that were inlined into it at this place, innermost first. */
  levels(frame: Frame, line?: Level['line']): Level[] {
    const out: Level[] = [];
    const enter = (scope: Scope, level: Level) => {
      if (scope.kind === 'inlined') {
        level.line = scope.call; // the outer one is where the inner one is called
        level = { name: scope.name!, declared: scope.line, frame, variables: [] };
        out.unshift(level);
      }
      // Blocks further inside come first: they hide what has the same name outside.
      level.variables.unshift(...scope.variables);
      const next = scope.children.find((c) => inside(c, frame.pc));
      if (next) enter(next, level); else level.line = line;
    };
    const first: Level = { name: frame.scope.name!, declared: frame.scope.line, frame, variables: [] };
    out.push(first);
    enter(frame.scope, first);
    for (const level of out) level.variables = level.variables.filter((v, i, all) => all.findIndex((x) => x.name === v.name) === i);
    return out;
  }

  /** Where a variable is now. Without at, register and bytes the compiler has not kept it. */
  async locate({ name: _, type, where, constant }: Variable, frame: Frame, read: Read): Promise<Cell> {
    if (constant) return { type, bytes: constant };
    const expression = where(frame.pc);
    if (!expression?.length) return { type };
    try {
      return cellOf(type, await this.run(expression, frame, read));
    } catch { // needs something that is no longer there
      return { type };
    }
  }

  /**
   * A number that a variable has at this instruction, as an expression that the controller can compute at any time the
   * CPU gets there. undefined: too complicated, or no number.
   */
  formula({ type, where, constant }: Variable, pc: number, scope = this.scopeAt(pc)): Expr | undefined {
    if (!['integer', 'char', 'bool', 'enum', 'pointer'].includes(type.kind) || ![1, 2, 4].includes(type.size)) return undefined;
    if (constant) return { t: 'num', v: constant.reduce((v, b) => v * 256 + b, 0) };
    const code = where(pc);
    if (!code?.length) return undefined;
    const op = code[0];
    let value: Expr | undefined;
    const relative = (register: number, offset: number): Expr => ({ t: 'mem', at: plus({ t: 'reg', name: NAMES[register] }, offset), size: type.size as 1 | 2 | 4 });
    if (op >= REG && op < REG + 16 && code.length === 1) value = { t: 'reg', name: NAMES[op - REG] };
    else if (op >= BREG && op < BREG + 16) {
      const r = new Reader(code, 1);
      const offset = r.sleb();
      if (r.at === code.length) value = relative(op - BREG, offset);
    } else if (op === FBREG) {
      const r = new Reader(code, 1);
      const offset = r.sleb();
      const { cfa, saved } = this.rulesAt(pc)?.rules ?? {};
      if (r.at === code.length && saved && !hits(places(saved), offset) && !(cfa && !(cfa instanceof Uint8Array) && cfa.register === SP && offset < -cfa.offset) && scope?.frameBase?.[0] === CFA && cfa && !(cfa instanceof Uint8Array)) value = relative(cfa.register, cfa.offset + offset);
    } else if (op === ADDRESS && code.length === 5) {
      const at = this.toMemory(new Reader(code, 1).u32());
      if (at !== undefined) value = { t: 'mem', at: { t: 'num', v: at }, size: type.size as 1 | 2 | 4 };
    }
    return value && signed(value, type);
  }

  /** What the names of the source mean at this place, for conditions of breakpoints. */
  formulas(addr: number): Map<string, Expr> {
    const out = new Map<string, Expr>();
    const pc = this.toLink(addr);
    const scope = pc === undefined ? undefined : this.scopeAt(pc);
    if (!scope) return out;
    for (const [name, { type, addr: v }] of this.globals) {
      if (['integer', 'char', 'bool', 'enum', 'pointer'].includes(type.kind) && [1, 2, 4].includes(type.size)) out.set(name, signed({ t: 'mem', at: { t: 'num', v }, size: type.size as 1 | 2 | 4 }, type));
    }
    const levels = this.levels({ pc: pc!, cfa: 0, registers: [], saved: [], scope });
    for (const v of levels[0].variables) {
      const e = this.formula(v, pc!, scope);
      if (e) out.set(v.name, e); else out.delete(v.name);
    }
    return out;
  }

  /** Runs a location expression. */
  private async run(code: Uint8Array, frame: Pick<Frame, 'registers'> & Partial<Frame>, read: Read): Promise<Located> {
    const r = new Reader(code);
    const stack: number[] = [];
    const pop = () => { const v = stack.pop(); if (v === undefined) throw new Error('DWARF stack'); return v; };
    const push = (v: number) => { stack.push(v >>> 0); };
    const signedPop = () => pop() | 0;
    const pieces: Uint8Array[] = [];
    let result: Located | undefined;
    while (r.at < code.length) {
      const op = r.u8();
      if (op >= 0x30 && op < 0x50) push(op - 0x30);
      else if (op >= REG && op < REG + 32) result = { register: op - REG, value: need(frame.registers[op - REG]), kept: frame.registers[op - REG] };
      else if (op >= BREG && op < BREG + 32) push(need(frame.registers[op - BREG]) + r.sleb());
      else switch (op) {
        case ADDRESS: { const at = this.toMemory(r.u32()); if (at === undefined) throw new Error('not loaded'); push(at); break; }
        case 0x06: push((await read(pop(), 4)).reduce((v, b) => v * 256 + b, 0)); break;
        case 0x94: push((await read(pop(), r.u8())).reduce((v, b) => v * 256 + b, 0)); break;
        case 0x08: push(r.u8()); break;
        case 0x09: push(r.i8()); break;
        case 0x0a: push(r.u16()); break;
        case 0x0b: push((r.u16() << 16) >> 16); break;
        case 0x0c: case 0x0d: push(r.u32()); break;
        case 0x10: push(r.uleb()); break;
        case 0x11: push(r.sleb()); break;
        case 0x12: push(stack[stack.length - 1]); break;
        case 0x13: pop(); break;
        case 0x14: push(stack[stack.length - 2]); break;
        case 0x15: push(stack[stack.length - 1 - r.u8()]); break;
        case 0x16: { const [b, a] = [pop(), pop()]; push(b); push(a); break; }
        case 0x17: { const [c, b, a] = [pop(), pop(), pop()]; push(c); push(a); push(b); break; }
        case 0x19: push(Math.abs(signedPop())); break;
        case 0x1a: push(pop() & pop()); break;
        case 0x1b: { const b = signedPop(); push(Math.trunc(signedPop() / b)); break; }
        case 0x1c: { const b = pop(); push(pop() - b); break; }
        case 0x1d: { const b = pop(); push(pop() % b); break; }
        case 0x1e: push(Math.imul(pop(), pop())); break;
        case 0x1f: push(-signedPop()); break;
        case 0x20: push(~pop()); break;
        case 0x21: push(pop() | pop()); break;
        case 0x22: push(pop() + pop()); break;
        case 0x23: push(pop() + r.uleb()); break;
        case 0x24: { const b = pop(); push(b > 31 ? 0 : pop() << b); break; }
        case 0x25: { const b = pop(); const a = pop(); push(b > 31 ? 0 : a >>> b); break; }
        case 0x26: { const b = pop(); push(signedPop() >> Math.min(b, 31)); break; }
        case 0x27: push(pop() ^ pop()); break;
        case 0x28: { const by = (r.u16() << 16) >> 16; if (pop()) r.at += by; break; }
        case 0x29: push(Number(pop() === pop())); break;
        case 0x2a: { const b = signedPop(); push(Number(signedPop() >= b)); break; }
        case 0x2b: { const b = signedPop(); push(Number(signedPop() > b)); break; }
        case 0x2c: { const b = signedPop(); push(Number(signedPop() <= b)); break; }
        case 0x2d: { const b = signedPop(); push(Number(signedPop() < b)); break; }
        case 0x2e: push(Number(pop() !== pop())); break;
        case 0x2f: { const by = (r.u16() << 16) >> 16; r.at += by; break; }
        case FBREG: {
          const offset = r.sleb();
          if (!frame.scope?.frameBase) throw new Error('no frame base');
          if (hits(frame.saved!, offset) || frame.cfa! + offset < need(frame.registers[SP])) throw new Error('wrong place');
          push((await this.run(frame.scope.frameBase, frame, read)).value + offset);
          break;
        }
        case CFA: if (frame.cfa === undefined) throw new Error('no frame'); push(frame.cfa); break;
        case 0x93: { // the value lies in several places
          const size = r.uleb();
          const part = result ?? (stack.length ? { value: pop() } : undefined);
          if (!part) throw new Error('a part is missing');
          const bytes = part.bytes ?? (part.register !== undefined || part.literal ? long(part.value) : await read(part.value, size));
          pieces.push(bytes.subarray(-size));
          result = undefined;
          break;
        }
        case 0x96: break;
        case 0x9e: result = { value: 0, bytes: r.bytes(r.uleb()) }; break;
        case 0x9f: result = { value: pop(), literal: true }; break;
        default: throw new Error(`DWARF operation ${op}`); // entry values and the like
      }
    }
    if (pieces.length) return { value: 0, bytes: Uint8Array.from(pieces.flatMap((p) => [...p])) };
    return result ?? { value: pop() };
  }
}

/** value: an address, unless it is in a register, a literal or bytes */
interface Located { value: number; register?: number; kept?: Kept; literal?: boolean; bytes?: Uint8Array }

const ADDRESS = 0x03;
const REG = 0x50;
const BREG = 0x70;
const FBREG = 0x91;
const CFA = 0x9c;

/**
 * With -O2 gcc 16 for the Amiga sometimes forgets arguments that it has put on the stack, and names a place that is off by
 * their size. No variable can be where registers are saved or below the stack pointer, so most of these can be told.
 */
const hits = (saved: readonly number[], offset: number) => saved.some((at) => offset >= at && offset < at + 4);
const places = (saved: Rules['saved']): number[] => [-4, ...[...saved.values()].filter((at) => at !== null)];

const long = (v: number) => Uint8Array.of(v >>> 24, v >>> 16, v >>> 8, v);
const inside = ({ ranges }: Scope, pc: number) => ranges.some(([start, end]) => pc >= start && pc < end);
const plus = (a: Expr, v: number): Expr => (v ? { t: 'bin', op: '+', a, b: { t: 'num', v } } : a);

function need(r: Kept | undefined): number {
  if (!r) throw new Error('unknown register');
  return r.value;
}

/** A smaller type is in the lower part of a register. */
function signed(value: Expr, type: Type): Expr {
  const bits = type.size * 8;
  const low: Expr = value.t === 'reg' && bits < 32 ? { t: 'bin', op: '&', a: value, b: { t: 'num', v: 2 ** bits - 1 } } : value;
  if (!type.signed) return low;
  const sign: Expr = { t: 'num', v: 2 ** (bits - 1) };
  return { t: 'bin', op: '-', a: { t: 'bin', op: '^', a: low, b: sign }, b: sign };
}

function cellOf(type: Type, { value, kept, literal, bytes, register }: Located): Cell {
  if (bytes) return { type, bytes };
  if (register === undefined && !literal) return { type, at: value };
  if (!type.size || type.size > 4) return { type }; // the other half is not described
  if (kept?.at !== undefined) return { type, at: kept.at + 4 - type.size };
  return { type, bytes: long(value).subarray(4 - type.size), ...(kept?.live && { register: kept.live }) };
}

/** Executes the call frame instructions up to a place. undefined: they use something that we do not know. */
function rulesFor(u: Unwind, pc: number): Rules | undefined {
  let rules: Rules = { cfa: { register: SP, offset: 4 }, saved: new Map() };
  let initial: Rules | undefined;
  const states: Rules[] = [];
  let at = u.start;
  const copy = (r: Rules): Rules => ({ cfa: r.cfa, saved: new Map(r.saved) });
  const restore = (n: number) => { const old = initial?.saved.get(n); if (old === undefined) rules.saved.delete(n); else rules.saved.set(n, old); };
  const move = (v: { register?: number; offset?: number }) => { rules.cfa = { register: SP, offset: 0, ...(rules.cfa instanceof Uint8Array ? {} : rules.cfa), ...v }; };
  for (const code of [u.initial, u.program]) {
    const r = new Reader(code);
    while (r.at < code.length && at <= pc) {
      const op = r.u8();
      const low = op & 63;
      let forward = 0;
      if (op >> 6 === 1) forward = low;
      else if (op >> 6 === 2) rules.saved.set(low, r.uleb() * u.dataUnit);
      else if (op >> 6 === 3) restore(low);
      else switch (op) {
        case 0x00: break;
        case 0x01: at = r.u32(); if (at > pc) return rules; break;
        case 0x02: forward = r.u8(); break;
        case 0x03: forward = r.u16(); break;
        case 0x04: forward = r.u32(); break;
        case 0x05: { const n = r.uleb(); rules.saved.set(n, r.uleb() * u.dataUnit); break; }
        case 0x06: restore(r.uleb()); break;
        case 0x07: rules.saved.set(r.uleb(), null); break;
        case 0x08: rules.saved.delete(r.uleb()); break;
        case 0x0a: states.push(copy(rules)); break;
        case 0x0b: rules = states.pop() ?? rules; break;
        case 0x0c: { const register = r.uleb(); move({ register, offset: r.uleb() }); break; }
        case 0x0d: move({ register: r.uleb() }); break;
        case 0x0e: move({ offset: r.uleb() }); break;
        case 0x0f: rules.cfa = r.bytes(r.uleb()); break;
        case 0x11: { const n = r.uleb(); rules.saved.set(n, r.sleb() * u.dataUnit); break; }
        case 0x12: { const register = r.uleb(); move({ register, offset: r.sleb() * u.dataUnit }); break; }
        case 0x13: move({ offset: r.sleb() * u.dataUnit }); break;
        case 0x2e: r.uleb(); break; // size of the arguments
        default: return undefined;
      }
      at += forward * u.codeUnit;
      if (at > pc) return rules;
    }
    initial ??= copy(rules);
  }
  return rules;
}
