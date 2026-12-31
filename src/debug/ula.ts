// The ULA of the ZX Spectrum and the AY of the 128K made readable. The CPU cannot read what was written to their ports, so the core
// passes it (wasm/frontend/fuse_debug.c).
import { t } from '../l10n';
import { hex } from './disasm6502';
import type { HardwareValue } from './vic';
import type { VideoState } from './video';

const [ULA, PAGING, AY] = [0, 1, 4];
const SHOWN_PAGE = 20;
const [COLUMNS, ROWS] = [32, 24];
const SCREEN = 0x4000;
const ATTRIBUTES = 0x1800;
/** System variable CHARS: 256 less than where the font begins. */
const CHARS = 0x5c36;
const ROM_FONT = 0x3d00;
const FONT_BYTES = 96 * 8;
const CLOCK = 1773400;
const COLORS = ['Black', 'Blue', 'Red', 'Magenta', 'Green', 'Cyan', 'Yellow', 'White'];

/** regs: the bank chipregs, mem: as the CPU sees it, rom: with the BASIC of the 48K, which also has the font. */
export function describeUla(regs: Uint8Array, mem: Uint8Array, rom: Uint8Array): VideoState {
  const border = regs[ULA] & 7;
  const paging = regs[PAGING];
  const ay = (n: number) => regs[AY + n];
  const at = (name: string, value: string, addr: number): HardwareValue => ({ name, value, addr });
  const font = (mem[CHARS] | (mem[CHARS + 1] << 8)) + 256;
  const voice = (n: number) => {
    const period = ay(2 * n) | ((ay(2 * n + 1) & 15) << 8);
    const [tone, noise] = [!(ay(7) & (1 << n)), !(ay(7) & (8 << n))];
    const volume = ay(8 + n) & 0x10 ? t('Envelope') : `${t('Volume')} ${ay(8 + n) & 15}`;
    const sound = [tone && t('on, {0} Hz', Math.round(CLOCK / (16 * (period || 1)))), noise && t('Noise')].filter(Boolean).join(' + ');
    return at(t('Voice {0}', n + 1), sound && (ay(8 + n) & 31) ? `${sound}, ${volume}` : t('off'), 0xbffd);
  };
  return {
    general: [
      at(t('Border'), `${border} (${COLORS[border]})`, 0xfe),
      at(t('Speaker'), String((regs[ULA] >> 4) & 1), 0xfe),
      at(t('Screen'), `${t('Page {0}', regs[SHOWN_PAGE])}, $${hex(SCREEN, 4)}`, SCREEN),
      at(t('Attributes'), `$${hex(SCREEN + ATTRIBUTES, 4)}`, SCREEN + ATTRIBUTES),
      at(t('Paging'), `$${hex(paging, 2)}: ${t('Page {0}', paging & 7)} ${t('at')} $C000, ROM ${(paging >> 4) & 1}${paging & 0x20 ? `, ${t('locked')}` : ''}`, 0x7ffd),
      ...[0, 1, 2].map(voice),
    ],
    bitmap: true, // only pixels, but see fonts
    screen: SCREEN, columns: COLUMNS, rows: ROWS, lower: false,
    fonts: [rom.slice(ROM_FONT, ROM_FONT + FONT_BYTES), ...(font >= 0x4000 && font <= 0xfd00 ? [mem.slice(font, font + FONT_BYTES)] : [])],
  };
}

/** Where the pixels of a line are: the bits of y are not in order. */
export const pixelLine = (y: number): number => ((y & 0xc0) << 5) | ((y & 7) << 8) | ((y & 0x38) << 2);

/** The characters that have the pixels of a cell, also in inverse; ▒ where there are others. */
export function spectrumRows(mem: Uint8Array, screen: number, fonts: readonly Uint8Array[], rows: number, columns: number): string[] {
  const glyphs = new Map<string, string>();
  for (const font of fonts) {
    for (let c = 32; c < 128; c++) {
      const bytes = font.subarray((c - 32) * 8, (c - 31) * 8);
      glyphs.set(bytes.join(), c === 96 ? '£' : c === 127 ? '©' : String.fromCharCode(c));
    }
  }
  glyphs.set('0,0,0,0,0,0,0,0', ' ');
  return Array.from({ length: rows }, (_, row) => Array.from({ length: columns }, (_, x) => {
    const cell = Array.from({ length: 8 }, (_, line) => mem[screen + pixelLine(row * 8 + line) + x]);
    if (cell.every((b) => b === 0xff)) return '█';
    return glyphs.get(cell.join()) ?? glyphs.get(cell.map((b) => b ^ 0xff).join()) ?? '▒';
  }).join(''));
}
