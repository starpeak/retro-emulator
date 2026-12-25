// Types of C and how their values look: numbers, pointers, structures, arrays. Big-endian.
import { t } from '../l10n';
import { hex } from './disasm6502';

export interface Type {
  kind: 'integer' | 'char' | 'bool' | 'float' | 'enum' | 'pointer' | 'struct' | 'array' | 'function' | 'void';
  /** as in the source: UWORD, struct Node * */
  name: string;
  /** bytes; 0: unknown */
  size: number;
  signed?: boolean;
  /** what a pointer points to, or the items of an array */
  target?: Type;
  /** items of an array; 0: unknown */
  count?: number;
  /** of a struct or union; read only when needed, because they may contain pointers to themselves */
  fields?: () => Field[];
  /** names of an enum */
  values?: ReadonlyMap<number, string>;
}

/** bits: from the highest bit of the byte at offset on */
export interface Field { name: string; type: Type; offset: number; bits?: { first: number; width: number } }

/** A value of the program. */
export interface Cell {
  type: Type;
  /** where it is in memory */
  at?: number;
  /** or in which register, in its lower part */
  register?: string;
  /** or what it is, without a place */
  bytes?: Uint8Array;
  bits?: Field['bits'];
}

export type Read = (addr: number, len: number) => Promise<Uint8Array>;

/** For an overview of a structure or an array; larger ones are only shown when they are opened. */
const PREVIEW_BYTES = 256;
const PREVIEW_ITEMS = 6;
const PREVIEW_LENGTH = 90;
const TEXT_BYTES = 64;

export const isScalar = ({ kind }: Type): boolean => ['integer', 'char', 'bool', 'float', 'enum', 'pointer'].includes(kind);

/** The number, with its sign. */
export function numberOf(type: Type, bytes: Uint8Array, bits?: Field['bits']): number {
  if (type.kind === 'float') {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return bytes.length === 4 ? view.getFloat32(0) : bytes.length === 8 ? view.getFloat64(0) : NaN;
  }
  let v = bytes.reduce((sum, b) => sum * 256 + b, 0);
  let width = bytes.length * 8;
  if (bits) {
    v = Math.floor(v / 2 ** (width - bits.first - bits.width)) % 2 ** bits.width;
    width = bits.width;
  }
  return type.signed && v >= 2 ** (width - 1) ? v - 2 ** width : v;
}

/** The number as bytes in memory. */
export function bytesFrom(type: Type, value: number): Uint8Array {
  const out = new Uint8Array(type.size);
  if (type.kind === 'float') {
    const view = new DataView(out.buffer);
    if (type.size === 4) view.setFloat32(0, value); else view.setFloat64(0, value);
  } else for (let i = type.size - 1, v = value; i >= 0; i--, v = Math.floor(v / 256)) out[i] = v;
  return out;
}

const address = (v: number) => `$${hex(v, v > 0xffffff ? 8 : 6)}`;

/** short: within a structure or an array */
function scalar(type: Type, bytes: Uint8Array, bits?: Field['bits'], short = false): string {
  const v = numberOf(type, bytes, bits);
  switch (type.kind) {
    case 'pointer': return v ? address(v) : 'NULL';
    case 'bool': return v === 0 ? 'false' : v === 1 ? 'true' : String(v);
    case 'enum': { const name = type.values?.get(v >>> 0); return !name ? String(v) : short ? name : `${name} (${v})`; }
    case 'float': return Number.isNaN(v) ? 'NaN' : String(type.size === 4 ? Number(v.toPrecision(7)) : v);
    // UBYTE is a number more often than a letter, so only what is called char gets one.
    case 'char': if (/\bchar$/.test(type.name) && v >= 32 && v < 127) return `${v} '${String.fromCharCode(v)}'`;
  }
  const raw = v < 0 ? v + 2 ** (bits?.width ?? bytes.length * 8) : v;
  return raw > 9 && !short ? `${v} ($${hex(raw, 1)})` : String(v);
}

