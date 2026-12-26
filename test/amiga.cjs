// Amiga: assembler for the example, both chipsets, joystick, mouse, keyboard, Kickstart search. CPU and memory: hardware.cjs.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { computerFor, machineName } = require('../out/core/libretro/machines');
const { coreOptions } = require('../out/core/libretro/coreOptions');
const { LibretroCore } = require('../out/core/libretro/LibretroCore');
const { Machine } = require('../out/headless/Machine');
const { nodeCores } = require('../out/headless/nodeCores');
const { DIRECTIONS } = require('../out/input/joystick');
const { DebugController } = require('../out/debug/DebugController');
const { readHunks, signatureOf } = require('../out/debug/hunks');
const { screenRows } = require('../out/debug/screen');
const { banksOf, describeVideo } = require('../out/debug/video');
const { findKickstart } = require('../out/kickstart');
const { runTestFile } = require('../out/test/runner');

const root = path.join(__dirname, '..');
const demo = path.join(root, 'examples', 'amiga', 'demo-asm');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-amiga-'));
const at = (f) => path.join(dir, f);
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
const start = async (opts) => (await Machine.start(nodeCores, opts)).machine;
const colours = (core) => new Set(new Uint32Array(Uint8Array.from(core.framebuffer()).buffer)).size;

/** Writes what the ports, the buttons and the keyboard say to $60000. */
const PORTS = `
        dc.b "DOS",0
        dc.l 0,880
        lea $dff000,a6
        move.w #$4000,$9a(a6)   ; no interrupts: the keyboard is read here
        lea $60000,a0
        move.l #$deadbeef,(a0)
.again: move.w $a(a6),4(a0)     ; mouse port
        move.w $c(a6),6(a0)     ; joystick port
        move.b $bfe001,8(a0)    ; fire: bit 6 mouse port, bit 7 joystick port
        move.b $16(a6),9(a0)    ; right button: bit 2 (high byte)
        btst #3,$bfed01
        beq.s .again
        move.b $bfec01,d1
        not.b d1
        ror.b #1,d1
        bmi.s .up
        move.b d1,10(a0)        ; last key pressed
.up:    bset #6,$bfee01
        moveq #100,d0
.wait:  dbra d0,.wait
        bclr #6,$bfee01
        bra.s .again
        dcb.b 1024-*,0
`;

