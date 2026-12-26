// The Commodore ROMs for the tests, as the command "Install Commodore ROMs" of the extension: npm run install:roms [-- folder]
// Without a folder they are downloaded from the VICE project. They are under copyright; use them only if you may.
// Those of the Atari are optional: npm run install:roms -- atari [folder]
import { createRequire } from 'node:module';
import { patiently } from './patiently.mjs';

const { copyAtariRoms, copyRoms, downloadAtariRoms, downloadRoms, romFolder } = createRequire(import.meta.url)('../out/roms');
const atari = process.argv[2] === 'atari';
const folder = process.argv[atari ? 3 : 2];
if (atari) {
  if (!folder) await patiently(() => downloadAtariRoms(new AbortController().signal, () => {}));
  else if (!(await copyAtariRoms(folder)).length) { console.error('No known Atari ROMs there'); process.exit(1); }
} else if (folder) {
  const missing = await copyRoms(folder);
  if (missing.length) { console.error(`Missing:\n${missing.join('\n')}`); process.exit(1); }
} else await patiently(() => downloadRoms(new AbortController().signal, () => {}));
console.log(`ROMs installed in ${romFolder()}`);
