// Operations of the blitter of the Amiga as text: what it does, how much, from where to where, and who has started it.
import type { Blit } from '../core/libretro/blit';
import { t } from '../l10n';
import { hex } from './disasm6502';
import type { ShownLine } from './listing';
import type { Blits } from './protocol';
import type { SymbolTable } from './symbols';

const CHANNELS = ['A', 'B', 'C', 'D'] as const;
const [FILL_XOR, FILL_OR, CARRY, BACKWARDS, LINE] = [0x10, 0x08, 0x04, 0x02, 0x01];
const SINGLE = 0x02; // the same bit in line mode
const pointer = (v: number) => `$${hex(v, 6)}`;
const signed = (v: number) => (v << 16) >> 16;

const isOn = (b: Blit, channel: number) => Boolean(b.con0 & (0x800 >> channel));

/** All products of A, B and C: -1 inverted, 0 not in it, 1. Those with fewer factors first. */
const PRODUCTS = [-1, 0, 1].flatMap((a) => [-1, 0, 1].flatMap((b) => [-1, 0, 1].map((c) => [a, b, c]))).map((factors) => {
  let table = 0;
  for (let i = 0; i < 8; i++) if (factors.every((f, n) => !f || (f > 0) === Boolean(i & (4 >> n)))) table |= 1 << i;
  return { factors, table, size: factors.filter(Boolean).length };
}).sort((x, y) => x.size - y.size);

/** A before B before C, and inverted ones later. */
const orderOf = (factors: number[]) => factors.reduce((sum, f) => sum * 3 + (f > 0 ? 2 : f < 0 ? 1 : 0), 0);

/** The function that the low byte of BLTCON0 stands for, as short as possible: $CA is "A & B | ~A & C". */
export function logic(minterm: number): string {
  if (minterm === 0) return '0';
  if (minterm === 0xff) return '1';
  if (minterm === 0x3c) return 'A ^ B';
  if (minterm === 0x5a) return 'A ^ C';
  if (minterm === 0x66) return 'B ^ C';
  if (minterm === 0x96) return 'A ^ B ^ C';
  // Without larger products inside of others; then the fewest that make it up.
  const usable = PRODUCTS.filter((p) => !(p.table & ~minterm)).filter((p, _, all) => !all.some((o) => o !== p && (o.table & p.table) === p.table && o.size < p.size));
  const cover = (n: number, from: number, table: number): typeof usable | undefined => {
    if (table === minterm) return [];
    if (!n) return undefined;
    for (let i = from; i < usable.length; i++) {
      const rest = cover(n - 1, i + 1, table | usable[i].table);
      if (rest) return [usable[i], ...rest];
    }
    return undefined;
  };
  for (let n = 1; ; n++) {
    const found = cover(n, 0, 0);
    if (found) return found.sort((x, y) => orderOf(y.factors) - orderOf(x.factors)).map(({ factors }) => factors.map((f, i) => (f ? (f < 0 ? '~' : '') + 'ABC'[i] : '')).filter(Boolean).join(' & ')).join(' | ');
  }
}

/** Channels that are off have a constant: with all bits alike it disappears from the function. */
function effective(b: Blit): number {
  let table = b.con0 & 0xff;
  for (let n = 0; n < 3; n++) {
    if (isOn(b, n)) continue;
    const value = b.data[n];
    if (value !== 0 && (value !== 0xffff || (n === 0 && (b.first & b.last) !== 0xffff))) continue;
    const bit = 4 >> n;
    let next = 0;
    for (let i = 0; i < 8; i++) if ((table >> (value ? i | bit : i & ~bit)) & 1) next |= 1 << i;
    table = next;
  }
  return table;
}

/** First and last byte of a channel; undefined in line mode, where the direction decides. */
export function rangeOf(b: Blit, channel: number): [number, number] | undefined {
  if (b.con1 & LINE) return undefined;
  const start = b.pointers[channel];
  const row = b.width * 2;
  // A negative modulo can lead back.
  const lastRow = (row + signed(b.modulos[channel])) * (b.height - 1);
  const [low, high] = [Math.min(0, lastRow), Math.max(0, lastRow) + row - 1];
  return b.con1 & BACKWARDS ? [start + 1 - high, start + 1 - low] : [start + low, start + high];
}

