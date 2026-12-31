// The sprites on the screen as pictures: those of the VIC-II, the Amiga, and players and missiles of the Atari. The core writes down
// each one when the chip begins it, so a sprite that is used several times in a picture appears as often.
import type { MemoryBank } from '../core/EmulatorCore';
import type { VideoChip } from '../core/libretro/machines';
import { t } from '../l10n';
import { hex } from './disasm6502';
import type { DebugRequest } from './protocol';

type Read = (r: DebugRequest) => Promise<unknown>;

export interface Sprite {
  name: string;
  /** as in the registers; line: the first one of the picture that it is in */
  x: number;
  line: number;
  /** its data as the CPU sees them; missing if the program writes them to the chip */
  addr?: number;
  /** of the picture below, RGBA; 0 0 0 0 where nothing is */
  width: number;
  height: number;
  pixels: Uint8Array;
  /** how large one of its dots appears, in lines of the picture */
  scale: [number, number];
  colours: string[];
  notes: string[];
}

/** Chips that have some. */
export const hasSprites = (chips: readonly VideoChip[]): boolean => chips.some((c) => c === 'vicii' || c === 'custom' || c === 'antic');

const rgb = (v: number) => `#${hex(v & 0xffffff, 6)}`;

function picture(width: number, height: number, colourAt: (x: number, y: number) => number | undefined): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let y = 0, o = 0; y < height; y++) {
    for (let x = 0; x < width; x++, o += 4) {
      const c = colourAt(x, y);
      if (c !== undefined) out.set([c >> 16 & 255, c >> 8 & 255, c & 255, 255], o);
    }
  }
  return out;
}

const bit = (bytes: Uint8Array, at: number, x: number) => (bytes[at + (x >> 3)] >> (7 - (x & 7))) & 1;

/** The VIC-II compares only eight bits of the line: a sprite in line 54 begins again in line 310, where no picture is. */
const VISIBLE = 300;

/** Fields as in frontend_debug_sprite of vice_debug.c. halves: the computer has 128 KB. */
async function vic(list: number[][], read: Read, halves: boolean): Promise<Sprite[]> {
  const banks = new Map<MemoryBank, Uint8Array>();
  const memory = async (bank: MemoryBank) => {
    if (!banks.has(bank)) banks.set(bank, (await read({ op: 'read', addr: 0, len: 0x10000, bank })) as Uint8Array);
    return banks.get(bank)!;
  };
  const out: Sprite[] = [];
  for (const [, line, n, x, addr, flags, c0, c1, c2, own, first, second, half] of list) {
    if (line >= VISIBLE) continue;
    const [multi, wide, high, behind] = [1, 2, 4, 8].map((b) => (flags & b) !== 0);
    // There the VIC-II sees the characters instead of the RAM.
    const rom = (addr & 0x7000) === 0x1000;
    const mem = await memory(rom ? 'rom' : halves ? (half ? 'ram1' : 'ram0') : 'ram');
    const at = rom ? 0xd000 | (addr & 0xfff) : addr;
    out.push({
      name: `Sprite ${n}`, x, line, addr, width: 24, height: 21, scale: [wide ? 2 : 1, high ? 2 : 1],
      pixels: picture(24, 21, (px, y) => {
        const row = at + y * 3;
        if (!multi) return bit(mem, row, px) ? own : undefined;
        return [undefined, first, own, second][bit(mem, row, px & ~1) << 1 | bit(mem, row, px | 1)];
      }),
      colours: (multi ? [[c1, first], [c0, own], [c2, second]] : [[c0, own]]).map(([c, v]) => `${c} ${rgb(v)}`),
      notes: [multi && t('multicolor'), wide && t('double width'), high && t('double height'), behind && t('behind text'), rom && 'ROM'].filter((s): s is string => Boolean(s)),
    });
  }
  return out;
}

const LAST_LINE = 313;

/** Fields as in frontend_debug_sprite of puae_debug.c. */
async function amiga(list: number[][], read: Read): Promise<Sprite[]> {
  const all = list.map(([, line, n, x, addr, pos, ctl, width, ...colours]) => {
    const [start, stop] = [pos >> 8 | (ctl & 4) << 6, ctl >> 8 | (ctl & 2) << 7];
    return { line, n, x, addr, width, colours, attached: (n & 1) === 1 && (ctl & 0x80) !== 0, height: Math.max(1, (stop > start ? stop : LAST_LINE) - start) };
  });
  const data = (await read({ op: 'cells', list: all.map((s) => [s.addr, s.height * s.width / 4]) })) as Uint8Array[];
  /** two bits of a dot */
  const dot = (i: number, x: number, y: number) => {
    const { width, height } = all[i];
    if (x >= width || y >= height) return 0;
    const row = y * width / 4;
    return bit(data[i], row, x) | bit(data[i], row + width / 8, x) << 1;
  };
  const joined = new Set<number>();
  const out: Sprite[] = [];
  all.forEach((s, i) => {
    if (joined.has(i)) return;
    // An odd sprite that is attached to the even one before it: together 15 colours.
    const other = all.findIndex((o, j) => j !== i && !joined.has(j) && o.line === s.line && o.x === s.x && (o.n ^ 1) === s.n && (o.attached || s.attached));
    const [even, odd] = s.n & 1 ? [other, i] : [i, other];
    const pair = other >= 0;
    if (pair) joined.add(other);
    const base = pair ? 0 : (s.n >> 1) * 4;
    const [width, height] = pair ? [Math.max(all[even].width, all[odd].width), Math.max(all[even].height, all[odd].height)] : [s.width, s.height];
    const used = new Set<number>();
    const pixels = picture(width, height, (x, y) => {
      const c = pair ? dot(even, x, y) | dot(odd, x, y) << 2 : dot(i, x, y);
      if (!c) return undefined;
      used.add(base + c);
      return s.colours[base + c];
    });
    out.push({
      name: pair ? `Sprite ${s.n & ~1}+${s.n | 1}` : `Sprite ${s.n}`, x: s.x, line: s.line, addr: pair ? all[even].addr : s.addr, width, height, pixels, scale: [1, 1],
      colours: [...used].sort((a, b) => a - b).map((c) => `${c} ${rgb(s.colours[c])}`),
      notes: pair ? [t('attached, second data at {0}', `$${hex(all[odd].addr, 6)}`)] : [],
    });
  });
  return out;
}

