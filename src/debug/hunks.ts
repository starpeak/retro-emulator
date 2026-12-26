// Amiga executables ("hunks"): the parts that AmigaDOS loads, and what assemblers and linkers write into them for a debugger:
//   HUNK_SYMBOL         labels (vasm, vlink, gcc, SAS/C)
//   HUNK_DEBUG "LINE"   lines (vasm -linedebug, SAS/C)
//   HUNK_DEBUG          DWARF (gcc -g, see dwarf.ts)
// No dependency on Node: the emulator tab reads them too.
import { isExecutable } from '../core/libretro/amigaDisk';
import { t } from '../l10n';
import type { Signature } from './protocol';

export interface Hunk {
  kind: 'code' | 'data' | 'bss';
  /** bytes in memory, may be more than in the file */
  size: number;
  bytes: Uint8Array;
  /** where the loader changes a long word, word or byte, because it depends on addresses */
  relocations: { offset: number; size: number }[];
  labels: [name: string, offset: number][];
  /** one entry per source file */
  sources: { file: string; lines: { line: number; offset: number }[] }[];
  /** debug information in other formats */
  debug: Uint8Array[];
}

const HEADER = 0x3f3;
const BLOCK = { name: 0x3e8, code: 0x3e9, data: 0x3ea, bss: 0x3eb, reloc32: 0x3ec, reloc16: 0x3ed, reloc8: 0x3ee, symbol: 0x3f0, debug: 0x3f1, end: 0x3f2, overlay: 0x3f5, break: 0x3f6, short32: 0x3f7, reloc32short: 0x3fc, relative32: 0x3fd };
const LINE = 0x4c494e45;
/** The upper bits of types and sizes ask for chip or fast memory. */
const VALUE = 0x3fffffff;
const SIGNATURE = 32;

export { isExecutable };

export function readHunks(file: Uint8Array): Hunk[] {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  let at = 0;
  const need = (bytes: number) => {
    if (bytes < 0 || at + bytes > file.length) throw new Error(t('The Amiga program is damaged: it ends too early.'));
  };
  const long = () => { need(4); at += 4; return view.getUint32(at - 4); };
  const word = () => { need(2); at += 2; return view.getUint16(at - 2); };
  const take = (longs: number) => { need(longs * 4); at += longs * 4; return file.subarray(at - longs * 4, at); };
  const text = (longs: number) => new TextDecoder('latin1').decode(take(longs)).replace(/\0[^]*$/, '');

  if (long() !== HEADER) throw new Error(t('This is not an Amiga program.'));
  for (let n = long(); n; n = long()) take(n); // names of resident libraries
  long(); // size of the table
  const first = long();
  const count = long() - first + 1;
  need(count * 4);
  const hunks = Array.from({ length: count }, (): Hunk => {
    const size = long();
    if (size >>> 30 === 3) long(); // any other kind of memory
    return { kind: 'bss', size: (size & VALUE) * 4, bytes: new Uint8Array(), relocations: [], labels: [], sources: [], debug: [] };
  });

  let i = 0;
  while (at + 4 <= file.length) {
    const hunk = hunks[Math.min(i, count - 1)]; // gcc puts its debug hunk behind the last one
    const type = long() & VALUE;
    switch (type) {
      case BLOCK.name: take(long()); break;
      case BLOCK.code:
      case BLOCK.data:
        hunk.kind = type === BLOCK.code ? 'code' : 'data';
        hunk.bytes = take(long() & VALUE);
        break;
      case BLOCK.bss: long(); break;
      case BLOCK.reloc32:
      case BLOCK.reloc16:
      case BLOCK.reloc8:
        for (let n = long(); n; n = long()) {
          long(); // the hunk that is meant
          need(n * 4);
          for (; n; n--) hunk.relocations.push({ offset: long(), size: type === BLOCK.reloc32 ? 4 : type === BLOCK.reloc16 ? 2 : 1 });
        }
        break;
      case BLOCK.short32: // so in programs, because of a mistake in version 37 of the system
      case BLOCK.reloc32short:
      case BLOCK.relative32:
        for (let n = word(); n; n = word()) {
          word();
          for (; n; n--) hunk.relocations.push({ offset: word(), size: 4 });
        }
        if (at & 2) word();
        break;
      case BLOCK.symbol:
        for (let n = long(); n; n = long()) {
          const name = text(n & 0xffffff);
          hunk.labels.push([name, long()]);
        }
        break;
      case BLOCK.debug: {
        const length = long();
        need(length * 4);
        const end = at + length * 4;
        const base = length >= 3 ? long() : 0;
        if (length >= 3 && long() === LINE) {
          const source = { file: text(long()), lines: [] as { line: number; offset: number }[] };
          while (at + 8 <= end) {
            const line = long() & 0xffffff; // SAS/C keeps flags above
            source.lines.push({ line, offset: base + long() });
          }
          hunk.sources.push(source);
        } else hunk.debug.push(file.subarray(end - length * 4, end));
        at = end;
        break;
      }
      case BLOCK.end: i++; break;
      case BLOCK.overlay:
      case BLOCK.break: return hunks; // what follows is loaded later by the program itself
      default:
        if (i >= count) return hunks; // the system does not read on either
        throw new Error(t('Unknown part ${0} in the Amiga program.', type.toString(16).toUpperCase()));
    }
  }
  return hunks;
}

/** How to recognise the program in memory: the first bytes of its first part, where its execution starts. */
export function signatureOf(hunks: readonly Hunk[]): Signature {
  const { bytes: all, relocations } = hunks[0];
  const bytes = Uint8Array.from(all.subarray(0, SIGNATURE)); // no Buffer: VS Code does not pass it on to the tab as bytes
  const mask = new Uint8Array(bytes.length).fill(0xff);
  for (const r of relocations) mask.fill(0, Math.min(r.offset, SIGNATURE), Math.min(r.offset + r.size, SIGNATURE));
  return { bytes, mask, hunks: hunks.map((h) => h.size) };
}