export function describeBlit(b: Blit): { what: string; size: string; details: string } {
  const notes: string[] = [];
  const shown = (n: number) => {
    const range = rangeOf(b, n);
    const modulo = signed(b.modulos[n]);
    return `${CHANNELS[n]} ${range ? `${pointer(range[0])}-${hex(range[1], 6)}` : pointer(b.pointers[n])}${modulo ? ` ${t('modulo {0}', modulo)}` : ''}`;
  };
  if (!b.on) notes.push(t('DMA is off: it waits'));
  if (b.con1 & LINE) {
    if (b.data[1] !== 0xffff) notes.push(t('pattern ${0}', hex(b.data[1], 4)));
    if (b.con1 & SINGLE) notes.push(t('one dot per row'));
    if (b.width !== 2) notes.push(t('width {0} instead of 2', b.width));
    if (!isOn(b, 2)) notes.push(t('C is off: draws nothing'));
    return { what: t('line'), size: t('{0} dots', b.height), details: [`D ${pointer(b.pointers[3])} ${t('bit {0}', 15 - (b.con0 >> 12))}`, t('{0} bytes per row', signed(b.modulos[2])), ...notes].join(', ') };
  }
  const table = effective(b);
  const text = logic(table);
  const uses = [0, 1, 2].filter((n) => text.includes(CHANNELS[n]));
  const fill = b.con1 & (FILL_XOR | FILL_OR);
  const what = !isOn(b, 3) ? t('test') : fill ? t('fill') : table === 0 ? t('clear') : table === 0xff ? t('set') : /^[ABC]$/.test(text) ? t('copy') : t('combine');
  const parts = uses.map((n) => (isOn(b, n) ? shown(n) : `${CHANNELS[n]} = $${hex(b.data[n], 4)}`));
  if (isOn(b, 3)) parts.push(`${parts.length ? '-> ' : ''}${shown(3)}`);
  if (what === t('combine') || (!isOn(b, 3) && uses.length)) notes.unshift(`D = ${text}`);
  const [shiftA, shiftB] = [b.con0 >> 12, b.con1 >> 12];
  if (shiftA && uses.includes(0)) notes.push(t('A shifted by {0}', shiftA));
  if (shiftB && uses.includes(1)) notes.push(t('B shifted by {0}', shiftB));
  if (uses.includes(0) && (b.first & b.last) !== 0xffff) notes.push(t('masks ${0} ${1}', hex(b.first, 4), hex(b.last, 4)));
  if (fill === FILL_XOR) notes.push(t('exclusive'));
  if (fill && b.con1 & CARRY) notes.push(t('starts filled'));
  if (fill && !(b.con1 & BACKWARDS)) notes.push(t('fills only work backwards'));
  if (b.con1 & BACKWARDS) notes.push(t('backwards'));
  return { what, size: `${b.width * 16} x ${b.height}`, details: [parts.join(' '), ...notes].join(', ') };
}

/** The blits of this picture and the one before. busy: the last one is still at work. */
export function blitLines({ picture, blits }: Blits, symbols: SymbolTable, busy = false): ShownLine[] {
  const last = blits.at(-1);
  return [picture - 1, picture].flatMap((n, i): ShownLine[] => {
    const list = blits.filter((b) => b.picture === n);
    return [
      ...(i ? [{ text: '' }] : []),
      { text: `${i ? t('This picture, until now') : t('The picture before')}: ${!list.length ? t('no blits') : list.length === 1 ? t('one blit') : t('{0} blits', list.length)}` },
      ...list.map((b): ShownLine => {
        const { what, size, details } = describeBlit(b);
        const source = b.copper ? undefined : symbols.lineAt(b.pc);
        const current = busy && b === last;
        return {
          text: `${current ? '>' : ' '} ${String(b.line).padStart(3)}  ${what.padEnd(9)}${size.padEnd(11)}${details}  ; ${b.copper ? `${t('Copper')} ${pointer(b.pc)}` : symbols.place(b.pc)}`,
          addr: b.pc, copper: b.copper, current, source: source && { file: source.file, line: source.line },
        };
      }),
    ];
  });
}
