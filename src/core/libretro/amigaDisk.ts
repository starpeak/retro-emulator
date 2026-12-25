// A bootable disk around a single Amiga program, so that an executable starts like in a shell.
import { t } from '../../l10n';

const BLOCK = 512;
const BLOCKS = 1760;
const ROOT = 880;
const BITMAP = 881;
const TABLE = 24; // hash table of a directory, list of blocks of a file
const ENTRIES = 72;
const DATA_BYTES = BLOCK - 24;
const T_HEADER = 2;
const T_DATA = 8;
const T_LIST = 16;
const ST_ROOT = 1;
const ST_DIR = 2;
const ST_FILE = -3;

/** What "install" writes: finds dos.library and returns its start. */
const BOOT = [0x43fa, 0x0018, 0x4eae, 0xffa0, 0x4a80, 0x670a, 0x2040, 0x2068, 0x0016, 0x7000, 0x4e75, 0x70ff, 0x60fa];

/** The file begins as every program that AmigaDOS can load. */
export const isExecutable = (data?: Uint8Array): boolean =>
  data !== undefined && data.length > 24 && data[0] === 0 && data[1] === 0 && data[2] === 3 && data[3] === 0xf3;

/** Name in S/Startup-Sequence; short and without characters that the shell would interpret. */
const PROGRAM = 'program';

export function diskWith(program: Uint8Array): Uint8Array {
  const disk = new Uint8Array(BLOCKS * BLOCK);
  const view = new DataView(disk.buffer);
  const used = new Set([0, 1, ROOT, BITMAP]);
  const put = (block: number, offset: number, v: number) => view.setInt32(block * BLOCK + offset, v | 0);
  const get = (block: number, offset: number) => view.getInt32(block * BLOCK + offset);
  let next = ROOT + 2;
  const take = (): number => {
    while (used.has(next)) next++;
    if (next === BLOCKS) next = 2;
    while (used.has(next)) next++;
    if (next >= BLOCKS || used.size >= BLOCKS) throw new Error(t('The program is too big for a disk ({0} KB).', Math.ceil(program.length / 1024)));
    used.add(next);
    return next;
  };
  const checksum = (block: number, at: number) => {
    let sum = 0;
    for (let i = 0; i < BLOCK; i += 4) sum = (sum + get(block, i)) | 0;
    put(block, at, -sum);
  };
  const setName = (block: number, name: string) => {
    disk[block * BLOCK + 432] = name.length;
    disk.set([...name].map((c) => c.charCodeAt(0)), block * BLOCK + 433);
  };
  /** Our few names must not collide; then no chains are needed. */
  const enter = (parent: number, block: number, name: string) => {
    let hash = name.length;
    for (const c of name.toUpperCase()) hash = (hash * 13 + c.charCodeAt(0)) & 0x7ff;
    put(parent, TABLE + (hash % ENTRIES) * 4, block);
    put(block, 500, parent);
    setName(block, name);
  };
  const file = (parent: number, name: string, data: Uint8Array): void => {
    const header = take();
    let list = header;
    let last = 0;
    const lists = [header];
    for (let n = 0; n * DATA_BYTES < data.length; n++) {
      if (n && n % ENTRIES === 0) {
        const more = take();
        put(list, 504, more);
        put(more, 0, T_LIST);
        put(more, 4, more);
        put(more, 500, header);
        put(more, 508, ST_FILE);
        lists.push(list = more);
      }
      const block = take();
      const piece = data.subarray(n * DATA_BYTES, (n + 1) * DATA_BYTES);
      put(block, 0, T_DATA);
      put(block, 4, header);
      put(block, 8, n + 1);
      put(block, 12, piece.length);
      disk.set(piece, block * BLOCK + 24);
      put(list, TABLE + (ENTRIES - 1 - (n % ENTRIES)) * 4, block);
      put(list, 8, (n % ENTRIES) + 1);
      if (last) put(last, 16, block); else put(header, 16, block);
      last = block;
    }
    put(header, 0, T_HEADER);
    put(header, 4, header);
    put(header, 324, data.length);
    put(header, 508, ST_FILE);
    enter(parent, header, name);
    for (let b = get(header, 16); b; b = get(b, 16)) checksum(b, 20);
    for (const b of lists) checksum(b, 20);
  };

  disk.set([0x44, 0x4f, 0x53, 0]); // "DOS", old file system: the only one that Kickstart 1.x boots
  put(0, 8, ROOT);
  BOOT.forEach((w, i) => view.setUint16(12 + i * 2, w));
  disk.set([...'dos.library'].map((c) => c.charCodeAt(0)), 12 + BOOT.length * 2);

  put(ROOT, 0, T_HEADER);
  put(ROOT, 12, ENTRIES);
  put(ROOT, 312, -1);
  put(ROOT, 316, BITMAP);
  put(ROOT, 508, ST_ROOT);
  setName(ROOT, 'Program');
  const s = take();
  put(s, 0, T_HEADER);
  put(s, 4, s);
  put(s, 508, ST_DIR);
  enter(ROOT, s, 'S');
  file(s, 'Startup-Sequence', Uint8Array.from([...`${PROGRAM}\n`].map((c) => c.charCodeAt(0))));
  file(ROOT, PROGRAM, program);
  checksum(s, 20);
  checksum(ROOT, 20);
  for (let b = 2; b < BLOCKS; b++) if (!used.has(b)) put(BITMAP, 4 + ((b - 2) >> 5) * 4, get(BITMAP, 4 + ((b - 2) >> 5) * 4) | (1 << ((b - 2) & 31)));
  checksum(BITMAP, 0);

  // The boot block has a checksum of its own: the sum with carry is $ffffffff.
  let sum = 0;
  for (let i = 0; i < 1024; i += 4) {
    sum += view.getUint32(i);
    if (sum > 0xffffffff) sum = (sum + 1) % 0x100000000;
  }
  view.setUint32(4, ~sum >>> 0);
  return disk;
}
