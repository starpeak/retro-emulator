// KickAssembler and the Amiga tools without VS Code, to build the examples: npm run install:tools
// The same downloads as the commands "Install …" of the extension; what is there stays. For the Amiga only where there is a package.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const { install, installedBin, installKickAss, KICKASS, KICKASS_PACKAGE, PACKAGES, STORAGE } = createRequire(import.meta.url)('../out/toolchain');
const { signal } = new AbortController();
/** A server may be busy and answer with a page instead of the file: the checksum notices, and a little later it works. */
async function patiently(job) {
  for (let left = 2; ; left--) {
    try { return await job(); } catch (e) {
      if (!left) throw e;
      console.log(`${e.message} Next attempt in 20 seconds.`);
      await new Promise((r) => setTimeout(r, 20_000));
    }
  }
}
if (!existsSync(KICKASS)) await patiently(() => installKickAss(STORAGE, KICKASS_PACKAGE, signal, () => {}));
const pack = PACKAGES[`${process.platform}-${process.arch}`];
if (pack && !installedBin(STORAGE)) await patiently(() => install(STORAGE, pack, signal, () => {}));
console.log(`KickAssembler: ${KICKASS}\nAmiga tools: ${installedBin(STORAGE) ?? 'no package for this system'}`);
