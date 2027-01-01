// Files of the user that a computer starts with: ROMs, and the disks in its other drives.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { familyOf, machineName, type Computer } from './core/libretro/machines';
import { romRoles } from './core/libretro/romRoles';
import { t } from './l10n';
import { ATARI_ROMS, ROMS, systemPath } from './roms';

/** Names by which the cores take a file that they do not know. */
const UNKNOWN = ['atariosb.rom', 'atarixl.rom', 'ataribas.rom', 'atari5200.rom', '7800 BIOS (U).rom', '7800 BIOS (E).rom', 'kickstart.rom'];

/** For LibretroOptions.system, to be added to the installed ones: the same names with other content. */
export function customRoms(computer: Computer): Record<string, Uint8Array> {
  const system: Record<string, Uint8Array> = {};
  const roles = romRoles(computer);
  for (const [name, file] of Object.entries(computer.roms ?? {})) {
    const role = roles[name];
    if (!role) throw new Error(t('"{0}" does not exist for the {1}.', `roms: ${name}`, machineName(computer)));
    const data = readRom(file, role.sizes);
    // All variants, because the core chooses one by model and television standard.
    const names = familyOf(computer.machine) !== 'commodore' ? [...Object.keys(ATARI_ROMS), ...UNKNOWN] : Object.keys(ROMS);
    for (const n of names) if (role.files.test(n)) system[systemPath(computer.machine, n)] = data;
  }
  return system;
}

/** Where the core finds the disks of the other drives, among the files of LibretroOptions.system: disks/2.atr */
export const DISKS = 'disks/';

/** All files that the entries of a computer name, for LibretroOptions.system. */
export function ownFiles(computer: Computer): Record<string, Uint8Array> {
  const files = customRoms(computer);
  (computer.disks ?? []).forEach((file, i) => {
    try {
      files[`${DISKS}${i + 2}${path.extname(file).toLowerCase()}`] = new Uint8Array(fs.readFileSync(file));
    } catch (e) { throw new Error(t('The disk {0} cannot be read: {1}', path.basename(file), (e as Error).message)); }
  });
  return files;
}

export const withHome = (file: string): string => file.trim().replace(/^~(?=[/\\]|$)/, os.homedir());

/** ROMs for computers without a program, by the name of the computer: the models have different ones. */
export type OwnRoms = Record<string, Record<string, string>>;

/** The computer with its own ones instead of those that it may have from a program. */
export function withOwnRoms(computer: Computer, all: OwnRoms): Computer {
  const { roms: _, ...plain } = computer;
  const own = Object.entries(all[machineName(computer)] ?? {});
  return own.length ? { ...plain, roms: Object.fromEntries(own.map(([role, file]) => [role, withHome(String(file))])) } : plain;
}

/** For processes without the settings of VS Code: RETRO_EMULATOR_OWN_ROMS has the same text as retroEmulator.ownRoms. */
export function ownRomsFromEnvironment(): OwnRoms {
  const text = process.env.RETRO_EMULATOR_OWN_ROMS;
  if (!text) return {};
  let all: unknown;
  try { all = JSON.parse(text); } catch { /* the same message */ }
  if (typeof all !== 'object' || all === null) throw new Error('RETRO_EMULATOR_OWN_ROMS has to be JSON such as {"C64": {"kernal": "/roms/jiffydos.bin"}}.');
  return all as OwnRoms;
}

/** Whether a file can be one: fails if not. */
export const checkRom = (computer: Computer, role: string, file: string): void => { readRom(file, romRoles(computer)[role].sizes); };

/** Some files begin with a load address, as programs do. */
function readRom(file: string, sizes: readonly number[]): Uint8Array {
  let data: Uint8Array;
  try {
    data = new Uint8Array(fs.readFileSync(file));
  } catch (e) { throw new Error(t('The ROM {0} cannot be read: {1}', path.basename(file), (e as Error).message)); }
  if (sizes.includes(data.length)) return data;
  if (sizes.includes(data.length - 2)) return data.slice(2);
  throw new Error(t('The ROM {0} has {1} bytes instead of {2}.', path.basename(file), data.length, sizes.join(' / ')));
}
