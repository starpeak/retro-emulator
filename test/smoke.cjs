// Smoke test for LibretroCore with VICE x64sc, headless in Node.
// Run: npm run test:smoke (builds first). Needs media/cores/vice_x64sc.* (wasm/build.sh vice).
'use strict';
const assert = require('assert/strict');
const path = require('path');
const { LibretroCore } = require('../out/core/libretro/LibretroCore');
const { retroKey } = require('../out/core/libretro/keymap');

const createCore = require(path.join(__dirname, '../media/cores/vice_x64sc.js'));

function screen(core) {
  const scr = core.readMemory(0x400, 1000);
  const rows = [];
  for (let y = 0; y < 25; y++) {
    rows.push(Array.from(scr.subarray(y * 40, y * 40 + 40), (c) => {
      c &= 0x7f;
      if (c === 0) return '@';
      if (c < 27) return String.fromCharCode(64 + c);
      if (c >= 32 && c < 64) return String.fromCharCode(c);
      return ' ';
    }).join('').trimEnd());
  }
  return rows.join('\n');
}

const run = (core, n) => { for (let i = 0; i < n; i++) core.runFrame(); };

// Press and release a key, a few frames each so that the C64's keyboard scan sees it.
function type(core, codes) {
  for (const code of codes) {
    const k = retroKey(code);
    core.key(k, true); run(core, 3);
    core.key(k, false); run(core, 3);
  }
}

async function test(name, fn) {
  const t0 = Date.now();
  await fn();
  console.log(`ok  ${name} (${Date.now() - t0} ms)`);
}

(async () => {
  await test('Boots to READY. without content', async () => {
    const core = await LibretroCore.create(createCore);
    run(core, 150);
    assert.match(screen(core), /READY\./);
    assert.equal(core.av.fps.toFixed(3), '50.125');
    const { width, height } = core.frameSize();
    assert.equal(core.framebuffer().length, width * height * 4);
  });

  await test('Keyboard: PRINT 42', async () => {
    const core = await LibretroCore.create(createCore);
    run(core, 150);
    type(core, ['KeyP', 'KeyR', 'KeyI', 'KeyN', 'KeyT', 'Space', 'Digit4', 'Digit2', 'Enter']);
    run(core, 20);
    const s = screen(core);
    assert.match(s, /PRINT 42\n 42/, s);
  });

  await test('Start a PRG', async () => {
    const text = Buffer.from('"SMOKE OK"', 'latin1');
    const line = Buffer.concat([Buffer.from([0, 0, 10, 0, 0x99, 0x20]), text, Buffer.from([0])]);
    line.writeUInt16LE(0x0801 + line.length, 0);
    const prg = Buffer.concat([Buffer.from([0x01, 0x08]), line, Buffer.from([0, 0])]);
    const core = await LibretroCore.create(createCore, { content: { name: 'smoke.prg', data: prg } });
    run(core, 300);
    assert.match(screen(core), /SMOKE OK/);
  });

  await test('Save and load a snapshot', async () => {
    const core = await LibretroCore.create(createCore);
    run(core, 150);
    const snap = core.saveSnapshot();
    assert.ok(snap.length > 1000);
    core.writeMemory(0x428, new Uint8Array(40).fill(0x20)); // line 1: heading
    assert.doesNotMatch(screen(core).split('\n')[1], /COMMODORE/);
    core.loadSnapshot(snap);
    assert.match(screen(core), /COMMODORE 64/);
  });
})().catch((e) => { console.error(e); process.exit(1); });
