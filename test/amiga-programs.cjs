// Amiga executables without a disk: hunks, labels and lines as vasm writes them, start, debugger.
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { diskWith, isExecutable } = require('../out/core/libretro/amigaDisk');
const { DebugController } = require('../out/debug/DebugController');
const { readHunks } = require('../out/debug/hunks');
const { findSymbolFile, loadSymbols } = require('../out/debug/symbols');
const { Machine } = require('../out/headless/Machine');
const { nodeCores } = require('../out/headless/nodeCores');
const { programFor } = require('../out/manifest');
const { SOURCE, executable } = require('./fixtures/amiga-program.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 're-amiga-programs-'));
const at = (f) => path.join(dir, f);
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
const lineOf = (part) => SOURCE.split('\n').findIndex((l) => l.includes(part)) + 1;

const build = async (name, padding) => fs.writeFileSync(at(name), await executable(padding));

(async () => {
  await build('main');
  fs.mkdirSync(at('src'));
  const source = at('src/main.asm');
  fs.writeFileSync(source, SOURCE);

  await test('Hunks: kinds, sizes, relocations, labels, lines; damaged files', async () => {
    const data = fs.readFileSync(at('main'));
    const hunks = readHunks(data);
    assert.deepEqual(hunks.map((h) => [h.kind, h.size]), [['code', hunks[0].size], ['data', 0], ['data', 8], ['bss', 8]]);
    assert.deepEqual(hunks[0].relocations.map((r) => r.offset).sort((a, b) => a - b).slice(0, 2), [2, 8]);
    assert.deepEqual(hunks[2].labels, [['first', 0], ['step', 4]]);
    assert.equal(hunks[0].sources[0].file, 'src/main.asm');
    for (const n of [30, 60, 100]) assert.throws(() => readHunks(data.subarray(0, n)), /damaged/);
  });

  await test('Symbols from the program itself; the program of a source file', async () => {
    assert.equal(findSymbolFile(at('main')), at('main'));
    fs.copyFileSync(at('main'), at('src/main'));
    assert.equal(programFor(source), at('src/main'));
    fs.rmSync(at('src/main'));
    assert.equal(programFor(source), undefined);
    const s = loadSymbols(at('main'));
    assert.equal(s.signatures.length, 1);
    assert.equal(s.signatures[0].bytes.constructor, Uint8Array); // a Buffer gets lost on the way to the tab
    assert.deepEqual([...s.signatures[0].mask.subarray(0, 12)], [255, 255, 0, 0, 0, 0, 255, 255, 0, 0, 0, 0]);
    assert.equal(s.expects(source, 3), 3);
    const placed = s.located(0, [0x1000, null, 0x20000, 0x3000]);
    assert.ok(placed.complete);
    assert.equal(placed.labels.get('step'), 0x20004);
    assert.equal(placed.labels.get('calls'), 0x3004);
    assert.equal(placed.lineAt(placed.labels.get('add')).line, lineOf('add:'));
    assert.equal(s.located(0, [0x1000, null, null, null]).complete, false);
  });

  await test('Disk: checksums, program in it, size limit', async () => {
    const program = Uint8Array.from({ length: 100_000 }, (_, i) => (i * 7 + (i >> 8)) & 255);
    const disk = Buffer.from(diskWith(program));
    assert.equal(disk.length, 901120);
    const long = (block, offset) => disk.readUInt32BE(block * 512 + offset);
    const sum = (block) => { let n = 0; for (let i = 0; i < 512; i += 4) n = (n + long(block, i)) | 0; return n; };
    for (const block of [880, 881]) assert.equal(sum(block), 0);
    let header = 0;
    for (let i = 0; i < 72; i++) { const b = long(880, 24 + i * 4); if (b && long(b, 508) === 0xfffffffd) header = b; }
    assert.equal(long(header, 324), program.length);
    const parts = [];
    for (let list = header; list; list = long(list, 504)) {
      assert.equal(sum(list), 0);
      for (let i = 0; i < long(list, 8); i++) {
        const b = long(list, 24 + (71 - i) * 4);
        assert.equal(sum(b), 0);
        parts.push(disk.subarray(b * 512 + 24, b * 512 + 24 + long(b, 12)));
      }
    }
    assert.ok(Buffer.concat(parts).equals(Buffer.from(program)));
    diskWith(new Uint8Array(800_000));
    assert.throws(() => diskWith(new Uint8Array(900_000)), /too big/);
    assert.equal(isExecutable(disk), false);
  });

  await build('big', 40_000);
  for (const [name, emulation] of [['main', { model: 'A500' }], ['big', { model: 'A500' }], ['main', { model: 'A1200' }], ['main', { model: 'A4000' }]]) {
    await test(`${emulation.model}, ${name}: entry, breakpoint, data in other hunks, step, attach`, async () => {
      const { machine: m, result } = await Machine.start(nodeCores, { program: at(name), emulation, entry: true });
      assert.equal(result.stop, 'entry');
      const pc = () => m.state().registers.pc;
      assert.equal(m.symbols.nearest(pc()), 'start');
      assert.equal(m.evaluate('l[first]'), 0x11223344);
      assert.equal(m.evaluate('l[step]'), 5);
      m.setBreakpoints({ list: [{ addr: m.symbols.sourceLine(`main.asm:${lineOf('addq.l')}`)[0] }], data: [] });
      for (const n of [1, 2, 3]) {
        assert.equal(m.run(50).stop, 'breakpoint');
        assert.equal(m.evaluate('l[sum]'), n * 5);
      }
      assert.equal(m.evaluate('l[calls]'), 2);
      m.step('over', false);
      assert.equal(m.symbols.lineAt(pc()).line, lineOf('rts'));
      assert.equal(m.evaluate('l[calls]'), 3);
      // A session that attaches finds the same places, although the bytes are in the buffer of the drive, too.
      const c = new DebugController(() => {});
      c.setCore(m.core);
      const [entries] = c.handle({ op: 'sections', signatures: loadSymbols(at('main')).signatures.map((s) => ({ ...s, hunks: readHunks(fs.readFileSync(at(name))).map((h) => h.size) })), running: true });
      assert.equal(entries[0], m.symbols.labels.get('start'));
      assert.deepEqual(entries.slice(2), ['first', 'sum'].map((l) => m.symbols.labels.get(l)));
    });
  }
  fs.rmSync(dir, { recursive: true });
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