(async () => {
  const { assemble, bootDisk } = await import('../scripts/asm68k.mjs');

  await test('Assembler: encodings, branches', () => {
    for (const [source, code] of [
      ['move.l d1,(a0)+', '20c1'], ['move.w #$1234,$dff180', '33fc123400dff180'], ['move.w 4(a0,d1.w),d2', '34301004'], ['moveq #-1,d3', '76ff'], ['lea 16(a1),a2', '45e90010'],
      ['add.w d1,d2', 'd441'], ['adda.w d0,a1', 'd2c0'], ['addq.w #8,a0', '5048'], ['cmp.w #3,d1', 'b27c0003'], ['cmpi.b #3,(a1)', '0c110003'], ['or.w d1,(a2)', '8352'], ['eor.w d1,d2', 'b342'],
      ['muls d1,d2', 'c5c1'], ['lsl.w #8,d0', 'e148'], ['asr.l d1,d2', 'e2a2'], ['roxl.w (a0)+', 'e5d8'], ['movem.l d0-d7/a0-a6,-(sp)', '48e7fffe'], ['movem.l (sp)+,d0-d7/a0-a6', '4cdf7fff'],
      ['btst #6,$bfe001', '0839000600bfe001'], ['exg d1,a2', 'c38a'], ['jsr -30(a6)', '4eaeffe2'], ['swap d3', '4843'], ['dc.b "A;",3,4', '413b0304'], ['dc.w (1+2)*3,1<<4|1', '00090011'],
    ]) assert.equal(Buffer.from(assemble(` ${source}`).code).toString('hex'), code, source);
    assert.equal(Buffer.from(assemble('x: bne.s .y\n nop\n.y: dbra d0,x\nz: bsr x').code).toString('hex'), '66024e7151c8fffa6100fff6');
    assert.throws(() => assemble('x: bne.s .y\n.y: nop'), /Short branch to the next instruction/);
  });

  await test('Assembler: mistakes name the line; demo.adf is up to date', () => {
    assert.throws(() => assemble(' nop\n moov d0,d1'), /line 2: Unknown instruction/);
    assert.throws(() => assemble(' bra nowhere'), /line 1: Unknown symbol: nowhere/);
    assert.throws(() => assemble(' moveq #300,d0'), /out of range: 300/);
    const { code } = assemble(fs.readFileSync(path.join(demo, 'demo.asm'), 'utf8'));
    assert.ok(bootDisk(code).equals(fs.readFileSync(path.join(demo, 'demo.adf'))), 'npm run build:examples');
  });

  await test('Which Amiga: file name, retro.json', () => {
    const name = (file, emulation) => machineName(computerFor(file, undefined, emulation));
    assert.equal(name('Game.adf'), 'Amiga 500');
    assert.equal(name('Game (1994)(X)(AGA)(Disk 1 of 2).adf'), 'Amiga 1200');
    assert.equal(name('Game_a1200.ADF'), 'Amiga 1200');
    assert.equal(name('Game.hdf'), 'Amiga 1200');
    assert.equal(name('sagan.adf'), 'Amiga 500');
    assert.equal(name('Game.adf', { model: 'A4000' }), 'Amiga 4000');
    assert.equal(name('game.d64', { machine: 'c64', model: 'C64C' }), 'C64C');
  });

  await test('Example on OCS, ECS and AGA: colours, sound, movement, saved state', async () => {
    const seen = {};
    for (const configuration of ['OCS (A500)', 'ECS (A600)', 'AGA (A1200)']) {
      const m = await start({ program: path.join(demo, 'retro.json'), configuration });
      const { peak } = m.run(850);
      assert.ok(peak > 0.2, `${configuration}: peak ${peak}`);
      // AROS writes to VPOSW on OCS; without wasm/patches/puae-sound-clock.patch the sound then has half the rate.
      m.core.takeAudio();
      m.core.runFrame();
      const samples = m.core.takeAudio().length / 2;
      assert.ok(Math.abs(samples - m.core.av.sampleRate / m.core.av.fps) < 8, `${configuration}: ${samples} samples per frame`);
      seen[configuration.slice(0, 3)] = colours(m.core);
      const before = Buffer.from(m.core.framebuffer());
      m.saveSnapshot('here');
      m.run(5);
      const later = Buffer.from(m.core.framebuffer());
      assert.equal(before.equals(later), false);
      m.run(100);
      m.loadSnapshot('here');
      m.run(1);
      assert.equal(m.core.frameSize().width, 720);
      const chips = describeVideo('custom', banksOf('custom').map((v) => m.core.readMemory(v.addr, v.len, v.bank))).general;
      const value = (name) => chips.find((c) => c.name === name).value;
      assert.match(value('DMACON'), /AUD0 AUD1 AUD2 (AUD3 )?SPRITE BLITTER COPPER BITPLANE DMA/);
      assert.equal(value('Copper 1'), m.core.cpu.address(m.evaluate('END + copper')));
      assert.equal(value('INTENA'), '$4020 VERTB INTEN');
      assert.match(value('Audio 0'), /^on, \$\w{6}, 16 words, period \d+, volume \d+$/);
      assert.throws(() => screenRows(m.core), /no text screen/);
    }
    assert.ok(seen.OCS > 40 && seen.OCS < 200 && seen.ECS < 200, JSON.stringify(seen));
    assert.ok(seen.AGA > 250, JSON.stringify(seen));
  });

  await test('Joystick in port 2, mouse in port 1, keyboard', async () => {
    fs.writeFileSync(at('ports.adf'), bootDisk(assemble(PORTS).code));
    const m = await start({ program: at('ports.adf') });
    const mem = () => Buffer.from(m.core.readMemory(0x60000, 12, 'ram'));
    assert.equal(mem().readUInt32BE(0), 0xdeadbeef);
    const press = (port, name) => { m.joystick(port, DIRECTIONS[name]); m.run(5); const s = mem(); m.joystick(port, 0); m.run(5); return s; };
    assert.equal(press(2, 'left').readUInt16BE(6) & 0x200, 0x200);
    assert.equal(press(2, 'right').readUInt16BE(6) & 2, 2);
    assert.equal(press(2, 'fire')[8] & 0xc0, 0x40);
    assert.equal(press(1, 'fire')[8] & 0xc0, 0x80);
    assert.equal(mem()[8] & 0xc0, 0xc0);
    const from = mem();
    for (let i = 0; i < 10; i++) { m.mouse(2, 1, 0); m.run(1); }
    m.run(3);
    const to = mem();
    const moved = [5, 4].map((i) => (to[i] - from[i]) & 0xff);
    assert.ok(moved[0] > 10 && moved[0] < 50 && moved[1] > 5 && moved[1] < 30, `moved ${moved}`);
    m.mouse(0, 0, 1); m.run(5);
    assert.equal(mem()[8] & 0x40, 0);
    m.mouse(0, 0, 2); m.run(5);
    assert.equal(mem()[9] & 4, 0);
    m.mouse(0, 0, 0);
    for (const [text, code] of [['a', 0x20], ['1', 0x01], ['-', 0x0b], ['[', 0x1a], [';', 0x29], ['{F1}', 0x50], ['{ESC}', 0x45], ['{HELP}', 0x5f], ['\n', 0x44], ['{UP}', 0x4c]]) {
      m.type(text);
      assert.equal(mem()[10], code, text);
    }
  });

  await test('Debug session for the next program while the Amiga still runs', async () => {
    const m = await start({ program: at('ports.adf') });
    const c = new DebugController(() => {});
    c.setCore(m.core);
    c.handle({ op: 'attach' });
    c.handle({ op: 'breakpoints', list: [{ addr: 0x1000 }], entry: 0x80d, data: [{ addr: 0x2000, len: 1, access: 'write' }], start: 0x80d });
    c.runFrame();
    c.setCore(m.core); // the other way round: an Amiga program during the session
    c.runFrame();
    c.handle({ op: 'detach' });
  });

  await test('Kickstart: by content, the best version for the model', async () => {
    const rom = (name, major, minor, size = 512) => {
      const d = Buffer.alloc(size * 1024);
      d.writeUInt32BE(0x11144ef9, 0); d.writeUInt16BE(major, 12); d.writeUInt16BE(minor, 14); d.write(name, 100);
      fs.writeFileSync(at(name), d);
    };
    const found = (model) => { const s = findKickstart(dir, { machine: 'amiga', model }); return s && Buffer.from(s['kickstart.rom']).toString('latin1', 100, 130).replace(/\0.*/s, ''); };
    assert.equal(found('A500'), undefined);
    rom('old.bin', 33, 180, 256); rom('one.three', 34, 5, 256); rom('x.rom', 40, 68); rom('Kick31-A4000.rom', 40, 68); rom('y', 39, 106);
    assert.equal(found('A500'), 'one.three');
    assert.equal(found('A1200'), 'x.rom');
    assert.equal(found('A4000'), 'Kick31-A4000.rom');
    assert.equal(found('A600'), undefined);
    assert.equal(findKickstart(dir, { machine: 'c64' }), undefined);
    assert.equal(findKickstart(undefined, { machine: 'amiga' }), undefined);
    // It really gets to the core: this ROM is empty, so nothing but its first jump runs and no disk is read.
    process.env.RETRO_EMULATOR_KICKSTARTS = dir;
    try {
      const m = await start({ program: path.join(demo, 'demo.adf') });
      assert.ok(m.run(50).peak === 0 && colours(m.core) < 5);
    } finally { delete process.env.RETRO_EMULATOR_KICKSTARTS; }
  });

  await test('The shell of AROS looks the same on OCS and ECS while a program loads', async () => {
    const data = Uint8Array.from(Buffer.from('000003f3000000000000000100000000000000000000000100' + '0003e900000001' + '60fe4e71' + '000003f2', 'hex')); // an endless loop
    const pictures = [];
    for (const model of ['A500', 'A600']) {
      const core = await LibretroCore.create(await nodeCores('amiga'), coreOptions({ machine: 'amiga', model, video: 'pal' }, { name: 'loop', data }));
      for (let i = 0; i < 1100; i++) { core.runFrame(); core.takeAudio(); }
      pictures.push(core.picture(core.shown[0]).data);
    }
    const colours = new Set(new Uint32Array(pictures[0].slice().buffer));
    assert.ok(colours.size >= 4, 'the window is there');
    const other = pictures[0].filter((v, i) => v !== pictures[1][i]).length; // the cursor may blink
    assert.ok(other < pictures[0].length / 200, `${other} of ${pictures[0].length} bytes differ`);
  });

  await test('The tab knows when AmigaDOS has loaded the program, with and without a debugger', async () => {
    const data = Uint8Array.from(Buffer.from('000003f3000000000000000100000000000000000000000400' + '0003e900000004' + '33fc0f00' + '00dff180' + '4ef90000' + '00004e71' + '000003f2', 'hex')); // move.w #$f00,$dff180, then into nowhere
    const program = signatureOf(readHunks(data));
    for (const model of ['A500', 'A1200']) {
      const core = await LibretroCore.create(await nodeCores('amiga'), coreOptions({ machine: 'amiga', model, video: 'pal' }, { name: 'red', data }));
      const events = [];
      const debug = new DebugController((e) => events.push(e.event));
      const load = () => { let n = 0; for (; debug.loadingFrames !== undefined; n++) { assert.equal(debug.runFrame(), false); core.takeAudio(); } return n; };
      debug.setCore(core, { program, limit: 2500 });
      const frames = load();
      assert.ok(frames > 150 && frames < 1500, `${model}: ${frames} frames`);
      assert.deepEqual(events, [], 'nobody is debugging');
      core.reset(true);
      debug.reloaded();
      assert.equal(debug.loadingFrames, 0, 'again after a reset');
      debug.handle({ op: 'attach' });
      debug.handle({ op: 'sections', signatures: [program] });
      while (!events.length) { debug.runFrame(); core.takeAudio(); assert.ok(debug.loadingFrames !== undefined || events.length); }
      assert.deepEqual([events, debug.loadingFrames], [['section'], undefined], 'the debugger hears of it');
      debug.setCore(core, { program: { ...program, bytes: program.bytes.map((v) => v ^ 1) }, limit: 30 });
      assert.equal(load(), 30, 'gives up');
      debug.setCore(core);
      assert.equal(debug.loadingFrames, undefined, 'nothing to wait for');
      console.log(`    ${model}: ${frames} frames`);
    }
  });

  await test('Tests run in every configuration, or only in one', async () => {
    fs.writeFileSync(at('loop.prg'), Uint8Array.of(1, 8, 11, 8, 10, 0, 0x9e, 0x32, 0x30, 0x36, 0x31, 0, 0, 0, 0x4c, 13, 8));
    fs.writeFileSync(at('a.c64test'), 'program loop.prg\ntest "pal"\n  run 50 frames\n  expect cycles > 980000\n');
    fs.writeFileSync(at('retro.json'), JSON.stringify({ machine: 'c64', configurations: { PAL: { video: 'pal' }, NTSC: { video: 'ntsc' } } }));
    const run = async (wanted) => { const out = []; await runTestFile(nodeCores, at('a.c64test'), undefined, (e) => { if (e.event !== 'started') out.push([e.event, e.configuration, e.last]); }, wanted); return out; };
    assert.deepEqual(await run(), [['passed', 'PAL', false], ['failed', 'NTSC', undefined]]);
    assert.deepEqual(await run('PAL'), [['passed', 'PAL', true]]);
    assert.match(String((await run('X'))[0]), /error/);
  });
  fs.rmSync(dir, { recursive: true });
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
