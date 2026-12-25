// What the debugger knows about the BASIC interpreters in the ROMs: where a statement begins, which one it is, the GOSUBs that
// are open, and the variables. The controller, the debug adapter and the editor use it; no dependency on Node or VS Code.
import type { MemoryBank } from '../core/EmulatorCore';
import type { Computer } from '../core/libretro/machines';
import type { BasicPlace, BasicProgram } from './protocol';

export interface Interpreter {
  /** Every statement passes this address of the ROM, with the pointer to the text just before it. */
  statement: number;
  /** Places in the zero page: number of the line, pointer to the text, start of the variables; arrays and their end follow. */
  line: number;
  text: number;
  variables: number;
  /** A stack of its own for GOSUB and loops instead of the one of the CPU: its pointer, and where it ends. */
  stack?: { pointer: number; end: number };
  /** The interpreter waits for a typed line, called from here. The line number stays the one of the program until then; undefined where it does not. */
  ready?: number;
  /** Where variables and texts are. */
  bank: MemoryBank;
}

const C64: Interpreter = { statement: 0xa7e4, line: 0x39, text: 0x7a, variables: 0x2d, ready: 0xa483, bank: 'ram' };
const PET = { line: 0x36, text: 0x77, variables: 0x2a, bank: 'cpu' } as const;
const TED: Interpreter = { statement: 0x8bd6, line: 0x39, text: 0x3b, variables: 0x2d, stack: { pointer: 0x7c, end: 0x07b0 }, bank: 'ram' };

export function interpreterOf({ machine, model = '' }: Computer): Interpreter | undefined {
  switch (machine) {
    case 'c64': return C64;
    case 'vic20': return { ...C64, statement: 0xc7e4, ready: 0xc483, bank: 'cpu' };
    case 'c16': case 'c116': case 'plus4': return TED;
    case 'c128': return { statement: 0x4aa2, line: 0x3b, text: 0x3d, variables: 0x2f, stack: { pointer: 0x7d, end: 0x0a00 }, bank: 'ram1' };
    case 'pet':
      if (model === '2001') return { statement: 0xc6e9, line: 0x88, text: 0xc9, variables: 0x7c, ready: 0xc394, bank: 'cpu' };
      return { ...PET, ...(model.startsWith('30') ? { statement: 0xc6f7, ready: 0xc392 } : { statement: 0xb77c, ready: 0xb406 }) };
    default: return undefined;
  }
}

interface Memory { readMemory(addr: number, len: number, bank?: MemoryBank): Uint8Array }
const word = (bytes: Uint8Array, at = 0) => bytes[at] | (bytes[at + 1] << 8);
const wordAt = (core: Memory, addr: number) => word(core.readMemory(addr, 2));

/** The line number while a command runs that was typed. */
const DIRECT = 0xff00;

/** Address of the statement that begins now, if it belongs to the program. */
export function statementAt(core: Memory, { interpreter: i, first, last }: BasicProgram): number | undefined {
  const text = wordAt(core, i.text) + 1; // the pointer is on the colon or the byte before the line
  return wordAt(core, i.line) < DIRECT && text >= first && text <= last ? text : undefined;
}

const GOSUB = 0x8d;
const FOR = 0x81;
const DO = 0xeb;
/** Two bytes more on the stack of the CPU: a return address of the interpreter. */
const SIZES: Record<number, [own: number, cpu: number]> = { [GOSUB]: [5, 7], [FOR]: [18, 18], [DO]: [5, 5] };

/** The program has ended, and the prompt waits for a line: the return address of that call is on the stack. */
export function isReady(core: Memory, { ready }: Interpreter, sp: number): boolean {
  if (ready === undefined) return false;
  const stack = core.readMemory(0x101 + sp, 0xff - sp);
  return stack.some((_, i) => i + 1 < stack.length && word(stack, i) === ready + 2);
}

/** Where the program is and the GOSUBs that led there, innermost first; undefined if it does not run. */
export function basicPlaces(core: Memory, { interpreter: i, first, last }: BasicProgram, sp: number): BasicPlace[] | undefined {
  const number = wordAt(core, i.line);
  if (number >= DIRECT) return undefined;
  const text = wordAt(core, i.text) + 1;
  // INPUT and READ use the pointer for something else in between.
  const places: BasicPlace[] = [{ number, text: text >= first && text <= last ? text : -1 }];
  let at = i.stack ? wordAt(core, i.stack.pointer) : 0x101 + sp;
  const end = i.stack?.end ?? 0x200;
  while (at < end) {
    const frame = core.readMemory(at, 5);
    const size = SIZES[frame[0]];
    if (!size) break;
    if (frame[0] === GOSUB) places.push({ number: word(frame, 1), text: word(frame, 3) });
    at += size[i.stack ? 0 : 1];
  }
  return places;
}

// --- Variables

