// Which computer a program is for, and the core that emulates it.
import { isExecutable } from './amigaDisk';
import type { CoreFactory } from './LibretroCore';

export type MachineKind = 'c64' | 'scpu64' | 'c128' | 'vic20' | 'c16' | 'c116' | 'plus4' | 'pet' | 'amiga' | 'atari' | 'atari2600' | 'atari5200' | 'atari7800' | 'spectrum';

/** Video chips that the debugger can describe: vdc is the second one of the C128, custom stands for those of the Amiga, antic for ANTIC, GTIA and POKEY, tia for that of the Atari 2600 with its RIOT, maria for MARIA and the TIA of the 7800, ula for that of the Spectrum and its AY. */
export type VideoChip = 'vicii' | 'vdc' | 'vic' | 'ted' | 'crtc' | 'custom' | 'antic' | 'tia' | 'maria' | 'ula';

interface MachineInfo {
  name: string;
  /** file in media/cores or in the extension with the cores (packs.ts), without extension */
  core: string;
  chips: VideoChip[];
  /** joystick ports as labelled on the machine; the first one is the usual one */
  ports: (1 | 2)[];
  /** variants to choose from with "model", the first one is the default */
  models?: readonly string[];
  /** memory expansions in KB */
  ram?: readonly number[];
  sid?: boolean;
  /** only one television standard */
  fixedVideo?: boolean;
  mouse?: boolean;
  /** a console: it only runs cartridges, and each of them is for this one */
  console?: boolean;
  /** of a controller; 1 without this */
  fireButtons?: 2;
  /** the core has no debugger access (yet) */
  noDebugger?: boolean;
}

const REU = [128, 256, 512, 1024, 2048, 4096, 8192, 16384];

export const MACHINES: Record<MachineKind, MachineInfo> = {
  c64: { name: 'C64', core: 'vice_x64sc', chips: ['vicii'], ports: [2, 1], models: ['C64', 'C64C', 'SX-64'], ram: REU, sid: true },
  scpu64: { name: 'C64 + SuperCPU', core: 'vice_xscpu64', chips: ['vicii'], ports: [2, 1], models: ['C64', 'C64C', 'SX-64'], ram: [1024, 2048, 4096, 8192, 16384], sid: true, noDebugger: true },
  c128: { name: 'C128', core: 'vice_x128', chips: ['vicii', 'vdc'], ports: [2, 1], models: ['C128', 'C128D', 'C128DCR'], ram: REU, sid: true },
  vic20: { name: 'VIC-20', core: 'vice_xvic', chips: ['vic'], ports: [1], ram: [3, 8, 16, 24, 35] },
  c16: { name: 'C16', core: 'vice_xplus4', chips: ['ted'], ports: [2, 1] },
  c116: { name: 'C116', core: 'vice_xplus4', chips: ['ted'], ports: [2, 1] },
  plus4: { name: 'Plus/4', core: 'vice_xplus4', chips: ['ted'], ports: [2, 1] },
  pet: { name: 'PET', core: 'vice_xpet', chips: ['crtc'], ports: [], models: ['8032', '2001', '3008', '3016', '3032', '3032B', '4016', '4032', '4032B', '8096', '8296'], fixedVideo: true },
  amiga: { name: 'Amiga', core: 'puae', chips: ['custom'], ports: [2, 1], models: ['A500', 'A500+', 'A600', 'A1200', 'A2000', 'A4000'], ram: [1024, 2048, 4096, 8192], mouse: true },
  atari: { name: 'Atari', core: 'atari800', chips: ['antic'], ports: [1, 2], models: ['800XL', '400', '800', '130XE'], ram: [256, 512, 1024] },
  atari2600: { name: 'Atari 2600', core: 'stella2014', chips: ['tia'], ports: [1, 2], console: true },
  atari5200: { name: 'Atari 5200', core: 'atari800', chips: ['antic'], ports: [1, 2], fixedVideo: true, console: true, fireButtons: 2 },
  atari7800: { name: 'Atari 7800', core: 'prosystem', chips: ['maria'], ports: [1, 2], console: true, fireButtons: 2 },
  spectrum: { name: 'ZX Spectrum', core: 'fuse', chips: ['ula'], ports: [1, 2], models: ['48K', '16K', '128K', '+2', '+2A', '+3'], fixedVideo: true },
};

/** The Atari XL and XE take their memory in the computer; the 400 and 800 have slots for cards instead, see atariOptions.ts. */
export const ATARI_XL = /X[LE]$/;