function text(bytes: Uint8Array): string | undefined {
  const end = bytes.indexOf(0);
  const part = end < 0 ? bytes : bytes.subarray(0, end);
  if (part.some((b) => (b < 32 && b !== 9 && b !== 10 && b !== 13 && b !== 27) || (b >= 127 && b < 160))) return undefined;
  return JSON.stringify(String.fromCharCode(...part)) + (end < 0 && bytes.length === TEXT_BYTES ? '…' : '');
}

/** In one line, from bytes that were already read. */
function overview(type: Type, bytes: Uint8Array, bits?: Field['bits'], inner = false): string {
  if (isScalar(type)) return bytes.length ? scalar(type, bytes, bits, inner) : '?';
  const items: string[] = [];
  let more = false;
  if (type.kind === 'array' && type.target?.size) {
    const string = type.target.kind === 'char' && /\bchar$/.test(type.target.name) ? text(bytes.subarray(0, TEXT_BYTES)) : undefined;
    if (string) return string;
    const { target, count = 0 } = type;
    for (let i = 0; i < count && !more; i++) {
      if (i === PREVIEW_ITEMS || (i + 1) * target.size > bytes.length) more = true;
      else items.push(overview(target, bytes.subarray(i * target.size, (i + 1) * target.size), undefined, true));
    }
    return `[${items.join(', ')}${more ? ', …' : ''}]`;
  }
  if (type.kind === 'struct') {
    for (const f of type.fields!()) {
      const one = `${f.name}: ${overview(f.type, slice(bytes, f), f.bits, true)}`;
      if (items.join(', ').length + one.length > PREVIEW_LENGTH) { more = true; break; }
      items.push(one);
    }
    return `{${items.join(', ')}${more ? ', …' : ''}}`;
  }
  return type.name;
}

/** The bytes that a field is in. Bits may reach over the end of its type. */
const sizeOf = ({ type, bits }: { type: Type; bits?: Field['bits'] }) => (bits ? Math.ceil((bits.first + bits.width) / 8) : type.size);
const slice = (bytes: Uint8Array, f: Field) => bytes.subarray(f.offset, f.offset + sizeOf(f));

/** The value in one line. */
export async function show(cell: Cell, read: Read): Promise<string> {
  const { type, at } = cell;
  if (!type.size) return at === undefined ? type.name : address(at);
  const known = cell.bytes ?? (at === undefined ? undefined : await read(at, Math.min(sizeOf(cell), PREVIEW_BYTES)));
  if (!known) return t('optimized away');
  const line = overview(type, known, cell.bits);
  if (type.kind === 'pointer' && type.target?.kind === 'char') {
    const to = numberOf(type, known);
    const string = to ? text(await read(to, TEXT_BYTES)) : undefined;
    if (string && string !== '""') return `${line} ${string}`;
  }
  return line;
}

/** How many parts a value has when it is opened. */
export function partsOf({ type }: Cell): number {
  if (type.kind === 'array') return type.target?.size ? type.count ?? 0 : 0;
  if (type.kind === 'struct') return type.size ? type.fields!().length : 0;
  if (type.kind !== 'pointer' || !type.target?.size) return 0;
  return type.target.kind === 'struct' ? type.target.fields!().length : 1;
}

/** The parts: items, fields, or what a pointer points to. */
export async function open(cell: Cell, read: Read, start = 0, count = Infinity): Promise<{ name: string; cell: Cell }[]> {
  const { type, at, bytes } = cell;
  if (type.kind === 'pointer') {
    const to = await follow(cell, read);
    if (!to) return [];
    return to.type.kind === 'struct' ? open(to, read) : [{ name: '*', cell: to }];
  }
  const part = (f: Field): Cell => ({ type: f.type, bits: f.bits, ...(at !== undefined ? { at: at + f.offset } : { bytes: bytes && slice(bytes, f) }) });
  if (type.kind === 'struct') return type.fields!().map((f) => ({ name: f.name || t('(unnamed)'), cell: part(f) }));
  if (type.kind !== 'array' || !type.target) return [];
  const { target } = type;
  return Array.from({ length: Math.max(0, Math.min(count, type.count! - start)) }, (_, i) => ({ name: `[${start + i}]`, cell: part({ name: '', type: target, offset: (start + i) * target.size }) }));
}

