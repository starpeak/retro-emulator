// Which computer a program is for, and the core that emulates it.
import type { CoreFactory } from './LibretroCore';

export type MachineKind = 'c64' | 'c128';

/** Files in media/cores, without extension. */
export const CORE_FILES: Record<MachineKind, string> = { c64: 'vice_x64sc', c128: 'vice_x128' };

export type Cores = (machine: MachineKind) => CoreFactory | Promise<CoreFactory>;

/** Start of BASIC in the C128; a PRG that loads there is for the C128. */
const C128_BASIC = 0x1c01;

/** Everything else says so in its name: game_c128.d64 or game (c128).prg. */
export function machineFor(name?: string, data?: Uint8Array): MachineKind {
  if (!name) return 'c64';
  if (/(_c128|\(c128\))\./i.test(name)) return 'c128';
  return data && /\.prg$/i.test(name) && (data[0] | (data[1] << 8)) === C128_BASIC ? 'c128' : 'c64';
}
