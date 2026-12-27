// The display list of the Atari: decoder with lists of its own and against what ANTIC does, breakpoints in it.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { displayList, LIST_REGISTERS } = require('../out/debug/antic');
const { displayListAt, displayListLines, readDisplayList } = require('../out/debug/displayList');
const { Machine } = require('../out/headless/Machine');
const { nodeCores } = require('../out/headless/nodeCores');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-display-list-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
process.env.RETRO_EMULATOR_ROMS = path.join(dir, 'roms'); // the same everywhere: with the free ones
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
const example = (name, file) => path.join(__dirname, '..', 'examples', 'atari', name, file);

/** lists: address -> bytes */
const reader = (lists, { dmactl = 0x22, start = 0x2000, vscroll = 0, now = 0 } = {}) => {
  const mem = new Uint8Array(0x10000);
  for (const [addr, bytes] of Object.entries(lists)) mem.set(bytes, Number(addr));
  const regs = new Uint8Array(LIST_REGISTERS.len);
  regs[LIST_REGISTERS.width] = dmactl;
  regs[LIST_REGISTERS.vscroll] = vscroll;
  regs.set([start & 255, start >> 8], LIST_REGISTERS.start);
  regs.set([now & 255, now >> 8], LIST_REGISTERS.now);
  return async ({ addr, len, bank }) => (bank === 'chipregs' ? regs : mem).slice(addr, addr + len);
};
const show = async (lists, options, start) => displayListLines(await readDisplayList(reader(lists, options), start)).map((l) => l.text.replace(/ +;/, ' ;'));

const ofMachine = (m) => async (r) => m.request(r);
const word = (v) => [v & 255, v >> 8];
/** A program that only shows a list, at $3000. poke: address and value; behind the vertical blank, so that the system does not write over it. */
async function shows(list, pokes) {
  const code = [0xa9, 0, 0x8d, 0x30, 2, 0xa9, 0x30, 0x8d, 0x31, 2, ...pokes.flatMap(([addr, value]) => [0xa9, value, 0x8d, ...word(addr)])];
  code.push(0x4c, ...word(0x2000 + code.length));
  const segment = (start, bytes) => [...word(start), ...word(start + bytes.length - 1), ...bytes];
  const file = path.join(dir, 'list.xex');
  fs.writeFileSync(file, Uint8Array.from([0xff, 0xff, ...segment(0x3000, list), ...segment(0x2000, code), ...segment(0x2e0, word(0x2000))]));
  const { machine: m } = await Machine.start(nodeCores, { program: file });
  m.run(10);
  return m;
}
/** Halts at every instruction and compares the line of the picture. */
async function compare(m) {
  const { code } = await readDisplayList(ofMachine(m));
  const different = [];
  for (const { at, line } of code) {
    m.setBreakpoints({ list: [], data: [], copper: [{ addr: at }] });
    const r = m.run(3);
    const { rasterLine } = m.state().registers;
    // The CPU may finish its instruction, wait for the end of the line, or just have reached it.
    if (r.stop !== 'copper' || r.copper !== at || rasterLine < line || rasterLine > line + 1) different.push([at.toString(16), line, rasterLine, r.stop]);
  }
  m.setBreakpoints({ list: [], data: [], copper: [] });
  assert.deepEqual(different, []);
  return code;
}

