// The ROMs of Commodore and Atari: from a folder with any names, by download with checksums, what is missing; the cores contain none.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { createHash } = require('crypto');
const { crc32, deflateRawSync } = require('zlib');
const { MACHINES } = require('../out/core/libretro/machines');
const { nodeCores } = require('../out/headless/nodeCores');
const { ATARI_ROMS, atariRoms, copyAtariRoms, copyRoms, downloadAtariRoms, downloadRoms, removeAtariRoms, romFolder, romsFor, ROMS } = require('../out/roms');

const installed = romFolder();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-roms-'));
const at = (f) => path.join(dir, f);
const names = Object.keys(ROMS);
const test = async (name, fn) => { await fn(); console.log(`ok  ${name}`); };

(async () => {
  await test('Every computer gets its ROMs, Amiga, Atari and Spectrum need none', async () => {
    process.env.RETRO_EMULATOR_ROMS = installed;
    for (const machine of Object.keys(MACHINES)) {
      const roms = romsFor(machine);
      assert.ok(roms, `${machine}: npm run install:roms`);
      assert.equal(Object.keys(roms).length > 14, !['amiga', 'atari', 'spectrum'].includes(machine), machine);
      assert.equal(romsFor(machine, at('none')) === undefined, !['amiga', 'atari', 'spectrum'].includes(machine), machine);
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

  // Files with the right checksum but no content of Atari: the last four bytes make up for the rest.
  const forged = (size, sum) => {
    const data = Buffer.alloc(size, 0x55);
    const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
    let state = ~sum >>> 0;
    const before = ~crc32(data.subarray(0, size - 4)) >>> 0;
    for (let i = 0; i < 4; i++) { const n = table.findIndex((v) => v >>> 24 === state >>> 24); state = (((state ^ table[n]) << 8) | n) >>> 0; }
    data.writeUInt32LE((state ^ before) >>> 0, size - 4);
    assert.equal(crc32(data), sum);
    return data;
  };
  const zip = (files) => {
    const [parts, list] = [[], []];
    let at = 0;
    for (const [name, data] of files) {
      const packed = deflateRawSync(data);
      const head = Buffer.alloc(30);
      head.writeUInt32LE(0x04034b50); head.writeUInt16LE(8, 8); head.writeUInt32LE(packed.length, 18); head.writeUInt16LE(name.length, 26);
      const entry = Buffer.alloc(46);
      entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(packed.length, 20); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(at, 42);
      parts.push(head, Buffer.from(name), packed);
      list.push(entry, Buffer.from(name));
      at += 30 + name.length + packed.length;
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(at, 16);
    return Buffer.concat([...parts, ...list, end]);
  };

  await test('Atari: from a folder by content, download, removing', async () => {
    fs.mkdirSync(at('atari/deep'), { recursive: true });
    Object.values(ATARI_ROMS).slice(1).forEach(([size, sum], i) => fs.writeFileSync(at(`atari/${i % 2 ? 'deep/' : ''}${i}.bin`), forged(size, sum)));
    fs.writeFileSync(at('atari/fake.rom'), new Uint8Array(16384));
    assert.deepEqual((await copyAtariRoms(at('atari'), at('c'))).sort(), Object.keys(ATARI_ROMS).slice(1).sort());
    assert.deepEqual(Object.keys(romsFor('atari', at('c'))), Object.keys(ATARI_ROMS).slice(1));
    fs.writeFileSync(at('c/ATARI/mine.txt'), 'mine');
    await removeAtariRoms(at('c'));
    assert.deepEqual([atariRoms(at('c')), fs.readdirSync(at('c/ATARI'))], [{}, ['mine.txt']]);
    assert.deepEqual(await copyAtariRoms(at('mine'), at('c')), []);

    const inside = [['ATARIOSB.ROM', 'atariosb.rom'], ['ATARIXL.ROM', 'xl-bb01r2.rom'], ['ATARIBAS.ROM', 'basic-c.rom']].map(([name, known]) => [name, forged(...ATARI_ROMS[known])]);
    const broken = [...inside.slice(0, 2), ['ATARIBAS.ROM', Buffer.alloc(8192)]];
    let body;
    const server = http.createServer((_q, r) => r.end(body));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const get = (archive, sent = archive) => {
      body = sent;
      return downloadAtariRoms(new AbortController().signal, () => {}, at('d'), { url: `http://127.0.0.1:${server.address().port}/`, size: archive.length, sha256: createHash('sha256').update(archive).digest('hex') });
    };
    await assert.rejects(get(zip(inside), zip(broken)), /checksum/);
    await assert.rejects(get(zip(broken)), /expected files/);
    assert.deepEqual(fs.readdirSync(at('d')), [], 'nothing left behind');
    await get(zip(inside));
    assert.deepEqual(Object.keys(atariRoms(at('d'))).sort(), ['atariosb.rom', 'basic-c.rom', 'xl-bb01r2.rom']);
    assert.deepEqual(fs.readdirSync(at('d')), ['ATARI']);
    server.close();
  });

  await test('No core contains a ROM', async () => {
    for (const file of new Set(Object.values(MACHINES).map((m) => m.core))) {
      const core = fs.readFileSync(path.join(__dirname, '..', 'media', 'cores', `${file}.wasm`));
      const all = [...names.map((n) => [n, fs.readFileSync(path.join(installed, n))]), ...Object.entries(atariRoms(installed)).map(([n, d]) => [n, Buffer.from(d)])];
      for (const [name, rom] of all) {
        for (let o = 0; o + 64 <= rom.length; o += 1024) {
          const part = rom.subarray(o, o + 64);
          assert.ok(new Set(part).size < 24 || !core.includes(part), `${name} in ${file}`);
        }
      }
    }
  });
  fs.rmSync(dir, { recursive: true });
})().catch((e) => { console.error(e); process.exit(1); });
