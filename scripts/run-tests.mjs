// All tests that run in Node, two at a time: node scripts/run-tests.mjs [name …]. Needs the cores, the ROMs and the built examples.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = join(dirname(fileURLToPath(import.meta.url)), '..', 'test');
const LIMIT = 5 * 60_000;
const HELPERS = ['debug-client', 'fake-vscode', 'webview-server'];
const wanted = process.argv.slice(2);
const names = readdirSync(folder).filter((f) => f.endsWith('.cjs')).map((f) => f.slice(0, -4)).filter((n) => !HELPERS.includes(n) && (!wanted.length || wanted.includes(n)));
if (!names.length) { console.error('No such test.'); process.exit(1); }

const run = (name) => new Promise((resolve) => {
  const from = Date.now();
  const child = spawn(process.execPath, [join(folder, `${name}.cjs`)], { stdio: ['ignore', 'pipe', 'pipe'], timeout: LIMIT });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (d) => { output += d; });
  child.on('close', (code, signal) => {
    const ok = code === 0;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} (${((Date.now() - from) / 1000).toFixed(1)} s)${signal ? `, ended by ${signal}` : ''}`);
    if (!ok) console.log(output.trimEnd().split('\n').slice(-60).map((l) => `     ${l}`).join('\n'));
    resolve(ok);
  });
});
const waiting = [...names];
let failed = 0;
await Promise.all([1, 2].map(async () => { for (let n = waiting.shift(); n; n = waiting.shift()) if (!await run(n)) failed++; }));
console.log(failed ? `${failed} of ${names.length} failed` : `All ${names.length} passed`);
process.exit(failed ? 1 : 0);
