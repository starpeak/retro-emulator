// ROMs of the user in the retro.json: every computer really runs with them, drives too; mistakes; writing the entry.
// The ROMs are the installed ones with a changed text.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { customRoms } = require('../out/customRoms');
const { fitting } = require('../out/core/libretro/choices');
const { familyOf, MACHINES } = require('../out/core/libretro/machines');
const { romRoles } = require('../out/core/libretro/romRoles');
const { readManifest, saveRom } = require('../out/manifest');
const { romFolder, romsFor } = require('../out/roms');
const { screenRows } = require('../out/debug/screen');
const { Machine } = require('../out/headless/Machine');
const { nodeCores } = require('../out/headless/nodeCores');

delete process.env.RETRO_EMULATOR_KICKSTARTS;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 're-custom-'));
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
const text = (m) => screenRows(m.core).map((r) => r.trimEnd()).join('\n');
const installed = (name) => fs.readFileSync(path.join(romFolder(), name));
let folders = 0;
/** A folder with a retro.json and these files. */
function folder(manifest, files = {}) {
  const dir = path.join(root, String(folders++));
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'retro.json'), JSON.stringify(manifest));
  for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), data);
  return dir;
}
/** The ROM with another text of the same length; the last letter of a word may have bit 7 set. */
function changed(name, from, to) {
  const rom = Buffer.from(installed(name));
  const plain = Buffer.from(rom.map((b) => b & 0x7f));
  assert.ok(plain.includes(from) && from.length === to.length, `${from} in ${name}`);
  for (let at = plain.indexOf(from); at >= 0; at = plain.indexOf(from, at + 1)) for (let i = 0; i < to.length; i++) rom[at + i] = to.charCodeAt(i) | (rom[at + i] & 0x80);
  return rom;
}
const word = (v) => [v & 255, v >> 8];
const prg = (start) => Uint8Array.of(...word(start), 0, 0);
/** A disk with a BASIC program that asks the drive for its name. */
function disk(start) {
  const text = (s) => [...Buffer.from(s)];
  const body = [];
  for (const [n, tokens] of [
    [10, [0x9f, ...text('15,8,15,"UI"')]], // open
    [20, [0x81, ...text('I'), 0xb2, ...text('1'), 0xa4, ...text('900:'), 0x82]], // for i=1 to 900:next
    [30, [0x84, ...text('15,A,B$:'), 0x99, ...text('A;B$')]], // input#, print
  ]) body.push(...word(start + body.length + tokens.length + 5), ...word(n), ...tokens, 0);
  const data = [...word(start), ...body, 0, 0];
  const image = Buffer.alloc(174848);
  const at = (track, sector) => ((track - 1) * 21 + sector) * 256 - (track > 18 ? 512 : 0);
  const bam = at(18, 0);
  image.set([18, 1, 0x41], bam);
  for (let track = 1; track <= 35; track++) image.set([17, 255, 255, 1], bam + 4 * track);
  image.fill(0xa0, bam + 0x90, bam + 0xab);
  image.set([0x32, 0x41], bam + 0xa5);
  image.set([0, 255, 0x82, 17, 0, 0x58], at(18, 1));
  image.fill(0xa0, at(18, 1) + 6, at(18, 1) + 21);
  image[at(18, 1) + 30] = 1;
  image.set([0, data.length + 1, ...data], at(17, 0));
  return image;
}
const start = async (dir) => (await Machine.start(nodeCores, { program: path.join(dir, 'retro.json') })).machine;

