// VIC-20, C16, C116, Plus/4 and PET: which one, keyboard, screen text, snapshots, debugger, examples.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { computerFor, MACHINES } = require('../out/core/libretro/machines');
const { HeadlessTarget } = require('../out/debug/HeadlessTarget');
const { DebugSession, entryPoint } = require('../out/debug/DebugSession');
const { chipOf, readVideo, screenRows } = require('../out/debug/screen');
const { Machine } = require('../out/headless/Machine');
const { nodeCores } = require('../out/headless/nodeCores');
const { DIRECTIONS } = require('../out/input/joystick');
const { runTestFile } = require('../out/test/runner');

const example = (...p) => path.join(__dirname, '..', 'examples', ...p);
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
const text = (m) => screenRows(m.core).map((r) => r.trimEnd()).join('\n');
const boot = async (emulation) => (await Machine.start(nodeCores, { emulation })).machine;
const start = async (...p) => (await Machine.start(nodeCores, { program: example(...p) })).machine;
const colours = (core) => { const px = core.framebuffer(); const s = new Set(); for (let i = 0; i < px.length; i += 4) s.add((px[i] << 16) | (px[i + 1] << 8) | px[i + 2]); return s.size; };

const PROMPTS = [
  [{ machine: 'vic20' }, /3583 BYTES FREE/, 22, 23], [{ machine: 'vic20', ramExpansion: 8 }, /11775 BYTES FREE/, 22, 23],
  [{ machine: 'c16' }, /BASIC V3\.5 12277 BYTES FREE/, 40, 25], [{ machine: 'c116' }, /12277 BYTES FREE/, 40, 25], [{ machine: 'plus4' }, /60671 BYTES FREE/, 40, 25],
  [{ machine: 'pet', model: '2001' }, /\*\*\* COMMODORE BASIC \*\*\*/, 40, 25], [{ machine: 'pet', model: '3032' }, /### COMMODORE BASIC ###/, 40, 25],
  [{ machine: 'pet', model: '4032' }, /COMMODORE BASIC 4\.0/, 40, 25], [{ machine: 'pet' }, /commodore basic 4\.0/, 80, 25],
];

(async () => {
  await test('Which machine: manifest, name, start address', () => {
    const prg = (addr, length = 1) => { const d = new Uint8Array(length + 2); d[0] = addr & 255; d[1] = addr >> 8; return d; };
    const of = (...a) => computerFor(...a).machine;
    assert.deepEqual([0x0401, 0x0801, 0x1001, 0x1201, 0x1c01, 0xc000].map((a) => of('a.prg', prg(a))), ['pet', 'c64', 'vic20', 'vic20', 'c128', 'c64']);
    assert.equal(of('a.prg', prg(0x1001, 5000)), 'plus4'); // does not fit into the VIC-20 without expansion
    assert.deepEqual(['a_vic20.d64', 'a (VC20).tap', 'a_plus4.prg', 'a_c16.prg', 'a_c116.prg', 'a_pet.d64', 'my_pet.game.prg'].map((n) => of(n)), ['vic20', 'vic20', 'plus4', 'c16', 'c116', 'pet', 'c64']);
    assert.equal(of('a_pet.prg', prg(0x0401), { machine: 'c64' }), 'c64');
    // SYS 4112
    assert.equal(entryPoint(fs.readFileSync(example('vic20', 'demo-asm', 'demo.prg'))), 4112);
  });

  await test('Prompt, every key, calculating, snapshot', async () => {
    for (const [emulation, prompt, columns, rows] of PROMPTS) {
      const m = await boot(emulation);
      const label = JSON.stringify(emulation);
      const screen = screenRows(m.core);
      assert.match(screen.join('\n'), prompt, label);
      assert.deepEqual([screen[0].length, screen.length], [columns, rows], label);
      const pet = emulation.machine === 'pet';
      // Quotes at the end: inside of them the KERNAL shows control codes.
      const chars = `!#$%&'()0123456789+-*/=<>?[]@:;,.^_${pet ? '\\' : '£'}"`;
      m.saveSnapshot('prompt');
      m.type(chars);
      m.run(5);
      const typed = text(m).replace(/\n/g, '');
      assert.ok(typed.includes(chars.replace('^', '↑').replace('_', '←')), `${label}\n${typed}`);
      assert.throws(() => m.type(pet ? '£' : '\\'), /has no character/);
      m.loadSnapshot('prompt');
      m.run(2);
      assert.equal(text(m).includes('!#$'), false, label);
      m.type('ab{DEL}{DEL}print 6*7\n');
      m.run(20);
      assert.match(text(m), /^ 42$/m, label);
    }
  });

  await test('Special keys: ESC, HELP and function keys lie elsewhere on every machine', async () => {
    const plus4 = await boot({ machine: 'plus4' });
    plus4.type('{HELP}'); // the function keys hold commands
    plus4.run(20);
    assert.match(text(plus4), /HELP/);
    plus4.type('abc{ESC}j'); // to the start of the line
    plus4.type('X');
    plus4.run(5);
    assert.match(text(plus4), /^XBC/m);
    const c128 = await boot({ machine: 'c128' });
    c128.type('{F1}');
    c128.run(10);
    assert.match(text(c128), /GRAPHIC/);
    c128.type('\n{F2}');
    c128.run(10);
    assert.match(text(c128), /DLOAD"/);
    const c64 = await boot({ machine: 'c64' });
    c64.type('abc');
    c64.core.key(279, true); // End used to be VICE's own key for a reset
    c64.run(200);
    c64.core.key(279, false);
    assert.match(text(c64), /ABC/);
    c64.type('{RUNSTOP}');
    assert.throws(() => c64.type('{HELP}'), /has no character/);
  });

  await test('Joystick ports: one, two or none', async () => {
    const read = async (emulation, port, direction, command) => {
      const m = await boot(emulation);
      m.type(`10 ${command}:goto 10\nrun\n`);
      m.joystick(port, DIRECTIONS[direction]);
      m.run(60);
      return text(m).trim().split('\n').at(-2).trim();
    };
    for (const joystick of [1, 2]) { // whichever port the cursor keys control
      assert.equal(await read({ machine: 'plus4', joystick }, 1, 'up', 'print joy(1);joy(2)'), '1  0');
      assert.equal(await read({ machine: 'plus4', joystick }, 2, 'down', 'print joy(1);joy(2)'), '0  5');
      assert.equal(await read({ machine: 'c64', joystick }, 2, 'up', 'print peek(56320)and31;peek(56321)and31'), '30  31');
      assert.equal(await read({ machine: 'c64', joystick }, 1, 'up', 'print peek(56320)and31;peek(56321)and31'), '31  30');
    }
    assert.equal(await read({ machine: 'vic20' }, 1, 'fire', 'print peek(37137)and60'), '28');
    assert.deepEqual(MACHINES.pet.ports, []);
    // In test files: the usual port if none is given, an error if there is no such port.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-joystick-'));
    const messages = async (machine, step) => {
      fs.writeFileSync(path.join(dir, 'retro.json'), JSON.stringify({ machine }));
      fs.writeFileSync(path.join(dir, 'a.prg'), Uint8Array.of(0, 0x20, 0x4c, 0, 0x20)); // jmp to itself
      fs.writeFileSync(path.join(dir, 'a.c64test'), `program a.prg\ntest "a"\n  ${step}\n`);
      const found = [];
      await runTestFile(nodeCores, path.join(dir, 'a.c64test'), undefined, (e) => { if (e.event === 'failed') found.push(e.message ?? JSON.stringify(e)); });
      return found.join();
    };
    try {
      assert.equal(await messages('vic20', 'joystick fire'), '');
      assert.match(await messages('vic20', 'joystick 2 fire'), /The VIC-20 has only joystick port 1\./);
      assert.match(await messages('pet', 'joystick fire'), /The PET 8032 has no joystick port\./);
    } finally { fs.rmSync(dir, { recursive: true }); }
  });

  await test('Examples in assembler: their own tests, sound, picture, nothing stands still', async () => {
    for (const [machine, least] of [['vic20', 8], ['plus4', 30], ['pet', 2]]) {
      const results = [];
      await runTestFile(nodeCores, example(machine, 'demo-asm', 'demo.c64test'), undefined, (e) => { if (e.event !== 'started') results.push(e); });
      assert.deepEqual(results.filter((r) => r.event !== 'passed'), []);
      assert.ok(results.length >= 4);
      const m = await start(machine, 'demo-asm', 'demo.prg');
      const { peak } = m.run(150);
      assert.ok(peak > 0.05, `${machine}: peak ${peak}`);
      assert.ok(colours(m.core) >= least, `${machine}: ${colours(m.core)} colours`);
      const before = Buffer.from(m.core.framebuffer());
      m.run(30);
      assert.equal(before.equals(m.core.framebuffer()), false);
    }
  });

  await test('The Plus/4 example also runs on the C16', async () => {
    const { machine: m } = await Machine.start(nodeCores, { program: example('plus4', 'demo-asm', 'demo.prg'), emulation: { machine: 'c16' } });
    m.run(200); // the counter is a byte and starts again after about 280 frames
    assert.match(text(m), /ITS LITTLE BROTHERS/);
    assert.ok(m.evaluate('[pictures]') > 50);
  });

  await test('Examples in BASIC: no error, sound, joystick', async () => {
    for (const [machine, frames] of [['vic20', 200], ['c16', 1500], ['pet', 300]]) {
      const m = await start(machine, 'demo-bas', 'demo.prg');
      const { peak } = m.run(frames);
      assert.ok(peak > 0.05, `${machine}: peak ${peak}`);
      assert.doesNotMatch(text(m), /ERROR|READY/, machine);
      if (machine === 'c16') assert.equal(readVideo(m.core, 'ted').bitmap, true);
    }
    // Held to the left, the ball sticks to the left edge.
    const m = await start('vic20', 'demo-bas', 'demo.prg');
    m.joystick(1, DIRECTIONS.left);
    m.run(400);
    const left = screenRows(m.core).slice(3, 19).filter((r) => r[0] !== ' ' || r[1] !== ' ').length;
    assert.ok(left >= 8, `${left} rows touched`);
  });

  await test('Debugger: source lines, variables of the video chip, data breakpoints', async () => {
    for (const [machine, chip, label, names, io] of [
      ['vic20', 'VIC', 'music', { Screen: '$1E00', 'Character set': '$1800', Size: '22 columns, 23 rows' }, '$900f'],
      ['plus4', 'TED', 'music', { Screen: '$0C00', Mode: 'Text', 'Character set': '$D000 (ROM)' }, '$ff11'],
      ['pet', 'CRTC', 'music', { Screen: '$8000', Size: '80 columns, 25 rows', 'Character set': 'Graphics characters' }, '$e84a'],
    ]) {
      const target = new HeadlessTarget(nodeCores);
      const waiting = new Map();
      const stops = [];
      let next = 1;
      let stop;
      const session = new DebugSession(target, (msg) => {
        if (msg.type === 'response') { const w = waiting.get(msg.request_seq); if (msg.success) w.resolve(msg.body); else w.reject(new Error(msg.message)); }
        else if (msg.event === 'stopped') { if (stop) { stop(msg.body); stop = undefined; } else stops.push(msg.body); }
      }, (f) => fs.promises.readFile(f), () => {});
      const req = (command, args = {}) => new Promise((resolve, reject) => { const seq = next++; waiting.set(seq, { resolve, reject }); void session.handle({ seq, type: 'request', command, arguments: args }); });
      const stopped = () => (stops.length ? Promise.resolve(stops.shift()) : new Promise((resolve) => { stop = resolve; }));
      const source = example(machine, 'demo-asm', 'demo.asm');
      const line = fs.readFileSync(source, 'utf8').split('\n').indexOf(`${label}:`) + 2;
      await req('initialize');
      await req('launch', { program: example(machine, 'demo-asm', 'demo.prg') });
      const { breakpoints } = await req('setBreakpoints', { source: { path: source }, breakpoints: [{ line }] });
      assert.equal(breakpoints[0].verified, true);
      await req('configurationDone');
      assert.equal((await stopped()).reason, 'breakpoint');
      const { stackFrames } = await req('stackTrace', { threadId: 1 });
      assert.deepEqual([stackFrames[0].name, stackFrames[0].line], [label, line]);
      const { scopes } = await req('scopes', { frameId: 1 });
      assert.deepEqual(scopes.map((s) => s.name), ['Registers', 'Symbols', chip]);
      const { variables } = await req('variables', { variablesReference: scopes[2].variablesReference });
      for (const [name, value] of Object.entries(names)) assert.equal(variables.find((v) => v.name === name)?.value, value, `${machine} ${name}`);
      // A register of the hardware, then a variable of the program.
      await req('setBreakpoints', { source: { path: source }, breakpoints: [] });
      for (const [at, pattern] of [[io, new RegExp(`^\\${io.toUpperCase()} written: `)], ['ticks', /^ticks \(\$\w{4}\) written: \$\w\w → \$\w\w by /]]) {
        const info = await req('dataBreakpointInfo', { name: at, asAddress: at !== 'ticks', bytes: 1 });
        await req('setDataBreakpoints', { breakpoints: [{ dataId: info.dataId, accessType: 'write' }] });
        await req('continue', { threadId: 1 });
        const hit = await stopped();
        assert.equal(hit.reason, 'data breakpoint');
        assert.match(hit.text, pattern);
      }
      await req('disconnect');
    }
  });
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