/** array: its elements; at: address of the value */
export interface Variable { name: string; kind: 'number' | 'integer' | 'text'; at: number; array?: { sizes: number[]; count: number } }
export const SIZE = { number: 5, integer: 2, text: 3 } as const;

/** What the first two letters of a name and its type are in memory. */
function nameOf(a: number, b: number): Pick<Variable, 'name' | 'kind'> | undefined {
  if (a & 0x80 && !(b & 0x80)) return undefined; // a function, DEF FN
  const letters = String.fromCharCode(a & 0x7f, b & 0x7f).replace(/\0/g, '').toLowerCase();
  const kind = a & 0x80 ? 'integer' : b & 0x80 ? 'text' : 'number';
  return { name: letters + { number: '', integer: '%', text: '$' }[kind], kind };
}

/** Where the variables are; the three pointers one after the other. */
export const areaOf = (pointers: Uint8Array) => ({ start: word(pointers), arrays: word(pointers, 2), end: word(pointers, 4) });

/** area: the memory from start to end */
export function variablesIn(area: Uint8Array, { start, arrays, end }: ReturnType<typeof areaOf>): Variable[] {
  const out: Variable[] = [];
  let at = 0;
  for (; at + 7 <= arrays - start; at += 7) {
    const name = nameOf(area[at], area[at + 1]);
    if (name) out.push({ ...name, at: start + at + 2 });
  }
  for (at = arrays - start; at + 5 <= end - start;) {
    const length = word(area, at + 2);
    const dimensions = area[at + 4];
    if (length < 7) break;
    // High byte first, the last dimension first; elements are in memory with the first index changing fastest.
    const sizes = Array.from({ length: dimensions }, (_, i) => area[at + 5 + 2 * i] * 256 + area[at + 6 + 2 * i]).reverse();
    const name = nameOf(area[at], area[at + 1]);
    if (name) out.push({ ...name, at: start + at + 5 + 2 * dimensions, array: { sizes, count: sizes.reduce((a, b) => a * b, 1) } });
    at += length;
  }
  return out;
}

/** The indices of an element, "(3,1)". */
export function indexText(sizes: readonly number[], index: number): string {
  const parts = sizes.map((size) => { const part = index % size; index = Math.floor(index / size); return part; });
  return `(${parts.join(',')})`;
}

export function elementOf({ array, at, kind }: Variable, indices: readonly number[]): number | undefined {
  if (!array || indices.length !== array.sizes.length || indices.some((n, i) => n >= array.sizes[i])) return undefined;
  return at + SIZE[kind] * indices.reduceRight((sum, n, i) => sum * array.sizes[i] + n, 0);
}

/** Five bytes: exponent, then the fraction with the sign instead of its first bit, which is always 1. */
export function floatFrom(b: Uint8Array): number {
  if (!b[0]) return 0;
  const fraction = ((b[1] | 0x80) * 2 ** 24 + b[2] * 2 ** 16 + b[3] * 256 + b[4]) / 2 ** 32;
  return (b[1] & 0x80 ? -1 : 1) * fraction * 2 ** (b[0] - 128);
}

/** undefined if it is too large */
export function floatBytes(value: number): Uint8Array | undefined {
  if (!value) return new Uint8Array(5);
  let exponent = Math.floor(Math.log2(Math.abs(value))) + 1;
  let fraction = Math.round((Math.abs(value) / 2 ** exponent) * 2 ** 32);
  if (fraction >= 2 ** 32) { fraction /= 2; exponent++; }
  if (fraction < 2 ** 31) { fraction *= 2; exponent--; }
  if (exponent > 127) return undefined;
  if (exponent < -127) return new Uint8Array(5);
  return Uint8Array.of(exponent + 128, ((fraction >>> 24) & 0x7f) | (value < 0 ? 0x80 : 0), (fraction >>> 16) & 255, (fraction >>> 8) & 255, fraction & 255);
}

export const integerFrom = (b: Uint8Array): number => ((b[0] << 24) >> 16) | b[1];

/** As in BASIC only the first two letters count: counter% is co%. */
export function shortName(name: string): string {
  const [, letters, type] = /^([a-z][a-z0-9]*)([$%]?)$/i.exec(name) ?? [, name, ''];
  return letters!.slice(0, 2).toLowerCase() + type;
}

/** A number for conditions; a variable that does not exist yet is 0. */
export function numberIn(core: Memory, i: Interpreter, name: string): number {
  const area = areaOf(core.readMemory(i.variables, 6));
  const found = variablesIn(core.readMemory(area.start, Math.max(0, area.arrays - area.start), i.bank), { ...area, end: area.arrays }).find((v) => v.name === shortName(name));
  if (!found || found.kind === 'text') return 0;
  const bytes = core.readMemory(found.at, SIZE[found.kind], i.bank);
  return found.kind === 'integer' ? integerFrom(bytes) : floatFrom(bytes);
}
