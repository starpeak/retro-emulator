// Registers of the TED (C16, C116, Plus/4) made readable.
import { t } from '../l10n';
import { hex } from './disasm6502';
import type { HardwareValue } from './vic';
import type { VideoState } from './video';

/** 16 colours in 8 brightnesses. */
const color = (v: number) => {
  const name = [
    t('Black'), t('White'), t('Red'), t('Cyan'), t('Purple'), t('Green'), t('Blue'), t('Yellow'),
    t('Orange'), t('Brown'), t('Yellow-green'), t('Pink'), t('Blue-green'), t('Light blue'), t('Dark blue'), t('Light green'),
  ][v & 15];
  return `${v & 15} ${name}${v & 15 ? `, ${t('brightness')} ${(v >> 4) & 7}` : ''}`;
};

/** PAL */
const CLOCK = 110840;

export function describeTed(io: Uint8Array): VideoState {
  const r = (n: number) => io[0xff00 + n];
  const attributes = (r(0x14) & 0xf8) << 8;
  const screen = attributes + 0x400;
  const bitmap = Boolean(r(6) & 0x20);
  const chars = (r(0x13) & (r(6) & 0x40 || r(7) & 0x80 ? 0xf8 : 0xfc)) << 8; // 256 characters need 2 KB
  const romChars = Boolean(r(0x12) & 4);
  const mode = [bitmap ? t('Bitmap') : t('Text'), r(7) & 0x10 && t('multicolor'), r(6) & 0x40 && t('extended colors'), !(r(6) & 0x10) && t('display off')].filter(Boolean).join(', ');
  const at = (name: string, value: string, reg: number): HardwareValue => ({ name, value, addr: 0xff00 + reg });
  const voice = (name: string, low: number, high: number, on: boolean, noise = false) => {
    const value = r(low) | ((r(high) & 3) << 8);
    return at(name, on ? `${t('on, {0} Hz', Math.round(CLOCK / (1024 - value)))}${noise ? `, ${t('Noise')}` : ''}` : t('off'), low);
  };
  return {
    general: [
      at(t('Border'), color(r(0x19)), 0x19),
      at(t('Background'), color(r(0x15)), 0x15),
      at(t('Mode'), mode, 6),
      at(t('Screen'), `$${hex(screen, 4)}`, 0x14),
      at(t('Attributes'), `$${hex(attributes, 4)}`, 0x14),
      bitmap ? at(t('Bitmap'), `$${hex((r(0x12) & 0x38) << 10, 4)}`, 0x12) : at(t('Character set'), `$${hex(chars, 4)}${romChars ? ' (ROM)' : ''}`, 0x13),
      at(t('Fine scroll'), `x ${r(7) & 7}, y ${r(6) & 7}`, 7),
      at(t('Size'), t('{0} columns, {1} rows', r(7) & 8 ? 40 : 38, r(6) & 8 ? 25 : 24), 7),
      voice(t('Voice {0}', 1), 0x0e, 0x12, Boolean(r(0x11) & 0x10)),
      voice(t('Voice {0}', 2), 0x0f, 0x10, Boolean(r(0x11) & 0x60), !(r(0x11) & 0x20)),
      at(t('Volume'), String(Math.min(8, r(0x11) & 15)), 0x11),
    ],
    bitmap, screen, columns: 40, rows: 25,
    lower: romChars && (chars & 0x400) !== 0,
    ownChars: romChars ? undefined : chars,
  };
}
