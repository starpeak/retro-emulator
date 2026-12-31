// What the debugger has to know about a CPU. The controller, the debug adapter and the MCP server only use this.
import type { MemoryBank, Registers } from '../core/EmulatorCore';
import type { MachineKind } from '../core/libretro/machines';
import { disassembleRange, flags, hex, type Instruction } from './disasm6502';
import { disassembleZ80, flagsZ80 } from './disasmZ80';
import { branchTarget, instruction68000, long, word } from './disasm68000';
import type { CallFrame } from './protocol';

/** The part of the core that is needed here. */
export interface CpuCore {
  readMemory(addr: number, len: number, bank?: MemoryBank): Uint8Array;
  writeMemory(addr: number, data: Uint8Array, bank?: MemoryBank): void;
  writeRegister(name: string, value: number): void;
  /** One instruction as text of the core; only for the 68000 family. */
  decode(addr: number): { length: number; text: string };
}

export type Size = 1 | 2 | 4;

export interface RegisterText {
  name: string;
  value: string;
  /** what it points to */
  address?: number;
}

export interface Cpu {
  name: string;
  /** Size of the address space. */
  memory: number;
  bigEndian: boolean;
  /** Registers that can be written, with their size in bytes. */
  registers: Readonly<Record<string, Size>>;
  /** An address as text, $0801. */
  address(v: number): string;
  /** Registers for the variables view. */
  describe(r: Registers): RegisterText[];
  /** The most important ones in one line. short: only what changes all the time. */
  line(r: Registers, short?: boolean): string;
  /** Is there a call of a subroutine at the pc? Where it goes to, if that is known, and where it returns to. */
  call(core: CpuCore, r: Registers): { ret: number; target?: number } | undefined;
  /** Did an interrupt arrive instead of the next instruction? Then the place after its return. */
  interrupted(core: CpuCore, before: Registers, after: Registers): { pc: number; sp: number } | undefined;
  /** Return addresses on the stack that point behind a call, innermost first. */
  calls(core: CpuCore, r: Registers): CallFrame[];
  /** Puts a return address on the stack, as a call at the current place would. */
  push(core: CpuCore, r: Registers, ret: number): void;
  /** Stack pointer after a subroutine that began with this one returned. */
  returned(sp: number): number;
  /**
   * count instructions from the one at addr on, shifted by offset. starts: places before addr where one is known to begin.
   * undefined marks places outside of the address space.
   */
  disassemble(core: CpuCore, addr: number, offset: number, count: number, starts?: readonly number[]): (Instruction | undefined)[];
}

// --- 6502

const JSR = 0x20;
/** What an instruction does to the stack pointer; needed to detect interrupts. */
const SP_DELTA: Record<number, number> = { 0x20: -2, 0x60: 2, 0x40: 3, 0x48: -1, 0x08: -1, 0x68: 1, 0x28: 1 };
const word6502 = (core: CpuCore, addr: number): number => {
  const at = (a: number) => core.readMemory(a & 0xffff, 1)[0];
  return at(addr) | (at(addr + 1) << 8);
};