(async () => {
  await test('Modes, addresses, interrupts, jumps, end', async () => {
    assert.deepEqual(await show({ 0x2000: [0x70, 0xf0, 0x42, 0xf0, 0x4f, 0x02, 0x01, 0, 0x24], 0x2400: [0xd7, 0, 0x30, 0x0f, 0x41, 0, 0x20] }, { now: 0x2400 }), [
      'Display list $2000:',
      '  $2000  70          8  BLANK ; 8 lines',
      '  $2001  F0         16  BLANK DLI ; 8 lines, interrupt in line 23',
      '  $2002  42 F0 4F   24  MODE 2 LMS $4FF0 ; 8 lines, Text, 40 bytes from $4FF0',
      '  $2005  02         32  MODE 2 ; 8 lines, Text, 40 bytes from $4018', // the counter stays within 4 KB
      '  $2006  01 00 24   40  JMP $2400 ; 1 line',
      '> $2400  D7 00 30   41  MODE 7 LMS $3000 DLI HSCROLL ; 16 lines, Text, 24 bytes from $3000, interrupt in line 56',
      '  $2403  0F         57  MODE 15 ; 1 line, Bitmap, 40 bytes from $3018',
      '  $2404  41 00 20   58  JVB $2000 ; waits for the next picture',
    ]);
  });
  await test('Display off, another list, no end, around 1 KB', async () => {
    const lists = { 0x23ff: [0x02], 0x2000: [0x41, 0xff, 0x23] };
    assert.deepEqual(await show(lists, { dmactl: 0, now: 0x2000 }), ['Display list $2000 (display off):', '  $2000  41 FF 23    8  JVB $23FF ; waits for the next picture']);
    assert.deepEqual((await show(lists, { dmactl: 0x21 }, 0x23ff)).slice(1).map((l) => l.slice(2, 7)), ['$23FF', '$2000']);
    const endless = await show({}, {}, 0x5000);
    assert.deepEqual([endless.length, endless.at(-1)], [242, '  …']);
    assert.equal(await displayListAt(reader(lists), 0x23ff), '$23FF  line 8: MODE 2 ; 8 lines, Text, 40 bytes from $0000');
  });
  await test('Fine scrolling changes the heights', () => {
    const mem = new Uint8Array(0x10000);
    mem.set([0x62, 0, 0x40, 0x22, 0x02, 0x02, 0x41, 0, 0], 0);
    assert.deepEqual(displayList(mem, 0, 2, 3).map((i) => i.lines), [5, 8, 4, 8, 215]);
    assert.deepEqual(displayList(mem, 0, 2, 0).map((i) => i.lines), [8, 8, 1, 8, 215]);
  });
  await test('The lines are those of ANTIC: with vertical scrolling and jumps', async () => {
    const list = [0x70, 0x70, 0x70, 0x62, 0, 0x40, 0x27, 0x02, 0x01, 0x40, 0x30];
    const code = await compare(await shows([...list, ...Array(0x40 - list.length).fill(0), 0x24, 0x04, 0x30, 0x0e, 0x0d, 0x41, 0, 0x30], [[0xd405, 5]]));
    assert.deepEqual(code.map((i) => i.lines), [8, 8, 8, 3, 16, 6, 1, 3, 6, 4, 1, 2, 174]);
  });
  await test('The lines are those of ANTIC: BASIC and the example', async () => {
    const { machine: basic } = await Machine.start(nodeCores, { emulation: { machine: 'atari' } });
    basic.run(200); // before, breakpoints are off as while a program is loading
    assert.equal((await compare(basic)).length, 3 + 24 + 1);
    const { machine: m } = await Machine.start(nodeCores, { program: example('demo-asm', 'retro.json') });
    m.run(50);
    const code = await compare(m);
    assert.ok(code.length > 100 && code.at(-1).waits);
    // Halted anywhere, the marked instruction is the one of this line.
    for (let i = 0; i < 20; i++) {
      m.step('in', true);
      for (let n = 0; n < 97; n++) m.step('in', true);
      const { code: all, now } = await readDisplayList(ofMachine(m));
      const { rasterLine } = m.state().registers;
      const here = all.find((x) => x.at === now);
      if (rasterLine >= 8 && rasterLine < 248) assert.ok(rasterLine >= here.line && rasterLine <= here.line + here.lines, `line ${rasterLine}, marked ${here.line}`);
    }
  });
  await test('Breakpoints: once per picture, conditions, log, together with one of the CPU, no change of the timing', async () => {
    const start = async () => { const { machine } = await Machine.start(nodeCores, { program: example('demo-asm', 'retro.json') }); machine.run(50); return machine; };
    const m = await start();
    const { code } = await readDisplayList(ofMachine(m));
    const set = (...copper) => m.setBreakpoints({ list: [], data: [], copper });
    const [title, end] = [code.find((i) => i.mode === 7).at, code.at(-1).at];
    set({ addr: title });
    let cycles;
    for (let i = 0; i < 3; i++) {
      assert.deepEqual([m.run(5).copper, (await readDisplayList(ofMachine(m))).now], [title, title]);
      const now = m.state().cycles;
      if (i) assert.ok(Math.abs(now - cycles - 312 * 114) < 120, `${now - cycles} cycles later`);
      cycles = now;
    }
    set({ addr: title, hit: { from: 3 } });
    assert.equal(m.run(10).copper, title);
    set({ addr: title, log: ['x'] }, { addr: end });
    m.run(5);
    const both = m.run(5);
    assert.deepEqual([both.copper, both.log], [end, ['x']]);
    set();
    assert.equal(m.run(5).stop, undefined);
    // Halting often leads to the same picture as not halting at all.
    const [a, b] = [await start(), await start()];
    a.setBreakpoints({ list: [], data: [], copper: code.slice(0, 60).map((i) => ({ addr: i.at, log: [''] })) });
    a.run(20);
    b.run(20);
    assert.deepEqual([a.state().registers, a.state().cycles], [b.state().registers, b.state().cycles]);
    assert.ok(Buffer.from(a.core.framebuffer()).equals(Buffer.from(b.core.framebuffer())));
  });
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
