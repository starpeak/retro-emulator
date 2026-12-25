#!/usr/bin/env node
// Runs the test files in a process of its own: for the test explorer (--json) and for the command line.
//   node out/test/cli.js [--json] [--name "test"]... [--configuration NAME] file.c64test...
// Exit code 0: all passed, 1: failures, 2: wrong call.
import * as fs from 'fs';
import { nodeCores } from '../headless/nodeCores';
import { setBundle } from '../l10n';
import { runTestFile, type TestEvent } from './runner';

// VS Code passes the translation of its display language.
if (process.env.RETRO_EMULATOR_L10N) setBundle(JSON.parse(fs.readFileSync(process.env.RETRO_EMULATOR_L10N, 'utf8')));

const files: string[] = [];
const names: string[] = [];
let json = false;
let configuration: string | undefined;
const args = process.argv.slice(2);
while (args.length) {
  const a = args.shift()!;
  if (a === '--json') json = true;
  else if (a === '--name' && args.length) names.push(args.shift()!);
  else if (a === '--configuration' && args.length) configuration = args.shift()!;
  else if (a.startsWith('--')) { files.length = 0; break; }
  else files.push(a);
}
if (!files.length) {
  console.error('Usage: node out/test/cli.js [--json] [--name "test"]... [--configuration NAME] file.c64test...');
  process.exit(2);
}

const write = (s: string) => fs.writeSync(1, s + '\n'); // synchronous: nothing is lost when the process ends
console.log = console.error; // stdout belongs to the results

let passed = 0;
let failed = 0;

const label = (e: { name: string; configuration?: string }) => (e.configuration === undefined ? e.name : `${e.name} [${e.configuration}]`);

function print(file: string, e: TestEvent): void {
  if (e.event === 'passed') write(`ok    ${label(e)} (${e.ms} ms)`);
  else if (e.event === 'failed') write([`FAIL  ${label(e)}`, `${file}:${e.line}: ${e.message}`, ...(e.expected ? [`expected ${e.expected}`] : []), e.state].join('\n').replace(/\n/g, '\n      '));
  else if (e.event === 'error') write(`ERROR ${file}${e.line ? `:${e.line}` : ''}: ${e.message}`);
  else if (e.event === 'note') write(`note  ${e.message}`);
}

void (async () => {
  for (const file of files) {
    if (!json) write(file);
    await runTestFile(nodeCores, file, names.length ? names : undefined, (e) => {
      if (e.event === 'passed') passed++;
      if (e.event === 'failed' || e.event === 'error') failed++;
      if (json) write(JSON.stringify({ file, ...e })); else print(file, e);
    }, configuration);
  }
  if (!json) write(`${passed} passed, ${failed} failed`);
  // A name that matches nothing must not look like success.
  process.exit(failed || !passed ? 1 : 0);
})();
