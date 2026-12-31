// Debugger in the real VS Code: separate instance with an empty profile, briefly opens a window.
// Run: npm run test:vscode
//   CODE=/path/to/the/program of VS Code; without it the installed one on macOS, otherwise a download into .vscode-test (VERSION=1.102.0 for that one).
// One run at a time, and leave the window alone: some steps need the keyboard focus, which only one window has.
// ONLY='Debug a test' runs only the steps whose name matches.
// EXTENSION=folder tests an unpacked package instead of this folder, with the cores from the packs next to it.
// LOCALE=de PROFILE=DIR runs it in another language; DIR/user and DIR/ext need the language pack (registered by a first start, so run it twice).
import { downloadAndUnzipVSCode } from '@vscode/test-electron';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const LIMIT = 10 * 60_000;
const root = join(fileURLToPath(import.meta.url), '..', '..', '..');
const { CODE, VERSION, ONLY, LOCALE = 'en', EXTENSION = root } = process.env;
// Short: the socket of VS Code is in the profile, and its path may have 103 characters.
const temporary = (name) => mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', name));

function installed() {
  const folder = '/Applications/Visual Studio Code.app/Contents/MacOS';
  return !VERSION && existsSync(folder) ? join(folder, readdirSync(folder)[0]) : undefined;
}

const code = CODE ?? installed() ?? await downloadAndUnzipVSCode({ version: VERSION ?? 'stable', cachePath: join(root, '.vscode-test') });
const profile = process.env.PROFILE ?? temporary('re-vscode.');
// A copy of the examples, so that runs do not disturb each other. VS Code writes the letter of a drive small.
const work = realpathSync.native(temporary('re-examples.')).replace(/^[A-Z]:/, (d) => d.toLowerCase());
const examples = join(work, 'examples');
cpSync(join(root, 'examples'), examples, { recursive: true, preserveTimestamps: true });
// KickAssembler names a source with its full path, on the computer that has built the program.
for (const f of readdirSync(examples, { recursive: true }).filter((n) => n.endsWith('.dbg'))) {
  const file = join(examples, f), { atime, mtime } = statSync(file), text = readFileSync(file, 'latin1');
  writeFileSync(file, text.replace(/^(\s*\d+,)[^,\r\n]*[\\/]examples[\\/]/gm, (_, id) => `${id}${examples}/`), 'latin1');
  utimesSync(file, atime, mtime);
}

const env = { ...process.env, RETRO_EXAMPLES: examples };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(code, [
  join(examples, 'c64', 'demo-asm'), `--extensionDevelopmentPath=${EXTENSION}`, `--extensionTestsPath=${join(root, 'test', 'vscode', 'debugger.cjs')}`,
  `--user-data-dir=${join(profile, 'user')}`, `--extensions-dir=${join(profile, 'ext')}`, '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes',
  '--disable-updates', '--disable-telemetry', '--locale', LOCALE,
  // Computers for tests have neither a user for the sandbox nor somebody who clicks before there is sound.
  ...(process.env.CI ? ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] : []),
], { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: LIMIT });
let log = '';
for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (d) => { log += d; });
const result = await new Promise((resolve) => {
  child.on('error', (e) => { log += `FAIL ${e.message}\n`; resolve(1); });
  child.on('close', (status, signal) => resolve(status ?? signal));
});
writeFileSync(join(profile, 'log'), log);
rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
const lines = log.split(/\r?\n/).filter((l) => /^(ok|FAIL| {2}\S| {4}at .*debugger\.cjs)/.test(l));
console.log(lines.join('\n'));
const none = !lines.some((l) => l.startsWith('ok'));
if (none) console.log(`No step has run${ONLY ? ` for ${ONLY}` : ''}. The end of the log:\n${log.slice(-4000)}`);
console.log(`Exit ${result}, log: ${join(profile, 'log')}`);
process.exit(result === 0 && !none ? 0 : 1);
