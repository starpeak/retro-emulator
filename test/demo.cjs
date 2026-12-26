// Example examples/c64/demo-asm: no flicker in the quiet lines, music, then in the debugger.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const { LibretroCore } = require('../out/core/libretro/LibretroCore');
const { viceOptions } = require('../out/core/libretro/viceOptions');
const { DebugController } = require('../out/debug/DebugController');
const { loadSymbols } = require('../out/debug/symbols');

const dir = path.join(__dirname, '..', 'examples', 'c64', 'demo-asm');
const sym = loadSymbols(path.join(dir, 'demo.dbg'));
const asm = fs.readFileSync(path.join(dir, 'demo.asm'), 'utf8').split('\n');
const source = (pc) => { const l = sym.lineAt(pc); return l && asm[l.line - 1].trim(); };
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };

(async () => {
  const core = await LibretroCore.create(require('../out/headless/nodeCores').nodeCores('c64'), {
    ...viceOptions({ machine: 'c64' }), content: { name: 'demo.prg', data: fs.readFileSync(path.join(dir, 'demo.prg')) },
  });
  let stops = [];
  const c = new DebugController((e) => stops.push(e.reason ?? e.event));
  c.setCore(core);
  while (core.autostartBusy) c.runFrame();
  for (let i = 0; i < 150; i++) c.runFrame();

  await test('Picture: 600 frames without stripes above and below the scroller, every frame finished in time', async () => {
    const { width, height } = core.frameSize();
    const word = (label) => { const [l, h] = core.readMemory(sym.labels.get(label), 2); return l | (h << 8); };
    const first = word('frames');
    core.takeAudio();
    for (let i = 0; i < 600; i++) {
      c.runFrame();
      const px = core.framebuffer();
      // The text area starts at picture line 35 (raster line 51); scroller lines 211 to 226.
      for (const raster of [208, 209, 210, 227, 228, 229]) {
        const y = raster - 51 + 35;
        assert.ok(y < height);
        for (let x = 0; x < width; x++) {
          const o = (y * width + x) * 4;
          assert.ok(px[o] + px[o + 1] + px[o + 2] === 0, `frame ${i}, raster line ${raster}, column ${x}`);
        }
      }
    }
    for (let i = 0; i < 300; i++) {
      c.runFrame();
      const px = core.framebuffer();
      for (let raster = 138; raster < 194; raster++) {
        const at = (x) => ((raster - 16) * width + x) * 4;
        // The text area is columns 32 to 351; up to two characters on the left until the colour is written.
        const want = at(200);
        for (let x = 48; x < 352; x++) for (let k = 0; k < 3; k++) assert.equal(px[at(x) + k], px[want + k], `frame ${i}, bar line ${raster}, column ${x}`);
      }
    }
    assert.ok(Math.abs(((word('frames') - first) & 0xffff) - 900) <= 1);
    let peak = 0;
    for (const v of core.takeAudio()) peak = Math.max(peak, Math.abs(v));
    assert.ok(peak > 8000 && peak < 32700, `peak ${peak}`);
  });

  await test('Debugger: stop in the interrupt, over subroutines, steps in the main program despite interrupts', async () => {
    const run = (what) => { stops = []; for (let i = 0; i < 100 && !stops.length; i++) c.runFrame(); assert.deepEqual(stops, [what]); };
    const step = (mode) => {
      const line = sym.lineAt(core.readRegisters().pc);
      stops = [];
      c.handle({ op: 'step', mode, range: [line.start, line.end], code: sym.code() });
      for (let i = 0; i < 100 && !stops.length; i++) c.runFrame();
      assert.deepEqual(stops, ['step']);
      return core.readRegisters().pc;
    };
    c.handle({ op: 'breakpoints', list: [{ addr: sym.labels.get('nextRow') }] });
    run('breakpoint');
    assert.deepEqual(c.handle({ op: 'state' }).calls.slice(0, 2).map((f) => sym.labelAt(f.target)), ['nextRow', 'playMusic']);
    assert.match(source(step('out')), /jsr playBass/);
    assert.match(source(step('over')), /jsr playChord/);
    assert.equal(sym.nearest(step('in')), 'playChord');
    // In the main program: every step stays there although three interrupts arrive per frame.
    const idle = sym.labels.get('idle');
    c.handle({ op: 'breakpoints', list: [{ addr: idle }] });
    c.resume();
    run('breakpoint');
    c.handle({ op: 'breakpoints', list: [] });
    const from = core.cycles();
    while (core.cycles() - from < 3 * 19656) {
      const l = sym.lineAt(step('in'));
      assert.ok(l && l.start >= idle && l.start < sym.labels.get('clearScreen'), 'step ends outside of the main program');
    }
  });
})().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