export const MOS6502: Cpu = {
  name: '6502',
  memory: 0x10000,
  bigEndian: false,
  registers: { pc: 2, a: 1, x: 1, y: 1, sp: 1, p: 1 },
  address: (v) => '$' + hex(v, 4),
  describe: (r) => [
    { name: 'PC', value: '$' + hex(r.pc, 4), address: r.pc },
    ...['a', 'x', 'y'].map((n) => ({ name: n.toUpperCase(), value: `$${hex(r[n], 2)} (${r[n]})` })),
    { name: 'SP', value: '$' + hex(r.sp, 2), address: 0x100 + r.sp },
    { name: 'P', value: `$${hex(r.p, 2)} ${flags(r.p)}` },
  ],
  line: (r, short) => `A $${hex(r.a, 2)}  X $${hex(r.x, 2)}  Y $${hex(r.y, 2)}  ${short ? '' : `SP $${hex(r.sp, 2)}  `}${flags(r.p)}`,
  call: (core, r) => (core.readMemory(r.pc, 1)[0] === JSR ? { ret: (r.pc + 3) & 0xffff, target: word6502(core, r.pc + 1) } : undefined),
  interrupted(core, before, after) {
    const op = core.readMemory(before.pc, 1)[0];
    if (op === 0x00) return undefined; // BRK goes there by itself
    const sp = op === 0x9a ? before.x : (before.sp + (SP_DELTA[op] ?? 0)) & 0xff;
    if (after.sp !== ((sp - 3) & 0xff)) return undefined;
    if (after.pc !== word6502(core, 0xfffe) && after.pc !== word6502(core, 0xfffa)) return undefined;
    const stack = core.readMemory(0x100, 0x100, 'ram');
    return { pc: stack[(after.sp + 2) & 0xff] | (stack[(after.sp + 3) & 0xff] << 8), sp };
  },
  /** Two bytes that point behind a JSR. Values pushed with PHA can look like this by chance. */
  calls(core, r) {
    const mem = core.readMemory(0, 0x10000);
    const out: CallFrame[] = [];
    for (let i = r.sp + 1; i < 0xff; i++) {
      const last = mem[0x100 + i] | (mem[0x101 + i] << 8); // points to the last byte of the JSR
      if (last < 2 || mem[last - 2] !== JSR) continue;
      out.push({ call: last - 2, target: mem[last - 1] | (mem[last] << 8), ret: (last + 1) & 0xffff, sp: i + 1 });
      i++;
    }
    return out;
  },
  push(core, r, ret) {
    const last = (ret - 1) & 0xffff;
    core.writeMemory(0x100 + r.sp, Uint8Array.of(last >> 8), 'ram');
    core.writeMemory(0x100 + ((r.sp - 1) & 0xff), Uint8Array.of(last & 0xff), 'ram');
    core.writeRegister('sp', (r.sp - 2) & 0xff);
  },
  returned: (sp) => (sp + 2) & 0xff,
  disassemble: (core, addr, offset, count) => disassembleRange(core.readMemory(0, 0x10000), addr & 0xffff, offset, count),
};

// --- Z80

const CALL = 0xcd;
/** The operand of these two is data behind the instruction or an error code, so they do not come back right behind it. */
const RST_WITH_DATA = [0xcf, 0xef];
const Z80_STACK = 128; // bytes that are searched for return addresses
const isCall = (op: number) => op === CALL || (op & 0xc7) === 0xc4;
const isRst = (op: number) => (op & 0xc7) === 0xc7;
const wordZ80 = (core: CpuCore, addr: number): number => word6502(core, addr);
const PAIRS = ['bc', 'de', 'hl'];
const SHADOW = ["af'", "bc'", "de'", "hl'"];