/** What a retro.json next to the program can define (schemas/retro.schema.json). */
export interface Emulation {
  machine?: MachineKind;
  /** one of MACHINES[machine].models */
  model?: string;
  video?: 'pal' | 'ntsc';
  sid?: '6581' | '8580';
  /** C64, C128: REU in KB; SuperCPU, Amiga: fast memory in KB; VIC-20, Atari: expansion in KB */
  ramExpansion?: number;
  /** Amiga: replaces the CPU of the model, and what comes with it */
  cpu?: '68000' | '68010' | '68020' | '68030' | '68040' | '68060';
  fpu?: 'none' | '68881' | '68882' | 'internal';
  /** MHz */
  cpuClock?: number;
  /** Amiga, in KB: for the custom chips, on the trapdoor board of the A500, on a 32 bit card */
  chipRam?: number;
  slowRam?: number;
  zorro3Ram?: number;
  columns?: 40 | 80 | 'both';
  /** Atari: disks in the drives from 2 on: files, absolute once read */
  disks?: string[];
  /** ROMs of the user by their role (romRoles.ts): files, absolute once read */
  roms?: Record<string, string>;
  /** 0: the cursor keys stay cursor keys */
  joystick?: 0 | 1 | 2;
}

/** Entries that only the Amiga has. */
export const AMIGA_ENTRIES = ['cpu', 'fpu', 'cpuClock', 'chipRam', 'slowRam', 'zorro3Ram'] as const;

/** Drives besides the first one. */
export const MORE_DRIVES = 7;

/** The computer that runs, with what is special about it. */
export type Computer = Emulation & { machine: MachineKind };

export const modelOf = ({ machine, model }: Computer): string | undefined => model ?? MACHINES[machine].models?.[0];

/** "PET 4032", "C64C", "Amiga 1200" */
export function machineName(computer: Computer): string {
  const { machine } = computer;
  const { name } = MACHINES[machine];
  const model = modelOf(computer);
  switch (machine) {
    case 'pet': return `PET ${model}`;
    case 'amiga': return `Amiga ${model!.slice(1)}`;
    case 'atari': return `Atari ${model}`;
    case 'spectrum': return `ZX Spectrum ${model}`;
    case 'scpu64': return `${model} + SuperCPU`;
    default: return model ?? name;
  }
}

/** Computers to choose from without a program; a console does nothing without a cartridge. */
export const COMPUTERS: Computer[] = [
  { machine: 'c64' }, { machine: 'c64', model: 'C64C' }, { machine: 'scpu64' }, { machine: 'c128' },
  { machine: 'amiga', model: 'A500' }, { machine: 'amiga', model: 'A600' }, { machine: 'amiga', model: 'A1200' }, { machine: 'amiga', model: 'A4000' },
  { machine: 'vic20' }, { machine: 'vic20', ramExpansion: 8 }, { machine: 'c16' }, { machine: 'c116' }, { machine: 'plus4' },
  ...['2001', '3032', '4032', '8032', '8296'].map((model): Computer => ({ machine: 'pet', model })),
  ...['400', '800', '800XL', '130XE'].map((model): Computer => ({ machine: 'atari', model })),
  ...['48K', '128K', '+3'].map((model): Computer => ({ machine: 'spectrum', model })),
];

/** File extensions of programs, by the kind of computer. */
export const VICE_FILES = ['prg', 'd64', 't64', 'tap', 'crt', 'p00'];
export const AMIGA_FILES = ['adf', 'adz', 'dms', 'ipf', 'fdi', 'hdf', 'hdz'];
export const ATARI_FILES = ['xex', 'atr', 'atx', 'xfd', 'dcm', 'cas', 'car', 'sav'];
/** Cartridges of consoles. */
export const CONSOLE_FILES: Partial<Record<string, MachineKind>> = { a26: 'atari2600', a52: 'atari5200', a78: 'atari7800' };
/** Besides these .tap, which the computers of Commodore have, too. */
export const SPECTRUM_FILES = ['tzx', 'z80', 'sna', 'szx', 'dsk', 'trd', 'scl'];

/** Computers whose cores come together, see packs.ts. */
export const familyOf = (machine: MachineKind): 'amiga' | 'atari' | 'commodore' | 'sinclair' =>
  (machine === 'amiga' ? machine : machine.startsWith('atari') ? 'atari' : machine === 'spectrum' ? 'sinclair' : 'commodore');

