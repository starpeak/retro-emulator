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

// Minimal BASIC tokenizer for test programs: only the commands we need.
const TOKENS = { PRINT: 0x99, POKE: 0x97, GOTO: 0x89 };
function basic(lines) {
  let addr = 0x0801;
  const parts = [Buffer.from([0x01, 0x08])];
  for (const [num, text] of lines) {
    const bytes = [];
    let inString = false;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '"') inString = !inString;
      const word = !inString && Object.keys(TOKENS).find((t) => text.startsWith(t, i));
      if (word) { bytes.push(TOKENS[word]); i += word.length - 1; } else bytes.push(text.charCodeAt(i));
    }
    const line = Buffer.from([0, 0, num & 255, num >> 8, ...bytes, 0]);
    addr += line.length;
    line.writeUInt16LE(addr, 0);
    parts.push(line);
  }
  parts.push(Buffer.from([0, 0]));
  return Buffer.concat(parts);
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
    const prg = basic([[10, 'PRINT "SMOKE OK"']]);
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

  await test('Sound: SID plays 440 Hz, samples in step with the core', async () => {
    // Voice 1: triangle, frequency value 7493 = 440 Hz at the PAL clock of 985248 Hz, full sustain.
    const prg = basic([
      [10, 'POKE54296,15:POKE54277,0:POKE54278,240:POKE54272,69:POKE54273,29:POKE54276,17'],
      [20, 'GOTO20'],
    ]);
    const core = await LibretroCore.create(createCore, { content: { name: 'ton.prg', data: prg } });
    run(core, 300);
    core.takeAudio();
    const frames = 100;
    run(core, frames);
    const pcm = core.takeAudio();
    const perFrame = pcm.length / 2 / frames;
    const expected = core.av.sampleRate / core.av.fps;
    assert.ok(Math.abs(perFrame - expected) < 2, `${perFrame} samples per frame, expected ${expected.toFixed(1)}`);

    // Frequency from zero crossings of the left channel (DC offset removed).
    const left = Array.from({ length: pcm.length / 2 }, (_, i) => pcm[i * 2]);
    const mean = left.reduce((a, b) => a + b, 0) / left.length;
    let crossings = 0;
    for (let i = 1; i < left.length; i++) if ((left[i - 1] - mean) < 0 && (left[i] - mean) >= 0) crossings++;
    const hz = crossings / (left.length / core.av.sampleRate);
    const peak = Math.max(...left.map((v) => Math.abs(v - mean)));
    console.log(`    ${perFrame.toFixed(1)} samples/frame, ${hz.toFixed(1)} Hz, peak ${peak}`);
    assert.ok(Math.abs(hz - 440) < 440 * 0.02, `${hz.toFixed(1)} Hz instead of 440`);
    assert.ok(peak > 2000, `too quiet: peak ${peak}`);
  });
})().catch((e) => { console.error(e); process.exit(1); });
