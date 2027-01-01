// Programs for the Z80: the built-in assembler, its messages and debug data, which source belongs to which program. Run: node test/z80.cjs
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { planFor, problemsIn, needsBuild } = require('../out/build');
const { programFor } = require('../out/manifest');
const { findSymbolFile, loadSymbols } = require('../out/debug/symbols');
const { programEntry } = require('../out/debug/DebugSession');
const { Machine } = require('../out/headless/Machine');
const { nodeCores } = require('../out/headless/nodeCores');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 're z80-')); // with a space, as in many folders of users
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
let count = 0;
/** A folder with these files. */
const project = (files) => {
  const folder = path.join(root, `p${++count}`);
  fs.mkdirSync(folder);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(folder, name), typeof text === 'string' ? text : JSON.stringify(text));
  return (name) => path.join(folder, name);
};
const build = (plan) => plan.run(undefined, new AbortController().signal, () => {});
const SPECTRUM = { machine: 'spectrum' };
const CODE = 'speed equ 3\n org $9000\ntable: dw 1,2\nmain: ld a,speed\n.loop: inc a : jr .loop\n include "more.inc"\n';
const MORE = 'other: ld hl,(table)\n ret\n';

(async () => {
  await test('Without anything about the format: a snapshot that begins at main, with lines, labels and values', async () => {
    const at = project({ 'retro.json': { ...SPECTRUM, program: 'game.sna' }, 'game.asm': CODE, 'more.inc': MORE });
    assert.equal(programFor(at('game.asm')), at('game.sna'));
    const plan = planFor(at('retro.json'));
    assert.deepEqual(await build(plan), { code: 0, output: '' });
    assert.equal(needsBuild(plan), false);
    assert.equal(programEntry('game.sna', fs.readFileSync(at('game.sna'))), 0x9004);
    const symbols = loadSymbols(findSymbolFile(at('game.sna')));
    assert.equal(symbols.cpu.name, 'Z80');
    assert.deepEqual(['table', 'main', 'main.loop', 'other'].map((n) => symbols.labels.get(n)), [0x9000, 0x9004, 0x9006, 0x9009]);
    assert.equal(symbols.constants.get('speed'), 3);
    // Two instructions in one line, and a file that is included.
    assert.deepEqual([0x9005, 0x9006, 0x9008, 0x900a].map((a) => { const r = symbols.lineAt(a); return [path.basename(r.file), r.line]; }), [['game.asm', 4], ['game.asm', 5], ['game.asm', 5], ['more.inc', 1]]);
    assert.equal(symbols.lineAt(0x9001), undefined, 'data has no line');
    assert.deepEqual(symbols.addressesFor(at('more.inc'), 1), { line: 1, addrs: [0x9009] });
  });

  await test('Tape for the 128K, stop at the beginning and at a line', async () => {
    const at = project({ 'retro.json': { ...SPECTRUM, model: '128K', program: 'game.tap' }, 'game.asm': CODE.replace('main:', 'begin:').replace('$9000', '$9000 ; here'), 'more.inc': MORE });
    assert.equal((await build(planFor(at('retro.json')))).code, 0);
    const line = (m) => ({ list: m.symbols.addressesFor(at('game.asm'), 5).addrs.slice(0, 1).map((addr) => ({ addr })), data: [] });
    const { machine, result } = await Machine.start(nodeCores, { program: at('retro.json'), breakpoints: line });
    assert.equal(result.stop, 'breakpoint');
    assert.match(machine.symbols.place(machine.state().registers.pc), /game\.asm:5/);
    const sna = project({ 'a.asm': ' device zxspectrum48\n org $8000\nstart: nop\n jr start\n savesna "x.sna",start\n' });
    assert.equal(programFor(sna('a.asm')), sna('x.sna'), 'the source names it');
    assert.equal((await build(planFor(sna('x.sna')))).code, 0);
    const entry = await Machine.start(nodeCores, { program: sna('x.sna'), entry: true });
    assert.equal(entry.result.stop, 'entry');
    assert.equal(entry.machine.state().registers.pc, 0x8000);
  });

  await test('Mistakes with file and line, also in an included file; the program stays as it was', async () => {
    const at = project({ 'retro.json': { ...SPECTRUM, program: 'game.sna' }, 'game.asm': CODE, 'more.inc': ' nop\n lad a,3\n' });
    fs.writeFileSync(at('game.sna'), 'old');
    const { code, output } = await build(planFor(at('retro.json')));
    assert.notEqual(code, 0);
    const [first] = problemsIn(output, at(''));
    assert.deepEqual([fs.realpathSync(first.file), first.line, first.severity], [fs.realpathSync(at('more.inc')), 2, 'error']);
    assert.match(first.message, /Unrecognized instruction/);
    assert.equal(fs.readFileSync(at('game.sna'), 'utf8'), 'old');
    assert.ok(!fs.existsSync(at('game.sld')));
    const own = project({ 'a.asm': ' device zxspectrum48\n org $8000\nstart: nope\n savesna "x.sna",start\n' });
    assert.notEqual((await build(planFor(own('x.sna')))).code, 0);
    assert.ok(!fs.existsSync(own('x.sna')), 'would count as built');
  });

  await test('C128: a PRG that BASIC can start, with a start by the 8502', async () => {
    const at = project({ 'retro.json': { machine: 'c128', program: 'game.prg' }, 'game.asm': ' ld hl,$3000\nmain: inc (hl)\n jr main\n' });
    assert.equal(programFor(at('game.asm')), at('game.prg'));
    assert.deepEqual(await build(planFor(at('retro.json'))), { code: 0, output: '' });
    const prg = fs.readFileSync(at('game.prg'));
    assert.deepEqual([prg.readUInt16LE(0), prg.length, programEntry('game.prg', prg)], [0x1c01, 2 + 0x1c46 - 0x1c01, 7181]);
    assert.equal(loadSymbols(findSymbolFile(at('game.prg'))).start, 0x1c43, 'main');
    const { machine: m, result } = await Machine.start(nodeCores, { program: at('retro.json'), entry: true });
    assert.equal(result.stop, 'entry');
    assert.deepEqual([m.cpu.name, m.state().registers.pc], ['Z80', 0x1c43]);

    // Several parts, the first one behind the second one.
    const parts = project({ 'retro.json': { machine: 'c128', program: 'a.prg' }, 'a.asm': ' org $3000\n ld a,(two)\n ret\n org $2000\ntwo: db 7\n' });
    assert.equal((await build(planFor(parts('retro.json')))).code, 0);
    const a = fs.readFileSync(parts('a.prg'));
    assert.deepEqual([a.length, a[2 + 0x2000 - 0x1c01], a[2 + 0x3000 - 0x1c01]], [2 + 0x3004 - 0x1c01, 7, 0x3a]);

    const low = project({ 'retro.json': { machine: 'c128', program: 'a.prg' }, 'a.asm': ' org $1c10\n ld a,1\n ret\n' });
    const { code, output } = await build(planFor(low('retro.json')));
    assert.equal(code, 1);
    assert.match(problemsIn(output, low(''))[0].message, /begins at \$1c10, but .* up to \$1c40/);
    assert.ok(!fs.existsSync(low('a.prg')));

    // A source for the 8502 is not ours, and one that writes its program itself stays as it is.
    const other = project({ 'retro.json': { machine: 'c128', program: 'a.prg' }, 'a.asm': '* = $1c01\nloop: ldx #0\n jmp loop\n' });
    assert.notEqual(planFor(other('retro.json'))?.assembler, 'sjasmplus');
    const own = project({ 'retro.json': { machine: 'c128' }, 'a.asm': ' device noslot64k\n org $1c01\n dw 1\n ld a,1\n savebin "own.prg",$1c01,4\n' });
    assert.equal(programFor(own('a.asm')), own('own.prg'));
    assert.equal((await build(planFor(own('own.prg')))).code, 0);
    assert.equal(fs.statSync(own('own.prg')).size, 4);
  });

  await test('Windows: a project in a folder of the network, with a file from a drive', async () => {
    const drive = project({ 'retro.json': { ...SPECTRUM, program: 'game.sna' }, 'game.asm': CODE, 'more.inc': MORE });
    const share = (file) => `\\\\localhost\\${file[0]}$${file.slice(2)}`;
    if (process.platform !== 'win32' || !fs.existsSync(share(drive('game.asm')))) { console.log('  skipped: only on Windows with access to its own drives'); return; }
    const at = (name) => share(drive(name));
    assert.deepEqual(await build(planFor(at('retro.json'))), { code: 0, output: '' });
    assert.equal(loadSymbols(findSymbolFile(at('game.sna'))).lineAt(0x900a).file, at('more.inc'));
    fs.writeFileSync(at('game.asm'), ` include "${drive('more.inc').replace(/\\/g, '/')}"\n lad a,3\n`);
    const { code, output } = await build(planFor(at('retro.json')));
    assert.notEqual(code, 0);
    // The file from the drive needs a label that is missing here.
    assert.deepEqual(problemsIn(output, at('')).map((p) => [p.file, p.line]), [[drive('more.inc'), 1], [at('game.asm'), 2]]);
  });

  await test('Only sources for a Z80 are ours, and a build of the user goes first', () => {
    const at = project({ 'c64.asm': '* = $1000\n rts\n', 'c64.sna': '' });
    assert.equal(programFor(at('c64.asm')), undefined);
    assert.equal(planFor(at('c64.sna')), undefined);
    const own = project({ 'retro.json': { ...SPECTRUM, program: 'a.sna', build: 'make' }, 'a.asm': CODE });
    assert.equal(planFor(own('retro.json')).command, 'make');
    const amiga = project({ 'retro.json': { machine: 'amiga', program: 'a' }, 'a.asm': ' device zxspectrum48\n' });
    assert.equal(programFor(amiga('a.asm')), amiga('a'));
  });
})().catch((e) => { console.error(e); process.exit(1); });
