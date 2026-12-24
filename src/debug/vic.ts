// VIC-II registers made readable, for the variables view.
import { hex } from './disasm6502';

const COLORS = ['Black', 'White', 'Red', 'Cyan', 'Purple', 'Green', 'Blue', 'Yellow', 'Orange', 'Brown', 'Light red', 'Dark grey', 'Grey', 'Light green', 'Light blue', 'Light grey'];
const color = (v: number) => `${v & 15} ${COLORS[v & 15]}`;

export interface HardwareValue { name: string; value: string; addr: number }

/** io: $D000 to $DFFF, ram: whole RAM, for the sprite pointers behind the screen. */
export function describeVic(io: Uint8Array, ram: Uint8Array): { general: HardwareValue[]; sprites: HardwareValue[] } {
  const r = (n: number) => io[n];
  const bank = (3 - (io[0xd00] & 3)) * 0x4000;
  const screen = bank + (r(0x18) >> 4) * 0x400;
  const bitmap = Boolean(r(0x11) & 0x20);
  const mode = [bitmap ? 'Bitmap' : 'Text', r(0x16) & 0x10 && 'multicolor', r(0x11) & 0x40 && 'extended colors', !(r(0x11) & 0x10) && 'display off'].filter(Boolean).join(', ');
  const chars = bank + (r(0x18) & 14) * 0x400;
  const rom = !bitmap && (chars & 0x7000) === 0x1000;
  const at = (name: string, value: string, reg: number): HardwareValue => ({ name, value, addr: 0xd000 + reg });
  return {
    general: [
      at('Border', color(r(0x20)), 0x20),
      at('Background', color(r(0x21)), 0x21),
      at('Mode', mode, 0x11),
      at('Bank', `$${hex(bank, 4)}`, 0xd00),
      at('Screen', `$${hex(screen, 4)}`, 0x18),
      bitmap ? at('Bitmap', `$${hex(bank + (r(0x18) & 8) * 0x400, 4)}`, 0x18) : at('Character set', `$${hex(chars, 4)}${rom ? ' (ROM)' : ''}`, 0x18),
      at('Fine scroll', `x ${r(0x16) & 7}, y ${r(0x11) & 7}`, 0x16),
      at('Size', `${r(0x16) & 8 ? 40 : 38} columns, ${r(0x11) & 8 ? 25 : 24} rows`, 0x16),
    ],
    sprites: Array.from({ length: 8 }, (_, i) => {
      const x = r(i * 2) | (((r(0x10) >> i) & 1) << 8);
      const flag = (reg: number, text: string) => ((r(reg) >> i) & 1 ? `, ${text}` : '');
      const data = bank + ram[screen + 0x3f8 + i] * 64;
      return at(`Sprite ${i}`, `${(r(0x15) >> i) & 1 ? 'on' : 'off'}, x ${x}, y ${r(i * 2 + 1)}, ${color(r(0x27 + i))}, data $${hex(data, 4)}`
        + flag(0x1c, 'multicolor') + flag(0x1d, 'double width') + flag(0x17, 'double height') + flag(0x1b, 'behind text'), i * 2);
    }),
  };
}
