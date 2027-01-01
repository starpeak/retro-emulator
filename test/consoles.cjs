// The consoles of Atari: which one, cartridges, controllers and switches, debugger, chips, examples.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { choicesFor, fitting } = require('../out/core/libretro/choices');
const { computerFor, machineName, MACHINES } = require('../out/core/libretro/machines');
const { zones } = require('../out/debug/maria');
const { readVideo, screenRows } = require('../out/debug/screen');
const { readSprites } = require('../out/debug/sprites');
const { Machine } = require('../out/headless/Machine');
const { nodeCores } = require('../out/headless/nodeCores');
const { checkButtons, DIRECTIONS, gamepadState, joystickKey } = require('../out/input/joystick');
const { programFor } = require('../out/manifest');
const { runTestFile } = require('../out/test/runner');

const test = async (name, fn) => { const t = Date.now(); try { await fn(); } catch (e) { console.error(`FAILED  ${name}`, process.env.BRIEF ? String(e.message).slice(0, 700) + String(e.stack).match(/consoles.cjs:\d+/g) : e); process.exitCode = 1; return; } console.log(`ok  ${name} (${Date.now() - t} ms)`); };
const demo = (kind, file = 'retro.json') => path.join(__dirname, '..', 'examples', kind, 'demo-asm', file);
const KINDS = ['atari2600', 'atari5200', 'atari7800'];
const FILES = { atari2600: 'demo.a26', atari5200: 'demo.a52', atari7800: 'demo.a78' };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-consoles-'));
const write = (name, data) => { const file = path.join(dir, name); fs.writeFileSync(file, data); return file; };
const start = async (program, options = {}) => (await Machine.start(nodeCores, { program, ...options })).machine;
const values = (m) => { const { general, sprites } = readVideo(m.core, m.core.chips[0]); return Object.fromEntries([...general, ...sprites].map((v) => [v.name, v.value])); };
const peek = (m, a) => m.core.readMemory(a, 1)[0];
const poke = (m, a, ...v) => m.core.writeMemory(a, Uint8Array.from(v), 'cpu');
const press = (m, port, ...names) => { m.joystick(port, names.reduce((b, n) => b | DIRECTIONS[n], 0)); m.run(4); };
const colours = (m) => { const px = m.core.framebuffer(); const all = new Set(); for (let i = 0; i < px.length; i += 4) all.add((px[i] << 16) | (px[i + 1] << 8) | px[i + 2]); return all.size; };
/** A cartridge for the 2600 with these bytes at $f000. */
const rom2600 = (code, size = 4096) => { const d = Buffer.alloc(size, 0xea); for (let bank = 0; bank < size; bank += 4096) { d.set(code, bank); d.set([0, 0xf0, 0, 0xf0], bank + 4092); } return d; };

