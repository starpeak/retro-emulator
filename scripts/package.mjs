// The extension and those with the cores as .vsix. Usage: node scripts/package.mjs [folder for the result]
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const target = resolve(process.argv[2] ?? root);
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
mkdirSync(target, { recursive: true });
const vsce = (cwd, name) => execFileSync('npx', ['--yes', '@vscode/vsce', 'package', '--out', join(target, `${name}-${version}.vsix`)], { cwd, stdio: ['ignore', 'ignore', 'inherit'], shell: process.platform === 'win32' });

vsce(root, 'retro-emulator');
for (const pack of readdirSync(join(root, 'packs'))) {
  const work = mkdtempSync(join(tmpdir(), 're-pack-'));
  try {
    cpSync(join(root, 'packs', pack), work, { recursive: true });
    const manifest = JSON.parse(readFileSync(join(work, 'package.json'), 'utf8'));
    writeFileSync(join(work, 'package.json'), `${JSON.stringify({ ...manifest, version }, null, 2)}\n`);
    for (const [from, to] of [['LICENSE', 'LICENSE'], ['COPYING.md', 'COPYING.md'], ['media/icon/icon.png', 'icon.png']]) if (!existsSync(join(work, to))) copyFileSync(join(root, from), join(work, to));
    mkdirSync(join(work, 'cores'));
    for (const core of manifest.retroEmulator.cores) for (const end of ['js', 'wasm']) copyFileSync(join(root, 'media', 'cores', `${core}.${end}`), join(work, 'cores', `${core}.${end}`));
    vsce(work, manifest.name);
  } finally { rmSync(work, { recursive: true, force: true }); }
}
for (const f of readdirSync(target).filter((n) => n.endsWith(`-${version}.vsix`))) console.log(join(target, f));
if (!existsSync(join(target, `retro-emulator-${version}.vsix`))) process.exit(1);
