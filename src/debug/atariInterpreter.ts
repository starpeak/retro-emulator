// Atari BASIC in the memory of the computer: the counterpart of what interpreter.ts knows about the BASIC of Commodore. For the
// original (revision A to C) and Altirra BASIC, which have the same tables in memory, but not the same code.
import { RETURN } from '../atariBasic';
import type { MemoryBank } from '../core/EmulatorCore';
import type { Variable } from './interpreter';
import type { BasicPlace, BasicProgram } from './protocol';

interface Memory { readMemory(addr: number, len: number, bank?: MemoryBank): Uint8Array }
interface Computer extends Memory {
  writeMemory(addr: number, data: Uint8Array, bank?: MemoryBank): void;
  readRegisters(): Record<string, number>;
  writeRegister(name: string, value: number): void;
}

/** What is different between the ROMs: they are recognised by their code. */
export interface AtariRom {
  /** Every statement passes this address, with its place in the line in Y. */
  statement: number;
  /** Here it is executed; Y is two further. */
  execute: number;
  /** Place in the zero page for the length of the current line. */
  length: number;
  /** Altirra BASIC: GOSUB remembers the place of the next statement instead of that of the token, and in arrays the first index changes fastest instead of the last one. */
  altirra: boolean;
  /** Altirra BASIC: place in the zero page. Without bit 7 GOSUB has remembered the address of the line instead of its number. */
  numbers?: number;
}

// Pointers in the zero page, one after the other.
export const POINTERS = { addr: 0x82, len: 12 }; // names, their end, values, program, current line, texts and arrays
const [PROGRAM, LINE, STACK, TOP] = [0x88, 0x8a, 0x8e, 0x90];
const DIRECT = 0x8000;
const ROM = 0xa000;
export const ROM_AREA = { addr: ROM, len: 0x2000 };
const HEAD = 3; // of a line: number and length
/** CPY length: BCS: LDA (line),Y: STA next: [TYA]: INY: LDA (line),Y: INY: STY: [TAX]: JSR */
const LOOP = [0xc4, -1, 0xb0, -1, 0xb1, LINE, 0x85, -1, 0x98, 0xc8, 0xb1, LINE, 0xc8, 0x84, -1, 0xaa, 0x20];
const OPTIONAL = [0x98, 0xaa];
/** BIT numbers: BPL: LSR numbers: LDA top */
const NUMBERS = [0x24, -1, 0x10, -1, 0x46, -1, 0xa5, TOP];

const word = (b: Uint8Array, at = 0) => b[at] | (b[at + 1] << 8);
const wordAt = (core: Memory, addr: number) => word(core.readMemory(addr, 2));

/** undefined: BASIC is not there, maybe not yet. */
export function findRom(rom: Uint8Array): AtariRom | undefined {
  for (let start = 0; start < rom.length - LOOP.length; start++) {
    let at = start;
    if (!LOOP.every((b) => (b < 0 || rom[at] === b ? ++at > 0 : OPTIONAL.includes(b)))) continue;
    const altirra = rom[start + 8] !== 0x98;
    const flag = altirra ? rom.findIndex((_, i) => NUMBERS.every((b, n) => b < 0 || rom[i + n] === b)) : -1;
    return { statement: ROM + start + 4, execute: ROM + at - 1, length: rom[start + 1], altirra, ...(flag >= 0 && { numbers: rom[flag + 1] }) };
  }
  return undefined;
}

const byAddress = (core: Memory, { numbers }: AtariRom) => numbers !== undefined && !(core.readMemory(numbers, 1)[0] & 0x80);

/** Where a line would be if the program were in memory without DOS, as the debugger has it from the file. */
const moved = (core: Memory, { first }: BasicProgram, addr: number) => addr - wordAt(core, PROGRAM) + first - HEAD;

/** The current statement; only at its beginning, at: the place in its line. */
export function atariStatement(core: Memory, program: BasicProgram, at: number): number | undefined {
  const line = wordAt(core, LINE);
  const text = moved(core, program, line) + at;
  return wordAt(core, line) < DIRECT && text >= program.first && text <= program.last ? text : undefined;
}

/** The line that has this text. */
function lineAt(core: Memory, program: BasicProgram, text: number): number | undefined {
  const start = program.first - HEAD;
  const lines = core.readMemory(wordAt(core, PROGRAM), Math.max(0, text - start + HEAD));
  for (let at = 0; at + HEAD <= lines.length && lines[at + 2];) {
    if (text < start + at + lines[at + 2]) return word(lines, at);
    at += lines[at + 2];
  }
  return undefined;
}

