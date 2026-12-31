// ZX Spectrum: models, keyboard, tapes and snapshots, joysticks, the Z80 in debugger and disassembler. Run: node test/spectrum.cjs
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { computerFor } = require('../out/core/libretro/machines');
const { disassembleZ80 } = require('../out/debug/disasmZ80');
const { readVideo, screenRows } = require('../out/debug/screen');
const { Machine } = require('../out/headless/Machine');
const { nodeCores } = require('../out/headless/nodeCores');

const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
const boot = async (model) => (await Machine.start(nodeCores, { emulation: { machine: 'spectrum', model } })).machine;
const text = (m) => screenRows(m.core).map((r) => r.trimEnd()).join('\n');
const registers = (m) => m.state().registers;
const ORG = 0x8000;
/** Puts code into memory and the CPU in front of it. */
const code = (m, bytes, more = {}) => {
  m.setBreakpoints({ list: [], data: [] });
  m.core.writeMemory(ORG, Uint8Array.from(bytes), 'cpu');
  for (const [name, value] of Object.entries({ iff: 0, sp: 0xff00, pc: ORG, ...more })) m.core.writeRegister(name, value);
};
const word = (v) => [v & 255, v >> 8];
const chars = (s) => [...s].map((c) => c.charCodeAt(0));

/** A tape with 10 CLEAR 32767: LOAD ""CODE: RANDOMIZE USR 32768, and the code. */
function tape(program) {
  const block = (flag, data) => { const b = [flag, ...data]; b.push(b.reduce((a, x) => a ^ x, 0)); return [...word(b.length), ...b]; };
  const number = (n) => [...chars(String(n)), 14, 0, 0, ...word(n), 0];
  const header = (type, length, a, b) => block(0, [type, ...chars('test      '), ...word(length), ...word(a), ...word(b)]);
  const line = [0xfd, ...number(32767), 58, 0xef, 34, 34, 0xaf, 58, 0xf9, 0xc0, ...number(ORG), 13];
  const basic = [0, 10, ...word(line.length), ...line];
  return Uint8Array.from([...header(0, basic.length, 10, basic.length), ...block(255, basic), ...header(3, program.length, ORG, ORG), ...block(255, program)]);
}

