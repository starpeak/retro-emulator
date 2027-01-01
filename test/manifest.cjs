// retro.json: reading, errors, effect on the emulated machine.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MANIFEST, programFor, readManifest, resolveProgram } = require('../out/manifest');
const { Machine } = require('../out/headless/Machine');
const { nodeCores } = require('../out/headless/nodeCores');
const { screenRows } = require('../out/debug/screen');

const root = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-manifest.'));
const write = (content) => fs.writeFileSync(path.join(dir, MANIFEST), typeof content === 'string' ? content : JSON.stringify(content));
const at = (f) => path.join(dir, f);
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
// 10 GOTO 10 at $0801
fs.writeFileSync(at('loop.prg'), Uint8Array.of(0x01, 0x08, 0x09, 0x08, 10, 0, 0x89, 0x31, 0x30, 0, 0, 0));
fs.writeFileSync(at('other.prg'), fs.readFileSync(at('loop.prg')));
fs.writeFileSync(at('other.asm'), '');

(async () => {
  await test('Reading: paths, which program belongs to a source file', () => {
    assert.equal(readManifest(dir), undefined);
    assert.equal(programFor(at('other.asm')), at('other.prg'));
    write({ program: 'loop.prg', symbols: 'sub/x.dbg', joystick: 1 });
    const m = readManifest(dir);
    assert.deepEqual([m.program, m.symbols, m.joystick], [at('loop.prg'), at('sub/x.dbg'), 1]);
    assert.equal(programFor(at('other.asm')), at('loop.prg'));
    assert.equal(resolveProgram(at(MANIFEST)).program, at('loop.prg'));
    assert.equal(resolveProgram(at('loop.prg')).manifest.symbols, at('sub/x.dbg'));
    // Another program in the folder: same machine, but not these symbols.
    const other = resolveProgram(at('other.prg'));
    assert.deepEqual([other.program, other.manifest.joystick, other.manifest.symbols], [at('other.prg'), 1, undefined]);
  });

  await test('Errors name the file, the entry and what is possible', () => {
    for (const [content, message] of [
      ['{', /retro\.json: .*JSON/], ['[]', /An object is expected/], [{ maschine: 'c64' }, /Unknown entry "maschine"\. Possible: machine, model, program, /],
      [{ machine: 'zx81' }, /"machine" can be: c64, scpu64, c128, vic20, c16, c116, plus4, pet, amiga, atari, atari2600, atari5200, atari7800, spectrum/], [{ machine: 'atari', model: '800', ramExpansion: 24 }, /"ramExpansion: 24" does not exist for the Atari/], [{ machine: 'amiga', sid: '6581' }, /"sid" does not exist for the Amiga/], [{ machine: 'c64', model: 'A500' }, /"model" can be: C64, C64C, SX-64/],
      [{ machine: 'c64', cpu: '68030' }, /"cpu" does not exist for the C64/], [{ machine: 'amiga', zorro3Ram: 16384 }, /"zorro3Ram" needs a CPU from 68020 on/], [{ machine: 'amiga', slowRam: 3 }, /"slowRam" can be: 0, 512/],
      [{ configurations: {} }, /"configurations" is empty/], [{ configurations: { a: 1 } }, /a: An object is expected/], [{ machine: 'pet', configurations: { a: {}, b: { sid: '6581' } } }, /b: "sid" does not exist for the PET/], [{ configurations: { a: { configurations: {} } } }, /a: Unknown entry "configurations"/], [{ program: 5 }, /"program" has to be text/], [{ machine: 'c64', columns: 80 }, /80 columns need the C128/], [{ machine: 'c64', columns: 'both' }, /80 columns need the C128/], [{ machine: 'pet', video: 'ntsc' }, /"video" does not exist for the PET/], [{ machine: 'plus4', sid: '8580' }, /"sid" does not exist for the Plus.4/], [{ machine: 'vic20', joystick: 2 }, /"joystick: 2" does not exist/],
      [{ machine: 'vic20', ramExpansion: 512 }, /"ramExpansion: 512" does not exist/], [{ machine: 'c64', ramExpansion: 8 }, /"ramExpansion: 8" does not exist/], [{ model: '8032' }, /"model" needs "machine"/], [{ machine: 'pet', model: '1' }, /"model" can be: 8032, 2001, /], [{ columns: 60 }, /"columns" can be: 40, 80, both/],
    ]) { write(content); assert.throws(() => readManifest(dir), message); }
    write({ machine: 'c64' });
    assert.throws(() => resolveProgram(at(MANIFEST)), /does not name a program/);
  });

  await test('Configurations: common entries, the first one is the default, unknown ones', async () => {
    write({ machine: 'c64', program: 'loop.prg', video: 'pal', configurations: { Old: { model: 'C64' }, New: { model: 'C64C', video: 'ntsc', program: 'other.prg' } } });
    const get = (name) => { const { model, video, program, configuration } = readManifest(dir, name); return [model, video, path.basename(program), configuration]; };
    assert.deepEqual(get(), ['C64', 'pal', 'loop.prg', 'Old']);
    assert.deepEqual(get('New'), ['C64C', 'ntsc', 'other.prg', 'New']);
    assert.deepEqual(readManifest(dir).configurations, ['Old', 'New']);
    assert.throws(() => readManifest(dir, 'Newer'), /There is no configuration "Newer"\. Available: Old, New/);
    const { machine: m } = await Machine.start(nodeCores, { program: at(MANIFEST), configuration: 'New' });
    assert.deepEqual([m.computer, m.configuration, Math.round(m.core.av.fps)].map((x) => x.model ?? x), ['C64C', 'New', 60]);
  });

  const start = async (content, file = 'loop.prg') => { write(content); return (await Machine.start(nodeCores, { program: at(file) })).machine; };

  await test('NTSC, SID and memory expansion arrive in the core', async () => {
    const pal = await start({});
    assert.deepEqual([pal.computer.machine, Math.round(pal.core.av.fps)], ['c64', 50]);
    // A REU has a register at $DF02 that keeps what is written; without one there is nothing there.
    const reu = (m) => { m.core.writeMemory(0xdf02, Uint8Array.of(0x5a), 'cpu'); return m.evaluate('[$df02]') === 0x5a; };
    assert.equal(reu(pal), false);
    const ntsc = await start({ video: 'ntsc', ramExpansion: 512, program: 'loop.prg' }, MANIFEST);
    assert.equal(Math.round(ntsc.core.av.fps), 60);
    assert.equal(ntsc.program, at('loop.prg'));
    assert.equal(reu(ntsc), true);
    // The mixture of triangle and sawtooth sounds clearly different on the two chips.
    const peak = async (sid) => {
      const m = await start({ sid });
      const poke = (reg, v) => m.core.writeMemory(0xd400 + reg, Uint8Array.of(v), 'cpu');
      for (const [r, v] of [[24, 15], [5, 0], [6, 0xf0], [0, 69], [1, 29], [4, 0x31]]) poke(r, v);
      m.run(10);
      return m.run(30).peak;
    };
    const [old, young] = [await peak('6581'), await peak('8580')];
    assert.ok(Math.abs(old - young) > 0.02, `6581 ${old}, 8580 ${young}`);
  });

  await test('Machine against the load address, 80 columns, NTSC on the C128', async () => {
    const m = await start({ machine: 'c128', columns: 80, video: 'ntsc', ramExpansion: 128 });
    assert.equal(m.computer.machine, 'c128');
    assert.equal(m.core.columns(), 80);
    assert.equal(Math.round(m.core.av.fps), 60);
    assert.equal(screenRows(m.core)[0].length, 80);
  });

  await test('The manifests of the examples are valid and name existing programs', () => {
    const found = fs.readdirSync(path.join(root, 'examples'), { recursive: true }).filter((f) => path.basename(f) === MANIFEST);
    assert.equal(found.length, 19);
    for (const f of found) assert.ok(fs.existsSync(resolveProgram(path.join(root, 'examples', f)).program), f);
  });
})().then(() => 0, (e) => { console.error(e); return 1; }).then((code) => { fs.rmSync(dir, { recursive: true }); process.exit(code); });
