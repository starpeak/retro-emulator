// C128: core of its own, both video chips, debugger, examples/c128/demo-asm; and the BASIC example of the C64.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const { LibretroCore } = require('../out/core/libretro/LibretroCore');
const { computerFor } = require('../out/core/libretro/machines');
const { viceOptions } = require('../out/core/libretro/viceOptions');
const { DebugSession, entryPoint } = require('../out/debug/DebugSession');
const { HeadlessTarget } = require('../out/debug/HeadlessTarget');
const { screenRows } = require('../out/debug/screen');
const { Machine } = require('../out/headless/Machine');
const { nodeCores } = require('../out/headless/nodeCores');

const example = (...p) => path.join(__dirname, '..', 'examples', ...p);
const demo = example('c128', 'demo-asm', 'demo.prg');
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
const run = (core, n) => { for (let i = 0; i < n; i++) core.runFrame(); };
const colours = (core) => { const px = core.framebuffer(); const s = new Set(); for (let i = 0; i < px.length; i += 4) s.add((px[i] << 16) | (px[i + 1] << 8) | px[i + 2]); return s.size; };

(async () => {
  await test('Which machine: start address and name', () => {
    const prg = (addr) => Uint8Array.of(addr & 255, addr >> 8, 0);
    const machineFor = (...a) => computerFor(...a).machine;
    assert.deepEqual([machineFor(), machineFor('a.prg', prg(0x0801)), machineFor('a.prg', prg(0x1c01)), machineFor('a.d64', prg(0x1c01)), machineFor('a_c128.d64'), machineFor('a (C128).d71')],
      ['c64', 'c64', 'c128', 'c64', 'c128', 'c128']);
    assert.equal(entryPoint(fs.readFileSync(demo)), 7181);
  });

  await test('Boots, 40 and 80 columns, watch address, snapshot', async () => {
    const core = await LibretroCore.create(await nodeCores('c128'), viceOptions({ machine: 'c128' }));
    run(core, 250);
    assert.match(screenRows(core).join('\n'), /COMMODORE BASIC V7\.0/);
    assert.deepEqual([core.columns(), core.frameSize().width], [40, 384]);
    assert.equal(core.columns(80), 80);
    run(core, 5);
    const { width, height } = core.frameSize();
    assert.ok(width > 700 && width < 2 * height, `${width} x ${height}`); // lines doubled
    assert.equal(core.framebuffer().length, width * height * 4);
    assert.deepEqual([screenRows(core).length, screenRows(core)[0].length], [25, 80]);
    core.columns(40);
    core.watch([{ addr: 0xa2, len: 1, read: false, write: true }]); // clock of the KERNAL
    assert.equal(core.runFrame(), 'watch');
    const [a] = core.takeAccesses();
    assert.deepEqual([a.addr, a.write, a.value], [0xa2, true, (a.old + 1) & 255]);
    core.watch([]);
    const snap = core.saveSnapshot();
    const before = core.readRegisters();
    run(core, 20);
    core.halt();
    core.loadSnapshot(snap);
    assert.deepEqual(core.readRegisters(), before);
  });

  await test('Demo: every frame in time, two pictures, plasma from bank 1, sound', async () => {
    const { machine: m } = await Machine.start(nodeCores, { program: demo });
    assert.deepEqual([m.computer.machine, m.core.shown], ['c128', [40, 80]]); // from retro.json
    m.core.show(40);
    assert.deepEqual(m.core.shown, [40]);
    m.run(150);
    const frames = () => m.evaluate('w[frames]');
    const first = frames();
    const r = m.run(300);
    assert.ok(Math.abs(frames() - first - 300) <= 1, `${frames() - first} frames`);
    assert.ok(r.peak > 0.2 && r.peak < 0.99, `peak ${r.peak}`);
    assert.match(screenRows(m.core).join('\n'), /COMMODORE 128 .*TWO VIDEO CHIPS/s);
    assert.ok(colours(m.core) >= 10);
    m.core.columns(80);
    m.run(3);
    assert.match(screenRows(m.core)[7], /80 COLUMNS BY THE VDC/);
    assert.ok(colours(m.core) >= 8);
    const picture = Buffer.from(m.core.framebuffer());
    m.run(6);
    assert.ok(!picture.equals(Buffer.from(m.core.framebuffer())), 'the picture moves');
  });

  await test('Both pictures at once: each the same as if it were the only one', async () => {
    const { machine: m } = await Machine.start(nodeCores, { program: demo });
    const { core } = m;
    m.run(120);
    const copy = (of) => { const p = core.picture(of); return { ...p, data: Buffer.from(p.data) }; };
    const snap = core.saveSnapshot();
    const after = (columns) => {
      core.halt();
      core.loadSnapshot(snap);
      core.columns(columns);
      m.run(6);
      return { 40: copy(40), 80: copy(80), main: Buffer.from(core.framebuffer()) };
    };
    const [a, b] = [after(40), after(80)];
    assert.deepEqual([a[40].width, a[40].height, a[80].width], [384, 272, b[80].width]);
    assert.ok(a.main.equals(a[40].data) && b.main.equals(b[80].data), 'libretro shows the chosen one');
    assert.ok(a[80].data.equals(b[80].data), 'VDC hidden and shown');
    // A snapshot of the VIC-II is not exact to the cycle: a raster bar may start a line later.
    let different = 0;
    for (let i = 0; i < a[40].data.length; i += 4) if (a[40].data.readUInt32LE(i) !== b[40].data.readUInt32LE(i)) different++;
    assert.ok(different < 384 * 4, `VIC-II hidden and shown: ${different} pixels`);
    const moved = copy(80);
    m.run(6);
    assert.ok(!moved.data.equals(copy(80).data), 'the hidden picture moves');
    // Halted in the debugger the other picture is there without another frame.
    core.columns(40);
    assert.ok(core.picture(40).width === 384 && core.picture(80).width > 700);
  });

  await test('Snapshot contains the VDC: picture is back in a new core, as after a window reload', async () => {
    const { machine: m } = await Machine.start(nodeCores, { program: demo });
    m.run(200);
    const vdc = (core) => [Buffer.from(core.readMemory(0, 0x4000, 'vdc')), Buffer.from(core.readMemory(0, 64, 'chipregs'))];
    const snap = m.core.saveSnapshot();
    const before = vdc(m.core);
    const fresh = await LibretroCore.create(await nodeCores('c128'), viceOptions({ machine: 'c128' }));
    fresh.runFrame();
    fresh.loadSnapshot(snap);
    assert.deepEqual(vdc(fresh), before);
    run(fresh, 5);
    assert.match(screenRows(fresh, 80)[7], /80 COLUMNS BY THE VDC/);
    const at = Buffer.from(fresh.picture(80).data);
    run(fresh, 10);
    assert.ok(!at.equals(Buffer.from(fresh.picture(80).data)), 'the VDC runs on');
  });

  await test('Debugger: source lines, step, data breakpoint in bank 1', async () => {
    const waiting = new Map();
    const events = [];
    const target = new HeadlessTarget(nodeCores);
    const session = new DebugSession(target, (m) => { if (m.type === 'response') waiting.get(m.request_seq)(m); else events.push(m); }, (f) => fs.promises.readFile(f));
    let seq = 0;
    const req = async (command, args = {}) => {
      const id = ++seq;
      const answer = new Promise((r) => waiting.set(id, r));
      void session.handle({ seq: id, type: 'request', command, arguments: args });
      const m = await answer;
      assert.ok(m.success, `${command}: ${m.message}`);
      return m.body;
    };
    const stopped = async () => {
      for (let i = 0; i < 1000; i++) {
        const at = events.findIndex((e) => e.event === 'stopped');
        if (at >= 0) return events.splice(at, 1)[0].body;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error('no stop');
    };
    const top = async () => (await req('stackTrace', { threadId: 1 })).stackFrames[0];
    const lines = fs.readFileSync(example('c128', 'demo-asm', 'demo.asm'), 'utf8').split('\n');
    const text = async () => lines[(await top()).line - 1].trim();
    await req('initialize');
    await req('launch', { program: demo, stopOnEntry: true });
    await req('setDataBreakpoints', { breakpoints: [{ dataId: '$4000:1', accessType: 'write' }] });
    await req('configurationDone');
    assert.equal((await stopped()).reason, 'entry');
    assert.equal(await text(), 'sei');
    await req('next', { threadId: 1 });
    await stopped();
    assert.equal(await text(), 'lda #BANK0');
    await req('continue', { threadId: 1 });
    const hit = await stopped();
    assert.equal(hit.reason, 'data breakpoint');
    assert.match(hit.text, /^\$4000 written: .* by .*nextCell \(demo\.asm:\d+\)$/);
    await req('setDataBreakpoints', { breakpoints: [] });
    const line = lines.indexOf('scroll:') + 2;
    await req('setBreakpoints', { source: { path: example('c128', 'demo-asm', 'demo.asm') }, breakpoints: [{ line }] });
    await req('continue', { threadId: 1 });
    await stopped();
    assert.equal((await top()).name, 'scroll');
    const { scopes } = await req('scopes', { frameId: 1 });
    const { variables } = await req('variables', { variablesReference: scopes.find((s) => s.name === 'VDC').variablesReference });
    const value = (name) => variables.find((v) => v.name === name)?.value;
    assert.deepEqual([value('Mode'), value('Size'), value('Screen'), value('Character set'), value('Cursor'), value('Memory')],
      ['Text, with attributes', '80 columns, 25 rows', '$0000', '$2000', 'off', '16 KB']);
    assert.match(value('Attributes'), /^\$(0800|1000)$/);
    assert.equal((await req('dataBreakpointInfo', { name: 'Mode', variablesReference: 5 })).dataId, null);
    await req('disconnect');
  });

  await test('BASIC example of the C64: runs without an error, moves, plays, listens to the joystick', async () => {
    const { machine: m } = await Machine.start(nodeCores, { program: example('c64', 'demo-bas', 'demo.prg') });
    assert.equal(m.computer.machine, 'c64');
    m.run(300);
    const small = m.evaluate('[$d002]');
    const r = m.run(50);
    assert.ok(r.peak > 0.1, `peak ${r.peak}`);
    assert.notEqual(m.evaluate('[$d002]'), small);
    const x = m.evaluate('[$d000]');
    m.joystick(2, 1 << 7);
    m.run(60);
    m.joystick(2, 0);
    assert.ok(m.evaluate('[$d000]') > x);
    m.run(500);
    assert.doesNotMatch(screenRows(m.core).join('\n'), /ERROR|READY/);
  });
})().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