/** Lines without a dot that still belong to the same shape, and how far it may move from one line to the next. */
const [GAP, MOVE] = [4, 8];

/** Fields as in frontend_debug_players of atari_debug.c: one entry for each line, because the GTIA knows no height. */
function atari(list: number[][]): Sprite[] {
  const shapes: number[][][] = [];
  for (const row of [...list].sort((a, b) => a[2] - b[2] || a[1] - b[1])) {
    const last = shapes.at(-1)?.at(-1);
    if (last && last[2] === row[2] && row[1] - last[1] <= GAP && Math.abs(row[3] - last[3]) <= MOVE && row[6] === last[6]) shapes.at(-1)!.push(row);
    else shapes.push([row]);
  }
  return shapes.map((rows) => {
    const [, line, n, x, addr, , size] = rows[0];
    const missile = n > 3;
    const dots = missile ? 2 : 8;
    const left = Math.min(...rows.map((r) => r[3]));
    const right = Math.max(...rows.map((r) => r[3]));
    const byLine = new Map(rows.map((r) => [r[1] - line, r]));
    const colours = [...new Map(rows.map((r) => [r[7], r[8]]))];
    return {
      name: missile ? t('Missile {0}', n - 4) : t('Player {0}', n), x, line, addr: addr || undefined,
      width: right - left + dots * size, height: rows.at(-1)![1] - line + 1, scale: [2, 1] as [number, number],
      pixels: picture(right - left + dots * size, rows.at(-1)![1] - line + 1, (px, y) => {
        const r = byLine.get(y);
        const d = r ? Math.floor((px - (r[3] - left)) / size) : -1;
        return r && d >= 0 && d < dots && r[5] >> (dots - 1 - d) & 1 ? r[8] : undefined;
      }),
      colours: colours.map(([c, v]) => `$${hex(c, 2)} ${rgb(v)}`),
      notes: [size > 1 && (size === 2 ? t('double width') : t('four times as wide')), right > left && t('x from {0} to {1}', left, right), !addr && t('written to the GTIA')].filter((s): s is string => Boolean(s)),
    };
  });
}

/** What is on the screen, from top to bottom; below the beam that is still the picture before. */
export async function readSprites(chips: readonly VideoChip[], read: Read): Promise<Sprite[]> {
  const list = (await read({ op: 'sprites' })) as number[][];
  const all = chips.includes('custom') ? await amiga(list, read) : chips.includes('antic') ? atari(list) : await vic(list, read, chips.includes('vdc'));
  return all.sort((a, b) => a.line - b.line || a.name.localeCompare(b.name));
}

const address = (addr: number) => `$${hex(addr, addr > 0xffff ? 6 : 4)}`;

/** label: name of an address in the program. */
export const spriteParts = ({ x, line, addr, width, height, notes }: Sprite, label?: (addr: number) => string | undefined): { place: string; data?: string; notes: string } => ({
  place: `x ${x}, ${t('line {0}', line)}, ${width} x ${height}`,
  data: addr === undefined ? undefined : `${t('data')} ${address(addr)}${label?.(addr) ? ` ${label(addr)}` : ''}`,
  notes: notes.join(', '),
});

/** In one line. */
export function describeSprite(s: Sprite, label?: (addr: number) => string | undefined): string {
  const { place, data, notes } = spriteParts(s, label);
  return `${s.name}: ${[place, data, s.colours.join(' '), notes].filter(Boolean).join(', ')}`;
}

const [SPACE, BACK, GROUND] = [2, 0x808080, 0x606060];

/** All in one picture, perRow in each row, in their order. Grey: empty, around them darker. */
export function sheet(sprites: readonly Sprite[], perRow: number): { data: Uint8Array; width: number; height: number } {
  const size = (s: Sprite) => [s.width * s.scale[0], s.height * s.scale[1]];
  const rows = Array.from({ length: Math.ceil(sprites.length / perRow) }, (_, i) => sprites.slice(i * perRow, (i + 1) * perRow));
  const width = Math.max(...rows.map((r) => r.reduce((sum, s) => sum + size(s)[0] + SPACE, SPACE)));
  const height = rows.reduce((sum, r) => sum + Math.max(...r.map((s) => size(s)[1])) + SPACE, SPACE);
  const data = new Uint8Array(width * height * 4);
  const dot = (x: number, y: number, c: number) => data.set([c >> 16, c >> 8 & 255, c & 255, 255], (y * width + x) * 4);
  for (let i = 0; i < width * height; i++) dot(i % width, Math.floor(i / width), GROUND);
  let top = SPACE;
  for (const row of rows) {
    let left = SPACE;
    for (const s of row) {
      const [w, h] = size(s);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const o = (Math.floor(y / s.scale[1]) * s.width + Math.floor(x / s.scale[0])) * 4;
          dot(left + x, top + y, s.pixels[o + 3] ? s.pixels[o] << 16 | s.pixels[o + 1] << 8 | s.pixels[o + 2] : BACK);
        }
      }
      left += w + SPACE;
    }
    top += Math.max(...row.map((s) => size(s)[1])) + SPACE;
  }
  return { data, width, height };
}