/** Whether one could run the programs of the other. */
export const exchange = (a: MachineKind, b: MachineKind): boolean => a === b || (familyOf(a) === familyOf(b) && !MACHINES[a].console && !MACHINES[b].console);

export type Cores = (machine: MachineKind) => CoreFactory | Promise<CoreFactory>;

/** Where BASIC programs start. $1001: C16, C116 and Plus/4, but also the VIC-20 without expansion. */
const BASIC_START: Partial<Record<number, MachineKind>> = { 0x0401: 'pet', 0x0801: 'c64', 0x1201: 'vic20', 0x1c01: 'c128' };
const VIC20_OR_TED = 0x1001;
/** Here the screen of the VIC-20 without expansion begins; a longer program is for the others. */
const VIC20_BASIC_END = 0x1e00;
export const isBasicStart = (address: number): boolean => address in BASIC_START || address === VIC20_OR_TED;

/** Start address of a PRG. */
export const loadAddress = (name?: string, data?: Uint8Array): number | undefined =>
  name && data && data.length > 1 && /\.prg$/i.test(name) ? data[0] | (data[1] << 8) : undefined;

/** The computer for a program: by the manifest, by the name (game_c128.d64, game (vic20).prg), then by the load address. */
export function computerFor(name?: string, data?: Uint8Array, emulation: Emulation = {}): Computer {
  const machine = emulation.machine ?? machineOf(name, data);
  const model = emulation.model ?? (machine === 'amiga' ? amigaModel(name) : machine === 'spectrum' ? spectrumModel(name, data) : undefined);
  return { ...emulation, machine, ...(model && { model }) };
}

/** Hard disks need more than an A500; collections mark AGA games in the name. */
const amigaModel = (name = ''): string => (/\.hd[fz]$|[_(]?\b(aga|a1200)\b/i.test(name.replace(/_/g, ' ')) ? 'A1200' : 'A500');

/** What a disk or a snapshot was made on; tapes are for all. */
function spectrumModel(name = '', data?: Uint8Array): string | undefined {
  const ending = name.split('.').at(-1)!.toLowerCase();
  if (ending === 'dsk') return '+3';
  if (ending === 'sna') return data && data.length > SNA_48K ? '128K' : undefined;
  if (ending !== 'z80' || !data || data[6] || data[7]) return undefined; // version 1: the PC is in the first header
  const hardware = data[34];
  return hardware >= (data[30] === 23 ? 3 : 4) ? ({ 7: '+3', 8: '+3', 12: '+2', 13: '+2A' }[hardware] ?? '128K') : undefined;
}
/** Registers and 48 KB. */
export const SNA_48K = 49179;

/** Tapes of the Commodore computers begin with their name. */
const isCommodoreTape = (data: Uint8Array): boolean => /^C(64|16)-TAPE-RAW/.test(String.fromCharCode(...data.subarray(0, 12)));

/** Files with the ending .car begin with the kind of cartridge; these are the ones for the console. */
const CARTRIDGES_5200 = [4, 6, 7, 16, 19, 20, 71, 72, 73, 74, 159];
const isFor5200 = (data: Uint8Array): boolean => String.fromCharCode(...data.subarray(0, 4)) === 'CART' && !data[4] && !data[5] && !data[6] && CARTRIDGES_5200.includes(data[7]);

function machineOf(name?: string, data?: Uint8Array): MachineKind {
  const ending = name?.split('.').at(-1)!.toLowerCase() ?? '';
  if (CONSOLE_FILES[ending]) return CONSOLE_FILES[ending];
  if (ending === 'car' && data && isFor5200(data)) return 'atari5200';
  if (ATARI_FILES.includes(ending)) return 'atari';
  if (SPECTRUM_FILES.includes(ending) || (ending === 'tap' && data && !isCommodoreTape(data))) return 'spectrum';
  if (AMIGA_FILES.includes(ending) || isExecutable(data)) return 'amiga';
  const named = /(?:_|\()(c64|scpu64|c128|vic20|vc20|c16|c116|plus4|pet|atari|atari2600|atari5200|atari7800|spectrum)\)?\.[^.]*$/i.exec(name ?? '')?.[1].toLowerCase();
  if (named) return named === 'vc20' ? 'vic20' : (named as MachineKind);
  const start = loadAddress(name, data);
  if (start === VIC20_OR_TED) return start + data!.length - 2 > VIC20_BASIC_END ? 'plus4' : 'vic20';
  return (start !== undefined && BASIC_START[start]) || 'c64';
}
