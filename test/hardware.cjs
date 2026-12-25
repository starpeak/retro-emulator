// Hardware options of the Amiga as its system sees them, and the C64 with SuperCPU. Apart from amiga.cjs, so that both run at the same time.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Machine } = require('../out/headless/Machine');
const { nodeCores } = require('../out/headless/nodeCores');
const { screenRows } = require('../out/debug/screen');

// Always AROS: Kickstart 3.1 does not see the FPU of a 68060 without 68060.library.
delete process.env.RETRO_EMULATOR_KICKSTARTS;

const root = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-hardware-'));
const at = (f) => path.join(dir, f);
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
const start = async (opts) => (await Machine.start(nodeCores, opts)).machine;

/** CPU flags and largest free memory of exec.library to $60000. */
const PROBE = `
        dc.b "DOS",0
        dc.l 0,880
        move.w 296(a6),d4       ; AttnFlags
        move.l #$80002,d1       ; total of the chip memory
        jsr -216(a6)            ; AvailMem
        move.l d0,d5
        move.l #$80004,d1       ; fast
        jsr -216(a6)
        move.w #$4000,$dff09a
        lea $60000,a0
        move.w d4,4(a0)
        move.l d5,8(a0)
        move.l d0,12(a0)
        move.l #$deadbeef,(a0)
.stop:  bra.s .stop
        dcb.b 1024-*,0
`;

(async () => {
  const { assemble, bootDisk } = await import('../scripts/asm68k.mjs');

  await test('CPU, FPU, memory, NTSC: what the system finds', async () => {
    fs.writeFileSync(at('probe.adf'), bootDisk(assemble(PROBE).code));
    const probe = async (emulation) => {
      const m = await start({ program: at('probe.adf'), emulation });
      m.run(emulation.cpu === '68060' ? 300 : 100);
      const mem = Buffer.from(m.core.readMemory(0x60000, 16, 'ram'));
      assert.equal(mem.readUInt32BE(0), 0xdeadbeef, JSON.stringify(emulation));
      const flags = mem.readUInt16BE(4);
      const cpu = flags & 0x80 ? 68060 : flags & 8 ? 68040 : flags & 4 ? 68030 : flags & 2 ? 68020 : flags & 1 ? 68010 : 68000;
      return { cpu, fpu: (flags & 0x70) !== 0, chip: Math.round(mem.readUInt32BE(8) / 1024), fast: Math.round(mem.readUInt32BE(12) / 1024 / 1024), fps: Math.round(m.core.av.fps) };
    };
    const near = (kb, size) => kb > size - 200 && kb <= size;
    const a500 = await probe({});
    assert.ok(a500.cpu === 68000 && !a500.fpu && near(a500.chip, 512) && a500.fps === 50, JSON.stringify(a500));
    const big = await probe({ chipRam: 1024, slowRam: 1024, ramExpansion: 4096, cpu: '68010' });
    assert.ok(big.cpu === 68010 && near(big.chip, 1024) && big.fast >= 4, JSON.stringify(big));
    const a1200 = await probe({ model: 'A1200', video: 'ntsc' });
    assert.ok(a1200.cpu === 68020 && near(a1200.chip, 2048) && a1200.fast === 0 && a1200.fps === 60, JSON.stringify(a1200));
    const card = await probe({ model: 'A1200', cpu: '68030', fpu: '68882', zorro3Ram: 16384 });
    assert.ok(card.cpu === 68030 && card.fpu && card.fast >= 15, JSON.stringify(card));
    const fastest = await probe({ model: 'A4000', cpu: '68060', fpu: 'internal' });
    assert.ok(fastest.cpu >= 68040 && fastest.fpu && fastest.fast >= 7, JSON.stringify(fastest));
  });

  await test('SuperCPU: prompt, faster than the C64, no debugger', async () => {
    const m = await start({ emulation: { machine: 'scpu64' } });
    const count = async (machine) => {
      const c = await start({ emulation: { machine } });
      c.type('ti$="000000":fori=1to3000:next:?"t";ti\n');
      c.run(600);
      return Number(/T (\d+)/.exec(screenRows(c.core).join('\n'))[1]);
    };
    const [slow, fast] = [await count('c64'), await count('scpu64')];
    assert.ok(fast * 8 < slow, `${slow} and ${fast} jiffies`);
    assert.throws(() => m.state(), /There is no debugger for the C64 \+ SuperCPU yet/);
    const demo64 = await start({ program: path.join(root, 'examples/c64/demo-asm/demo.prg'), emulation: { machine: 'scpu64' } });
    assert.ok(demo64.run(100).peak > 0.05);
  });

  fs.rmSync(dir, { recursive: true });
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
