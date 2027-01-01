// Atari 400, 800, XL and XE: which one, keyboard, screen text, joystick, debugger, chips, example.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { choicesFor } = require('../out/core/libretro/choices');
const { computerFor, machineName } = require('../out/core/libretro/machines');
const { xexEntry } = require('../out/core/libretro/xex');
const { displayLines } = require('../out/debug/antic');
const { readVideo, screenRows } = require('../out/debug/screen');
const { Machine } = require('../out/headless/Machine');
const { nodeCores } = require('../out/headless/nodeCores');
const { DIRECTIONS } = require('../out/input/joystick');
const { atariRoms } = require('../out/roms');
const { runTestFile } = require('../out/test/runner');

const demo = path.join(__dirname, '..', 'examples', 'atari', 'demo-asm');
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
const text = (m) => screenRows(m.core).map((r) => r.trimEnd()).join('\n');
const boot = async (emulation) => (await Machine.start(nodeCores, { emulation: { machine: 'atari', ...emulation } })).machine;
const word = (v) => [v & 255, v >> 8];
const segment = (start, ...bytes) => [...word(start), ...word(start + bytes.length - 1), ...bytes];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-atari-'));
const originals = atariRoms();
process.env.RETRO_EMULATOR_ROMS = path.join(dir, 'roms'); // the same everywhere: with the free ones
const xex = (name, ...segments) => { const file = path.join(dir, name); fs.writeFileSync(file, Uint8Array.from([0xff, 0xff, ...segments.flat()])); return file; };
const pc = (m) => m.state().registers.pc;

