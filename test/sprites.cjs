// The sprites that the cores write down, compared dot by dot with the picture that they show.
'use strict';
const assert = require('assert/strict');
const path = require('path');
const { describeSprite, readSprites, sheet } = require('../out/debug/sprites');
const { Machine } = require('../out/headless/Machine');
const { nodeCores } = require('../out/headless/nodeCores');

const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
const start = async (opts) => (await Machine.start(nodeCores, opts)).machine;
const example = (...p) => path.join(__dirname, '..', 'examples', ...p, 'retro.json');
const sprites = (m) => readSprites(m.chips, async (r) => m.request(r));
const poke = (m, addr, ...bytes) => m.core.writeMemory(addr, Uint8Array.from(bytes), 'cpu');
const words = (...list) => list.flatMap((w) => [w >> 8 & 255, w & 255]);
/** Not regular, so that it only fits at one place. */
const noise = (n, seed = 1) => Array.from({ length: n }, () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed >> 16 & 255; });

/** Which part of the dots of a sprite is in the picture. place: x and y of the picture for 0, 0; size of a dot without doubling */
function fits(m, s, [left, top, sx, sy], stretch = s.scale) {
  const { data, width, height } = m.pictures()[0];
  let [all, same] = [0, 0];
  for (let y = 0; y < s.height * stretch[1]; y++) {
    for (let x = 0; x < s.width * stretch[0]; x++) {
      const o = (Math.floor(y / stretch[1]) * s.width + Math.floor(x / stretch[0])) * 4;
      if (!s.pixels[o + 3]) continue;
      const [px, py] = [(s.x + x) * sx + left, (s.line + y) * sy + top];
      if (px < 0 || py < 0 || px >= width || py >= height) continue;
      all++;
      if ([0, 1, 2].every((c) => Math.abs(data[(py * width + px) * 4 + c] - s.pixels[o + c]) < 9)) same++;
    }
  }
  assert.ok(all > 0, `${describeSprite(s)}: outside of the picture`);
  return same / all;
}
const allFit = (m, list, place, stretch) => { for (const s of list) assert.equal(fits(m, s, place, stretch), 1, describeSprite(s)); };
const VIC = [8, -15, 1, 1];

