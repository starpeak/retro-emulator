// Registers of the VIC (VIC-20) made readable.
import { t } from '../l10n';
import { hex } from './disasm6502';
import type { HardwareValue } from './vic';
import type { VideoState } from './video';

const color = (v: number) => `${v} ${[
  t('Black'), t('White'), t('Red'), t('Cyan'), t('Purple'), t('Green'), t('Blue'), t('Yellow'),
  t('Orange'), t('Light orange'), t('Pink'), t('Light cyan'), t('Light purple'), t('Light green'), t('Light blue'), t('Light yellow'),
][v]}`;

/** The VIC has an address space of its own of 16 KB: ROM and colour RAM, then the RAM in blocks of 1 KB. */
const address = (block: number) => (block & 8 ? 0 : 0x8000) + (block & 7) * 0x400;

export function describeVic20(mem: Uint8Array): VideoState {
  const r = (n: number) => mem[0x9000 + n];
  const screen = address(r(5) >> 4) + (r(2) & 0x80) * 4;
  const chars = address(r(5) & 15);
  const columns = r(2) & 0x7f;
  const rows = (r(3) >> 1) & 0x3f;
  const at = (name: string, value: string, reg: number): HardwareValue => ({ name, value, addr: 0x9000 + reg });
  /** clock: PAL, from the Programmer's Reference Guide; the frequency is clock / (127 - value). */
  const voice = (name: string, reg: number, clock: number) =>
    at(name, r(reg) & 0x80 ? t('on, {0} Hz', Math.round(clock / (127 - (r(reg) & 0x7f) || 128))) : t('off'), reg);
  return {
    general: [
      at(t('Border'), color(r(15) & 7), 15),
      at(t('Background'), color(r(15) >> 4), 15),
      at(t('Auxiliary colour'), color(r(14) >> 4), 14),
      at(t('Reversed'), r(15) & 8 ? t('off') : t('on'), 15),
      at(t('Screen'), `$${hex(screen, 4)}`, 5),
      at(t('Colour RAM'), r(2) & 0x80 ? '$9600' : '$9400', 2),
      at(t('Character set'), `$${hex(chars, 4)}${chars & 0x8000 ? ' (ROM)' : ''}`, 5),
      at(t('Size'), t('{0} columns, {1} rows', columns, rows), 2),
      at(t('Character height'), r(3) & 1 ? '16' : '8', 3),
      at(t('Position'), `x ${r(0) & 0x7f}, y ${r(1)}`, 0),
      voice(t('Bass'), 10, 4329),
      voice(t('Alto'), 11, 8659),
      voice(t('Soprano'), 12, 17320),
      voice(t('Noise'), 13, 34640),
      at(t('Volume'), String(r(14) & 15), 14),
    ],
    bitmap: false, screen, columns, rows,
    lower: (chars & 0x8800) === 0x8800,
    ownChars: chars & 0x8000 ? undefined : chars,
  };
}