export const Z80: Cpu = {
  name: 'Z80',
  memory: 0x10000,
  bigEndian: false,
  registers: {
    pc: 2, ...Object.fromEntries([...'afbcdehl'].map((n): [string, Size] => [n, 1])), ix: 2, iy: 2, sp: 2,
    ...Object.fromEntries([...PAIRS, 'af', ...SHADOW].map((n): [string, Size] => [n, 2])), i: 1, r: 1, im: 1, iff: 1,
  },
  address: (v) => '$' + hex(v, 4),
  describe: (r) => [
    { name: 'PC', value: '$' + hex(r.pc, 4), address: r.pc },
    { name: 'A', value: `$${hex(r.a, 2)} (${r.a})` },
    { name: 'F', value: `$${hex(r.f, 2)} ${flagsZ80(r.f)}` },
    ...[...PAIRS, 'ix', 'iy', 'sp'].map((n) => ({ name: n.toUpperCase(), value: `$${hex(r[n], 4)}${n === 'sp' ? '' : ` (${r[n]})`}`, address: r[n] })),
    ...SHADOW.map((n) => ({ name: n.toUpperCase(), value: '$' + hex(r[n], 4), ...(n !== SHADOW[0] && { address: r[n] }) })),
    ...['i', 'r'].map((n) => ({ name: n.toUpperCase(), value: '$' + hex(r[n], 2) })),
    { name: 'IM', value: String(r.im) },
    { name: 'IFF', value: String(r.iff) },
  ],
  line: (r, short) => `A $${hex(r.a, 2)}  BC $${hex(r.bc, 4)}  DE $${hex(r.de, 4)}  HL $${hex(r.hl, 4)}  ${short ? '' : `IX $${hex(r.ix, 4)}  IY $${hex(r.iy, 4)}  SP $${hex(r.sp, 4)}  `}${flagsZ80(r.f)}`,
  call(core, r) {
    const [op, second] = [core.readMemory(r.pc, 1)[0], core.readMemory((r.pc + 1) & 0xffff, 1)[0]];
    if (isCall(op)) return { ret: (r.pc + 3) & 0xffff, target: wordZ80(core, r.pc + 1) };
    if (isRst(op) && !RST_WITH_DATA.includes(op)) return { ret: (r.pc + 1) & 0xffff, target: op & 0x38 };
    // LDIR and the like: the same instruction again and again, which is one step.
    return op === 0xed && (second & 0xf4) === 0xb0 ? { ret: (r.pc + 2) & 0xffff } : undefined;
  },
  interrupted(core, before, after) {
    if (!before.iff || after.iff || core.readMemory(before.pc, 1)[0] === 0xf3) return undefined; // DI
    if (after.pc !== (after.im === 2 ? wordZ80(core, after.i * 256 + 255) : 0x38)) return undefined;
    return { pc: wordZ80(core, after.sp), sp: (after.sp + 2) & 0xffff };
  },
  /** Words that point behind a call. Other values on the stack can look like this by chance. */
  calls(core, r) {
    const mem = core.readMemory(0, 0x10000);
    const out: CallFrame[] = [];
    for (let at = r.sp; at + 1 < Math.min(r.sp + Z80_STACK, 0x10000); at += 2) {
      const ret = mem[at] | (mem[at + 1] << 8);
      const sp = (at + 2) & 0xffff;
      if (ret > 2 && isCall(mem[ret - 3])) out.push({ call: ret - 3, target: mem[ret - 2] | (mem[ret - 1] << 8), ret, sp });
      else if (ret > 0 && isRst(mem[ret - 1]) && ![0xc7, 0xff, ...RST_WITH_DATA].includes(mem[ret - 1])) out.push({ call: ret - 1, target: mem[ret - 1] & 0x38, ret, sp });
    }
    return out;
  },
  push(core, r, ret) {
    core.writeMemory((r.sp - 1) & 0xffff, Uint8Array.of(ret >> 8), 'ram');
    core.writeMemory((r.sp - 2) & 0xffff, Uint8Array.of(ret & 0xff), 'ram');
    core.writeRegister('sp', (r.sp - 2) & 0xffff);
  },
  returned: (sp) => (sp + 2) & 0xffff,
  disassemble: (core, addr, offset, count) => disassembleRange(core.readMemory(0, 0x10000), addr & 0xffff, offset, count, (mem, at) => disassembleZ80((a) => mem[a], at)),
};

// --- 68000 to 68060

const DATA = [...Array(8).keys()].map((n) => `d${n}`);
const ADDRESS = [...Array(8).keys()].map((n) => `a${n}`);
const STACK = 1024; // bytes that are searched for return addresses
const MAX_CALLS = 32;
const FIRST_AUTOVECTOR = 24;
const s16 = (v: number) => (v << 16) >> 16;
const address = (v: number) => '$' + hex(v, v > 0xffffff ? 8 : 6);

/** Status register: T trace, S supervisor, interrupt mask, then the flags; set ones in upper case. */
const status = (sr: number) => `${sr & 0x8000 ? 'T' : 't'}${sr & 0x2000 ? 'S' : 's'}${(sr >> 8) & 7} ${[...'XNZVC'].map((f, i) => (sr & (16 >> i) ? f : f.toLowerCase())).join('')}`;