/** Sprites below the text of the BASIC prompt. */
async function vic(m) {
  assert.deepEqual(await sprites(m), []);
  for (let i = 0; i < 3; i++) poke(m, 0xe00 + i * 64, ...noise(63, i + 1));
  poke(m, 2040, 56, 57, 58, 56, 57);
  const places = [40, 150, 100, 155, 20, 160, 200, 170, 160, 200, 0, 0, 0, 0, 0, 0, 4]; // the last one: x 276
  poke(m, 0xd000, ...places);
  if (m.computer.machine === 'c128') poke(m, 0x11d6, ...places); // the system copies them to the chip
  poke(m, 0xd017, 0b01000);
  poke(m, 0xd01b, 0b10000);
  poke(m, 0xd01c, 0b00110);
  poke(m, 0xd01d, 0b01010);
  poke(m, 0xd025, 5, 7, 1, 2, 3, 4, 8);
  poke(m, 0xd015, 31);
  m.run(3);
  const list = await sprites(m);
  assert.deepEqual(list.map((s) => describeSprite(s).replace(/ #\w{6}/g, '')), [
    'Sprite 0: x 40, line 150, 24 x 21, data $0E00, 1',
    'Sprite 1: x 100, line 155, 24 x 21, data $0E40, 5 2 7, multicolor, double width',
    'Sprite 2: x 276, line 160, 24 x 21, data $0E80, 5 3 7, multicolor',
    'Sprite 3: x 200, line 170, 24 x 21, data $0E00, 4, double width, double height',
    'Sprite 4: x 160, line 200, 24 x 21, data $0E40, 8, behind text',
  ]);
  allFit(m, list, VIC);
}

(async () => {
  await test('C64: colours, doubled, multicolour, compared with the picture', async () => vic(await start({ emulation: { machine: 'c64' } })));
  await test('C128 and the C64 with SuperCPU: the same', async () => {
    await vic(await start({ emulation: { machine: 'c128' } }));
    await vic(await start({ emulation: { machine: 'scpu64' } }));
  });
  await test('C64: one sprite four times in a picture, data in the ROM of the characters', async () => {
    const m = await start({ emulation: { machine: 'c64' } });
    poke(m, 2040, 64); // $1000
    poke(m, 0xd000, 200);
    poke(m, 0xd015, 1);
    poke(m, 0xc000, 0x78, 0xa2, 0, 0xbd, 0x40, 0xc0, 0x8d, 1, 0xd0, 0xbd, 0x44, 0xc0, 0x8d, 0x27, 0xd0, 0xbd, 0x48, 0xc0, 0xcd, 0x12, 0xd0, 0xd0, 0xfb, 0xe8, 0xe0, 4, 0xd0, 0xe7, 0xf0, 0xe3);
    poke(m, 0xc040, 100, 130, 160, 190, 1, 2, 7, 13, 124, 154, 184, 214);
    m.core.writeRegister('pc', 0xc000);
    m.request({ op: 'continue' });
    m.run(4);
    const list = await sprites(m);
    assert.deepEqual(list.map((s) => [s.name, s.line, s.colours[0].split(' ')[0], s.addr, ...s.notes]), [[100, 1], [130, 2], [160, 7], [190, 13]].map(([y, c]) => ['Sprite 0', y, String(c), 0x1000, 'ROM']));
    allFit(m, list, VIC);
  });
  await test('C64: the demo', async () => {
    const m = await start({ program: example('c64', 'demo-asm') });
    m.run(200);
    const list = await sprites(m);
    assert.equal(list.length, 8); // and not a second time in a line without picture
    // They may lie one above the other.
    for (const s of list) assert.ok(fits(m, s, VIC) > 0.5, describeSprite(s));
    assert.ok(list.filter((s) => fits(m, s, VIC) === 1).length >= 4);
    const { width, height, data } = sheet(list, 4);
    assert.deepEqual([width, height, data.length], [4 * 26 + 2, 2 * 23 + 2, width * height * 4]);
  });
  await test('Computers without sprites', async () => assert.deepEqual((await start({ emulation: { machine: 'vic20' } })).core.sprites(), []));

  const ATARI = [-88, -8, 2, 1]; // two dots per colour clock
  await test('Atari: the players of the demo, then players and missiles without memory', async () => {
    const demo = await start({ program: example('atari', 'demo-asm') });
    demo.run(200);
    const balls = await sprites(demo);
    assert.deepEqual(balls.map((s) => s.name).sort(), [0, 1, 2, 3].map((n) => `Player ${n}`));
    for (const s of balls) assert.ok(s.addr >= 0x3a00 && s.addr < 0x3c00 && s.notes[0] === 'double width', describeSprite(s));
    const m = await start({ emulation: { machine: 'atari' } });
    m.run(200);
    // Text shines through the players, and how much there is depends on the BASIC.
    const [low, high] = m.core.readMemory(88, 2, 'cpu');
    poke(m, low | high << 8, ...new Array(960).fill(0));
    poke(m, 704, 0x46, 0x88); // the system copies them to the GTIA
    poke(m, 623, 1);
    poke(m, 0xd008, 3, 0);
    poke(m, 0xd00d, 0xa5, 0xc1);
    poke(m, 0xd000, 80, 130);
    poke(m, 0xd004, 150);
    poke(m, 0xd011, 2);
    m.run(3);
    const list = await sprites(m);
    assert.deepEqual(list.map((s) => describeSprite(s).replace(/ #\w{6}/g, '')), [
      'Missile 0: x 150, line 8, 2 x 240, $46, written to the GTIA',
      'Player 0: x 80, line 8, 32 x 240, $46, four times as wide, written to the GTIA',
      'Player 1: x 130, line 8, 8 x 240, $88, written to the GTIA',
    ]);
    allFit(m, list, ATARI, [1, 1]);
    allFit(demo, balls, ATARI, [1, 1]);
  });

  /** The copper shows sprites of ours, the CPU does nothing. */
  async function amiga(model, more, data) {
    const m = await start({ emulation: { machine: 'amiga', model } });
    const list = [0x8e, 0x2c81, 0x90, 0x2cc1, 0x92, 0x38, 0x94, 0xd0, 0x100, 0x1200, 0x102, 0, 0x104, 0x24, 0x108, 0, 0xe0, 7, 0xe2, 0x4000, ...more, 0x180, 0, 0x182, 0];
    for (let c = 17; c < 32; c++) list.push(0x180 + c * 2, c * 0x35b & 0xfff);
    for (let n = 0; n < 8; n++) list.push(0x120 + n * 4, 7, 0x122 + n * 4, 0x1000 + n * 0x200);
    poke(m, 0x70000, ...words(...list, 0xffff, 0xfffe));
    poke(m, 0x71000, ...new Array(0x1000).fill(0));
    poke(m, 0x74000, ...new Array(0x3000).fill(0));
    data.forEach((d, n) => poke(m, 0x71000 + n * 0x200, ...d));
    poke(m, 0x60000, 0x60, 0xfe); // bra.s *
    poke(m, 0xdff09a, ...words(0x7fff));
    poke(m, 0xdff096, ...words(0x7fff));
    poke(m, 0xdff080, ...words(7, 0));
    poke(m, 0xdff096, ...words(0x83a0));
    m.core.writeRegister('pc', 0x60000);
    m.request({ op: 'continue' });
    m.run(12); // the picture stays black for a moment
    return m;
  }
  /** POS and CTL. */
  const place = (x, y, lines, attached = 0) => [y << 8 & 0xff00 | x >> 1, (y + lines) << 8 & 0xff00 | attached << 7 | (y > 255) << 2 | (y + lines > 255) << 1 | x & 1];
  /** Where a sprite with noise fits, the others have to fit, too. */
  const find = (m, s) => {
    const { data, width, height } = m.pictures()[0];
    const dots = [];
    for (let o = 0; o < s.pixels.length; o += 4) if (s.pixels[o + 3]) dots.push([(s.x + o / 4 % s.width) * 2, (s.line + Math.floor(o / 4 / s.width)) * 2, o]);
    for (let top = -100; top < 20; top++) {
      for (let left = -300; left < 40; left++) {
        if (dots.every(([x, y, o]) => {
          const [px, py] = [x + left, y + top];
          return px >= 0 && py >= 0 && px < width && py < height && [0, 1, 2].every((c) => Math.abs(data[(py * width + px) * 4 + c] - s.pixels[o + c]) < 9);
        })) return [left, top, 2, 2];
      }
    }
    assert.fail(`${describeSprite(s)}: not in the picture`);
  };
  await test('Amiga: used twice, attached, below line 255', async () => {
    const m = await amiga('A500', [], [
      [...words(...place(161, 60, 12)), ...noise(48), ...words(...place(300, 90, 8)), ...noise(32, 2), 0, 0, 0, 0],
      [],
      [...words(...place(200, 120, 16)), ...noise(64, 3), 0, 0, 0, 0],
      [...words(...place(200, 120, 16, 1)), ...noise(64, 4), 0, 0, 0, 0],
      [],
      [...words(...place(240, 250, 20)), ...noise(80, 5), 0, 0, 0, 0],
    ]);
    const list = await sprites(m);
    assert.deepEqual(list.map((s) => describeSprite(s).replace(/ #\w{6}/g, '')), [
      'Sprite 0: x 161, line 60, 16 x 12, data $071004, 1 2 3',
      'Sprite 0: x 300, line 90, 16 x 8, data $071038, 1 2 3',
      'Sprite 2+3: x 200, line 120, 16 x 16, data $071404, 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15, attached, second data at $071604',
      'Sprite 5: x 240, line 250, 16 x 20, data $071A04, 9 10 11',
    ]);
    allFit(m, list, find(m, list[0]), [1, 1]);
  });
  await test('Amiga 1200: 64 dots wide', async () => {
    const wide = (x, y, lines, seed) => { const [pos, ctl] = place(x, y, lines); return [...words(pos, 0, 0, 0, ctl, 0, 0, 0), ...noise(lines * 16, seed), ...new Array(16).fill(0)]; };
    const m = await amiga('A1200', [0x1fc, 0xc, 0x106, 0xc00, 0x10c, 0x11], [wide(150, 70, 10, 1), wide(260, 110, 20, 2)]);
    const list = await sprites(m);
    assert.deepEqual(list.map((s) => [s.name, s.x, s.line, s.width, s.height, s.addr]), [['Sprite 0', 150, 70, 64, 10, 0x71010], ['Sprite 1', 260, 110, 64, 20, 0x71210]]);
    allFit(m, list, find(m, list[0]), [1, 1]);
  });
  await test('Amiga: 192 stars of the demo out of eight sprites', async () => {
    const m = await start({ program: example('amiga', 'demo-asm') });
    m.run(300);
    const list = await sprites(m);
    assert.equal(list.length, 192);
    assert.deepEqual([...new Set(list.map((s) => `${s.width} x ${s.height}`))], ['16 x 1']);
  });
})().catch((e) => { console.error(e); process.exit(1); });