(async () => {
  await test('Which console, and what can be chosen', () => {
    assert.deepEqual(['a.a26', 'A.A52', 'a.a78', 'a (atari2600).bin', 'a_atari7800.bin', 'a.car'].map((n) => computerFor(n).machine), ['atari2600', 'atari5200', 'atari7800', 'atari2600', 'atari7800', 'atari']);
    const car = (type) => Uint8Array.from([...Buffer.from('CART'), 0, 0, 0, type, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert.deepEqual([4, 1, 20, 42].map((type) => computerFor('a.car', car(type)).machine), ['atari5200', 'atari', 'atari5200', 'atari']);
    assert.deepEqual(KINDS.map((machine) => machineName({ machine })), ['Atari 2600', 'Atari 5200', 'Atari 7800']);
    for (const machine of KINDS) assert.deepEqual(choicesFor({ machine }, true)[0].values, [machine]);
    const without = choicesFor({ machine: 'atari' }, false)[0].values;
    assert.ok(without.includes('c64') && !KINDS.some((k) => without.includes(k)));
    assert.deepEqual(KINDS.map((machine) => choicesFor({ machine }, true).some((c) => c.key === 'video')), [true, false, true]);
    assert.equal(fitting({ machine: 'atari5200', video: 'pal', disks: ['a'] }, true).video, undefined);
    for (const kind of KINDS) assert.equal(programFor(demo(kind, 'demo.asm')), demo(kind, FILES[kind]));
  });

  await test('Without a cartridge there is a message', async () => {
    for (const machine of KINDS) await assert.rejects(Machine.start(nodeCores, { emulation: { machine } }), new RegExp(`${MACHINES[machine].name} needs a cartridge`));
  });

  await test('Debugger: entry, steps, breakpoints, registers, labels', async () => {
    for (const [kind, entry] of [['atari2600', 0xf000], ['atari5200', 0x8000], ['atari7800', 0xd000]]) {
      const { machine: m, result } = await Machine.start(nodeCores, { program: demo(kind), entry: true });
      const pc = () => m.state().registers.pc;
      assert.deepEqual([result.stop, pc(), m.address('start')[0]], ['entry', entry, entry], kind);
      m.step('in', true);
      assert.equal(pc(), entry + 1, kind);
      const at = { atari2600: 'logic', atari5200: 'controls', atari7800: 'helix' }[kind];
      m.run(600);
      m.setBreakpoints({ list: [{ addr: m.address(at)[0] }], data: [] });
      assert.deepEqual([m.run(5).stop, pc()], ['breakpoint', m.address(at)[0]], kind);
      const from = m.core.cycles();
      m.core.writeRegister('a', 0x42);
      m.core.writeRegister('x', 0x17);
      assert.deepEqual([m.state().registers.a, m.state().registers.x], [0x42, 0x17]);
      assert.equal(m.run(5).stop, 'breakpoint');
      const cycles = m.core.cycles() - from; // one picture of 262 lines
      assert.ok(Math.abs(cycles - 262 * (kind === 'atari2600' ? 76 : 114)) < 250, `${kind}: ${cycles}`);
    }
  });

  await test('Data breakpoints: also by other addresses of the same memory', async () => {
    // inc $80; lda $180; sta $09; jmp $f000
    const m = await start(write('data.a26', rom2600([0xe6, 0x80, 0xad, 0x80, 1, 0x85, 9, 0x4c, 0, 0xf0])));
    const stops = (data, n = 1) => { m.setBreakpoints({ list: [], data }); let r; for (let i = 0; i < n; i++) r = m.run(5); return r.access && [r.access.addr, r.access.write, r.access.pc & 0xfff, (r.access.value - r.access.old) & 255]; };
    assert.deepEqual(stops([{ addr: 0x80, len: 1, access: 'write' }]), [0x80, true, 0, 1]);
    assert.deepEqual(stops([{ addr: 0x80, len: 1, access: 'read' }], 2).slice(0, 2), [0x80, false]);
    assert.deepEqual(stops([{ addr: 0x109, len: 1, access: 'write' }]).slice(0, 3), [0x109, true, 5]);
    assert.equal(stops([{ addr: 0xf000, len: 16, access: 'read' }]), undefined, 'instructions are no data');
    const helix = await start(demo('atari7800'));
    helix.setBreakpoints({ list: [], data: [{ addr: helix.address('angle')[0], len: 1, access: 'write' }] });
    const { stop, access } = helix.run(5);
    assert.deepEqual([stop, access.write, access.value - access.old], ['data', true, 2]);
  });

  await test('Halting at every instruction changes nothing', async () => {
    for (const [kind, label] of [['atari2600', 'logic'], ['atari5200', 'controls'], ['atari7800', 'helix']]) {
      const at = async (halts) => {
        const m = await start(demo(kind));
        const { core } = m;
        m.run(500);
        const begin = core.cycles();
        const pc = m.address(label)[0];
        core.setBreakpoint(pc);
        for (let n = 0; n < 3; n++) {
          if (halts) { do core.step(); while (core.readRegisters().pc !== pc); } else while (core.runFrame() !== 'breakpoint');
        }
        core.clearBreakpoint(pc);
        core.takeAudio();
        for (let n = 0; n < 2; n++) core.runFrame();
        return { cycles: core.cycles() - begin, registers: core.readRegisters(), ram: Buffer.from(core.readMemory(kind === 'atari2600' ? 0x80 : 0, kind === 'atari2600' ? 128 : 0x2800)).toString('base64'), picture: Buffer.from(core.framebuffer()).toString('base64'), sound: Buffer.from(core.takeAudio().buffer).toString('base64') };
      };
      const free = await at(false);
      assert.ok(free.cycles > 3 * 19000, `${kind}: ${free.cycles}`);
      assert.deepEqual(await at(true), free, kind);
    }
  });

  await test('Snapshots', async () => {
    for (const kind of KINDS) {
      const m = await start(demo(kind));
      m.run(500);
      m.saveSnapshot('here');
      const frames = m.address('frames')[0];
      const then = peek(m, frames);
      m.run(20);
      assert.equal(peek(m, frames), (then + 20) & 255, kind);
      m.loadSnapshot('here');
      assert.equal(peek(m, frames), then, kind);
      m.run(20);
      assert.equal(peek(m, frames), (then + 20) & 255, kind);
    }
  });

  await test('Controllers: sticks, both fire buttons, keys', async () => {
    const two = await start(demo('atari2600'));
    for (const [port, name, a, v] of [[1, 'up', 0x280, 0xef], [1, 'right', 0x280, 0x7f], [2, 'left', 0x280, 0xfb], [2, 'down', 0x280, 0xfd]]) {
      press(two, port, name);
      assert.equal(peek(two, a), v, `${port} ${name}`);
      press(two, port);
    }
    press(two, 1, 'fire');
    assert.deepEqual([peek(two, 0x0c) & 0x80, peek(two, 0x0d) & 0x80], [0, 0x80]);
    press(two, 1);
    press(two, 2, 'left', 'up');
    assert.match(values(two).Joysticks, /^1 –, 2 ←↑$/);

    const five = await start(demo('atari5200'));
    five.run(600);
    const sticks = () => [0x11, 0x12, 0x13].map((a) => peek(five, a));
    const middle = sticks();
    press(five, 1, 'left', 'down');
    assert.deepEqual(sticks().map((v, i) => Math.sign(v - middle[i])), [-1, 1, 0]);
    press(five, 1);
    press(five, 2, 'right');
    assert.deepEqual(sticks().map((v, i) => Math.sign(v - middle[i])), [0, 0, 1]);
    press(five, 2);
    for (const [names, bits] of [[['fire'], 1], [['fire2'], 2], [['fire', 'fire2'], 3], [[], 0], [['fire2'], 2]]) {
      press(five, 1, ...names);
      assert.equal(peek(five, five.address('fired')[0]), bits, names.join());
    }
    const shown = (text) => { five.type(text); five.run(3); return screenRows(five.core)[2].trim(); };
    assert.deepEqual([...'0123456789*#', '{START}', '{PAUSE}', '{RESET}'].map(shown), [...'0123456789*#SPR'].map((c) => `KEY: ${c}`));
    assert.throws(() => five.type('a'), /has no character/);

    const seven = await start(demo('atari7800'));
    press(seven, 1, 'fire');
    assert.deepEqual([8, 9].map((a) => peek(seven, a) >> 7), [0, 1]);
    press(seven, 1, 'fire2');
    assert.deepEqual([8, 9].map((a) => peek(seven, a) >> 7), [1, 0]);

    assert.doesNotThrow(() => checkButtons({ machine: 'atari7800' }, DIRECTIONS.fire2));
    assert.throws(() => checkButtons({ machine: 'atari2600' }, DIRECTIONS.fire2), /Atari 2600 has only one fire button/);
    assert.deepEqual([joystickKey('ShiftLeft', 2), joystickKey('ShiftLeft')], [DIRECTIONS.fire2, undefined]);
    assert.equal(gamepadState({ buttons: [{ pressed: false }, { pressed: true }], axes: [] }), DIRECTIONS.fire2);
  });

  await test('Switches of the 2600 and 7800', async () => {
    const held = (m, code) => { m.core.key(code, true); m.run(3); const v = peek(m, 0x282); m.core.key(code, false); m.run(3); return v; };
    const two = await start(demo('atari2600'));
    assert.equal(peek(two, 0x282) & 0x0b, 0x0b);
    assert.deepEqual([held(two, 284) & 3, held(two, 286) & 3, peek(two, 0x282) & 3], [1, 2, 3]);
    two.type('{F6}');
    assert.match(values(two).Switches, /^black and white, left B, right B$/);
    two.type('{F6}{F7}');
    assert.match(values(two).Switches, /^colour, left A, right B$/);
    two.type('{F7}{F8}');
    assert.match(values(two).Switches, /^colour, left B, right A$/);
    const seven = await start(demo('atari7800'));
    assert.match(values(seven).Switches, /^left B, right A$/);
    assert.deepEqual([held(seven, 284) & 11, held(seven, 286) & 11, held(seven, 283) & 11, peek(seven, 0x282) & 11], [9, 10, 3, 11]);
    seven.type('{F7}{F8}');
    assert.match(values(seven).Switches, /^left A, right B$/);
  });

  await test('Television standards', async () => {
    const fps = async (kind, video) => (await start(demo(kind), { emulation: { video } })).fps;
    assert.deepEqual((await Promise.all(KINDS.map((k) => fps(k)))).map(Math.round), [60, 60, 60]);
    assert.equal(Math.round(await fps('atari7800', 'pal')), 50);
    const colour = async (video) => { const m = await start(demo('atari2600'), { emulation: { video } }); m.run(10); return Buffer.from(m.core.framebuffer().slice(320 * 4 * 60, 320 * 4 * 60 + 3)).toString('hex'); };
    assert.notEqual(await colour('pal'), await colour('ntsc'));
  });

  await test('Files with other names, and with a BIOS of the user', async () => {
    const bin = async (kind) => { const m = await start(write(`${kind}.bin`, fs.readFileSync(demo(kind, FILES[kind]))), { emulation: { machine: kind } }); m.run(600); return colours(m); };
    for (const kind of KINDS) assert.ok(await bin(kind) > 3, kind);
    const own = path.join(dir, 'bios');
    fs.mkdirSync(own);
    const rom = Buffer.alloc(2048, 0xea);
    rom.set([0xa9, 0x55, 0x85, 0x80, 0x4c, 4, 0xf8], 0); // lda #$55, sta $80, forever
    rom.set([0, 0xf8, 0, 0xf8, 0, 0xf8], 2042);
    fs.writeFileSync(path.join(own, 'own.rom'), rom);
    fs.copyFileSync(demo('atari5200', 'demo.a52'), path.join(own, 'demo.a52'));
    fs.writeFileSync(path.join(own, 'retro.json'), JSON.stringify({ machine: 'atari5200', program: 'demo.a52', roms: { bios: 'own.rom' } }));
    const m = await start(path.join(own, 'retro.json'));
    m.run(5);
    assert.deepEqual([peek(m, 0x80), peek(m, 0xf801)], [0x55, 0x55]);
    const large = Buffer.alloc(4096, 0xea); // $f000: lda #$66, sta $80, forever
    large.set([0xa9, 0x66, 0x85, 0x80, 0x4c, 4, 0xf0], 0);
    large.set([0, 0xf0, 0, 0xf0, 0, 0xf0], 4090);
    fs.writeFileSync(path.join(own, 'own.rom'), large);
    fs.copyFileSync(demo('atari7800', 'demo.a78'), path.join(own, 'demo.a78'));
    fs.writeFileSync(path.join(own, 'retro.json'), JSON.stringify({ machine: 'atari7800', program: 'demo.a78', roms: { bios: 'own.rom' } }));
    const seven = await start(path.join(own, 'retro.json'));
    seven.run(5);
    assert.equal(peek(seven, 0x80), 0x66);
  });

  await test('Banks of the 2600: looking at memory does not switch them', async () => {
    const code = [0xea, 0xea, 0xea, 0x4c, 0, 0xf0];
    const rom = rom2600(code, 8192);
    rom[0x0100] = 0x11;
    rom[0x1100] = 0x22;
    const m = await start(write('banks.a26', rom));
    const bank = () => values(m).Bank;
    poke(m, 0xfff8, 0);
    assert.deepEqual([peek(m, 0xf100), bank()], [0x11, '0 of 2']);
    m.core.readMemory(0xf000, 0x1000);
    m.core.readMemory(0, 0x10000);
    assert.deepEqual([peek(m, 0xf100), bank()], [0x11, '0 of 2']);
    poke(m, 0xfff9, 0);
    assert.deepEqual([peek(m, 0xf100), bank()], [0x22, '1 of 2']);
  });

  await test('Chips: what was written, in words', async () => {
    const two = await start(demo('atari2600'));
    two.run(10);
    const at = two.address('draw')[0];
    two.setBreakpoints({ list: [{ addr: at }], data: [] });
    two.run(3);
    const v = values(two);
    assert.match(v['Player 0'], /^x (7\d|8\d), .{8}, normal/);
    assert.match(v['Playfield colour'], /^\$C4/);
    assert.match(v.Playfield, /mirrored$/);
    poke(two, 0x15, 4); poke(two, 0x17, 11); poke(two, 0x19, 7);
    assert.equal(values(two)['Voice 1'], 'on, 1310 Hz, Volume 7');
    const seven = await start(demo('atari7800'));
    seven.run(20);
    const w = values(seven);
    assert.match(w['Display list'], /^\$E200, 16 zones, 26 objects$/);
    assert.match(w['Object 1'], /^lines 16 to 31, x \d+, 4 bytes, \$C000, Palette 0$/);
    const mem = new Uint8Array(0x10000);
    mem.set([0x8f, 0x20, 0], 0x1000); // 16 lines with an interrupt
    mem.set([0x10, 0xe0, 0x40, 0x3e, 20, 0, 0], 0x2000); // characters, written directly, palette 1, two of them
    const [zone] = zones(mem, 0x1000);
    assert.deepEqual([zone.lines, zone.interrupt, zone.objects], [16, true, [{ at: 0x2000, data: 0x4010, indirect: true, palette: 1, width: 2, x: 20, write: 1 }]]);
    const five = await start(demo('atari5200'));
    five.run(600);
    press(five, 1, 'fire');
    assert.deepEqual((await readSprites(five.chips, async (r) => five.request(r))).map((s) => s.name), ['Missile 0', 'Player 0']);
    for (const m of [two, seven]) assert.throws(() => screenRows(m.core), /has no text screen/);
  });

  await test('Examples: their own tests, picture, sound', async () => {
    for (const kind of KINDS) {
      const results = [];
      await runTestFile(nodeCores, demo(kind, 'demo.c64test'), undefined, (e) => { if (e.event !== 'started') results.push(e); });
      assert.deepEqual(results.filter((r) => r.event !== 'passed'), [], kind);
      assert.ok(results.length >= 3);
      const m = await start(demo(kind));
      m.run(600);
      assert.ok(colours(m) > (kind === 'atari5200' ? 5 : 15), `${kind}: ${colours(m)}`);
      assert.equal(m.core.frameSize().width >= 320, true);
    }
    assert.ok((await start(demo('atari7800'))).run(60).peak > 0.02);
  });
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => fs.rmSync(dir, { recursive: true }));