/** The prompt waits: the call that is the outermost one on the stack of the CPU is that for a typed line. */
export const atariReady = (core: Memory): boolean => { const back = wordAt(core, 0x01fe); return back >= ROM && back < ROM + 0x100; };

const [GOSUB_SIZE, FOR_SIZE] = [4, 16];

/** The addresses of the GOSUBs on the stack of BASIC, innermost first. */
function gosubs(core: Memory): number[] {
  const [bottom, top] = [wordAt(core, STACK), wordAt(core, TOP)];
  const found: number[] = [];
  for (let at = top - GOSUB_SIZE; at >= bottom;) {
    const loop = core.readMemory(at, 1)[0] !== 0; // the variable, otherwise 0
    if (!loop) found.push(at);
    at -= loop ? FOR_SIZE : GOSUB_SIZE;
  }
  return found;
}

export function atariPlaces(core: Memory, program: BasicProgram, mark: number, rom: AtariRom): BasicPlace[] | undefined {
  // The original looks for the target of GOTO with the pointer to the current line: only the last statement is certain.
  const text = mark >= program.first && mark <= program.last ? mark : atariStatement(core, program, HEAD);
  const number = text === undefined || wordAt(core, wordAt(core, LINE)) >= DIRECT ? undefined : lineAt(core, program, text);
  if (number === undefined) return undefined;
  return [{ number, text: text! }, ...gosubs(core).map((at): BasicPlace => {
    const frame = core.readMemory(at, GOSUB_SIZE);
    if (byAddress(core, rom)) return { number: wordAt(core, word(frame, 1)), text: moved(core, program, word(frame, 1)) + frame[3] - 1 };
    return { number: word(frame, 1), text: -1 };
  })];
}

/** At the beginning of a statement: as if a GOSUB to the line at this address stood in front of it. Returns where its RETURN is executed, and what is to be done there. */
export function atariGosub(core: Computer, program: BasicProgram, rom: AtariRom, target: number): { addr: number; run: () => void } {
  const go = (line: number, statement: number) => {
    core.writeMemory(LINE, Uint8Array.of(line & 255, line >> 8), 'cpu');
    core.writeMemory(rom.length, core.readMemory(line + 2, 1), 'cpu');
    core.writeRegister('y', statement);
  };
  const [line, { y: statement }, top] = [wordAt(core, LINE), core.readRegisters(), wordAt(core, TOP)];
  const depth = gosubs(core).length;
  const place = byAddress(core, rom) ? line : wordAt(core, line);
  core.writeMemory(top, Uint8Array.of(0, place & 255, place >> 8, statement + 1), 'cpu');
  core.writeMemory(TOP, Uint8Array.of((top + GOSUB_SIZE) & 255, (top + GOSUB_SIZE) >> 8), 'cpu');
  go(target - program.first + wordAt(core, PROGRAM), HEAD);
  return {
    addr: rom.execute,
    // The ROM would look for a GOSUB at the place that it returns to, and there is none.
    run: () => {
      const open = gosubs(core);
      if (open.length !== depth + 1 || core.readMemory(wordAt(core, LINE) + core.readRegisters().y - 1, 1)[0] !== RETURN) return;
      core.writeMemory(TOP, Uint8Array.of(open[0] & 255, open[0] >> 8), 'cpu');
      go(line, statement);
      core.writeRegister('pc', rom.statement - 4);
    },
  };
}

// --- Variables

const [NUMBER, ARRAY, TEXT] = [0x00, 0x41, 0x81]; // 40 and 80: without DIM so far
const ENTRY = 8;

/** area: the memory from the names to the end of the values */
export function atariVariables(area: Uint8Array, pointers: Uint8Array, rom?: AtariRom): Variable[] {
  const [names, , values, end, , strings] = Array.from({ length: 6 }, (_, i) => word(pointers, 2 * i));
  const out: Variable[] = [];
  let name = '';
  for (let at = 0, value = values - names; value + ENTRY <= end - names && at < values - names; at++) {
    name += String.fromCharCode(area[at] & 0x7f);
    if (!(area[at] & 0x80)) continue;
    const [from, a, b] = [2, 4, 6].map((i) => word(area, value + i));
    const type = area[value];
    if (type === NUMBER) out.push({ name, kind: 'number', at: names + value + 2, size: 6 });
    else if (type === TEXT) out.push({ name, kind: 'text', at: names + value + 2, size: 6, text: { at: strings + from, length: a } });
    else if (type === ARRAY) out.push({ name: name.slice(0, -1), kind: 'number', at: strings + from, size: 6, array: { sizes: b > 1 ? [a, b] : [a], count: a * b, lastFirst: !rom?.altirra } });
    name = '';
    value += ENTRY;
  }
  return out;
}
