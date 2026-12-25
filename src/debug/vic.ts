// VIC-II registers made readable, for the variables view and the MCP server.
import { t } from '../l10n';
import { hex } from './disasm6502';

const color = (v: number) => `${v & 15} ${[
  t('Black'), t('White'), t('Red'), t('Cyan'), t('Purple'), t('Green'), t('Blue'), t('Yellow'),
  t('Orange'), t('Brown'), t('Light red'), t('Dark grey'), t('Grey'), t('Light green'), t('Light blue'), t('Light grey'),
][v & 15]}`;

export interface HardwareValue { name: string; value: string; /** in the memory of the CPU */ addr?: number; /** otherwise, e.g. R12 */ register?: string }

export interface VicState {
  general: HardwareValue[];
  sprites: HardwareValue[];
  spritesOn: number;
  bitmap: boolean;
  /** address of the screen */
  screen: number;
  /** address of the character set, romChars: the VIC sees the character ROM there */
  chars: number;
  romChars: boolean;
}

/** io: $D000 to $DFFF, ram: whole RAM, for the sprite pointers behind the screen. */
export function describeVic(io: Uint8Array, ram: Uint8Array): VicState {
  const r = (n: number) => io[n];
  const bank = (3 - (io[0xd00] & 3)) * 0x4000;
  const screen = bank + (r(0x18) >> 4) * 0x400;
  const bitmap = Boolean(r(0x11) & 0x20);
  const mode = [bitmap ? t('Bitmap') : t('Text'), r(0x16) & 0x10 && t('multicolor'), r(0x11) & 0x40 && t('extended colors'), !(r(0x11) & 0x10) && t('display off')].filter(Boolean).join(', ');
  const chars = bank + (r(0x18) & 14) * 0x400;
  const romChars = (chars & 0x7000) === 0x1000;
  const at = (name: string, value: string, reg: number): HardwareValue => ({ name, value, addr: 0xd000 + reg });
  return {
    general: [
      at(t('Border'), color(r(0x20)), 0x20),
      at(t('Background'), color(r(0x21)), 0x21),
      at(t('Mode'), mode, 0x11),
      at(t('Bank'), `$${hex(bank, 4)}`, 0xd00),
      at(t('Screen'), `$${hex(screen, 4)}`, 0x18),
      bitmap ? at(t('Bitmap'), `$${hex(bank + (r(0x18) & 8) * 0x400, 4)}`, 0x18) : at(t('Character set'), `$${hex(chars, 4)}${romChars ? ' (ROM)' : ''}`, 0x18),
      at(t('Fine scroll'), `x ${r(0x16) & 7}, y ${r(0x11) & 7}`, 0x16),
      at(t('Size'), t('{0} columns, {1} rows', r(0x16) & 8 ? 40 : 38, r(0x11) & 8 ? 25 : 24), 0x16),
    ],
    sprites: Array.from({ length: 8 }, (_, i) => {
      const x = r(i * 2) | (((r(0x10) >> i) & 1) << 8);
      const flag = (reg: number, text: string) => ((r(reg) >> i) & 1 ? `, ${text}` : '');
      const data = bank + ram[screen + 0x3f8 + i] * 64;
      return at(`Sprite ${i}`, `${(r(0x15) >> i) & 1 ? t('on') : t('off')}, x ${x}, y ${r(i * 2 + 1)}, ${color(r(0x27 + i))}, ${t('data')} $${hex(data, 4)}`
        + flag(0x1c, t('multicolor')) + flag(0x1d, t('double width')) + flag(0x17, t('double height')) + flag(0x1b, t('behind text')), i * 2);
    }),
    spritesOn: Array.from({ length: 8 }, (_, i) => (r(0x15) >> i) & 1).reduce((a, b) => a + b, 0),
    bitmap, screen, chars, romChars,
  };
}
