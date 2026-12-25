// The cores for Node: tests, command line, MCP server.
import * as path from 'path';
import type { CoreFactory } from '../core/libretro/LibretroCore';
import { CORE_FILES, type Cores } from '../core/libretro/machines';

export const nodeCores: Cores = (machine) => require(path.resolve(__dirname, '..', '..', 'media', 'cores', `${CORE_FILES[machine]}.js`)) as CoreFactory;
