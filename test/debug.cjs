// Debugger exports of VICE: breakpoints, single step, registers, memory banks, snapshots while halted.
'use strict';
const assert = require('assert/strict');
const { LibretroCore } = require('../out/core/libretro/LibretroCore');
const { viceOptions } = require('../out/core/libretro/viceOptions');
const createCore = require('../out/headless/nodeCores').nodeCores('c64');

const boot = async (frames = 150) => {
  const core = await LibretroCore.create(createCore, viceOptions({ machine: 'c64' }));
  for (let i = 0; i < frames; i++) core.runFrame();
  return core;
};
// Runs to a stop; throws if there is none.
const until = (core, max = 50) => {
  for (let i = 0; i < max; i++) { const r = core.runFrame(); if (r) return r; }
  throw new Error('no halt');
};
// Put a program at $C000 and jump there.
const jump = (core, code, addr = 0xc000) => {
  core.writeMemory(addr, Uint8Array.from(code));
  core.writeRegister('pc', addr);
};
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };

(async () => {
  await test('Single step: registers, flags, cycles', async () => {
    const core = await boot();
    // SEI; LDA #$80; LDX #$05; TAY; DEX; BNE *-1; PHA; NOP
    jump(core, [0x78, 0xa9, 0x80, 0xa2, 0x05, 0xa8, 0xca, 0xd0, 0xfd, 0x48, 0xea]);
    const { sp } = core.readRegisters();
    const seen = [];
    let clk = core.cycles();
    for (let i = 0; i < 4; i++) {
      core.step();
      const r = core.readRegisters();
      seen.push([r.pc, core.cycles() - clk]);
      clk = core.cycles();
    }
    assert.deepEqual(seen.map((s) => s[0]), [0xc001, 0xc003, 0xc005, 0xc006]);
    seen.forEach(([, c]) => assert.ok(c >= 2 && c < 60, `cycles ${c}`)); // 2, more with VIC DMA
    let r = core.readRegisters();
    assert.deepEqual([r.a, r.x, r.y], [0x80, 5, 0x80]);
    assert.ok(r.p & 0x80, 'N set');
    assert.ok(r.p & 0x04, 'I set');
    core.setBreakpoint(0xc009);
    assert.equal(until(core), 'breakpoint');
    r = core.readRegisters();
    assert.deepEqual([r.pc, r.x], [0xc009, 0]);
    assert.ok(r.p & 0x02, 'Z set');
    core.step();
    assert.equal(core.readRegisters().sp, (sp - 1) & 0xff);
    assert.equal(core.readMemory(0x100 + sp, 1)[0], 0x80);
  });

  await test('Breakpoint: exactly once each time, not any more after deleting', async () => {
    const core = await boot();
    jump(core, [0x78, 0xa2, 0x00, 0xe8, 0x4c, 0x03, 0xc0]); // SEI; LDX #0; loop: INX; JMP loop
    core.setBreakpoint(0xc003);
    for (let x = 0; x < 10; x++) {
      assert.equal(until(core), 'breakpoint');
      const r = core.readRegisters();
      assert.deepEqual([r.pc, r.x], [0xc003, x]);
    }
    core.clearBreakpoint(0xc003);
    for (let i = 0; i < 10; i++) assert.equal(core.runFrame(), null);
  });

  await test('Breakpoint at the first instruction of the IRQ routine, return to the old position', async () => {
    const core = await boot();
    jump(core, [0x58, 0x4c, 0x01, 0xc0]); // CLI; JMP *
    core.setBreakpoint(0xff48); // entry through $FFFE
    assert.equal(until(core), 'breakpoint');
    const r = core.readRegisters();
    assert.equal(r.pc, 0xff48);
    const [, lo, hi] = core.readMemory(0x101 + r.sp, 3);
    assert.equal(lo | (hi << 8), 0xc001);
    assert.equal(until(core), 'breakpoint'); // the next IRQ
  });

  await test('Halt: nothing runs on, not even through snapshots; continuing works', async () => {
    const core = await boot();
    core.halt();
    const before = core.readRegisters();
    const clk = core.cycles();
    const snap = core.saveSnapshot();
    core.saveSnapshot();
    assert.deepEqual(core.readRegisters(), before);
    assert.equal(core.cycles(), clk);
    for (let i = 0; i < 5; i++) assert.equal(core.runFrame(), null);
    assert.ok(core.cycles() > clk + 4 * 19000);
    core.halt();
    core.loadSnapshot(snap);
    assert.deepEqual(core.readRegisters(), before);
    assert.equal(core.cycles(), clk);
  });

  await test('Memory banks: ROM, RAM below it, I/O without side effects', async () => {
    const core = await boot();
    core.halt();
    core.writeMemory(0xa000, Uint8Array.of(0x55));
    assert.equal(core.readMemory(0xa000, 1, 'ram')[0], 0x55);
    assert.equal(core.readMemory(0xa000, 1)[0], 0x94); // BASIC ROM, cold start $E394
    assert.equal(core.readMemory(0xa000, 1, 'rom')[0], 0x94);
    assert.equal(core.readMemory(0xd020, 1, 'io')[0] & 15, 14); // border colour light blue
    // $DC0D clears itself on a real read. At the start of the IRQ handler the timer interrupt is still
    // pending; repeated reads by the debugger must not acknowledge it.
    core.setBreakpoint(0xff48);
    assert.equal(until(core), 'breakpoint');
    // Bit 0 only: VICE does not return the summary bit 7 when reading without side effects.
    for (let i = 0; i < 3; i++) assert.equal(core.readMemory(0xdc0d, 1)[0] & 1, 1);
    core.clearBreakpoint(0xff48);
    core.setBreakpoint(0xea81); // right after LDA $DC0D in the KERNAL
    assert.equal(until(core), 'breakpoint');
    assert.equal(core.readMemory(0xdc0d, 1)[0] & 1, 0);
    assert.throws(() => core.readMemory(0xffff, 2), RangeError);
  });

  await test('Watch addresses: write, read, INC, zero page, stack, RAM below ROM, instruction fetch', async () => {
    const core = await boot();
    const run = (code, watches) => {
      jump(core, [0x78, ...code, 0x4c, 0x01 + code.length, 0xc0]); // SEI; code; JMP *
      core.watch(watches.map(([addr, read, write]) => ({ addr, len: 1, read, write })));
      const r = core.runFrame();
      const hits = core.takeAccesses().map((a) => [a.addr, a.write, a.old, a.value, a.pc]);
      const { pc } = core.readRegisters();
      core.watch([]);
      return [r, pc, hits];
    };
    core.writeMemory(0x2000, Uint8Array.of(7));
    core.writeMemory(0xfb, Uint8Array.of(1));
    core.writeMemory(0xa000, Uint8Array.of(3));
    assert.deepEqual(run([0xa9, 0x09, 0x8d, 0x00, 0x20], [[0x2000, false, true]]), ['watch', 0xc006, [[0x2000, true, 7, 9, 0xc003]]]);
    assert.deepEqual(run([0xad, 0x00, 0x20], [[0x2000, true, false]]), ['watch', 0xc004, [[0x2000, false, 9, 9, 0xc001]]]);
    assert.deepEqual(run([0xad, 0x00, 0x20], [[0x2000, false, true]])[0], null); // reading is not writing
    assert.deepEqual(run([0xee, 0x00, 0x20], [[0x2000, true, true]])[2], [[0x2000, true, 9, 10, 0xc001]]); // INC: one access
    assert.deepEqual(run([0xa2, 0x80, 0xa9, 0x05, 0x95, 0x7b], [[0xfb, false, true]])[2], [[0xfb, true, 1, 5, 0xc005]]); // STA $7B,X
    assert.deepEqual(run([0xa9, 0x06, 0x8d, 0x00, 0xa0], [[0xa000, false, true]])[2], [[0xa000, true, 3, 6, 0xc003]]);
    const { sp } = core.readRegisters();
    assert.deepEqual(run([0xa9, 0x44, 0x48], [[0x100 + sp, false, true]])[2].map((h) => h[3]), [0x44]); // PHA
    assert.equal(run([0xea, 0xea], [[0xc001, true, false], [0xc002, true, false], [0xc005, true, false]])[0], null); // fetching is not reading
    // Accesses that were not fetched halt the CPU again, the program does not run on.
    jump(core, [0x78, 0xee, 0x00, 0x20, 0x4c, 0x01, 0xc0]);
    core.watch([{ addr: 0x2000, len: 1, read: false, write: true }]);
    assert.equal(core.runFrame(), 'watch');
    const clk = core.cycles();
    assert.equal(core.runFrame(), 'watch');
    assert.equal(core.cycles(), clk);
    assert.equal(core.takeAccesses().length, 1);
    assert.equal(core.runFrame(), 'watch');
    assert.equal(core.readRegisters().pc, 0xc004);
  });

  await test('Speed: hook off and with a breakpoint', async () => {
    const core = await boot();
    const time = () => { const t = performance.now(); for (let i = 0; i < 300; i++) core.runFrame(); return performance.now() - t; };
    time();
    const off = time();
    core.setBreakpoint(0xc000);
    const on = time();
    core.watch([{ addr: 0xc000, len: 1, read: true, write: true }]);
    const watching = time();
    console.log(`    300 frames: ${off.toFixed(0)} ms without, ${on.toFixed(0)} ms with breakpoint, ${watching.toFixed(0)} ms with a watched address`);
  });
})().catch((e) => { console.error(e); process.exit(1); });
