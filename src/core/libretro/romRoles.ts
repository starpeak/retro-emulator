// Which ROMs of a computer a retro.json can replace with files of the user. Pure data, also for the webview.
import { ATARI_XL, modelOf, type Computer, type MachineKind } from './machines';

export interface RomRole {
  /** what they replace: names as in ROMS and ATARI_ROMS of roms.ts */
  files: RegExp;
  /** in bytes */
  sizes: readonly number[];
}

const KB = 1024;
const role = (files: RegExp, ...kilobytes: number[]): RomRole => ({ files, sizes: kilobytes.map((k) => k * KB) });

// VICE gives a VIC-20 a 1540 and the C128 a 1571; other disks than D64 change the drive. ROMs for the 1541 may have twice
// the size and use the free space below the original one.
const DRIVES = {
  drive1541: role(/^DRIVES\/dos154/, 16, 32),
  drive1571: role(/^DRIVES\/dos1571/, 32),
  drive1581: role(/^DRIVES\/dos1581/, 32),
};
const TED = { kernal: role(/^PLUS4\/kernal/, 16), basic: role(/^PLUS4\/basic/, 16), ...DRIVES };
const C64_CHARSET = role(/^C64\/chargen/, 4);

const ROLES: Record<Exclude<MachineKind, 'pet' | 'atari'>, Record<string, RomRole>> = {
  c64: { kernal: role(/^C64\/kernal/, 8), basic: role(/^C64\/basic/, 8), chargen: C64_CHARSET, ...DRIVES },
  scpu64: { supercpu: role(/^SCPU64\//, 64, 128), chargen: C64_CHARSET, ...DRIVES },
  c128: {
    kernal: role(/^C128\/kernal/, 16), basicLo: role(/^C128\/basiclo/, 16), basicHi: role(/^C128\/basichi/, 16), chargen: role(/^C128\/chargen/, 8),
    kernal64: role(/^C64\/kernal-901227-03/, 8), basic64: role(/^C64\/basic/, 8), ...DRIVES,
  },
  vic20: { kernal: role(/^VIC20\/kernal/, 8), basic: role(/^VIC20\/basic/, 8), chargen: role(/^VIC20\/chargen/, 4), ...DRIVES },
  plus4: { ...TED, functionLo: role(/^PLUS4\/3plus1-317053/, 16), functionHi: role(/^PLUS4\/3plus1-317054/, 16) },
  c16: TED,
  c116: TED,
  atari2600: {}, // it has none
  atari7800: { bios: role(/^7800 BIOS/, 4, 16) },
  atari5200: { bios: role(/^atari5200\.rom$/, 2) },
  spectrum: {}, // those in the core
  amiga: { kickstart: role(/^kickstart\.rom$/, 256, 512) },
};

/** The names for "roms" in a retro.json. */
export function romRoles(computer: Computer): Readonly<Record<string, RomRole>> {
  const { machine } = computer;
  const model = modelOf(computer)!;
  if (machine === 'pet') {
    const version = model === '2001' ? 1 : model[0] === '3' ? 2 : 4; // of BASIC
    return {
      kernal: role(/^PET\/kernal/, 4), basic: role(new RegExp(`^PET/basic-${version}`), version === 4 ? 12 : 8), editor: role(/^PET\/edit/, 2), chargen: role(/^PET\/characters-/, 2),
      drive2031: role(/^DRIVES\/dos2031/, 16), drive8050: role(/^DRIVES\/dos1001/, 16),
    };
  }
  if (machine === 'atari') return { os: ATARI_XL.test(model) ? role(/^(xl-|atarixl\.)/, 16) : role(/^(osa-|osb-|atariosb\.)/, 10), basic: role(/^(basic-|ataribas\.)/, 8) };
  return ROLES[machine];
}