(async () => {
  await test('Which machine, and where a program begins', () => {
    assert.deepEqual(['a.xex', 'A.ATR', 'a.car', 'a (atari).prg'].map((n) => computerFor(n).machine), Array(4).fill('atari'));
    assert.equal(machineName({ machine: 'atari' }), 'Atari 800XL');
    assert.deepEqual(choicesFor({ machine: 'atari' }, true)[0].values, ['atari']);
    assert.ok(!choicesFor({ machine: 'c64' }, true)[0].values.includes('atari'));
    const has = (model) => choicesFor({ machine: 'atari', model }, false).some((c) => c.key === 'ramExpansion');
    assert.deepEqual(['400', '800', '800XL', '130XE'].map(has), [true, true, true, true]);
    const file = (...s) => Uint8Array.from([0xff, 0xff, ...s.flat()]);
    assert.equal(xexEntry(file(segment(0x2000, 1, 2), segment(0x2e0, 0x34, 0x12))), 0x1234);
    assert.equal(xexEntry(file(segment(0x2e2, 0, 0x30), [0xff, 0xff], segment(0x2000, 1))), 0x2000); // an init address is no start
    assert.equal(xexEntry(file(segment(0x2e0, 0, 0x20, 0, 0x30))), 0x2000); // both at once
    assert.equal(xexEntry(Uint8Array.of(1, 8, 0, 0, 0, 0, 0)), undefined);
  });

  await test('Prompt, memory, every key, snapshot', async () => {
    for (const [model, free] of [['400', 13326], ['800', 37902], ['800XL', 37902], ['130XE', 37902]]) {
      const m = await boot({ model });
      assert.match(text(m), /Altirra 8K BASIC[^]*Ready/, model);
      assert.deepEqual([screenRows(m.core).length, screenRows(m.core)[0].length], [24, 40]);
      m.saveSnapshot('prompt');
      m.type('? fre(0)\n');
      m.run(5);
      assert.match(text(m), new RegExp(`^  ${free}$`, 'm'), model);
      const chars = '!#$%&\'()0123456789+-*/=<>?[]@:;,.^_\\|';
      m.type(`? "${chars}"\n`);
      m.run(5);
      assert.ok(text(m).split('\n').some((l) => l.trim() === chars), text(m));
      assert.throws(() => m.type('£'), /has no character/);
      m.loadSnapshot('prompt');
      m.run(2);
      assert.doesNotMatch(text(m), /FRE/);
    }
  });

  await test('Joysticks, BREAK, OPTION, SELECT and START', async () => {
    const m = await boot();
    m.type('10 ? stick(0);" ";strig(0);" ";stick(1);" ";strig(1):goto 10\nrun\n');
    const last = () => text(m).trimEnd().split('\n').at(-2).trim();
    for (const [port, direction, shown] of [[1, 'up', '14 1 15 1'], [1, 'fire', '15 0 15 1'], [2, 'left', '15 1 11 1'], [2, 'fire', '15 1 15 0']]) {
      m.joystick(port, DIRECTIONS[direction]);
      m.run(60);
      assert.equal(last(), shown);
      m.joystick(port, 0);
    }
    m.type('{BREAK}');
    m.run(5);
    assert.match(text(m), /Stopped at line 10|STOPPED AT LINE 10/i);
    m.type('new\n10 ? peek(53279):goto 10\nrun\n');
    for (const [code, value] of [[283, 3], [284, 5], [285, 6]]) {
      m.core.key(code, true);
      m.run(60);
      assert.equal(last(), String(value));
      m.core.key(code, false);
    }
  });

  await test('Television standard and more memory', async () => {
    assert.ok(Math.abs((await boot()).fps - 49.86) < 0.1);
    assert.ok(Math.abs((await boot({ video: 'ntsc' })).fps - 59.92) < 0.1);
    // Bank 5 is only there with 320 KB: PORTB bits 2, 3 and 6 choose it, bit 4 switches it on for the CPU.
    const banks = async (ramExpansion) => {
      const m = await boot({ ramExpansion });
      const put = (a, v) => m.core.writeMemory(a, Uint8Array.of(v), 'cpu');
      const get = (a) => m.core.readMemory(a, 1)[0];
      put(0x4000, 1);
      put(0xd301, 0xaf & ~0x40);
      put(0x4000, 2);
      put(0xd301, 0xff);
      return get(0x4000);
    };
    assert.deepEqual([await banks(undefined), await banks(256)], [2, 1]);
  });

  await test('Cards with memory for the 400 and 800: every bank keeps its own value', async () => {
    const TOP = 7;
    // select(x) and the address of the window: first a value into every bank, then back from there to $0600.
    const program = (name, select, page) => xex(name, segment(0x2000, 0xa2, TOP, ...select, 0x8a, 0x8d, 0, page, 0xca, 0x10, 0xf6, 0xa2, TOP, ...select, 0xad, 0, page, 0x9d, 0, 6, 0xca, 0x10, 0xf4, 0x4c, 0x1a, 0x20), segment(0x2e0, 0, 0x20));
    const axlon = program('axlon.xex', [0x8e, 0xff, 0xcf], 0x40); // stx $cfff
    const mosaic = program('mosaic.xex', [0x9d, 0xc0, 0xff], 0xc0); // sta $ffc0,x
    const values = async (file, model, ramExpansion) => {
      const { machine: m } = await Machine.start(nodeCores, { program: file, emulation: { machine: 'atari', model, ramExpansion } });
      m.run(10);
      return [...m.core.readMemory(0x600, TOP + 1)];
    };
    const each = [0, 1, 2, 3, 4, 5, 6, 7];
    for (const [file, model, size] of [[axlon, '800', 128], [axlon, '800', 4096], [axlon, '400', 512], [mosaic, '800', 80], [mosaic, '400', 144]]) assert.deepEqual(await values(file, model, size), each, `${model} ${size}`);
    assert.deepEqual(await values(axlon, '800', undefined), Array(8).fill(0), 'without a card always the same memory');
    const m = await boot({ model: '400', ramExpansion: 32 });
    m.type('? fre(0)\n');
    m.run(5);
    assert.match(text(m), /^  37902$/m);
  });

  await test('Disks in other drives: read, written only in the emulator, mistakes', async () => {
    const atr = (value) => { const d = Buffer.alloc(16 + 720 * 128, value); d.fill(0, 0, 16); d.set([0x96, 2, 0x80, 0x16, 0x80]); return d; };
    const folder = path.join(dir, 'disks');
    fs.mkdirSync(folder);
    for (const [name, value] of [['two.atr', 0x22], ['three.ATR', 0x33]]) fs.writeFileSync(path.join(folder, name), atr(value));
    /** Calls SIO for sector 1 at $3000; its answer comes to $0600. */
    const sio = (drive, command, status) => segment(0x2000, 0xa2, 11, 0xbd, 0x30, 0x20, 0x9d, 0, 3, 0xca, 0x10, 0xf7, 0x20, 0x59, 0xe4, 0xad, 3, 3, 0x8d, 0, 6, 0x4c, 0x14, 0x20)
      .concat(segment(0x2030, 0x31, drive, command, status, 0, 0x30, 7, 0, 128, 0, 1, 0), segment(0x2e0, 0, 0x20));
    const start = async (drive, manifest = {}, command = 0x52, status = 0x40) => {
      fs.copyFileSync(xex('sio.xex', sio(drive, command, status)), path.join(folder, 'sio.xex'));
      fs.writeFileSync(path.join(folder, 'retro.json'), JSON.stringify({ machine: 'atari', program: 'sio.xex', disks: ['two.atr', 'three.ATR'], ...manifest }));
      const { machine: m } = await Machine.start(nodeCores, { program: path.join(folder, 'retro.json') });
      m.run(300);
      return [m.core.readMemory(0x600, 1)[0], m.core.readMemory(0x3000, 1)[0]];
    };
    assert.deepEqual(await start(2), [1, 0x22]);
    assert.deepEqual(await start(3), [1, 0x33]);
    assert.deepEqual(await start(2, { model: '800', ramExpansion: 128 }), [1, 0x22]);
    assert.notEqual((await start(4))[0], 1, 'an empty drive');
    assert.equal((await start(2, {}, 0x57, 0x80))[0], 1);
    assert.deepEqual(fs.readFileSync(path.join(folder, 'two.atr')), atr(0x22));
    await assert.rejects(start(2, { disks: ['none.atr'] }), /none\.atr cannot be read/);
    fs.writeFileSync(path.join(folder, 'text.atr'), 'no disk');
    await assert.rejects(start(2, { disks: ['text.atr'] }), /drive 2 is not a disk/);
    await assert.rejects(start(2, { disks: 'two.atr' }), /"disks" has to be a list/);
    await assert.rejects(start(2, { disks: Array(8).fill('two.atr') }), /up to 7/);
    await assert.rejects(start(2, { machine: 'c64' }), /"disks" does not exist for the C64/);
  });

  // inc $80, forever
  const loop = xex('loop.xex', segment(0x2000, 0xa9, 0, 0x85, 0x80, 0xe6, 0x80, 0xa5, 0x80, 0x8d, 0x1a, 0xd0, 0x4c, 4, 0x20), segment(0x2e0, 0, 0x20));
  await test('Debugger: entry, steps, breakpoints, data, registers, clock', async () => {
    const { machine: m, result } = await Machine.start(nodeCores, { program: loop, entry: true });
    assert.deepEqual([result.stop, pc(m)], ['entry', 0x2000]);
    m.step('in', true);
    assert.equal(pc(m), 0x2002);
    m.setBreakpoints({ list: [], data: [{ addr: 0x80, len: 1, access: 'write' }] });
    m.run(5);
    const { stop, access } = m.run(5);
    assert.deepEqual([stop, access], ['data', { addr: 0x80, size: 1, write: true, value: 1, old: 0, pc: 0x2004 }]);
    m.setBreakpoints({ list: [{ addr: 0x2006 }], data: [] });
    m.run(5);
    const from = m.core.cycles();
    m.core.writeRegister('a', 0x42);
    m.core.writeRegister('p', 0xb1);
    assert.deepEqual([m.state().registers.a, m.state().registers.p], [0x42, 0xb1]);
    assert.equal(m.run(5).stop, 'breakpoint');
    assert.ok([15, 16, 17, 18, 24].includes(m.core.cycles() - from), String(m.core.cycles() - from)); // 15 and what refresh takes
  });

  await test('Halting at every instruction changes nothing', async () => {
    const { machine: m } = await Machine.start(nodeCores, { program: path.join(demo, 'demo.xex') });
    m.run(30);
    m.saveSnapshot('here');
    const at = async (halts) => {
      m.loadSnapshot('here');
      const start = m.core.cycles();
      const { core } = m;
      core.setBreakpoint(m.address('picture')[0]);
      for (let n = 0; n < 3; n++) { // three pictures, to the same instruction
        if (halts) { do core.step(); while (core.readRegisters().pc !== m.address('picture')[0]); } else while (core.runFrame() !== 'breakpoint');
      }
      core.clearBreakpoint(m.address('picture')[0]);
      core.takeAudio();
      return { cycles: core.cycles() - start, registers: core.readRegisters(), ram: Buffer.from(core.readMemory(0, 0xc000, 'ram')).toString('base64') };
    };
    const free = await at(false);
    assert.ok(free.cycles > 2 * 35000, String(free.cycles));
    assert.deepEqual(await at(true), free);
  });

  await test('Memory below the ROM, registers without side effects', async () => {
    const m = await boot();
    m.core.writeMemory(0xd301, Uint8Array.of(0xfe), 'cpu'); // operating system off
    m.core.writeMemory(0xe000, Uint8Array.of(0x5a), 'cpu');
    assert.equal(m.core.readMemory(0xe000, 1)[0], 0x5a);
    m.core.writeMemory(0xd301, Uint8Array.of(0xff), 'cpu');
    assert.deepEqual([m.core.readMemory(0xe000, 1, 'ram')[0], m.core.readMemory(0xe008, 1)[0], m.core.readMemory(0xe008, 1, 'rom')[0]], [0x5a, 0, 0]);
    assert.notDeepEqual(m.core.readMemory(0xe000, 256), m.core.readMemory(0xe000, 256, 'ram'));
  });

  await test('Display list: jumps, scrolling, counters that wrap', () => {
    const mem = new Uint8Array(0x10000);
    mem.set([0x70, 0x42, 0xf0, 0x4f, 0x02, 0x01, 0, 0x24], 0x2000); // the second line crosses 4 KB
    mem.set([0x56, 0, 0x30, 0x0f, 0x41, 0, 0x20], 0x2400);
    assert.deepEqual(displayLines(mem, 0x2000, 2).map((l) => [l.at, l.mode, l.screen, l.bytes]), [[0x2001, 2, 0x4ff0, 40], [0x2004, 2, 0x4018, 40], [0x2400, 6, 0x3000, 24], [0x2403, 15, 0x3018, 40]]);
    mem.set([0x02, 0x41, 0, 0x20], 0x23ff); // the list wraps at 1 KB
    assert.equal(displayLines(mem, 0x23ff, 1)[0].bytes, 32);
    assert.ok(displayLines(new Uint8Array(0x10000), 0, 2).length === 0);
  });

  await test('Example: its own tests, chips, sound, picture, 16 KB', async () => {
    const results = [];
    await runTestFile(nodeCores, path.join(demo, 'demo.c64test'), undefined, (e) => { if (e.event !== 'started') results.push(e); });
    assert.deepEqual(results.filter((r) => r.event !== 'passed'), []);
    assert.ok(results.length >= 8);
    const { machine: m } = await Machine.start(nodeCores, { program: path.join(demo, 'retro.json') });
    assert.ok(m.run(100).peak > 0.02);
    const video = readVideo(m.core, 'antic');
    const values = Object.fromEntries(video.general.map((v) => [v.name, v.value]));
    assert.deepEqual([values['Display list'], values['Player memory'], values.Mode], ['$2C00', '$3800', '7 (Text), 15 (Bitmap)']);
    assert.match(values['Voice 2'], /^on, \d+ Hz, Volume \d$/);
    assert.equal(video.spritesOn, 4);
    const px = m.core.framebuffer();
    const colours = new Set();
    for (let i = 0; i < px.length; i += 4) colours.add((px[i] << 16) | (px[i + 1] << 8) | px[i + 2]);
    assert.ok(colours.size > 25, String(colours.size));
  });

  const known = ['atariosb.rom', 'xl-bb01r2.rom', 'basic-c.rom'];
  if (!known.every((n) => originals[n])) console.log('--  Original ROMs: not installed (npm run install:roms -- atari)');
  else await test('Original ROMs: BASIC, programs, snapshots from before', async () => {
    const free = await boot();
    const snapshot = free.core.saveSnapshot();
    const at = path.join(dir, 'roms', 'ATARI');
    fs.mkdirSync(at, { recursive: true });
    for (const n of known) fs.writeFileSync(path.join(at, n), originals[n]);
    for (const [model, os] of [['400', known[0]], ['800', known[0]], ['800XL', known[1]], ['130XE', known[1]]]) {
      for (const video of ['pal', 'ntsc']) {
        const m = await boot({ model, video });
        assert.deepEqual(Buffer.from(m.core.readMemory(0xe000, 0x400)), Buffer.from(originals[os].subarray(-0x2000, -0x1c00)), model); // the characters; the core puts traps into the rest
        m.type('? "AA 11"\n');
        m.run(10);
        assert.match(text(m), /^  READY\n  \? "AA 11"\n  AA 11\n/m, `${model} ${video}`);
      }
    }
    const results = [];
    await runTestFile(nodeCores, path.join(demo, 'demo.c64test'), undefined, (e) => { if (e.event !== 'started') results.push(e); });
    assert.deepEqual(results.filter((r) => r.event !== 'passed'), []);
    const { machine: m, result } = await Machine.start(nodeCores, { program: loop, entry: true });
    assert.deepEqual([result.stop, pc(m)], ['entry', 0x2000]);
    const old = await boot();
    old.core.loadSnapshot(snapshot); // it contains the ROMs it was made with
    old.type('? 5\n');
    old.run(10);
    assert.match(text(old), /Altirra 8K BASIC[^]*\n  5\n/);
  });
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => fs.rmSync(dir, { recursive: true }));
