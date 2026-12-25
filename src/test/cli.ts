#!/usr/bin/env node
// Runs C64 tests in a process of its own: for the test explorer (--json) and for the command line.
//   node out/test/cli.js [--json] [--name "test"]... file.c64test...
// Exit code 0: all passed, 1: failures, 2: wrong call.
import * as fs from 'fs';
import * as path from 'path';
import type { CoreFactory } from '../core/libretro/LibretroCore';
import { setBundle } from '../l10n';
import { runTestFile, type TestEvent } from './runner';

// VS Code passes the translation of its display language.
if (process.env.RETRO_EMULATOR_L10N) setBundle(JSON.parse(fs.readFileSync(process.env.RETRO_EMULATOR_L10N, 'utf8')));

const files: string[] = [];
const names: string[] = [];
let json = false;
const args = process.argv.slice(2);
while (args.length) {
  const a = args.shift()!;
  if (a === '--json') json = true;
  else if (a === '--name' && args.length) names.push(args.shift()!);
  else if (a.startsWith('--')) { files.length = 0; break; }
  else files.push(a);
}
if (!files.length) {
  console.error('Usage: node out/test/cli.js [--json] [--name "test"]... file.c64test...');
  process.exit(2);
}

const write = (s: string) => fs.writeSync(1, s + '\n'); // synchronous: nothing is lost when the process ends
console.log = console.error; // stdout belongs to the results

const factory: CoreFactory = (opts) => (require(path.resolve(__dirname, '..', '..', 'media', 'cores', 'vice_x64sc.js')) as CoreFactory)(opts);
let passed = 0;
let failed = 0;

function print(file: string, e: TestEvent): void {
  if (e.event === 'passed') write(`ok    ${e.name} (${e.ms} ms)`);
  else if (e.event === 'failed') write([`FAIL  ${e.name}`, `${file}:${e.line}: ${e.message}`, ...(e.expected ? [`expected ${e.expected}`] : []), e.state].join('\n').replace(/\n/g, '\n      '));
  else if (e.event === 'error') write(`ERROR ${file}${e.line ? `:${e.line}` : ''}: ${e.message}`);
  else if (e.event === 'note') write(`note  ${e.message}`);
}

void (async () => {
  for (const file of files) {
    if (!json) write(file);
    await runTestFile(factory, file, names.length ? names : undefined, (e) => {
      if (e.event === 'passed') passed++;
      if (e.event === 'failed' || e.event === 'error') failed++;
      if (json) write(JSON.stringify({ file, ...e })); else print(file, e);
    });
  }
  if (!json) write(`${passed} passed, ${failed} failed`);
  // A name that matches nothing must not look like success.
  process.exit(failed || !passed ? 1 : 0);
})();