/** What a pointer points to; undefined: nowhere. */
async function follow(cell: Cell, read: Read): Promise<Cell | undefined> {
  const { type } = cell;
  if (type.kind === 'array') return cell.at === undefined ? undefined : { type: type.target!, at: cell.at };
  const bytes = await load(cell, read);
  const to = bytes && numberOf(type, bytes);
  return to && type.target ? { type: type.target, at: to } : undefined;
}

export const load = async (cell: Cell, read: Read): Promise<Uint8Array | undefined> => cell.bytes ?? (cell.at === undefined ? undefined : read(cell.at, sizeOf(cell)));

const PART = /\s*(->|[&*().[\]]|[a-z_]\w*|\d+)/iy;

/**
 * An expression that names a value, as a mouse pointer finds it in the source: x, p->next, table[i].x, *p, &x.
 * undefined: it is something else, or the names are unknown.
 */
export async function find(expression: string, name: (name: string) => Promise<Cell | undefined>, read: Read): Promise<Cell | undefined> {
  const tokens: string[] = [];
  PART.lastIndex = 0;
  for (let at = 0; expression.slice(at).trim(); at = PART.lastIndex) {
    const m = PART.exec(expression);
    if (!m) return undefined;
    tokens.push(m[1]);
  }
  let i = 0;
  const prefix = async (): Promise<Cell | undefined> => {
    if (tokens[i] !== '*' && tokens[i] !== '&') return postfix();
    const op = tokens[i++];
    const cell = await prefix();
    if (op === '*') return cell && (cell.type.kind === 'pointer' || cell.type.kind === 'array') ? follow(cell, read) : undefined;
    if (cell?.at === undefined) return undefined;
    const pointer: Type = { kind: 'pointer', name: `${cell.type.name} *`, size: 4, target: cell.type };
    return { type: pointer, bytes: bytesFrom(pointer, cell.at) };
  };
  const postfix = async (): Promise<Cell | undefined> => {
    let cell: Cell | undefined;
    if (tokens[i] === '(') { i++; cell = await prefix(); if (tokens[i++] !== ')') return undefined; } else {
      const token = tokens[i++] ?? '';
      if (/^\d+$/.test(token)) return { type: { kind: 'integer', name: 'int', size: 4, signed: true }, bytes: bytesFrom({ kind: 'integer', name: 'int', size: 4 }, Number(token)) };
      cell = /^[a-z_]/i.test(token) ? await name(token) : undefined;
    }
    while (cell && ['.', '->', '['].includes(tokens[i])) {
      const op = tokens[i++];
      if (op === '[') {
        const index = await prefix();
        const bytes = index && isScalar(index.type) ? await load(index, read) : undefined;
        if (tokens[i++] !== ']' || !bytes || !['pointer', 'array'].includes(cell.type.kind)) return undefined;
        const first = await follow(cell, read);
        cell = first?.at === undefined ? undefined : { type: first.type, at: (first.at + numberOf(index!.type, bytes, index!.bits) * first.type.size) >>> 0 };
      } else {
        const whole: Cell | undefined = op === '->' ? await follow(cell, read) : cell;
        if (whole?.type.kind !== 'struct') return undefined;
        const wanted = tokens[i++];
        cell = (await open(whole, read)).find((f) => f.name === wanted)?.cell;
      }
    }
    return cell;
  };
  const cell = await prefix();
  return i === tokens.length ? cell : undefined;
}
