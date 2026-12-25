// Test files for C64 programs: format, runner, command line.
'use strict';
const assert = require('assert/strict');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseTestFile } = require('../out/test/format');
const { runTestFile } = require('../out/test/runner');
const { nodeCores } = require('../out/headless/nodeCores');

const root = path.join(__dirname, '..');
const fixtures = path.join(__dirname, 'fixtures');
const cli = path.join(root, 'out', 'test', 'cli.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-runner.'));
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
const run = async (file, names) => { const events = []; await runTestFile(nodeCores, file, names, (e) => events.push(e)); return events; };
const write = (name, text) => { const f = path.join(dir, name); fs.writeFileSync(f, text); return f; };

(async () => {
  await test('Format: every step, comments, positions', () => {
    const steps = [
      ['run 5', { do: 'run', frames: 5 }],
      ['run 5 frames // comment', { do: 'run', frames: 5 }],
      ['run to a + 1 within 1 frame', { do: 'runTo', at: 'a + 1', frames: 1 }],
      ['run to demo.asm:4', { do: 'runTo', at: 'demo.asm:4', frames: 500 }],
      ['run until [a] == 3 within 20', { do: 'runUntil', condition: '[a] == 3', frames: 20 }],
      ['call sub', { do: 'call', at: 'sub', registers: [], frames: 500 }],
      ['call sub A=$05 x=lo within 9 frames', { do: 'call', at: 'sub', registers: [['a', '$05'], ['x', 'lo']], frames: 9 }],
      ['set a = 3', { do: 'setRegister', name: 'a', value: '3' }],
      ['set [t + x] = 3', { do: 'setMemory', at: 't + x', word: false, value: '3' }],
      ['set w[t] = $1234', { do: 'setMemory', at: 't', word: true, value: '$1234' }],
      ['set bytes t = $ff, 2 %11', { do: 'setBytes', at: 't', bytes: [255, 2, 3] }],
      ['type "a // \\"b\\"\\n" // c', { do: 'type', text: 'a // "b"\n' }],
      ['joystick up fire', { do: 'joystick', port: undefined, directions: ['up', 'fire'], frames: 10 }],
      ['joystick 1 left for 3 frames', { do: 'joystick', port: 1, directions: ['left'], frames: 3 }],
      ['expect [a] == 1', { do: 'expect', condition: '[a] == 1' }],
      ['expect bytes t == 1 2', { do: 'expectBytes', at: 't', bytes: [1, 2] }],
      ['expect screen contains "x"', { do: 'expectScreen', text: 'x', present: true }],
      ['expect screen lacks "x"', { do: 'expectScreen', text: 'x', present: false }],
    ];
    const f = parseTestFile(['program "my demo.prg"', 'test "all"', ...steps.map(([s]) => `  ${s}`)].join('\r\n'));
    assert.deepEqual(f.errors, []);
    assert.equal(f.program, 'my demo.prg');
    assert.deepEqual(f.tests[0].steps, steps.map(([, s], i) => ({ line: i + 3, ...s })));
  });

  await test('Format: errors with line, the rest is still read', () => {
    const f = parseTestFile('run 3\ntest "a"\n  jump x\n  set bytes a = 256\n  type abc\ntest "a"\ntest ""\n  run 1\ntest "b"\n  run 1');
    assert.deepEqual(f.errors.map((e) => [e.line, e.code]), [[1, 'program'], [1, 'outside'], [3, 'step'], [4, 'number'], [5, 'text'], [6, 'duplicate'], [7, 'name']]);
    assert.deepEqual(f.tests.map((t) => [t.name, t.line, t.steps.length]), [['a', 2, 0], ['b', 9, 1]]);
  });

  await test('Fixture: all steps against the C64', async () => {
    const events = await run(path.join(fixtures, 'demo.c64test'));
    assert.deepEqual(events.filter((e) => !['note', 'started', 'passed'].includes(e.event)), []);
    assert.equal(events.filter((e) => e.event === 'passed').length, 5);
  });

  await test('Failures: line, expected and actual value, place; the next test is unaffected', async () => {
    const file = write('fail.c64test', `program ${path.join(fixtures, 'demo.prg')}
test "value"
  run to count
  expect [counter] == 7
test "less"
  expect [counter] > 3
test "bytes"
  expect bytes counter == 1
test "screen"
  expect screen contains "nothing like that"
test "never"
  run to $c000 within 3 frames
test "until"
  run until 0 within 3 frames
test "endless"
  call loop within 3 frames
test "label"
  expect [missing] == 1
test "address"
  expect counter == 1
test "too big"
  set [counter] = 256
test "good"
  call delay
`);
    const events = await run(file);
    const failed = events.filter((e) => e.event === 'failed');
    assert.deepEqual(failed.map((e) => [e.name, e.line, e.message.split('\n')[0]]), [
      ['value', 4, '[counter] == 7: is $00 (0)'],
      ['less', 6, '[counter] > 3: is $00 (0) > $03 (3)'],
      ['bytes', 8, 'counter: is $00'],
      ['screen', 10, 'Not on the screen: nothing like that'],
      ['never', 12, '$c000 was not reached within 3 frames.'],
      ['until', 14, 'Not true within 3 frames: 0'],
      ['endless', 16, 'loop did not return within 3 frames.'],
      ['label', 18, 'Unknown: missing'],
      ['address', 20, 'counter is the address $82C. Use [counter] to read its content.'],
      ['too big', 22, '256 does not fit into a byte.'],
    ]);
    assert.deepEqual([failed[0].expected, failed[0].actual], ['$07 (7)', '$00 (0)']);
    assert.match(failed[0].state, /^PC \$081F count \(demo\.asm:19\) {2}A \$05/);
    assert.match(failed[3].message, /COMMODORE 64 BASIC/);
    assert.equal(events.at(-1).event, 'passed');
    assert.deepEqual((await run(file, ['good'])).map((e) => e.event).filter((e) => e !== 'note'), ['started', 'passed']);
  });

  await test('Files that cannot run: missing program, format error, old program', async () => {
    assert.match((await run(write('a.c64test', 'program none.prg\ntest "a"\n  run 1')))[0].message, /^Program not found: .*none\.prg$/);
    assert.deepEqual(await run(write('b.c64test', 'program none.prg\nfoo')), [{ event: 'error', line: 2, message: 'Unknown step: foo' }]);
    for (const f of ['demo.prg', 'demo.dbg', 'demo.asm']) fs.copyFileSync(path.join(fixtures, f), path.join(dir, f));
    fs.utimesSync(path.join(dir, 'demo.prg'), 1, 1);
    const events = await run(write('c.c64test', 'program demo.prg\ntest "a"\n  call count'));
    assert.match(events[0].message, /demo\.asm is newer than demo\.prg/);
    assert.equal(events.at(-1).event, 'passed');
  });

  await test('Command line: text, JSON, exit codes, translation', () => {
    const call = (args, env) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', cwd: '/', env: { ...process.env, ...env } });
    const c128 = call([path.join(root, 'examples', 'c128', 'demo-asm', 'demo.c64test')]);
    assert.match(c128.stdout, /4 passed, 0 failed/);
    const demo = call([path.join(root, 'examples', 'c64', 'demo-asm', 'demo.c64test')]);
    assert.equal(demo.status, 0, demo.stdout + demo.stderr);
    assert.match(demo.stdout, /\n12 passed, 0 failed\n$/);
    const c64c = call(['--configuration', 'C64C (SID 8580)', path.join(root, 'examples', 'c64', 'demo-asm', 'demo.c64test')]);
    assert.match(c64c.stdout, /credit line is on the screen \[C64C \(SID 8580\)\][^]*\n6 passed, 0 failed\n$/);
    const one = call(['--json', '--name', 'value', path.join(dir, 'fail.c64test')], { RETRO_EMULATOR_L10N: path.join(root, 'l10n', 'bundle.l10n.de.json') });
    assert.equal(one.status, 1);
    const events = one.stdout.trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.event !== 'note');
    assert.deepEqual(events.map((e) => e.event), ['started', 'failed']);
    assert.equal(events[1].message, '[counter] == 7: ist $00 (0)');
    assert.equal(call(['--name', 'nosuchtest', path.join(dir, 'fail.c64test')]).status, 1);
    assert.equal(call([]).status, 2);
    assert.equal(call(['--what', 'x']).status, 2);
  });
})().then(() => { fs.rmSync(dir, { recursive: true }); process.exit(0); }, (e) => { console.error(e); process.exit(1); });
