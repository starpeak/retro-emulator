// A small Amiga executable with labels and lines as the format describes them, for the tests.
'use strict';

/** $4441xxxx and $4253xxxx stand for addresses in the data and BSS hunk, which only the loader knows. */
const SOURCE = `start:  lea $44410004,a0
        move.l #$42530000,a1
        move.l (a0),d0
loop:   bsr.s add
        bra.s loop
add:    add.l d0,(a1)
        addq.l #1,$42530004
        rts
`;
const longs = (...values) => { const b = Buffer.alloc(values.length * 4); values.forEach((v, i) => b.writeUInt32BE(v >>> 0, i * 4)); return b; };
const text = (s) => { const b = Buffer.alloc(Math.ceil(s.length / 4) * 4); b.write(s, 'latin1'); return b; };
const symbols = (list) => Buffer.concat([longs(0x3f0), ...list.flatMap(([name, addr]) => [longs(text(name).length / 4), text(name), longs(addr)]), longs(0)]);

/** Hunks: code, empty data, data in chip memory, BSS. padding: longwords behind the code */
async function executable(padding = 0) {
  const { assemble } = await import('../../scripts/asm68k.mjs');
  const { code: words, debug } = assemble(SOURCE);
  const { labels, lines } = debug('main.asm');
  const code = Buffer.concat([Buffer.from(words), Buffer.alloc((4 - (words.length % 4)) % 4 + padding * 4)]);
  const relocations = { 0x4441: [], 0x4253: [] };
  for (let i = 0; i + 4 <= words.length; i += 2) {
    const list = relocations[code.readUInt16BE(i)];
    if (list) { list.push(i); code.writeUInt16BE(0, i); }
  }
  const file = text('src/main.asm');
  const debugLines = Buffer.concat([longs(0, 0x4c494e45, file.length / 4), file, longs(...lines.flatMap(([start, , line]) => [line, start]))]);
  return Buffer.concat([
    longs(0x3f3, 0, 4, 0, 3, code.length / 4, 0, 0x40000002, 2),
    longs(0x3e9, code.length / 4), code,
    longs(0x3ec, relocations[0x4441].length, 2, ...relocations[0x4441], relocations[0x4253].length, 3, ...relocations[0x4253], 0),
    symbols(labels.map(([label, addr]) => [label, addr])),
    longs(0x3f1, debugLines.length / 4), debugLines, longs(0x3f2),
    longs(0x3ea, 0, 0x3f2),
    longs(0x400003ea, 2, 0x11223344, 5), symbols([['first', 0], ['step', 4]]), longs(0x3f2),
    longs(0x3eb, 2), symbols([['sum', 0], ['calls', 4]]), longs(0x3f2),
  ]);
}

module.exports = { SOURCE, executable };
