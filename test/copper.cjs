// Decoder for the list of the copper: with lists of its own, and with the one of the demo as the chips run it.
const assert = require('assert/strict');
const path = require('path');
const { readCopper, copperLines, REGISTER_NAMES } = require('../out/debug/copper');
const { CUSTOM_BYTES, REGISTERS } = require('../out/debug/custom');
const { Machine } = require('../out/headless/Machine');
const { nodeCores } = require('../out/headless/nodeCores');

const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
const bytes = (words) => Uint8Array.from(words.flatMap((w) => [w >> 8, w & 255]));

/** lists: address -> words; registers: offset -> word */
const reader = (lists, { registers = {}, chips = 0, now = 0 } = {}) => {
  const ram = new Uint8Array(0x200000);
  for (const [addr, words] of Object.entries(lists)) ram.set(bytes(words), Number(addr));
  const custom = new Uint8Array(CUSTOM_BYTES);
  for (const [reg, value] of Object.entries({ 0x82: 0x1000, 0x86: 0x2000, ...registers })) custom.set(bytes([value]), Number(reg));
  custom[REGISTERS + 3] = chips;
  custom.set(bytes([now >> 16, now & 0xffff]), REGISTERS + 4);
  return async ({ addr, len, bank }) => (bank === 'chipregs' ? custom : ram).slice(addr, addr + len);
};
const show = async (lists, options, start) => copperLines(await readCopper(reader(lists, options), start)).map((l) => l.text.replace(/^(.) (\$\w{6})  \w{4} \w{4}  /, '$1').replace(/ +;/, ' ;'));

