// Settings for Atari800, the core for the 8-bit computers of Atari.
import { isSaved } from '../../atariBasic';
import type { LibretroOptions } from './LibretroCore';
import { ATARI_XL, modelOf, type Computer } from './machines';

/** By the total memory in KB. */
const EXPANDED: Record<number, string> = { 256: 'Modern XL/XE(320K CS)', 512: 'Modern XL/XE(576K)', 1024: 'Modern XL/XE(1088K)' };
/** Cards for the 400 and 800, which have 48 KB with them: Axlon RAMdisk and Mosaic RAM Select. 32 is only what the 400 lacks. */
const AXLON: Record<number, string> = { 128: '128 KB', 256: '256 KB', 512: '512 KB', 1024: '1 MB', 2048: '2 MB', 4096: '4 MB' };
const MOSAIC: Record<number, string> = { 16: '16 KB', 80: '80 KB', 144: '144 KB' };
const MODELS: Record<string, string> = { '400': '400 (16K)', '800': '400/800 (OS B)', '800XL': '800XL (64K)', '130XE': '130XE (128K)' };

/** system: original ROMs, see romsFor() in roms.ts. What is not among them comes from Altirra, whose free replacements are part of the core. */
export function atariOptions(computer: Computer, content?: { name: string; data: Uint8Array }, system?: Record<string, Uint8Array>): LibretroOptions {
  if (computer.machine === 'atari5200') return console5200(computer, content, system);
  const { video, ramExpansion } = computer;
  const model = modelOf(computer)!;
  const xl = ATARI_XL.test(model);
  const card = xl ? 0 : ramExpansion ?? 0;
  return {
    computer,
    content,
    system,
    options: {
      atari800_system: (xl && EXPANDED[ramExpansion ?? 0]) || MODELS[card ? '800' : model],
      atari800_axlon: AXLON[card] ?? 'disabled',
      atari800_mosaic: MOSAIC[card] ?? 'disabled',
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

/** What the core calls the controller with the analog stick, two fire buttons and keys for numbers. */
const CONTROLLER_5200 = (3 << 8) | 1;

/** The console has the chips of the computers at other addresses, its own small BIOS, and was only sold for NTSC. */
function console5200(computer: Computer, content?: { name: string; data: Uint8Array }, system?: Record<string, Uint8Array>): LibretroOptions {
  return {
    computer,
    // The core takes a .bin for a cartridge of the computers, unless it knows the game.
    content: content && { ...content, name: /\.(car|a52)$/i.test(content.name) ? content.name : `${content.name}.a52` },
    system,
    options: { atari800_system: '5200', atari800_ntscpal: 'NTSC', atari800_os_5200: 'auto', atari800_keyboard: 'callback' },
    joystickPorts: [1, 2],
    devices: [CONTROLLER_5200, CONTROLLER_5200],
  };
}
