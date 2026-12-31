// The extension and those with the cores as .vsix; needs the compiled out/. Usage: node scripts/package.mjs [folder for the result]
// packs/packs.json only has what differs: names and cores come from the code, the rest from the package.json of the extension.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const target = resolve(process.argv[2] ?? root);
const json = (file) => JSON.parse(readFileSync(join(root, file), 'utf8'));
const { coresOf, INTERFACE, packId, packName } = createRequire(import.meta.url)('../out/packs.js');
const base = json('package.json');
const { version, publisher, repository, bugs, galleryBanner, preview, engines } = base;
const baseId = `${publisher}.${base.name}`;
mkdirSync(target, { recursive: true });
for (const f of ['sjasmplus.js', 'sjasmplus.wasm', 'sjasmplus-LICENSE.md']) if (!existsSync(join(root, 'media/tools', f))) throw new Error(`media/tools/${f} is missing: sh wasm/build.sh sjasmplus`);

function vsce(folder, name) {
  const file = join(target, `${name}-${version}.vsix`);
  const { status, stderr, error } = spawnSync('npx', ['--yes', '@vscode/vsce', 'package', '--out', file], { cwd: folder, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8', shell: process.platform === 'win32' });
  if (status !== 0 || /LICENSE.*not found/.test(stderr)) throw error ?? new Error(stderr); // the GPL has to be in there
  console.log(file);
}

vsce(root, base.name);
for (const [pack, { what, emulator, roms, license, licenseFile = 'LICENSE', keywords }] of Object.entries(json('packs/packs.json'))) {
  const folder = mkdtempSync(join(tmpdir(), 're-pack-'));
  try {
    const name = packId(pack).slice(publisher.length + 1);
    const cores = coresOf(pack);
    writeFileSync(join(folder, 'package.json'), JSON.stringify({
      name, displayName: packName(pack), description: `${what} for the extension ${base.displayName}, by ${emulator}`,
      version, publisher, license, repository, bugs, icon: 'icon.png', galleryBanner, preview, keywords: ['emulator', 'retro', ...keywords], categories: ['Other'], engines,
      extensionDependencies: [baseId], files: ['cores', 'icon.png', 'COPYING.md', 'LICENSE'], retroEmulator: { interface: INTERFACE, cores },
    }, null, 2));
    writeFileSync(join(folder, 'README.md'), `# ${packName(pack)}

${what} for [${base.displayName}](https://marketplace.visualstudio.com/items?itemName=${baseId}), which brings the emulator tab, debugger,
tests and MCP server. This extension only has the emulation itself: ${emulator} as WebAssembly.

${roms}

Licenses: see [COPYING.md](COPYING.md). The source is in the [repository](${repository.url.replace(/\.git$/, '')}).
`);
    mkdirSync(join(folder, 'cores'));
    const files = [[licenseFile, 'LICENSE'], ['COPYING.md', 'COPYING.md'], ['media/icon/icon.png', 'icon.png'], ...cores.flatMap((c) => ['js', 'wasm'].map((end) => [`media/cores/${c}.${end}`, `cores/${c}.${end}`]))];
    for (const [from, to] of files) copyFileSync(join(root, from), join(folder, to));
    vsce(folder, name);
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
