// Builds the examples whose programs are missing or older than their sources: node scripts/build-examples.mjs [--all]
// The programs are not in git. Needs KickAssembler with Java, and gcc and vasm for the Amiga: the commands "Install …" of the
// extension fetch them. After npm run compile.
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { needsBuild, planFor } = require('../out/build');
const { installedBin, STORAGE } = require('../out/toolchain');
const all = process.argv.includes('--all');

const manifests = readdirSync(join(root, 'examples'), { recursive: true }).filter((f) => /(^|[\\/])retro\.json$/.test(f)).sort();
const results = await Promise.all(manifests.map(async (f) => {
  const plan = planFor(join(root, 'examples', f));
  const name = relative(root, dirname(join(root, 'examples', f)));
  if (!plan) return `${name}: no way to build it`;
  if (!all && !needsBuild(plan)) return undefined;
  const { code, output } = await plan.run(installedBin(STORAGE), new AbortController().signal, () => {});
  if (code !== 0) return `${name}: ${plan.command ?? 'BASIC'}\n${output}`;
  console.log(`built ${name}`);
  return undefined;
}));
const failed = results.filter((r) => r);
if (failed.length) { console.error(failed.join('\n')); process.exit(1); }