/** Where a JSR goes to; undefined for the addressing modes of the 68020. */
function jumpTarget(r: Registers, b: Uint8Array): number | undefined {
  const mode = (b[1] >> 3) & 7;
  const reg = b[1] & 7;
  const d = s16(word(b, 2));
  const indexed = (base: number) => {
    if (b[2] & 1) return undefined;
    const value = r[(b[2] & 0x80 ? 'a' : 'd') + ((b[2] >> 4) & 7)];
    return base + ((b[2] & 8 ? value : s16(value)) << ((b[2] >> 1) & 3)) + ((b[3] << 24) >> 24);
  };
  const at = mode === 2 ? r[`a${reg}`] : mode === 5 ? r[`a${reg}`] + d : mode === 6 ? indexed(r[`a${reg}`])
    : reg === 0 ? d : reg === 1 ? long(b, 2) : reg === 2 ? r.pc + 2 + d : indexed(r.pc + 2);
  return at === undefined ? undefined : at >>> 0;
}

/** The call that ends right before ret. */
function callBefore(core: CpuCore, ret: number): { call: number; target?: number } | undefined {
  const b = core.readMemory(ret - 6, 6);
  const [w6, w4, w2] = [word(b, 0), word(b, 2), word(b, 4)];
  if (w2 >> 8 === 0x61 && (w2 & 0xff) !== 0 && (w2 & 0xff) !== 0xff) return { call: ret - 2, target: branchTarget(ret - 2, b.subarray(4), 2) };
  if ((w2 & 0xfff8) === 0x4e90) return { call: ret - 2 };
  if (w4 === 0x6100) return { call: ret - 4, target: branchTarget(ret - 4, b.subarray(2), 4) };
  if (w4 === 0x4eba) return { call: ret - 4, target: (ret - 2 + s16(w2)) >>> 0 };
  if ((w4 >= 0x4ea8 && w4 <= 0x4eb8) || w4 === 0x4ebb) return { call: ret - 4 };
  if (w6 === 0x4eb9) return { call: ret - 6, target: long(b, 2) };
  if (w6 === 0x61ff) return { call: ret - 6, target: branchTarget(ret - 6, b, 6) };
  return undefined;
}

