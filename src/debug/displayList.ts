// The display list of ANTIC made readable: lines of the picture, modes, addresses of the screen, interrupts, jumps.
import { t } from '../l10n';
import { displayList, LIST_REGISTERS as AT, type DisplayInstruction } from './antic';
import { hex } from './disasm6502';
import type { ShownLine } from './listing';
import type { DebugRequest } from './protocol';

type Read = (r: Extract<DebugRequest, { op: 'read' }>) => Promise<Uint8Array>;

export interface DisplayList {
  start: number;
  /** bit 5 of DMACTL: ANTIC reads the list at all */
  on: boolean;
  code: DisplayInstruction[];
  /** the instruction that is shown right now */
  now: number;
}

/** start: another list than the one of the current picture. */
export async function readDisplayList(read: Read, start?: number): Promise<DisplayList> {
  const regs = await read({ op: 'read', addr: 0, len: AT.len, bank: 'chipregs' });
  const mem = await read({ op: 'read', addr: 0, len: 0x10000 });
  const from = start ?? (regs[AT.start] | (regs[AT.start + 1] << 8));
  return { start: from, on: (regs[AT.width] & 0x20) !== 0, code: displayList(mem, from, regs[AT.width] & 3, regs[AT.vscroll] & 15), now: regs[AT.now] | (regs[AT.now + 1] << 8) };
}

const address = (v: number) => `$${hex(v, 4)}`;

/** The instruction and what it means. */
function describe({ code: [op], line, lines, mode, target, waits, screen, bytes, text, load }: DisplayInstruction): string {
  const flags = [...(op & 0x80 ? ['DLI'] : []), ...(mode > 1 && op & 0x10 ? ['HSCROLL'] : []), ...(mode > 1 && op & 0x20 ? ['VSCROLL'] : [])];
  const name = mode === 0 ? 'BLANK' : waits ? 'JVB' : mode === 1 ? 'JMP' : `MODE ${mode}`;
  const what = [name, ...(target !== undefined ? [address(target)] : load ? [`LMS ${address(screen)}`] : []), ...flags].join(' ');
  const notes = [
    waits ? t('waits for the next picture') : lines === 1 ? t('1 line') : t('{0} lines', lines),
    ...(mode > 1 ? [bytes ? t('{0}, {1} bytes from {2}', text ? t('Text') : t('Bitmap'), bytes, address(screen)) : t('display off')] : []),
    ...(op & 0x80 && !waits ? [t('interrupt in line {0}', line + lines - 1)] : []),
  ];
  return `${what.padEnd(30)}; ${notes.join(', ')}`;
}

/** One line for every instruction. */
export function displayListLines({ start, on, code, now }: DisplayList): ShownLine[] {
  // A loop of jumps passes an instruction more than once; the first time counts.
  const current = on ? code.findIndex((i) => i.at === now) : -1;
  return [
    { text: `${t('Display list')} ${address(start)}${on ? '' : ` (${t('display off')})`}:` },
    ...code.map((i, n): ShownLine => ({
      text: `${n === current ? '>' : ' '} ${address(i.at)}  ${i.code.map((b) => hex(b, 2)).join(' ').padEnd(8)}  ${String(i.line).padStart(3)}  ${describe(i)}`,
      addr: i.at,
      copper: true,
      current: n === current,
    })),
    ...(code.at(-1)?.waits ? [] : [{ text: '  …' }]),
  ];
}

/** The instruction at an address, for example where ANTIC has stopped the computer. */
export async function displayListAt(read: Read, addr: number): Promise<string> {
  const { code } = await readDisplayList(read);
  const found = code.find((i) => i.at === addr) ?? (await readDisplayList(read, addr)).code[0]; // maybe another list by now
  return `${address(addr)}  ${t('line {0}', found.line)}: ${describe(found).replace(/ +;/, ' ;')}`;
}
