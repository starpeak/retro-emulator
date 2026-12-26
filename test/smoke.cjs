// Smoke test for LibretroCore with VICE x64sc, headless in Node.
// Run: npm run test:smoke (builds first). Needs media/cores/vice_x64sc.* (wasm/build.sh vice) and the ROMs (npm run install:roms).
'use strict';
const assert = require('assert/strict');
const path = require('path');
const { LibretroCore, JOY, LED } = require('../out/core/libretro/LibretroCore');
const { viceOptions } = require('../out/core/libretro/viceOptions');
const { Keyboard } = require('../out/input/Keyboard');
const { retroKey } = require('../out/core/libretro/keymap');

const createCore = require('../out/headless/nodeCores').nodeCores('c64');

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

  await test('Special characters: every character arrives on the C64, with the right shift', async () => {
    const core = await LibretroCore.create(createCore, viceOptions({ machine: 'c64' }));
    const kb = new Keyboard((k, d) => core.key(k, d));
    const step = (n) => { for (let i = 0; i < n; i++) { core.runFrame(); kb.frame(); } };
    step(150);
    // Host Shift pressed for the characters that need Shift on a German keyboard.
    const germanShift = '!"$%&/()=?*:;>_';
    const chars = '!#$%&\'()+-@*:;=,./<>?[]£^_0123456789AZY"';
    for (const c of chars) {
      const shift = germanShift.includes(c);
      if (shift) { kb.press({ code: 'ShiftLeft', key: 'Shift' }); step(2); }
      kb.press({ code: 'X' + c, key: /[A-Z]/.test(c) ? c.toLowerCase() : c });
      kb.release('X' + c); // released at once: the minimum duration has to apply
      step(5);
      if (shift) kb.release('ShiftLeft');
      step(3);
    }
    // screen codes: £ = $1C, up arrow = $1E, left arrow = $1F
    const code = (c) => ({ '£': 0x1c, '^': 0x1e, _: 0x1f, '@': 0, '[': 0x1b, ']': 0x1d })[c]
      ?? (/[A-Z]/.test(c) ? c.charCodeAt(0) - 64 : c.charCodeAt(0));
    const got = [...core.readMemory(0x400 + 6 * 40, chars.length)];
    [...chars].forEach((c, i) => assert.equal(got[i], code(c), `character ${c}: screen code ${got[i]}`));
  });

  await test('Joystick: ports 1 and 2 separate, directions and fire', async () => {
    for (const name of ['joy.prg', 'joy_j1.prg']) {
      const prg = basic([[10, 'GOTO10']]);
      const core = await LibretroCore.create(createCore, viceOptions({ machine: 'c64' }, { name, data: prg }));
      run(core, 300);
      // Machine code at $C000: DDRs to input, copy the ports to $C100/$C101; through the IRQ vector.
      const code = [0xa9, 0xff, 0x8d, 0x00, 0xdc, 0xad, 0x01, 0xdc, 0x8d, 0x00, 0xc1, 0xad, 0x00, 0xdc, 0x8d, 0x01, 0xc1, 0x4c, 0x31, 0xea];
      core.writeMemory(0xc000, Uint8Array.from(code));
      core.writeMemory(0x0314, Uint8Array.of(0x00, 0xc0));
      const bits = [[JOY.UP, 1], [JOY.DOWN, 2], [JOY.LEFT, 4], [JOY.RIGHT, 8], [JOY.B, 16]];
      for (const port of [1, 2]) {
        for (const [state, bit] of bits) {
          core.joystick(port, state);
          run(core, 4);
          const read = [...core.readMemory(0xc100, 2)].map((v) => ~v & 31);
          assert.deepEqual(read, port === 1 ? [bit, 0] : [0, bit], `${name}, Port ${port}, Bit ${bit}`);
          core.joystick(port, 0);
          run(core, 2);
        }
      }
    }
  });

  await test('Drive LED lights up while loading', async () => {
    const leds = [];
    // Empty, unformatted D64: LOAD fails, but the drive still spins up.
    const core = await LibretroCore.create(createCore, {
      ...viceOptions({ machine: 'c64' }), content: { name: 'leer.d64', data: new Uint8Array(174848) },
      onLed: (n, state) => leds.push([n, state]),
    });
    run(core, 600);
    assert.ok(leds.some(([n, s]) => n === LED.DRIVE && s), JSON.stringify(leds));
  });
})().catch((e) => { console.error(e); process.exit(1); });
