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
  /** What GOSUB leaves on the stack of the CPU besides: the return address into the loop, as JSR pushes it. Usually behind JSR CHRGET and JSR execute; null: nothing. */
  loop?: number | null;
  /** The interpreter waits for a typed line, called from here. The line number stays the one of the program until then; undefined where it does not. */
  ready?: number;
  /** Where variables and texts are. */
  bank: MemoryBank;
}

const C64: Interpreter = { statement: 0xa7e4, line: 0x39, text: 0x7a, variables: 0x2d, ready: 0xa483, bank: 'ram' };
const PET = { line: 0x36, text: 0x77, variables: 0x2a, bank: 'cpu' } as const;
const TED: Interpreter = { statement: 0x8bd6, line: 0x39, text: 0x3b, variables: 0x2d, stack: { pointer: 0x7c, end: 0x07b0 }, loop: null, bank: 'ram' };

export function interpreterOf({ machine, model = '' }: Computer): Interpreter | undefined {
  switch (machine) {
    case 'c64': return C64;
    case 'vic20': return { ...C64, statement: 0xc7e4, ready: 0xc483, bank: 'cpu' };
    case 'c16': case 'c116': case 'plus4': return TED;
    case 'c128': return { statement: 0x4aa2, line: 0x3b, text: 0x3d, variables: 0x2f, stack: { pointer: 0x7d, end: 0x0a00 }, loop: 0x4af5, bank: 'ram1' };
    case 'pet':
      if (model === '2001') return { statement: 0xc6e9, line: 0x88, text: 0xc9, variables: 0x7c, ready: 0xc394, bank: 'cpu' };
      return { ...PET, ...(model.startsWith('30') ? { statement: 0xc6f7, ready: 0xc392 } : { statement: 0xb77c, ready: 0xb406 }) };
    default: return undefined;
  }
}

interface Memory { readMemory(addr: number, len: number, bank?: MemoryBank): Uint8Array }
interface WritableMemory extends Memory { writeMemory(addr: number, data: Uint8Array, bank?: MemoryBank): void }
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

/** A variable or an element of an array. */
function findIn(core: Memory, i: Interpreter, name: string, indices?: readonly number[]): Pick<Variable, 'kind' | 'at'> | undefined {
  const area = areaOf(core.readMemory(i.variables, 6));
  // Conditions look at every statement: without the arrays if possible.
  const end = indices ? area.end : area.arrays;
  const found = variablesIn(core.readMemory(area.start, Math.max(0, end - area.start), i.bank), { ...area, end }).find((v) => v.name === shortName(name) && (v.array !== undefined) === (indices !== undefined));
  if (!found || !indices) return found;
  const at = elementOf(found, indices.map(Math.floor));
  return at === undefined ? undefined : { kind: found.kind, at };
}

/** A number for conditions; as in BASIC, a variable that does not exist yet is 0. */
export function numberIn(core: Memory, i: Interpreter, name: string, indices?: readonly number[]): number {
  const found = findIn(core, i, name, indices);
  if (!found || found.kind === 'text') return 0;
  const bytes = core.readMemory(found.at, SIZE[found.kind], i.bank);
  return found.kind === 'integer' ? integerFrom(bytes) : floatFrom(bytes);
}

/** A text, empty if the variable does not exist yet. */
export function textIn(core: Memory, i: Interpreter, name: string, indices?: readonly number[]): string {
  const found = findIn(core, i, name, indices);
  if (found?.kind !== 'text') return '';
  const [length, low, high] = core.readMemory(found.at, 3, i.bank);
  return fromPetscii(length ? core.readMemory(low | (high << 8), length, i.bank) : new Uint8Array());
}

export const fromPetscii = (bytes: Uint8Array): string => Array.from(bytes, (b) => (b >= 0x41 && b <= 0x5a ? String.fromCharCode(b + 0x20) : b >= 0xc1 && b <= 0xda ? String.fromCharCode(b - 0x80) : b >= 0x20 && b <= 0x5f ? String.fromCharCode(b) : b === 0xff ? '~' : `{$${b.toString(16).padStart(2, '0')}}`)).join('');

/** What a number is in memory; undefined if it does not fit. */
export function numberBytes(kind: 'number' | 'integer', value: number): Uint8Array | undefined {
  if (kind === 'number') return floatBytes(value);
  return Number.isInteger(value) && value >= -32768 && value <= 32767 ? Uint8Array.of((value >> 8) & 255, value & 255) : undefined;
}

/** Sets a number. A variable that does not exist yet is added, as the ROM does it. Returns whether it worked. */
export function assign(core: WritableMemory, i: Interpreter, name: string, indices: readonly number[] | undefined, value: number): 'ok' | 'missing' | 'range' {
  const kind = name.endsWith('%') ? 'integer' : 'number';
  const data = numberBytes(kind, value);
  if (!data) return 'range';
  const found = findIn(core, i, name, indices);
  if (found) { core.writeMemory(found.at, data, i.bank); return 'ok'; }
  const area = areaOf(core.readMemory(i.variables, 6));
  // The newer versions keep pointers from the texts back into the arrays, which therefore must not move.
  if (indices || (i.stack && area.arrays !== area.end)) return 'missing';
  const arrays = core.readMemory(area.arrays, area.end - area.arrays, i.bank);
  const letters = shortName(name).replace('%', '').toUpperCase().padEnd(2, '\0');
  const mark = kind === 'integer' ? 0x80 : 0;
  core.writeMemory(area.arrays + SCALAR, arrays, i.bank);
  core.writeMemory(area.arrays, Uint8Array.of(letters.charCodeAt(0) | mark, letters.charCodeAt(1) | mark, ...data, ...new Uint8Array(SIZE.number - data.length)), i.bank);
  const [from, to] = [area.arrays + SCALAR, area.end + SCALAR];
  core.writeMemory(i.variables + 2, Uint8Array.of(from & 255, from >> 8, to & 255, to >> 8), 'cpu');
  return 'ok';
}
/** Bytes of a variable that is no array: name and value. */
const SCALAR = 7;

/** At the beginning of a statement: as if a GOSUB to the line at this address stood in front of it. Returns the new stack pointer. */
export function gosub(core: WritableMemory, { interpreter: i, first }: BasicProgram, sp: number, target: number): number {
  const program = i.bank === 'ram1' ? 'ram0' : 'cpu';
  const [line, text] = [wordAt(core, i.line), wordAt(core, i.text)];
  // RETURN goes on behind the end of a statement: the colon, or for the first statement of a line the end of the one before.
  let back = text;
  for (let at = first - 4, next: number; (next = word(core.readMemory(at, 2, program))); at = next) if (at + 3 === text) { back = at - 1; break; }
  const frame = [GOSUB, line & 255, line >> 8, back & 255, back >> 8];
  const number = core.readMemory(target - 2, 2, program);
  core.writeMemory(i.line, number, 'cpu');
  core.writeMemory(i.text, Uint8Array.of((target - 1) & 255, (target - 1) >> 8), 'cpu');
  const loop = i.loop === undefined ? i.statement + 5 : i.loop;
  const below = loop === null ? [] : [loop & 255, loop >> 8];
  if (i.stack) {
    const at = wordAt(core, i.stack.pointer) - frame.length;
    core.writeMemory(at, Uint8Array.from(frame), 'cpu');
    core.writeMemory(i.stack.pointer, Uint8Array.of(at & 255, at >> 8), 'cpu');
  } else below.unshift(...frame);
  core.writeMemory(0x101 + sp - below.length, Uint8Array.from(below), 'cpu');
  return sp - below.length;
}
