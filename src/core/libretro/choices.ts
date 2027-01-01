// What can be set for a computer; for the settings in the emulator tab. The names are those of the retro.json.
import { romRoles } from './romRoles';
import { ATARI_XL, exchange, MACHINES, modelOf, type Computer, type Emulation, type MachineKind } from './machines';

export type ChoiceKey = 'machine' | 'model' | 'video' | 'sid' | 'cpu' | 'fpu' | 'cpuClock' | 'chipRam' | 'slowRam' | 'ramExpansion' | 'zorro3Ram';
export const CHOICE_KEYS: readonly ChoiceKey[] = ['machine', 'model', 'video', 'sid', 'cpu', 'fpu', 'cpuClock', 'chipRam', 'slowRam', 'ramExpansion', 'zorro3Ram'];

/** required: there is no "default" to leave it to the core */
export interface Choice { key: ChoiceKey; values: readonly (string | number)[]; required?: boolean }

/** The CPU that runs: the chosen one or that of the model. */
const cpuOfAmiga = (computer: Computer): string => computer.cpu ?? { A1200: '68020', A4000: '68040' }[modelOf(computer)!] ?? '68000';

/** 32 bit memory needs a CPU with as many address lines. */
export const canZorro3 = (computer: Computer): boolean => !/^680[01]0$/.test(cpuOfAmiga(computer));

const ATARI_CARDS = [16, 80, 128, 144, 256, 512, 1024, 2048, 4096];

/** Sizes for ramExpansion. The Atari 400 and 800 have slots for cards, the XL and XE do not. */
export function expansionsOf(computer: Computer): readonly number[] | undefined {
  if (computer.machine !== 'atari' || ATARI_XL.test(modelOf(computer)!)) return MACHINES[computer.machine].ram;
  return modelOf(computer) === '400' ? [32, ...ATARI_CARDS] : ATARI_CARDS;
}

/** withProgram: only computers that could run it, so no Amiga for a PRG and nothing else for a disk of the Amiga or the Atari. Without one no console. */
export function choicesFor(computer: Computer, withProgram: boolean): Choice[] {
  const { machine } = computer;
  const info = MACHINES[machine];
  const ram = expansionsOf(computer);
  const machines = (Object.keys(MACHINES) as MachineKind[]).filter((m) => (withProgram ? exchange(m, machine) : !MACHINES[m].console));
  const all: (Choice | false | undefined)[] = [
    { key: 'machine', values: machines, required: true },
    info.models && { key: 'model', values: info.models, required: true },
    !info.fixedVideo && { key: 'video', values: ['pal', 'ntsc'] },
    info.sid && { key: 'sid', values: ['6581', '8580'] },
    ...(machine === 'amiga' ? [
      { key: 'cpu', values: ['68000', '68010', '68020', '68030', '68040', '68060'] },
      { key: 'fpu', values: ['none', '68881', '68882', 'internal'] },
      // The larger ones always run as fast as the host allows.
      /^680[012]0$/.test(cpuOfAmiga(computer)) && { key: 'cpuClock', values: [7, 14, 28, 35, 43, 57] },
      { key: 'chipRam', values: [512, 1024, 1536, 2048] },
      { key: 'slowRam', values: [0, 512, 1024, 1536, 1792] },
    ] as (Choice | false)[] : []),
    ram && { key: 'ramExpansion', values: ram },
    machine === 'amiga' && canZorro3(computer) && { key: 'zorro3Ram', values: [16384, 32768, 65536, 131072] },
  ];
  return all.filter((c): c is Choice => Boolean(c));
}

/** Without what the computer does not have, for example after another one was chosen. */
export function fitting(computer: Computer, withProgram: boolean): Computer {
  const out: Emulation = { ...computer };
  for (const key of CHOICE_KEYS) {
    const choice = choicesFor(out as Computer, withProgram).find((c) => c.key === key);
    if (out[key] !== undefined && !choice?.values.includes(out[key]!)) delete out[key];
    if (choice?.required) (out as Record<string, unknown>)[key] ??= choice.values[0];
  }
  if (out.machine !== 'c128') delete out.columns;
  if (out.machine !== 'atari') delete out.disks;
  if (out.joystick && !MACHINES[out.machine!].ports.includes(out.joystick)) delete out.joystick;
  if (out.roms) {
    const roles = romRoles(out as Computer);
    out.roms = Object.fromEntries(Object.entries(out.roms).filter(([role]) => role in roles));
    if (!Object.keys(out.roms).length || out.machine !== computer.machine) delete out.roms;
  }
  return out as Computer;
}
