// ROMs of the user for a single program: the entry "roms" of its retro.json.
import * as fs from 'fs';
import * as path from 'path';
import { machineName, type Computer } from './core/libretro/machines';
import { romRoles } from './core/libretro/romRoles';
import { t } from './l10n';
import { ATARI_ROMS, ROMS, systemPath } from './roms';

/** Names by which the cores take a file that they do not know. */
const UNKNOWN = ['atariosb.rom', 'atarixl.rom', 'ataribas.rom', 'kickstart.rom'];

/** For LibretroOptions.system, to be added to the installed ones: the same names with other content. */
export function customRoms(computer: Computer): Record<string, Uint8Array> {
  const system: Record<string, Uint8Array> = {};
  const roles = romRoles(computer);
  for (const [name, file] of Object.entries(computer.roms ?? {})) {
    const role = roles[name];
    if (!role) throw new Error(t('"{0}" does not exist for the {1}.', `roms: ${name}`, machineName(computer)));
    const data = readRom(file, role.sizes);
    // All variants, because the core chooses one by model and television standard.
    const names = computer.machine === 'amiga' || computer.machine === 'atari' ? [...Object.keys(ATARI_ROMS), ...UNKNOWN] : Object.keys(ROMS);
    for (const n of names) if (role.files.test(n)) system[systemPath(computer.machine, n)] = data;
  }
  return system;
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