export const M68000: Cpu = {
  name: '68000',
  memory: 0x100000000,
  bigEndian: true,
  registers: { ...Object.fromEntries([...DATA, ...ADDRESS].map((n): [string, Size] => [n, 4])), pc: 4, sr: 2, sp: 4, usp: 4, ssp: 4 },
  address,
  describe: (r) => [
    { name: 'PC', value: address(r.pc), address: r.pc },
    { name: 'SR', value: `$${hex(r.sr, 4)} ${status(r.sr)}` },
    ...DATA.map((n) => ({ name: n.toUpperCase(), value: `$${hex(r[n], 8)} (${r[n] | 0})` })),
    ...ADDRESS.map((n) => ({ name: n.toUpperCase(), value: address(r[n]), address: r[n] })),
    ...['usp', 'ssp', 'vbr'].map((n) => ({ name: n.toUpperCase(), value: address(r[n]), address: r[n] })),
  ],
  line: (r, short) => (short
    ? `D0 ${hex(r.d0, 8)} D1 ${hex(r.d1, 8)} A0 ${hex(r.a0, 6)} A1 ${hex(r.a1, 6)} ${status(r.sr)}`
    : `D0-7 ${DATA.map((n) => hex(r[n], 8)).join(' ')}  A0-7 ${ADDRESS.map((n) => hex(r[n], 8)).join(' ')}  SR $${hex(r.sr, 4)} ${status(r.sr)}`),
  call(core, r) {
    const b = core.readMemory(r.pc, 6);
    const op = word(b, 0);
    if ((op & 0xfff0) === 0x4e40) return { ret: r.pc + 2 }; // TRAP
    const jsr = op >= 0x4e90 && op <= 0x4ebb;
    if (!jsr && op >> 8 !== 0x61) return undefined;
    const { length } = core.decode(r.pc);
    return { ret: r.pc + length, target: jsr ? jumpTarget(r, b) : branchTarget(r.pc, b, length) };
  },
  interrupted(core, before, after) {
    const level = (after.sr >> 8) & 7;
    if (!level || !(after.sr & 0x2000)) return undefined;
    const vector = (FIRST_AUTOVECTOR + level) * 4;
    if (after.pc !== long(core.readMemory(after.vbr + vector, 4), 0) || after.pc === before.pc) return undefined;
    const frame = core.readMemory(after.sp, 8);
    if (word(frame, 0) & 0x2000) {
      // From the 68010 on, the number of the vector follows.
      return { pc: long(frame, 2), sp: after.sp + (word(frame, 6) === vector ? 8 : 6) };
    }
    return { pc: long(frame, 2), sp: after.usp };
  },
  /** Even longwords that point behind a call. Leftovers on the stack can look like this. */
  calls(core, r) {
    if (r.sp & 1) return [];
    const stack = core.readMemory(r.sp, STACK);
    const out: CallFrame[] = [];
    for (let i = 0; i + 4 <= STACK && out.length < MAX_CALLS; i += 2) {
      const ret = long(stack, i);
      if (ret & 1 || ret < 0x400) continue;
      const found = callBefore(core, ret);
      if (!found) continue;
      out.push({ ...found, ret, sp: r.sp + i + 4 });
      i += 2;
    }
    return out;
  },
  push(core, r, ret) {
    core.writeMemory(r.sp - 4, Uint8Array.of(ret >>> 24, ret >>> 16, ret >>> 8, ret), 'cpu');
    core.writeRegister('sp', r.sp - 4);
  },
  returned: (sp) => sp + 4,
  disassemble(core, addr, offset, count, starts = []) {
    const decode = (at: number, end?: number): Instruction => {
      const { length, text } = core.decode(at);
      const fits = end === undefined || at + length <= end;
      return instruction68000(at, [...core.readMemory(at, fits ? length : 2)], fits ? text : '');
    };
    /** From a place up to another one where an instruction begins, too. */
    const stretch = (from: number, to: number): Instruction[] => {
      const out: Instruction[] = [];
      for (let p = from; p < to; p += out[out.length - 1].bytes.length) out.push(decode(p, to));
      return out;
    };
    const before: Instruction[] = [];
    for (let to = addr, i = starts.length - 1; i >= 0 && before.length < -offset; to = starts[i], i--) before.unshift(...stretch(starts[i], to));
    // Without source: look for a start from which the instructions line up with what follows.
    const at = before[0]?.addr ?? addr;
    const missing = -offset - before.length;
    if (missing > 0) {
      let best: Instruction[] = [];
      for (let from = at - missing * 4 - 16, n = 0; n < 16 && from < at; from += 2, n++) {
        if (from < 0) continue;
        const list = stretch(from, at);
        if (list.at(-1)!.text.startsWith('dc.w')) { best = best.length ? best : list; continue; }
        best = list;
        break;
      }
      before.unshift(...best);
    }
    const out: (Instruction | undefined)[] = [];
    const last = offset + count;
    for (let i = offset; i < Math.min(0, last); i++) out.push(before[before.length + i]);
    for (let p = addr, index = 0; index < last; index++) {
      const i = p < 0x100000000 ? decode(p) : undefined;
      if (index >= offset) out.push(i);
      p += i?.bytes.length ?? 0;
    }
    return out;
  },
};

/** registers: of the CPU that runs, because the C128 has two. */
export const cpuOf = (machine: MachineKind, registers?: Registers): Cpu => (machine === 'amiga' ? M68000 : machine === 'spectrum' || (registers && 'af' in registers) ? Z80 : MOS6502);

/** The number that these bytes stand for. */
export function numberFrom(cpu: Cpu, bytes: ArrayLike<number>): number {
  let v = 0;
  for (let i = 0; i < bytes.length; i++) v = v * 256 + bytes[cpu.bigEndian ? i : bytes.length - 1 - i];
  return v;
}

export function bytesOf(cpu: Cpu, v: number, size: Size): Uint8Array {
  const out = Uint8Array.from({ length: size }, (_, i) => v >> (8 * i));
  return cpu.bigEndian ? out.reverse() : out;
}

/** A value with as many digits as it is long. */
export const sized = (v: number, size: Size): string => `$${hex(v, size * 2)}`;