(async () => {
  await test('Names of the registers', () => {
    assert.deepEqual([0x02e, 0x096, 0x0a8, 0x0d6, 0x0fe, 0x10c, 0x15e, 0x1be, 0x1dc, 0x1e4, 0x1fc].map((r) => REGISTER_NAMES.get(r)),
      ['COPCON', 'DMACON', 'AUD0VOL', 'AUD3PER', 'BPL8PTL', 'BPLCON4', 'SPR3DATB', 'COLOR31', 'BEAMCON0', 'DIWHIGH', 'FMODE']);
  });
  await test('Lines beyond 255, columns, masks, blitter, addresses in either order', async () => {
    assert.deepEqual(await show({ 0x1000: [0x2c07, 0xfffe, 0xffdf, 0xfffe, 0x2c01, 0xfffe, 0x00e2, 0x5678, 0x00e0, 0x0001, 0x8001, 0x80fe, 0x0001, 0x7ffe, 0xffff, 0xfffe] }), [
      'COP1LC:', ' WAIT line 44, column $06', ' WAIT line 255, column $DE', ' WAIT line 300', ' MOVE $5678,BPL1PTL', ' MOVE $0001,BPL1PTH ; BPL1PT = $015678',
      ' WAIT line & $80 = $80', ' WAIT line 256 ; and the blitter is ready', ' END']);
  });
  await test('Jumps, also changed by the list itself, conditional ones, loops', async () => {
    assert.deepEqual(await show({ 0x1000: [0x0086, 0x3000, 0x6401, 0xffff, 0x008a, 0, 0x0180, 0x0f00, 0x0088, 0], 0x3000: [0x0182, 0x00f0, 0xffff, 0xfffe] }), [
      'COP1LC:', ' MOVE $3000,COP2LCL', ' SKIP line 100', ' MOVE $0000,COPJMP2 ; jumps to $003000, unless skipped', ' MOVE $0F00,COLOR00', ' MOVE $0000,COPJMP1 ; jumps to $001000',
      '', 'COP2LC:', ' MOVE $00F0,COLOR01', ' END']);
    assert.deepEqual(await show({ 0x2000: [0xffff, 0xfffe] }, {}, 2), ['COP2LC:', ' END']);
    assert.deepEqual(await show({ 0x4000: [0xffff, 0xfffe] }, {}, { addr: 0x4000 }), ['$004000:', ' END']);
  });
  await test('Forbidden registers depend on COPCON and Agnus', async () => {
    const list = { 0x1000: [0x0058, 1, 0x0020, 1, 0xffff, 0xfffe] };
    assert.equal((await show(list)).at(-1), ' MOVE $0001,BLTSIZE ; forbidden: the copper stops here');
    assert.equal((await show(list, { registers: { 0x2e: 2 } })).at(-1), ' MOVE $0001,DSKPTH ; forbidden: the copper stops here');
    assert.equal((await show(list, { registers: { 0x2e: 2 }, chips: 1 })).at(-1), ' END');
  });
  await test('Colours, on AGA in banks and halves', async () => {
    const list = { 0x1000: [0x0106, 0x4200, 0x0182, 0xf123, 0xffff, 0xfffe] };
    const colours = async (chips) => copperLines(await readCopper(reader(list, { chips }))).map((l) => l.colour).filter((c) => c !== undefined);
    assert.deepEqual([await colours(0), await colours(4)], [[0x123], [0x123]]);
    assert.equal((await show(list, { chips: 4 }))[2], ' MOVE $F123,COLOR01 ; colour 65, lower halves');
    assert.equal((await show(list))[2], ' MOVE $F123,COLOR01');
  });
  await test('Where the copper is: at the WAIT until the beam gets there', async () => {
    const list = { 0x1000: [0x0180, 0, 0x2c01, 0xfffe, 0x0180, 1, 0xffff, 0xfffe] };
    const current = async (now, line) => (await show(list, { now, registers: { 4: line >> 8, 6: (line & 255) << 8 } })).filter((l) => l[0] === '>');
    assert.deepEqual(await current(0x1008, 10), ['>WAIT line 44']);
    assert.deepEqual(await current(0x1008, 44), ['>MOVE $0001,COLOR00']);
    assert.deepEqual(await current(0x100a, 44), ['>MOVE $0001,COLOR00']);
    assert.deepEqual(await current(0x5000, 44), []);
  });
  await test('Without an end: a limit', async () => {
    const lines = await show({ 0x1000: Array.from({ length: 20000 }, (_, i) => (i & 1 ? 0 : 0x180)) });
    assert.equal(lines.length, 8192 + 2);
    assert.equal(lines.at(-1), ' '.repeat(2) + '…');
  });
  await test('The demo: what the chips have done fits to where the copper is', async () => {
    const { machine: m } = await Machine.start(nodeCores, { program: path.join(__dirname, '..', 'examples', 'amiga', 'demo-asm', 'retro.json'), emulation: {} });
    m.run(300);
    const read = async (r) => m.request(r);
    let places = 0;
    for (let i = 0; i < 40; i++) {
      for (let n = 0; n < 60; n++) m.step('in', true);
      const { blocks, at } = await readCopper(read);
      const { code } = blocks[0];
      const here = code.findIndex((x) => x.addr === at);
      if (here < 0) continue; // at the end of the list
      const { rasterLine } = (await m.state()).registers;
      const last = code.slice(0, here).findLast((x) => x.until !== undefined);
      if (last) assert.ok(last.until >> 8 <= rasterLine, `line ${rasterLine}: ${last.text}`);
      places++;
    }
    assert.ok(places > 5, String(places));
  });
  await test('Breakpoints: MOVE, WAIT when it is over, END, conditions, log, once per picture', async () => {
    const { machine: m } = await Machine.start(nodeCores, { program: path.join(__dirname, '..', 'examples', 'amiga', 'demo-asm', 'retro.json'), emulation: {} });
    m.run(300);
    const { code } = (await readCopper(async (r) => m.request(r))).blocks[0];
    const line = () => m.state().registers.rasterLine;
    const set = (...copper) => m.setBreakpoints({ list: [], data: [], copper });
    const wait = code.find((i) => i.until >> 8 === 100);
    set({ addr: wait.addr });
    for (let i = 0; i < 3; i++) {
      const cycles = m.state().cycles;
      const r = m.run(10);
      assert.deepEqual([r.stop, r.copper], ['copper', wait.addr]);
      assert.ok(line() >= 100 && line() <= 101, `line ${line()}`);
      if (i) assert.ok(Math.abs(m.state().cycles - cycles - 141876) < 2000, 'one picture later'); // 312 lines, sometimes 313
    }
    const move = code[code.indexOf(wait) + 1];
    set({ addr: move.addr });
    assert.deepEqual([m.run(10).copper, (await readCopper(async (r) => m.request(r))).at > move.addr], [move.addr, true]);
    const end = code.at(-1);
    set({ addr: end.addr });
    assert.equal(m.run(10).copper, end.addr);
    assert.ok(line() >= 299 || line() < 3, `line ${line()}`);
    // Together with one of the CPU; steps end there, too.
    set({ addr: wait.addr, hit: { from: 3 } });
    const r = m.run(10);
    assert.deepEqual([r.copper, r.frames], [wait.addr, 3]); // the stop before was at the end of a picture
    set({ addr: wait.addr, log: ['x'] }, { addr: end.addr });
    assert.deepEqual(m.run(10).log, []); // this picture is already behind it
    const both = m.run(10);
    assert.deepEqual([both.copper, both.log], [end.addr, ['x']]);
    set();
    assert.equal(m.run(5).stop, undefined);
  });
  await test('A CPU that sleeps with STOP is halted, too', async () => {
    const { machine: m } = await Machine.start(nodeCores, { emulation: { machine: 'amiga', model: 'A500' } });
    m.run(900);
    const { code } = (await readCopper(async (r) => m.request(r))).blocks.at(-1);
    const wait = code.find((i) => i.until >> 8 > 40 && i.until >> 8 < 300);
    m.setBreakpoints({ list: [], data: [], copper: [{ addr: wait.addr }] });
    const r = m.run(10);
    assert.equal(r.copper, wait.addr);
    const { rasterLine } = m.state().registers;
    assert.ok(rasterLine - (wait.until >> 8) <= 1, `line ${rasterLine} instead of ${wait.until >> 8}`);
  });
})().catch((e) => { console.error(e); process.exit(1); });
