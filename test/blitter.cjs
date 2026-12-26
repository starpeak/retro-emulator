// The blitter as text, and what the core has written down about it; data breakpoints that see DMA.
const assert = require('assert/strict');
const path = require('path');
const { blitLines, describeBlit, logic, rangeOf } = require('../out/debug/blitter');
const { describeAccess } = require('../out/debug/access');
const { Machine } = require('../out/headless/Machine');
const { nodeCores } = require('../out/headless/nodeCores');

const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
const blit = (more) => ({ pc: 0x1000, copper: false, picture: 5, line: 10, con0: 0x09f0, con1: 0, first: 0xffff, last: 0xffff, pointers: [0x10000, 0x20000, 0x30000, 0x40000], modulos: [0, 0, 0, 0], width: 20, height: 256, data: [0, 0, 0], on: true, ...more });
const text = (more) => { const { what, size, details } = describeBlit(blit(more)); return `${what} ${size} ${details}`; };
const demo = path.join(__dirname, '..', 'examples', 'amiga', 'demo-asm', 'retro.json');
const bytes = (words) => Uint8Array.from(words.flatMap((w) => [w >> 8, w & 255]));

(async () => {
  await test('All 256 functions of three channels', () => {
    for (let m = 0; m < 256; m++) {
      const f = new Function('A', 'B', 'C', `return (${logic(m)}) & 1`);
      for (let i = 0; i < 8; i++) assert.equal(f(i >> 2 & 1, i >> 1 & 1, i & 1), m >> i & 1, `${m}: ${logic(m)}`);
    }
    assert.deepEqual([0xf0, 0xca, 0xfc, 0x0a, 0x5a].map(logic), ['A', 'A & B | ~A & C', 'A | B', '~A & C', 'A ^ C']);
  });
  await test('Ranges with modulos, also backwards and negative', () => {
    const range = (more, n = 3) => rangeOf(blit({ width: 2, height: 3, ...more }), n).map((x) => x.toString(16));
    assert.deepEqual(range({}), ['40000', '4000b']);
    assert.deepEqual(range({ modulos: [0, 0, 0, 36] }), ['40000', '40053']);
    assert.deepEqual(range({ con1: 2, modulos: [0, 0, 0, 36] }), ['3ffae', '40001']);
    assert.deepEqual(range({ modulos: [0, 0, 0, 0xffd4] }), ['3ffb0', '40003']); // one row up each time
  });
  await test('Kinds: copy, clear, combine, fill, line, test', () => {
    assert.equal(text({}), 'copy 320 x 256 A $010000-0127FF -> D $040000-0427FF');
    assert.equal(text({ con0: 0x0100 }), 'clear 320 x 256 D $040000-0427FF');
    assert.equal(text({ con0: 0x01f0, data: [0xffff, 0, 0] }), 'set 320 x 256 D $040000-0427FF');
    assert.equal(text({ con0: 0x01f0, data: [0xaaaa, 0, 0] }), 'copy 320 x 256 A = $AAAA -> D $040000-0427FF');
    assert.match(text({ con0: 0x4fca, con1: 0x4000 }), /^combine 320 x 256 A .* B .* C .* -> D .*, D = A & B \| ~A & C, A shifted by 4, B shifted by 4$/);
    // The mask in A only cuts the edges: B through it, the rest from C.
    assert.match(text({ con0: 0x07ca, data: [0xffff, 0, 0], first: 0xff00 }), /D = A & B \| ~A & C, masks \$FF00 \$FFFF$/);
    assert.match(text({ con0: 0x07ca, data: [0xffff, 0, 0] }), /^copy 320 x 256 B /);
    assert.match(text({ con1: 0x12 }), /^fill .*, exclusive, backwards$/);
    assert.match(text({ con1: 0x08 }), /^fill .*, fills only work backwards$/);
    assert.match(text({ con0: 0x08f0 }), /^test 320 x 256 A \$010000-0127FF, D = A$/);
    assert.equal(text({ con0: 0x3b4a, con1: 0x03, data: [0x8000, 0xff00, 0], width: 2, height: 50, modulos: [0, 0, 40, 40] }), 'line 50 dots D $040000 bit 12, 40 bytes per row, pattern $FF00, one dot per row');
    assert.match(text({ on: false }), /DMA is off: it waits$/);
  });
  await test('The demo on OCS and AGA: every blit with the line that started it', async () => {
    for (const configuration of ['OCS (A500)', 'AGA (A1200)']) {
      const { machine: m } = await Machine.start(nodeCores, { program: demo, configuration, emulation: {} });
      m.run(300);
      const answer = m.core.blits();
      const lines = blitLines(answer, m.symbols);
      const all = lines.map((l) => l.text).join('\n');
      assert.match(all, /copy +352 x 16 [^\n]*A shifted by 2, masks \$FFFF \$3FFF, backwards {2}; \$\w{6} moveText[^\n]*\n[^\n]*clear +160 x 272 [^\n]*clearCube[^\n]*\n(?:[^\n]*line +\d+ dots[^\n]*\n)+[^\n]*fill +160 x 272 [^\n]*fillCube/);
      const range = (kind) => new RegExp(`${kind} .*D \\$(\\w{6}-\\w{6})`).exec(all)[1];
      assert.equal(range('clear'), range('fill'));
      for (const b of answer.blits) assert.match(m.disassemble(b.pc, 0, 1)[0].text, /^move\.w .*,\$58\(a6\)/);
      assert.equal(lines.find((l) => /clear/.test(l.text)).source.file.endsWith('demo.asm'), true);
      assert.ok(answer.blits.length > 500);

      // Who writes there? The blitter, and the CPU does not.
      const { pointers: [, , , at] } = answer.blits.find((b) => (b.con0 & 0xff) === 0);
      m.setBreakpoints({ list: [], copper: [], data: [{ addr: at, len: 2, access: 'write' }] });
      const r = m.run(10);
      assert.deepEqual([r.stop, r.access.by], ['data', 'blitter']);
      assert.match(describeAccess(r.access, m.symbols), /written: \$\w{4} → \$0000 by the blitter, started by \$\w{6} clearCube|by the blitter, started by \$\w{6} (fillCube|line)/);
      m.setBreakpoints({ list: [], copper: [], data: [] });
      assert.equal(m.run(5).stop, undefined);
    }
  });
  await test('Started by the copper', async () => {
    const { machine: m } = await Machine.start(nodeCores, { emulation: { machine: 'amiga', model: 'A500' } });
    m.run(200);
    const write = (addr, words) => m.request({ op: 'write', addr, data: bytes(words), bank: 'cpu' });
    write(0x60000, [0x1111, 0x1111, 0x1111, 0x1111]);
    write(0x70000, [0x0040, 0x01f0, 0x0042, 0, 0x0074, 0xffff, 0x0044, 0xffff, 0x0046, 0xffff, 0x0054, 6, 0x0056, 0, 0x0066, 0, 0x0058, 0x0042, 0xffff, 0xfffe]);
    write(0xdff02e, [2]); // the copper may use the blitter
    write(0xdff09a, [0x7fff]); // the system must not come between
    write(0xdff080, [7, 0]);
    write(0xdff096, [0x83c0]);
    m.setBreakpoints({ list: [], copper: [], data: [{ addr: 0x60000, len: 4, access: 'write' }] });
    const r = m.run(10);
    assert.deepEqual(r.access, { addr: 0x60000, size: 2, write: true, value: 0xffff, old: 0x1111, pc: 0x70020, by: 'copper' });
    assert.match(describeAccess(r.access, m.symbols), /by the blitter, started by the copper at \$070020$/);
    m.run(2);
    assert.match(blitLines(m.core.blits(), m.symbols).map((l) => l.text).join('\n'), /set +32 x 1 +D \$060000-060003 {2}; Copper \$070020/);
  });
  await test('The disk', async () => {
    const { core } = (await Machine.start(nodeCores, { program: demo, emulation: {} })).machine;
    core.reset(true);
    const at = () => { const r = core.readMemory(0x20, 4, 'chipregs'); return ((r[0] << 24) | (r[1] << 16) | (r[2] << 8) | r[3]) >>> 0; };
    let from = 0;
    for (let i = 0; i < 900 && !from; i++) { core.runFrame(); const p = at(); if (p > 0x400 && core.readMemory(0x24, 2, 'chipregs')[0] & 0x80) from = p; }
    assert.ok(from, 'the disk is read');
    core.watch([{ addr: from, len: 0x400, read: false, write: true }]);
    let access;
    for (let i = 0; i < 200 && !access; i++) if (core.runFrame() === 'watch') access = core.takeAccesses().find((a) => a.by === 'disk');
    assert.ok(access && access.addr >= from && access.addr < from + 0x400);
    core.watch([]);
    assert.equal(core.runFrame(), null);
  });
})().catch((e) => { console.error(e); process.exit(1); });