(async () => {
  await test('Every entry replaces ROMs that the computer has, with the same size', () => {
    const file = path.join(root, 'any');
    const roles = new Set();
    for (const [machine, { models = [undefined] }] of Object.entries(MACHINES)) {
      if (familyOf(machine) !== 'commodore') continue;
      for (const model of models) {
        const all = romsFor(machine);
        for (const [role, { sizes }] of Object.entries(romRoles({ machine, model }))) {
          roles.add(role);
          fs.writeFileSync(file, new Uint8Array(sizes[0]));
          const files = Object.entries(customRoms({ machine, model, roms: { [role]: file } }));
          assert.ok(files.length, `${machine} ${model} ${role}`);
          for (const [name, data] of files) assert.equal(all[name]?.length, data.length, `${machine} ${model} ${role} ${name}`);
        }
      }
    }
    const known = Object.keys(require('../schemas/retro.schema.json').properties.roms.properties);
    assert.deepEqual(known.sort(), [...roles, 'os', 'bios', 'kickstart'].sort());
  });

  await test('Kernal, BASIC and editor: the changed text is on the screen', async () => {
    const name = 'COMMODORE';
    for (const [machine, role, rom, from, to, more = {}] of [
      ['c64', 'kernal', 'C64/kernal-901227-03.bin', name, 'OWNKERNAL'],
      ['c64', 'kernal', 'C64/kernal-901227-03.bin', name, 'OWNKERNAL', { model: 'C64C', video: 'ntsc' }],
      ['c64', 'kernal', 'C64/kernal-901227-03.bin', name, 'OWNKERNAL', { model: 'SX-64' }],
      ['c128', 'basicLo', 'C128/basiclo-318018-04.bin', name, 'OWN BASIC'],
      ['vic20', 'kernal', 'VIC20/kernal.901486-07.bin', 'CBM BASIC', 'OWN BASIC'],
      ['plus4', 'basic', 'PLUS4/basic-318006-01.bin', name, 'OWN BASIC'],
      ['c16', 'basic', 'PLUS4/basic-318006-01.bin', name, 'OWN BASIC'],
      ['pet', 'basic', 'PET/basic-4.901465-23-20-21.bin', name, 'OWN BASIC'],
      ['pet', 'basic', 'PET/basic-4.901465-23-20-21.bin', name, 'OWN BASIC', { model: '4032' }],
      ['pet', 'editor', 'PET/edit-2-n.901447-24.bin', name, 'OWN BASIC', { model: '3032' }],
    ]) {
      const m = await start(folder({ machine, ...more, program: 'a.prg', roms: { [role]: 'own.bin' } }, { 'own.bin': changed(rom, from, to), 'a.prg': prg(0x0801) }));
      assert.match(text(m).toUpperCase(), new RegExp(to), `${machine} ${JSON.stringify(more)}`);
    }
  });

  await test('Character set: another picture, the same text', async () => {
    for (const [machine, rom] of [['c64', 'C64/chargen-901225-01.bin'], ['c128', 'C128/chargen-390059-01.bin'], ['vic20', 'VIC20/chargen-901460-03.bin'], ['pet', 'PET/characters-2.901447-10.bin']]) {
      const inverse = Buffer.from(installed(rom)).map((b) => b ^ 255);
      const [own, original] = [await start(folder({ machine, program: 'a.prg', roms: { chargen: 'own.bin' } }, { 'own.bin': inverse, 'a.prg': prg(0x0801) })), await start(folder({ machine, program: 'a.prg' }, { 'a.prg': prg(0x0801) }))];
      assert.equal(text(own), text(original));
      assert.ok(Buffer.compare(Buffer.from(own.core.framebuffer()), Buffer.from(original.core.framebuffer())), machine);
    }
  });

  await test('Drives answer with the changed name', async () => {
    // Letters only change places: the drives check the sum of their ROM when they are switched on.
    for (const [machine, role, rom, address, more = {}] of [
      ['c64', 'drive1541', 'DRIVES/dos1541ii-251968-03.bin', 0x0801],
      ['vic20', 'drive1541', 'DRIVES/dos1540-325302+3-01.bin', 0x1001],
      ['c16', 'drive1541', 'DRIVES/dos1541ii-251968-03.bin', 0x1001],
      ['plus4', 'drive1541', 'DRIVES/dos1541ii-251968-03.bin', 0x1001],
      ['c128', 'drive1571', 'DRIVES/dos1571-310654-05.bin', 0x1c01],
      ['c128', 'drive1571', 'DRIVES/dos1571cr-318047-01.bin', 0x1c01, { model: 'C128DCR' }],
    ]) {
      const m = await start(folder({ machine, ...more, program: 'a.d64', roms: { [role]: 'own.bin' } }, { 'own.bin': changed(rom, 'CBM DOS', 'MBC DOS'), 'a.d64': disk(address) }));
      m.run(200);
      assert.match(text(m), / 73 MBC DOS/, `${machine} ${JSON.stringify(more)}`);
    }
  });

  await test('Amiga and Atari: a ROM of 20 bytes takes over the computer', async () => {
    const kickstart = Buffer.alloc(256 * 1024);
    kickstart.set([0x11, 0x11, 0x4e, 0xf9, 0, 0xfc, 0, 0x10], 0);
    kickstart.set([0x13, 0xfc, 0, 3, 0, 0xbf, 0xe2, 1, 0x13, 0xfc, 0, 2, 0, 0xbf, 0xe0, 1, 0x31, 0xfc, 0x12, 0x34, 0x40, 0, 0x60, 0xfe], 0x10); // the ROM away from address 0 first
    const amiga = await start(folder({ machine: 'amiga', program: 'a.adf', roms: { kickstart: 'own.rom' } }, { 'own.rom': kickstart, 'a.adf': new Uint8Array(901120) }));
    assert.deepEqual([...amiga.core.readMemory(0x4000, 2)], [0x12, 0x34]);

    const xex = Uint8Array.from([0xff, 0xff, 0, 0x20, 2, 0x20, 0x4c, 0, 0x20]);
    const loop = (at) => [0xa9, 0x5a, 0x8d, 0, 6, 0x4c, ...word(at + 5)]; // lda #$5a, sta $0600, jmp *
    for (const [model, size] of [['800XL', 16384], ['400', 10240]]) {
      const rom = Buffer.alloc(size, 0x40);
      rom.set(loop(0xe000), size - 0x2000);
      rom.set([0, 0xe0, 0, 0xe0, 0, 0xe0], size - 6);
      const m = await start(folder({ machine: 'atari', model, program: 'a.xex', roms: { os: 'own.rom' } }, { 'own.rom': rom, 'a.xex': xex }));
      assert.equal(m.core.readMemory(0x600, 1)[0], 0x5a, model);
    }
    const basic = Buffer.alloc(8192);
    basic.set(loop(0xa000), 0);
    basic[0x100] = 0x60;
    basic.set([0, 0xa0, 0, 4, 0, 0xa1], 8192 - 6); // start and init
    const m = await start(folder({ machine: 'atari', program: 'a.atr', roms: { basic: 'own.rom' } }, { 'own.rom': basic, 'a.atr': new Uint8Array(92176).fill(0).map((v, i) => [0x96, 2, 0x80, 0x16, 0x80][i] ?? v) }));
    m.run(300);
    assert.equal(m.core.readMemory(0xa000, 1)[0], 0xa9);
  });

  await test('Mistakes: entry of another computer, size, missing file; a load address is left out', async () => {
    const roms = (machine, files, data) => customRoms(readManifest(folder({ machine, roms: files }, data)));
    assert.throws(() => roms('c64', { kickstart: 'a' }), /roms: kickstart.*C64/);
    assert.throws(() => roms('c64', { eprom: 'a' }), /Unknown entry "roms: eprom"/);
    assert.throws(() => roms('c64', { kernal: 5 }), /roms: kernal.*text/);
    assert.throws(() => roms('c64', { kernal: 'a' }), /a cannot be read/);
    assert.throws(() => roms('c64', { kernal: 'a' }, { a: new Uint8Array(100) }), /100 bytes instead of 8192/);
    const kernal = Object.values(roms('c64', { kernal: 'a' }, { a: Buffer.concat([Buffer.from([0, 0xe0]), Buffer.alloc(8192, 7)]) }));
    assert.ok(kernal.length > 1 && kernal.every((d) => d.length === 8192 && d[0] === 7));
    // Another computer than that of the retro.json does without them.
    const dir = folder({ machine: 'c64', program: 'a.prg', roms: { kernal: 'nothing' } }, { 'a.prg': prg(0x0801) });
    assert.match(text((await Machine.start(nodeCores, { program: path.join(dir, 'a.prg'), emulation: { machine: 'vic20' } })).machine), /CBM BASIC/);
    assert.deepEqual(fitting({ machine: 'pet', roms: { kernal: 'a' } }, false).roms, { kernal: 'a' });
    assert.deepEqual(fitting({ machine: 'plus4', roms: { chargen: 'a', kernal: 'b' } }, false).roms, { kernal: 'b' });
  });

  await test('Without a program: those of RETRO_EMULATOR_OWN_ROMS, for this model only, and not for a program', async () => {
    const file = path.join(root, 'own-kernal.bin');
    fs.writeFileSync(file, changed('C64/kernal-901227-03.bin', 'COMMODORE', 'OWNKERNAL'));
    const boot = async (opts) => text((await Machine.start(nodeCores, opts)).machine);
    process.env.RETRO_EMULATOR_OWN_ROMS = JSON.stringify({ C64: { kernal: file } });
    try {
      assert.match(await boot({ emulation: { machine: 'c64' } }), /OWNKERNAL/);
      assert.match(await boot({ emulation: { machine: 'c64', model: 'C64C' } }), /COMMODORE/);
      assert.match(await boot({ program: path.join(folder({ machine: 'c64', program: 'a.prg' }, { 'a.prg': prg(0x0801) }), 'a.prg') }), /COMMODORE/);
      process.env.RETRO_EMULATOR_OWN_ROMS = 'C64';
      await assert.rejects(boot({ emulation: { machine: 'c64' } }), /has to be JSON/);
    } finally { delete process.env.RETRO_EMULATOR_OWN_ROMS; }
  });

  await test('Writing: new file, variants, back to the original', () => {
    const dir = folder({});
    const read = () => JSON.parse(fs.readFileSync(path.join(dir, 'retro.json'), 'utf8'));
    fs.rmSync(path.join(dir, 'retro.json'));
    const game = { machine: 'c64', program: 'game.prg' };
    saveRom(dir, 'kernal', path.join(dir, 'roms', 'jiffy.bin'), game);
    assert.deepEqual(read(), { ...game, roms: { kernal: 'roms/jiffy.bin' } });
    assert.equal(readManifest(dir).roms.kernal, path.join(dir, 'roms', 'jiffy.bin'));
    saveRom(dir, 'kernal', undefined, game);
    assert.deepEqual(read(), game);
    // The list of a variant replaces the one for all.
    fs.writeFileSync(path.join(dir, 'retro.json'), JSON.stringify({ ...game, roms: { kernal: 'a' }, configurations: { A: {}, B: {} } }));
    saveRom(dir, 'basic', path.join(dir, 'b'), { ...game, configuration: 'B' });
    assert.deepEqual(read().configurations, { A: {}, B: { roms: { kernal: 'a', basic: 'b' } } });
    saveRom(dir, 'kernal', undefined, { ...game, configuration: 'A' });
    assert.deepEqual([readManifest(dir, 'A').roms, read().roms], [{}, { kernal: 'a' }]);
  });
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => fs.rmSync(root, { recursive: true }));
