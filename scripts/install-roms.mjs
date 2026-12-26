// The Commodore ROMs for the tests, as the command "Install Commodore ROMs" of the extension: npm run install:roms [-- folder]
// Without a folder they are downloaded from the VICE project. They are under copyright; use them only if you may.
import { createRequire } from 'node:module';
import { patiently } from './patiently.mjs';

const { copyRoms, downloadRoms, romFolder } = createRequire(import.meta.url)('../out/roms');
const [folder] = process.argv.slice(2);
if (folder) {
  const missing = await copyRoms(folder);
  if (missing.length) { console.error(`Missing:\n${missing.join('\n')}`); process.exit(1); }
} else await patiently(() => downloadRoms(new AbortController().signal, () => {}));
console.log(`ROMs installed in ${romFolder()}`);
