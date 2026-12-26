// The Commodore ROMs: from a folder with any names, by download with checksums, what is missing; the cores contain none.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { MACHINES } = require('../out/core/libretro/machines');
const { nodeCores } = require('../out/headless/nodeCores');
const { copyRoms, downloadRoms, romFolder, romsFor, ROMS } = require('../out/roms');

const installed = romFolder();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-roms-'));
const at = (f) => path.join(dir, f);
const names = Object.keys(ROMS);
const test = async (name, fn) => { await fn(); console.log(`ok  ${name}`); };

(async () => {
  await test('Every computer gets its ROMs, Amiga and Atari need none', async () => {
    for (const machine of Object.keys(MACHINES)) {
      const roms = romsFor(machine);
      assert.ok(roms, `${machine}: npm run install:roms`);
      assert.equal(Object.keys(roms).length > 14, !['amiga', 'atari'].includes(machine), machine);
      assert.equal(romsFor(machine, at('none')) === undefined, !['amiga', 'atari'].includes(machine), machine);
    }
  });

  await test('From a folder: other names, folders in it, files that are no ROMs, some missing', async () => {
    fs.mkdirSync(at('mine/deep/er'), { recursive: true });
    names.slice(1).forEach((n, i) => fs.copyFileSync(path.join(installed, n), at(`mine/${i % 2 ? 'deep/er/' : ''}${i}.rom`)));
    fs.writeFileSync(at('mine/fake.bin'), new Uint8Array(8192));
    assert.deepEqual(await copyRoms(at('mine'), at('a')), [names[0]]);
    fs.copyFileSync(path.join(installed, names[0]), at('mine/last'));
    assert.deepEqual(await copyRoms(at('mine'), at('a')), []);
    assert.deepEqual(romsFor('c128', at('a')), romsFor('c128'));
  });

  await test('Download: all or nothing, checked, can be cancelled', async () => {
    let wrong = true;
    const server = http.createServer((q, r) => {
      const name = decodeURIComponent(q.url.slice(1));
      r.end(wrong && name === names[30] ? 'something else' : fs.readFileSync(path.join(installed, name)));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const source = `http://127.0.0.1:${server.address().port}/`;
    const get = (signal = new AbortController().signal) => { const parts = []; return downloadRoms(signal, (p) => parts.push(p), at('b'), source).then(() => parts); };
    await assert.rejects(get(), /checksum/);
    assert.deepEqual(fs.readdirSync(at('b')), [], 'nothing left behind');
    await assert.rejects(get(AbortSignal.abort()));
    wrong = false;
    const parts = await get();
    assert.deepEqual([parts.length, parts.at(-1)], [names.length, 1]);
    assert.ok(romsFor('pet', at('b')));
    server.close();
  });

  await test('Without ROMs the message names the command', async () => {
    process.env.RETRO_EMULATOR_ROMS = at('none');
    assert.throws(() => nodeCores('vic20'), /Install Commodore ROMs/);
    assert.equal(typeof nodeCores('amiga'), 'function');
    delete process.env.RETRO_EMULATOR_ROMS;
  });

  await test('No core contains a ROM', async () => {
    for (const file of new Set(Object.values(MACHINES).map((m) => m.core))) {
      const core = fs.readFileSync(path.join(__dirname, '..', 'media', 'cores', `${file}.wasm`));
      for (const name of names) {
        const rom = fs.readFileSync(path.join(installed, name));
        for (let o = 0; o + 64 <= rom.length; o += 1024) {
          const part = rom.subarray(o, o + 64);
          assert.ok(new Set(part).size < 24 || !core.includes(part), `${name} in ${file}`);
        }
      }
    }
  });
  fs.rmSync(dir, { recursive: true });
})().catch((e) => { console.error(e); process.exit(1); });
