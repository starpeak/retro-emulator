// The text screen as characters.
import type { LibretroCore } from '../core/libretro/LibretroCore';
import { describeVdc } from './vdc';
import { describeVic, type VicState } from './vic';

export function readVic(core: LibretroCore): VicState {
  return describeVic(core.readMemory(0xd000, 0x1000, 'io'), core.readMemory(0, 0x10000, 'ram'));
}

/** The 25 lines of the text screen; on the C128 those of one of its two chips. Graphics characters become ▒, solid cells █. */
export function screenRows(core: LibretroCore, of = core.columns()): string[] {
  const char = (code: number, lower: boolean): string => {
    const c = code & 0x7f;
    if (code === 0xa0) return '█';
    if (c === 0) return '@';
    if (c <= 26) return String.fromCharCode((lower ? 96 : 64) + c);
    if (c < 32) return '[£]↑←'[c - 27];
    if (c < 64) return String.fromCharCode(c);
    if (lower && c > 64 && c <= 90) return String.fromCharCode(c);
    return c === 0x60 ? ' ' : '▒';
  };
  if (of === 80) {
    // Bit 7 of the attribute selects the second character set.
    const vdc = describeVdc(core.readMemory(0, 64, 'vdcregs'));
    const mem = core.readMemory(0, 0x10000, 'vdc');
    return Array.from({ length: vdc.rows }, (_, y) => Array.from({ length: vdc.columns }, (_, x) => {
      const i = y * vdc.columns + x;
      return char(mem[(vdc.screen + i) & 0xffff], mem[(vdc.attributes + i) & 0xffff] > 0x7f);
    }).join(''));
  }
  const vic = readVic(core);
  const lower = (vic.chars & 0xfff) === 0x800;
  const screen = core.readMemory(vic.screen, 1000, 'ram');
  return Array.from({ length: 25 }, (_, y) => Array.from(screen.subarray(y * 40, y * 40 + 40), (c) => char(c, lower)).join(''));
}
