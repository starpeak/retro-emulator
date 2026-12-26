// The cores for Node: tests, command line, MCP server. Those of VICE get the installed ROMs.
import * as path from 'path';
import { writeSystem, type CoreFactory } from '../core/libretro/LibretroCore';
import { MACHINES, type Cores } from '../core/libretro/machines';
import { missingMessage, romsFor } from '../roms';

export const nodeCores: Cores = (machine) => {
  const roms = romsFor(machine);
  if (!roms) throw new Error(missingMessage(machine));
  const create = require(path.resolve(__dirname, '..', '..', 'media', 'cores', `${MACHINES[machine].core}.js`)) as CoreFactory;
  return async (options) => {
    const module = await create(options);
    writeSystem(module, roms);
    return module;
  };
};
