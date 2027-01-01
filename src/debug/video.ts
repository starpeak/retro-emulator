// The video chips of all machines made readable, for the variables view, the MCP server and the text screen.
import type { MemoryBank } from '../core/EmulatorCore';
import type { VideoChip } from '../core/libretro/machines';
import { describeAntic } from './antic';
import { describeCrtc } from './crtc';
import { CUSTOM_BYTES, describeCustom } from './custom';
import { describeTed } from './ted';
import { describeMaria } from './maria';
import { describeTia } from './tia';
import { describeUla } from './ula';
import { describeVdc } from './vdc';
import { describeVic20 } from './vic20';
import { describeVic, type HardwareValue } from './vic';

export const CHIP_NAMES: Record<VideoChip, string> = { vicii: 'VIC-II', vdc: 'VDC', vic: 'VIC', ted: 'TED', crtc: 'CRTC', custom: 'Custom chips', antic: 'ANTIC/GTIA', tia: 'TIA', maria: 'MARIA', ula: 'ULA' };

/** Where the text screen is and which characters it shows; rows is 0 on the Amiga, which has none. Addresses as the CPU sees them, for the VDC in its own memory. */
export interface VideoState {
  general: HardwareValue[];
  /** VIC-II */
  sprites?: HardwareValue[];
  spritesOn?: number;
  bitmap: boolean;
  screen: number;
  columns: number;
  rows: number;
  /** lower case instead of graphics characters */
  lower: boolean;
  /** address of a character set of the program */
  ownChars?: number;
  /** VDC: bit 7 selects the character set for each character */
  attributes?: number;
  /** Spectrum: there are only pixels, the characters are found by comparing them with these fonts for the codes 32 to 127 */
  fonts?: Uint8Array[];
  /** Atari: every line of text has its place in memory */
  lines?: { addr: number; columns: number; sixBit: boolean }[];
}

const BANKS: Record<VideoChip, MemoryBank[]> = { vicii: ['io', 'ram'], vdc: ['chipregs'], vic: ['cpu'], ted: ['io'], crtc: ['chipregs', 'io'], custom: ['chipregs'], antic: ['chipregs', 'cpu'], tia: ['chipregs'], maria: ['chipregs', 'cpu'], ula: ['chipregs', 'cpu', 'rom'] };

/** What to read for describeVideo: whole banks of 64 KB, of the chips of the Amiga only their registers. */
export const banksOf = (chip: VideoChip): { addr: number; len: number; bank: MemoryBank }[] =>
  BANKS[chip].map((bank) => ({ addr: 0, len: chip === 'custom' ? CUSTOM_BYTES : 0x10000, bank }));

/** data: the banks from {@link banksOf}, in the same order. */
export function describeVideo(chip: VideoChip, [a, b, c]: Uint8Array[]): VideoState {
  switch (chip) {
    case 'vicii': return describeVic(a, b);
    case 'vdc': return describeVdc(a);
    case 'vic': return describeVic20(a);
    case 'ted': return describeTed(a);
    case 'crtc': return describeCrtc(a, b);
    case 'custom': return describeCustom(a);
    case 'antic': return describeAntic(a, b);
    case 'tia': return describeTia(a);
    case 'maria': return describeMaria(a, b);
    case 'ula': return describeUla(a, b, c);
  }
}
