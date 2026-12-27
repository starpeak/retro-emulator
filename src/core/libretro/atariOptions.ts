// Settings for Atari800, the core for the 8-bit computers of Atari.
import { isSaved } from '../../atariBasic';
import type { LibretroOptions } from './LibretroCore';
import { ATARI_XL, modelOf, type Computer } from './machines';

/** By the total memory in KB. */
const EXPANDED: Record<number, string> = { 256: 'Modern XL/XE(320K CS)', 512: 'Modern XL/XE(576K)', 1024: 'Modern XL/XE(1088K)' };
const MODELS: Record<string, string> = { '400': '400 (16K)', '800': '400/800 (OS B)', '800XL': '800XL (64K)', '130XE': '130XE (128K)' };

/** system: original ROMs, see romsFor() in roms.ts. What is not among them comes from Altirra, whose free replacements are part of the core. */
export function atariOptions(computer: Computer, content?: { name: string; data: Uint8Array }, system?: Record<string, Uint8Array>): LibretroOptions {
  const { video, ramExpansion } = computer;
  const model = modelOf(computer)!;
  return {
    computer,
    content,
    system,
    options: {
      atari800_system: (ATARI_XL.test(model) && EXPANDED[ramExpansion ?? 0]) || MODELS[model],
      atari800_ntscpal: (video ?? 'pal').toUpperCase(),
      // Programs expect the memory below BASIC, as if OPTION were held while switching on. With a BASIC of their own they want it.
      atari800_internalbasic: content && !computer.roms?.basic && !isSaved(content.data) ? 'auto' : 'enabled',
      atari800_os_800: 'auto',
      atari800_os_xl: 'auto',
      atari800_basic_version: 'auto',
      atari800_keyboard: 'callback',
    },
    joystickPorts: [1, 2],
  };
}
