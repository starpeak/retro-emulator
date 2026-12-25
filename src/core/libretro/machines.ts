// Which computer a program is for, and the core that emulates it.
import type { CoreFactory } from './LibretroCore';

export type MachineKind = 'c64' | 'c128' | 'vic20' | 'c16' | 'c116' | 'plus4' | 'pet';

/** Video chips: vdc is the second one of the C128. */
export type VideoChip = 'vicii' | 'vdc' | 'vic' | 'ted' | 'crtc';

interface MachineInfo {
  name: string;
  /** file in media/cores, without extension */
  core: string;
  chips: VideoChip[];
  /** joystick ports as labelled on the machine; the first one is the usual one */
  ports: (1 | 2)[];
}

export const MACHINES: Record<MachineKind, MachineInfo> = {
  c64: { name: 'C64', core: 'vice_x64sc', chips: ['vicii'], ports: [2, 1] },
  c128: { name: 'C128', core: 'vice_x128', chips: ['vicii', 'vdc'], ports: [2, 1] },
  vic20: { name: 'VIC-20', core: 'vice_xvic', chips: ['vic'], ports: [1] },
  c16: { name: 'C16', core: 'vice_xplus4', chips: ['ted'], ports: [2, 1] },
  c116: { name: 'C116', core: 'vice_xplus4', chips: ['ted'], ports: [2, 1] },
  plus4: { name: 'Plus/4', core: 'vice_xplus4', chips: ['ted'], ports: [2, 1] },
  pet: { name: 'PET', core: 'vice_xpet', chips: ['crtc'], ports: [] },
};

export const PET_MODELS = ['2001', '3008', '3016', '3032', '3032B', '4016', '4032', '4032B', '8032', '8096', '8296'] as const;
export type PetModel = (typeof PET_MODELS)[number];
export const DEFAULT_PET: PetModel = '8032';

/** What a retro.json next to the program can define (schemas/retro.schema.json). */
export interface Emulation {
  machine?: MachineKind;
  /** PET only */
  model?: PetModel;
  video?: 'pal' | 'ntsc';
  sid?: '6581' | '8580';
  /** C64, C128: REU in KB; VIC-20: expansion in KB */
  ramExpansion?: number;
  columns?: 40 | 80 | 'both';
  /** 0: the cursor keys stay cursor keys */
  joystick?: 0 | 1 | 2;
}

/** The computer that runs, with what is special about it. */
export type Computer = Emulation & { machine: MachineKind };

/** "PET 4032", "C64" */
export const machineName = ({ machine, model }: Computer): string => (machine === 'pet' ? `PET ${model ?? DEFAULT_PET}` : MACHINES[machine].name);

/** Computers to choose from without a program. */
export const COMPUTERS: Computer[] = [
  { machine: 'c64' }, { machine: 'c128' }, { machine: 'vic20' }, { machine: 'vic20', ramExpansion: 8 }, { machine: 'c16' }, { machine: 'c116' }, { machine: 'plus4' },
  ...(['2001', '3032', '4032', '8032', '8296'] as const).map((model): Computer => ({ machine: 'pet', model })),
];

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
  return { ...emulation, machine: emulation.machine ?? machineOf(name, data) };
}

function machineOf(name?: string, data?: Uint8Array): MachineKind {
  const named = /(?:_|\()(c64|c128|vic20|vc20|c16|c116|plus4|pet)\)?\.[^.]*$/i.exec(name ?? '')?.[1].toLowerCase();
  if (named) return named === 'vc20' ? 'vic20' : (named as MachineKind);
  const start = loadAddress(name, data);
  if (start === VIC20_OR_TED) return start + data!.length - 2 > VIC20_BASIC_END ? 'plus4' : 'vic20';
  return (start !== undefined && BASIC_START[start]) || 'c64';
}
