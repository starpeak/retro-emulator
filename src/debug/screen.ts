// The text screen as characters.
import type { Columns, LibretroCore } from '../core/libretro/LibretroCore';
import { machineName, type VideoChip } from '../core/libretro/machines';
import { t } from '../l10n';
import { banksOf, describeVideo, type VideoState } from './video';

/** The chip that draws this picture. */
export const chipOf = (core: LibretroCore, of: Columns): VideoChip => (core.chips.length > 1 && of === 80 ? 'vdc' : core.chips[0]);

export const readVideo = (core: LibretroCore, chip: VideoChip): VideoState =>
  describeVideo(chip, banksOf(chip).map(({ addr, len, bank }) => core.readMemory(addr, len, bank)));

/** The lines of the text screen; on the C128 those of one of its two chips. Graphics characters become ▒, solid cells █. */
export function screenRows(core: LibretroCore, of = core.columns()): string[] {
  const char = (code: number, lower: boolean): string => {
    const c = code & 0x7f;
    if (code === 0xa0) return '█';
    if (c === 0) return '@';
    if (c <= 26) return String.fromCharCode((lower ? 96 : 64) + c);
    if (c < 32) return `[${core.computer.machine === 'pet' ? '\\' : '£'}]↑←`[c - 27];
    if (c < 64) return String.fromCharCode(c);
    if (lower && c > 64 && c <= 90) return String.fromCharCode(c);
    return c === 0x60 ? ' ' : '▒';
  };
  const chip = chipOf(core, of);
  const { columns, rows, screen, attributes, lower } = readVideo(core, chip);
  if (!rows) throw new Error(t('The {0} has no text screen that could be read.', machineName(core.computer)));
  const mem = core.readMemory(0, 0x10000, chip === 'vdc' ? 'vdc' : 'ram');
  return Array.from({ length: rows }, (_, y) => Array.from({ length: columns }, (_, x) => {
    const i = y * columns + x;
    return char(mem[(screen + i) & 0xffff], attributes === undefined ? lower : mem[(attributes + i) & 0xffff] > 0x7f);
  }).join(''));
}
