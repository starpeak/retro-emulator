// KickAssembler and the Amiga tools without VS Code, to build the examples: npm run install:tools
// The same downloads as the commands "Install …" of the extension; what is there stays. For the Amiga only where there is a package.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { patiently } from './patiently.mjs';

const { install, installedBin, installKickAss, KICKASS, KICKASS_PACKAGE, PACKAGES, STORAGE } = createRequire(import.meta.url)('../out/toolchain');
const { signal } = new AbortController();
if (!existsSync(KICKASS)) await patiently(() => installKickAss(STORAGE, KICKASS_PACKAGE, signal, () => {}));
const pack = PACKAGES[`${process.platform}-${process.arch}`];
if (pack && !installedBin(STORAGE)) await patiently(() => install(STORAGE, pack, signal, () => {}));
console.log(`KickAssembler: ${KICKASS}\nAmiga tools: ${installedBin(STORAGE) ?? 'no package for this system'}`);
