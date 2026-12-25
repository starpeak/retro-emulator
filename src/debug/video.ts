// The video chips of all machines made readable, for the variables view, the MCP server and the text screen.
import type { MemoryBank } from '../core/EmulatorCore';
import type { VideoChip } from '../core/libretro/machines';
import { describeCrtc } from './crtc';
import { describeTed } from './ted';
import { describeVdc } from './vdc';
import { describeVic20 } from './vic20';
import { describeVic, type HardwareValue } from './vic';

export const CHIP_NAMES: Record<VideoChip, string> = { vicii: 'VIC-II', vdc: 'VDC', vic: 'VIC', ted: 'TED', crtc: 'CRTC' };

/** Where the text screen is and which characters it shows. Addresses as the CPU sees them, for the VDC in its own memory. */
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
}

/** read: whole view of one bank, 64 KB; of chipregs the first 64 bytes count. */
export interface MemoryView { bank: MemoryBank; data: Uint8Array }
const BANKS: Record<VideoChip, MemoryBank[]> = { vicii: ['io', 'ram'], vdc: ['chipregs'], vic: ['cpu'], ted: ['io'], crtc: ['chipregs', 'io'] };

export const banksOf = (chip: VideoChip): MemoryBank[] => BANKS[chip];

/** data: the banks from {@link banksOf}, in the same order. */
export function describeVideo(chip: VideoChip, [a, b]: Uint8Array[]): VideoState {
  switch (chip) {
    case 'vicii': return describeVic(a, b);
    case 'vdc': return describeVdc(a);
    case 'vic': return describeVic20(a);
    case 'ted': return describeTed(a);
    case 'crtc': return describeCrtc(a, b);
  }
}