(async () => {
  await test('Which computer: by the name, by what is in the file', () => {
    const of = (name, data) => { const { machine, model } = computerFor(name, data); return [machine, model]; };
    assert.deepEqual([of('a.tzx'), of('a.dsk'), of('a.z80'), of('a.sna', new Uint8Array(49179)), of('a.sna', new Uint8Array(131103))],
      [['spectrum', undefined], ['spectrum', '+3'], ['spectrum', undefined], ['spectrum', undefined], ['spectrum', '128K']]);
    assert.equal(of('a.tap', tape([0xc9]))[0], 'spectrum');
    assert.equal(of('a.tap', Uint8Array.from(chars('C64-TAPE-RAW\x01')))[0], 'c64');
    const z80 = (version, hardware) => { const d = new Uint8Array(100); d[30] = version; d[34] = hardware; return of('a.z80', d)[1]; };
    assert.deepEqual([z80(23, 0), z80(23, 3), z80(54, 3), z80(54, 4), z80(54, 7), z80(54, 12)], [undefined, '128K', undefined, '128K', '+3', '+2']);
  });

  await test('Models: their texts on the screen', async () => {
    for (const [model, expected] of [['16K', /© 1982 Sinclair Research Ltd/], ['48K', /© 1982 Sinclair Research Ltd/], ['128K', /Tape Tester/], ['+2', /128 BASIC/], ['+2A', /\+3 BASIC/], ['+3', /Drives A:, B: and M: available/]]) {
      const m = await boot(model);
      assert.match(text(m), expected, model);
      assert.equal(m.fps, 50);
    }
  });

  await test('Keyboard: every character, keywords of the 48K, cursor keys', async () => {
    const m = await boot('48K');
    m.type('p"Hi! @#$%&\'()_<>;:^-+=£?/*,.Z9"\n');
    m.run(10);
    assert.match(text(m), /^Hi! @#\$%&'\(\)_<>;:\^-\+=£\?\/\*,\.Z9\n/);
    assert.match(text(m), /0 OK, 0:1/);
    m.type('p7*6{LEFT}{LEFT}{DEL}8\n'); // 7*6 becomes 8*6
    m.run(10);
    assert.match(text(m), /^48$/m);
    assert.throws(() => m.type('ä'), /has no character/);
  });

  await test('Tape: loads and starts by itself, on all models; snapshot', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 're-zx-')), 'test.tap');
    fs.writeFileSync(file, tape([0x3e, 2, 0xd3, 0xfe, 0x18, 0xfe])); // border red
    for (const model of [undefined, '128K', '+3']) {
      const { machine: m, result } = await Machine.start(nodeCores, { program: file, emulation: model && { machine: 'spectrum', model } });
      assert.deepEqual(result.log, []);
      assert.match(text(m), /Bytes: test/);
      assert.equal(readVideo(m.core, 'ula').general[0].value, '2 (Red)');
      m.saveSnapshot('red');
      m.core.writeRegister('pc', 0);
      m.run(100);
      assert.equal(readVideo(m.core, 'ula').general[0].value, '7 (White)');
      m.loadSnapshot('red');
      m.run(2);
      assert.equal(readVideo(m.core, 'ula').general[0].value, '2 (Red)');
    }
  });

  const m = await boot('48K');
  m.run(60); // data breakpoints wait until a program would be loaded

  await test('Joysticks: Kempston in port 1, Sinclair in port 2', () => {
    // IN A,($1F): LD ($9000),A: LD BC,$EFFE: IN A,(C): LD ($9001),A: JR back
    code(m, [0xdb, 0x1f, 0x32, 0, 0x90, 1, 0xfe, 0xef, 0xed, 0x78, 0x32, 1, 0x90, 0x18, 0xf1]);
    const { JOY } = require('../out/core/libretro/LibretroCore');
    const read = () => { m.run(3); const [a, b] = m.core.readMemory(0x9000, 2); return [a & 31, ~b & 31]; };
    assert.deepEqual(read(), [0, 0]);
    m.joystick(1, JOY.B | JOY.RIGHT);
    assert.deepEqual(read(), [17, 0]);
    m.joystick(1, JOY.UP);
    m.joystick(2, JOY.B | JOY.LEFT);
    assert.deepEqual(read(), [8, 17]); // the keys 0 and 6
    m.joystick(1, 0);
    m.joystick(2, 0);
    assert.deepEqual(read(), [0, 0]);
  });

  await test('Disassembler: the lengths of all instructions are those of the CPU', () => {
    const jumps = /^(J|CALL|RET|RST|DJNZ|HALT|LDIR|LDDR|CPIR|CPDR|INIR|INDR|OTIR|OTDR)/;
    let checked = 0;
    for (const prefix of [[], [0xcb], [0xed], [0xdd], [0xfd], [0xdd, 0xcb, 5], [0xfd, 0xcb, 5]]) {
      for (let op = 0; op < 256; op++) {
        const bytes = [...prefix, op, 5, 0x90, 0, 0, 0];
        const i = disassembleZ80((a) => bytes[a] ?? 0, 0);
        assert.deepEqual(i.bytes, bytes.slice(0, i.bytes.length));
        if (jumps.test(i.text) || (/^DB/.test(i.text) && prefix[0] !== 0xed) || (!prefix.length && [0xcb, 0xed, 0xdd, 0xfd].includes(op)) || (prefix.length === 1 && prefix[0] >= 0xdd && prefix[0] !== 0xed && op === 0xcb)) continue;
        code(m, bytes, { hl: 0x9000, bc: 0x9001, de: 0x9002, ix: 0x9010, iy: 0x9010 });
        m.step('in', true);
        assert.equal(registers(m).pc - ORG, i.bytes.length, `${bytes.map((b) => b.toString(16))}: ${i.text}`);
        checked++;
      }
    }
    assert.ok(checked > 1500, String(checked));
  });

  await test('Disassembler: texts', () => {
    const one = (...bytes) => disassembleZ80((a) => bytes[a - 0x8000] ?? 0, 0x8000);
    for (const [expected, ...bytes] of [
      ['LD A,(IX-$02)', 0xdd, 0x7e, 0xfe], ['LD (IX+$05),$12', 0xdd, 0x36, 5, 0x12], ['LD H,(IY+$01)', 0xfd, 0x66, 1], ['LD IXH,IXL', 0xdd, 0x65], ['JP (IX)', 0xdd, 0xe9], ['EX DE,HL', 0xdd, 0xeb],
      ['BIT 7,(HL)', 0xcb, 0x7e], ['SET 0,(IX+$05)', 0xdd, 0xcb, 5, 0xc6], ['RLC (IY+$05),B', 0xfd, 0xcb, 5, 0], ['BIT 1,(IX+$05)', 0xdd, 0xcb, 5, 0x48],
      ['LD BC,($1234)', 0xed, 0x4b, 0x34, 0x12], ['LD ($1234),HL', 0x22, 0x34, 0x12], ['LD ($1234),A', 0x32, 0x34, 0x12], ['LDIR', 0xed, 0xb0], ['IM 2', 0xed, 0x5e], ['RETI', 0xed, 0x4d], ['OUT (C),0', 0xed, 0x71],
      ["EX AF,AF'", 8], ['SUB B', 0x90], ['ADD A,(HL)', 0x86], ['XOR $FF', 0xee, 255], ['OUT ($FE),A', 0xd3, 0xfe], ['RST $38', 0xff], ['PUSH IY', 0xfd, 0xe5], ['ADD IX,IX', 0xdd, 0x29], ['DB $ED,$00', 0xed, 0],
    ]) assert.deepEqual([one(...bytes).text, one(...bytes).bytes], [expected, bytes]);
    assert.deepEqual([one(0xdd, 0xdd, 0x21).text, one(0xdd, 0xdd, 0x21).bytes], ['DB $DD', [0xdd]]);
    assert.deepEqual([one(0x18, 0xfe).target, one(0x10, 2).target, one(0xc4, 0, 0x90).target, one(0xdf).target], [0x8000, 0x8004, 0x9000, 0x18]);
  });

  await test('Debugger: breakpoint with condition, registers, steps over calls and LDIR, return', () => {
    // 8000 LD B,5; 8002 CALL $8010; 8005 DJNZ $8002; 8007 JR $8007 … 8010 INC HL; 8011 PUSH HL; 8012 POP HL; 8013 RET
    code(m, [6, 5, 0xcd, 0x10, 0x80, 0x10, 0xfb, 0x18, 0xfe, 0, 0, 0, 0, 0, 0, 0, 0x23, 0xe5, 0xe1, 0xc9], { hl: 0x1000 });
    m.setBreakpoints({ list: m.breakpoint('$8012', { condition: 'b == 3 && w[sp] == hl' }), data: [] });
    assert.equal(m.run(5).stop, 'breakpoint');
    let r = registers(m);
    assert.deepEqual([r.pc, r.b, r.bc >> 8, r.hl, r.h, r.sp], [0x8012, 3, 3, 0x1003, 0x10, 0xfefc]);
    assert.deepEqual(m.state().calls[0], { call: 0x8002, target: 0x8010, ret: 0x8005, sp: 0xff00 });
    m.setBreakpoints({ list: [], data: [] });
    assert.equal(m.step('out', true).stop, 'step');
    assert.equal(registers(m).pc, 0x8005);
    m.step('in', true);
    m.step('over', true);
    assert.deepEqual([registers(m).pc, registers(m).hl], [0x8005, 0x1004]);
    for (const [name, value] of [['hl', 0x1234], ['e', 7], ["af'", 0x4321], ['ix', 0xabcd], ['r', 0x85], ['im', 2]]) m.core.writeRegister(name, value);
    r = registers(m);
    assert.deepEqual([r.h, r.l, r.e, r["af'"], r.ix, r.r, r.im], [0x12, 0x34, 7, 0x4321, 0xabcd, 0x85, 2]);
    m.core.writeRegister('im', 1);
    // LDIR
    code(m, [0xed, 0xb0, 0], { hl: 0, de: 0x9000, bc: 100 });
    m.step('over', true);
    assert.deepEqual([registers(m).pc, registers(m).bc], [0x8002, 0]);
    assert.deepEqual(m.core.readMemory(0x9000, 100), m.core.readMemory(0, 100));
  });

  await test('Debugger: HALT is one step, also with interrupts; without them it returns', () => {
    code(m, [0x76, 0, 0], { iff: 1, iy: 0x5c3a });
    m.step('over', true);
    assert.equal(registers(m).pc, 0x8001); // the interrupt has come and gone
    code(m, [0x76, 0]);
    m.step('over', true);
    assert.equal(registers(m).pc, 0x8000);
    // IM 2: table at $FE00, all $FD, handler at $FDFD: EI; RET
    m.core.writeMemory(0xfe00, new Uint8Array(257).fill(0xfd), 'cpu');
    m.core.writeMemory(0xfdfd, Uint8Array.of(0xfb, 0xc9), 'cpu');
    code(m, [0x76, 0], { iff: 1, im: 2, i: 0xfe, sp: 0xfd00 });
    m.step('over', true);
    assert.equal(registers(m).pc, 0x8001);
  });

  await test('Data breakpoints; the ROM stays; time and sound', () => {
    code(m, [0x21, 0, 0x90, 0x36, 7, 0x34, 0x7e, 0x18, 0xfe]); // LD HL,$9000; LD (HL),7; INC (HL); LD A,(HL)
    m.core.writeMemory(0x9000, Uint8Array.of(1), 'cpu');
    m.setBreakpoints({ list: [], data: [m.dataBreakpoint('$9000', 'write', 1)] });
    assert.deepEqual(m.run(2).access, { addr: 0x9000, size: 1, write: true, value: 7, old: 1, pc: 0x8003 });
    assert.deepEqual(m.run(2).access, { addr: 0x9000, size: 1, write: true, value: 8, old: 7, pc: 0x8005 });
    m.setBreakpoints({ list: [], data: [m.dataBreakpoint('$9000', 'read', 1)] });
    assert.equal(m.run(2).access.pc, 0x8006);
    const [first] = m.core.readMemory(0, 1);
    m.core.writeMemory(0, Uint8Array.of(first ^ 255), 'cpu');
    assert.equal(m.core.readMemory(0, 1)[0], first);
    code(m, [0x18, 0xfe]);
    m.run(1);
    const before = m.state().cycles;
    m.run(50);
    assert.ok(Math.abs(m.state().cycles - before - 50 * 69888) < 30);
    code(m, [0x3e, 0x10, 0xee, 0x10, 0xd3, 0xfe, 6, 0x60, 0x10, 0xfe, 0x18, 0xf6]); // speaker
    assert.ok(m.run(20).peak > 0.2);
  });
})().catch((e) => { console.error(e); process.exit(1); });
