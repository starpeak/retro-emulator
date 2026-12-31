// The text screen as characters.
import type { Columns, LibretroCore } from '../core/libretro/LibretroCore';
import { atariCharacter } from './antic';
import { spectrumRows } from './ula';
import { machineName, type Computer, type VideoChip } from '../core/libretro/machines';
import { t } from '../l10n';
import { banksOf, describeVideo, type VideoState } from './video';

/** The chip that draws this picture. */
export const chipFor = (chips: readonly VideoChip[], of: Columns): VideoChip => (chips.length > 1 && of === 80 ? 'vdc' : chips[0]);

export const readVideo = (core: LibretroCore, chip: VideoChip): VideoState =>
  describeVideo(chip, banksOf(chip).map(({ addr, len, bank }) => core.readMemory(addr, len, bank)));

/** The lines of the text screen; on the C128 those of one of its two chips. Graphics characters become ▒, solid cells █. */
export function screenRows(core: LibretroCore, of = core.columns()): string[] {
  const chip = chipFor(core.chips, of);
  return rowsOf(core.computer, readVideo(core, chip), core.readMemory(0, 0x10000, chip === 'vdc' ? 'vdc' : chip === 'antic' || chip === 'ula' ? 'cpu' : 'ram'));
}

/** mem: that of the video chip. */
export function rowsOf(computer: Computer, { columns, rows, screen, attributes, lower: small, lines, fonts }: VideoState, mem: Uint8Array): string[] {
  const char = (code: number, lower: boolean): string => {
    const c = code & 0x7f;
    if (code === 0xa0) return '█';
    if (c === 0) return '@';
    if (c <= 26) return String.fromCharCode((lower ? 96 : 64) + c);
    if (c < 32) return `[${computer.machine === 'pet' ? '\\' : '£'}]↑←`[c - 27];
    if (c < 64) return String.fromCharCode(c);
    if (lower && c > 64 && c <= 90) return String.fromCharCode(c);
    return c === 0x60 ? ' ' : '▒';
  };
  if (!rows) throw new Error(t('The {0} has no text screen that could be read.', machineName(computer)));
  if (fonts) return spectrumRows(mem, screen, fonts, rows, columns);
  if (lines) return lines.map((l) => Array.from({ length: l.columns }, (_, x) => atariCharacter(mem[(l.addr + x) & 0xffff], l.sixBit, small)).join(''));
  return Array.from({ length: rows }, (_, y) => Array.from({ length: columns }, (_, x) => {
    const i = y * columns + x;
    return char(mem[(screen + i) & 0xffff], attributes === undefined ? small : mem[(attributes + i) & 0xffff] > 0x7f);
  }).join(''));
}
