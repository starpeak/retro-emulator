// The cores for Node: tests, command line, MCP server.
import * as path from 'path';
import type { CoreFactory } from '../core/libretro/LibretroCore';
import { MACHINES, type Cores } from '../core/libretro/machines';

export const nodeCores: Cores = (machine) => require(path.resolve(__dirname, '..', '..', 'media', 'cores', `${MACHINES[machine].core}.js`)) as CoreFactory;
