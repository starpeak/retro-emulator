// Debug information of gcc (DWARF 2 to 5, big-endian, 32 bits): lines, functions, variables with their types and where
// they are. Pure reading; what is on the stack or in a register at a moment: frames.ts.
import type { Field, Type } from './ctypes';

export interface DwarfInfo {
  /** end: exclusive; stop: where a breakpoint for the line belongs */
  lines: { file: string; line: number; start: number; end: number; stop: boolean }[];
  functions: { name: string; start: number; end: number }[];
  /** size: bytes of one item */
  variables: { name: string; addr: number; size: number; type: Type }[];
  /** functions with everything that is declared in them */
  scopes: Scope[];
  /** what a function did to the registers of its caller */
  unwind: Unwind[];
}

/** Address ranges, end exclusive. */
export type Ranges = [start: number, end: number][];

/** A function, a function that was inlined, or a block in braces. */
export interface Scope {
  kind: 'function' | 'inlined' | 'block';
  name?: string;
  /** where it is declared */
  line?: number;
  ranges: Ranges;
  /** DWARF expression to which the places of variables refer */
  frameBase?: Uint8Array;
  /** where an inlined function would have been called */
  call?: { file: string; line: number };
  variables: Variable[];
  children: Scope[];
}

export interface Variable {
  name: string;
  type: Type;
  /** DWARF expression for its place while the CPU is there; undefined: the compiler has not kept the value */
  where(pc: number): Uint8Array | undefined;
  /** its value never changes */
  constant?: Uint8Array;
}

/** Call frame information of a stretch of code. */
export interface Unwind {
  start: number;
  end: number;
  codeUnit: number;
  dataUnit: number;
  /** column of the return address */
  returnColumn: number;
  /** instructions for every function, then those for this one */
  initial: Uint8Array;
  program: Uint8Array;
}

/** The linker of m68k-amigaos puts the sections one after the other, each with its length in front, empty ones too. */
const SLOTS = 14;
/** Location lists of DWARF 4 and older get lost in the linker. */
const SLOT = { frame: 0, info: 1, abbrev: 2, locations: 3, ranges5: 5, line: 6, str: 7, lineStr: 8, ranges: 11 };

type Sections = Record<keyof typeof SLOT, Uint8Array>;

/** undefined: this debug hunk has another format. */
export function dwarfSections(hunk: Uint8Array): Sections | undefined {
  const view = new DataView(hunk.buffer, hunk.byteOffset, hunk.byteLength);
  const parts: Uint8Array[] = [];
  let at = 0;
  while (at + 4 <= hunk.length) {
    const start = at + 4;
    const end = start + view.getUint32(at);
    if (end > hunk.length) return undefined;
    parts.push(hunk.subarray(start, end));
    at = (end + 3) & ~3;
  }
  if (parts.length !== SLOTS) return undefined;
  return Object.fromEntries(Object.entries(SLOT).map(([name, i]) => [name, parts[i]])) as Sections;
}

export class Reader {
  private readonly view: DataView;
  constructor(readonly data: Uint8Array, public at = 0) { this.view = new DataView(data.buffer, data.byteOffset, data.byteLength); }
  u8() { return this.view.getUint8(this.at++); }
  i8() { return this.view.getInt8(this.at++); }
  u16() { this.at += 2; return this.view.getUint16(this.at - 2); }
  u32() { this.at += 4; return this.view.getUint32(this.at - 4); }
  uleb() {
    let value = 0;
    for (let factor = 1; ; factor *= 128) {
      const b = this.u8();
      value += (b & 127) * factor;
      if (b < 128) return value;
    }
  }
  sleb() {
    let value = 0;
    for (let factor = 1; ; factor *= 128) {
      const b = this.u8();
      value += (b & 127) * factor;
      if (b < 128) return b & 64 ? value - factor * 128 : value;
    }
  }
  text() {
    const end = this.data.indexOf(0, this.at);
    const s = Buffer.from(this.data.subarray(this.at, end)).toString('utf8');
    this.at = end + 1;
    return s;
  }
  bytes(n: number) { this.at += n; return this.data.subarray(this.at - n, this.at); }
}

type Value = number | string | Uint8Array;

/** Numbers of the forms: DWARF 5, section 7.5.6. */
function readForm(r: Reader, form: number, s: Sections, constant = 0): Value {
  switch (form) {
    case 0x0b: case 0x0c: case 0x11: case 0x25: case 0x29: return r.u8();
    case 0x05: case 0x12: case 0x26: case 0x2a: return r.u16();
    case 0x27: case 0x2b: return r.bytes(3);
    case 0x01: case 0x06: case 0x10: case 0x13: case 0x17: case 0x1c: case 0x1d: case 0x28: case 0x2c: case 0x1f20: case 0x1f21: return r.u32();
    case 0x07: case 0x14: case 0x20: case 0x24: return r.bytes(8);
    case 0x1e: return r.bytes(16);
    case 0x08: return r.text();
    case 0x0e: return new Reader(s.str, r.u32()).text();
    case 0x1f: return new Reader(s.lineStr, r.u32()).text();
    case 0x0d: return r.sleb();
    case 0x0f: case 0x15: case 0x1a: case 0x1b: case 0x22: case 0x23: return r.uleb();
    case 0x0a: return r.bytes(r.u8());
    case 0x03: return r.bytes(r.u16());
    case 0x04: return r.bytes(r.u32());
    case 0x09: case 0x18: return r.bytes(r.uleb());
    case 0x19: return 1;
    case 0x21: return constant;
    case 0x16: return readForm(r, r.uleb(), s);
    default: throw new Error(`DWARF form ${form}`);
  }
}

const TAG = {
  array: 0x01, enumeration: 0x04, parameter: 0x05, block: 0x0b, member: 0x0d, pointer: 0x0f, reference: 0x10, unit: 0x11, structure: 0x13, functionType: 0x15,
  typedef: 0x16, union: 0x17, inlined: 0x1d, subrange: 0x21, base: 0x24, enumerator: 0x28, function: 0x2e, variable: 0x34,
};
const AT = {
  location: 0x02, name: 0x03, size: 0x0b, bitOffset: 0x0c, bitSize: 0x0d, statements: 0x10, low: 0x11, high: 0x12, directory: 0x1b, constant: 0x1c, upperBound: 0x2f,
  origin: 0x31, count: 0x37, memberLocation: 0x38, line: 0x3b, declaration: 0x3c, encoding: 0x3e, frameBase: 0x40, specification: 0x47, type: 0x49, ranges: 0x55,
  callFile: 0x58, callLine: 0x59, dataBitOffset: 0x6b,
};
const OP_ADDRESS = 3;

interface Unit { start: number; version: number; /** its first entry */ entry?: Entry }
interface Entry { offset: number; tag: number; at: Map<number, Value>; unit: Unit; form: Map<number, number>; children: Entry[] }

function readEntries(s: Sections): Map<number, Entry> {
  const entries = new Map<number, Entry>();
  const r = new Reader(s.info);
  while (r.at < s.info.length) {
    const start = r.at;
    const next = r.u32() + start + 4;
    const version = r.u16();
    const unit: Unit = { start, version };
    const open: Entry[] = [];
    const type = version >= 5 ? r.u8() : 1;
    if (version >= 5) r.u8(); // size of an address
    const abbreviations = readAbbreviations(s.abbrev, r.u32());
    if (version < 5) r.u8();
    while (type === 1 && r.at < next) {
      const offset = r.at;
      const kind = abbreviations.get(r.uleb());
      if (!kind) { open.pop(); continue; } // end of a list of children
      const at = new Map<number, Value>();
      const form = new Map<number, number>();
      for (const f of kind.fields) {
        at.set(f.name, readForm(r, f.form, s, f.constant));
        form.set(f.name, f.form);
      }
      const entry: Entry = { offset, tag: kind.tag, at, unit, form, children: [] };
      unit.entry ??= entry;
      open.at(-1)?.children.push(entry);
      if (kind.parent) open.push(entry);
      entries.set(offset, entry);
    }
    r.at = next;
  }
  return entries;
}

function readAbbreviations(data: Uint8Array, offset: number) {
  const out = new Map<number, { tag: number; parent: boolean; fields: { name: number; form: number; constant: number }[] }>();
  const r = new Reader(data, offset);
  for (let code = r.uleb(); code; code = r.uleb()) {
    const kind = { tag: r.uleb(), parent: r.u8() !== 0, fields: [] as { name: number; form: number; constant: number }[] };
    for (;;) {
      const name = r.uleb();
      const form = r.uleb();
      const constant = form === 0x21 ? r.sleb() : 0;
      if (!name && !form) break;
      kind.fields.push({ name, form, constant });
    }
    out.set(code, kind);
  }
  return out;
}

interface Row { file: string; line: number; addr: number }

/** Runs the line programs. Returns rows in order; line 0 ends a stretch. directories and files: by offset of the line program. */
function readLines(s: Sections, directories: ReadonlyMap<number, string>): { rows: Row[]; files: Map<number, string[]> } {
  const rows: Row[] = [];
  const all = new Map<number, string[]>();
  const r = new Reader(s.line);
  while (r.at < s.line.length) {
    const offset = r.at;
    const end = r.u32() + r.at;
    const version = r.u16();
    if (version >= 5) r.u16(); // sizes of address and segment
    const program = r.u32() + r.at;
    const unit = r.u8();
    if (version >= 4) r.u8(); // operations per instruction
    const statement = r.u8() !== 0;
    const base = r.i8();
    const range = r.u8();
    const special = r.u8();
    const lengths = [0, ...Array.from({ length: special - 1 }, () => r.u8())];
    const files = version >= 5 ? newFiles(r, s) : oldFiles(r, directories.get(offset) ?? '');
    all.set(offset, files);

    r.at = program;
    let state = { addr: 0, file: 1, line: 1, statement };
    const row = () => { if (state.statement) rows.push({ file: files[state.file] ?? '', line: state.line, addr: state.addr }); };
    while (r.at < end) {
      const op = r.u8();
      if (op >= special) {
        state.addr += Math.floor((op - special) / range) * unit;
        state.line += base + ((op - special) % range);
        row();
        continue;
      }
      switch (op) {
        case 0: {
          const next = r.uleb() + r.at;
          const extended = r.u8();
          if (extended === 1) {
            rows.push({ file: '', line: 0, addr: state.addr });
            state = { addr: 0, file: 1, line: 1, statement };
          } else if (extended === 2) state.addr = r.u32();
          r.at = next;
          break;
        }
        case 1: row(); break;
        case 2: state.addr += r.uleb() * unit; break;
        case 3: state.line += r.sleb(); break;
        case 4: state.file = r.uleb(); break;
        case 6: state.statement = !state.statement; break;
        case 8: state.addr += Math.floor((255 - special) / range) * unit; break;
        case 9: state.addr += r.u16(); break;
        default: for (let n = lengths[op]; n; n--) r.uleb();
      }
    }
    r.at = end;
  }
  return { rows, files: all };
}

const join = (directory: string, name: string) => (!directory || /^([/\\]|[a-z]:)/i.test(name) ? name : `${directory}/${name}`);

function newFiles(r: Reader, s: Sections): string[] {
  const table = () => {
    const format = Array.from({ length: r.u8() }, () => [r.uleb(), r.uleb()]);
    return Array.from({ length: r.uleb() }, () => new Map(format.map(([content, form]) => [content, readForm(r, form, s)])));
  };
  const names = table().map((d) => String(d.get(1)));
  const directories = names.map((d, i) => (i ? join(names[0], d) : d));
  return table().map((f) => join(directories[Number(f.get(2) ?? 0)] ?? '', String(f.get(1))));
}

function oldFiles(r: Reader, home: string): string[] {
  const directories = [home];
  for (let d = r.text(); d; d = r.text()) directories.push(join(home, d));
  const files = [''];
  for (let f = r.text(); f; f = r.text()) {
    files.push(join(directories[r.uleb()] ?? '', f));
    r.uleb(); // time
    r.uleb(); // size
  }
  return files;
}

const END = 0;
const NO_ADDRESS = 0xffffffff;

/** Range lists: from version 5 on with codes, before that pairs. */
function readRanges(s: Sections, version: number, offset: number, base: number): Ranges {
  const out: Ranges = [];
  if (version < 5) {
    const r = new Reader(s.ranges, offset);
    while (r.at + 8 <= s.ranges.length) {
      const [start, end] = [r.u32(), r.u32()];
      if (!start && !end) break;
      if (start === NO_ADDRESS) base = end; else out.push([base + start, base + end]);
    }
    return out;
  }
  const r = new Reader(s.ranges5, offset);
  for (let code = r.u8(); code !== END; code = r.u8()) {
    if (code === 4) out.push([base + r.uleb(), base + r.uleb()]);
    else if (code === 5) base = r.u32();
    else if (code === 6) out.push([r.u32(), r.u32()]);
    else if (code === 7) { const start = r.u32(); out.push([start, start + r.uleb()]); }
    else throw new Error(`DWARF range ${code}`);
  }
  return out;
}

/** The entry of a location list for this place. */
function findLocation(s: Sections, offset: number, base: number, pc: number): Uint8Array | undefined {
  const r = new Reader(s.locations, offset);
  let other: Uint8Array | undefined;
  while (r.at < s.locations.length) {
    const code = r.u8();
    let range: [number, number] | undefined;
    switch (code) {
      case END: return other;
      case 4: range = [base + r.uleb(), base + r.uleb()]; break;
      case 5: break;
      case 6: base = r.u32(); continue;
      case 7: range = [r.u32(), r.u32()]; break;
      case 8: { const start = r.u32(); range = [start, start + r.uleb()]; break; }
      default: return undefined;
    }
    const where = r.bytes(r.uleb());
    if (!range) other = where;
    else if (pc >= range[0] && pc < range[1]) return where;
  }
  return other;
}

const CIE = 0xffffffff;

function readUnwind(data: Uint8Array): Unwind[] {
  const out: Unwind[] = [];
  const common = new Map<number, Omit<Unwind, 'start' | 'end' | 'program'>>();
  const r = new Reader(data);
  while (r.at + 8 <= data.length) {
    const offset = r.at;
    const end = r.u32() + r.at;
    const id = r.u32();
    if (id === CIE) {
      const version = r.u8();
      const known = r.text() === ''; // augmentations change the format
      if (version >= 4) r.u16(); // sizes of address and segment
      const [codeUnit, dataUnit] = [r.uleb(), r.sleb()];
      const returnColumn = version === 1 ? r.u8() : r.uleb();
      if (known) common.set(offset, { codeUnit, dataUnit, returnColumn, initial: r.bytes(end - r.at) });
    } else if (common.has(id)) {
      const start = r.u32();
      out.push({ ...common.get(id)!, start, end: start + r.u32(), program: r.bytes(end - r.at) });
    }
    r.at = end;
  }
  return out;
}

/** A number as it would be in memory. */
const inMemory = (value: number, size: number): Uint8Array =>
  Uint8Array.from({ length: size }, (_, i) => { const up = size - 1 - i; return up > 3 ? (value < 0 ? 255 : Math.floor(value / 2 ** (8 * up)) & 255) : value >> (8 * up); });

const OPAQUE: Type = { kind: 'void', name: 'void', size: 0 };

export function readDwarf(s: Sections): DwarfInfo {
  const entries = readEntries(s);
  const directories = new Map<number, string>();
  const functions: DwarfInfo['functions'] = [];
  const variables: DwarfInfo['variables'] = [];

  /** An attribute of an entry, or of the one that it completes. */
  const find = (e: Entry | undefined, name: number): Value | undefined => holder(e, name)?.at.get(name);
  const holder = (e: Entry | undefined, name: number): Entry | undefined => {
    for (let n = 0; e && n < 8; n++) {
      if (e.at.has(name)) return e;
      e = refer(e, AT.origin) ?? refer(e, AT.specification);
    }
    return undefined;
  };
  const refer = (e: Entry | undefined, name: number): Entry | undefined => {
    const to = e?.at.get(name);
    return typeof to === 'number' ? entries.get(e!.form.get(name) === 0x10 ? to : to + e!.unit.start) : undefined;
  };
  const number = (e: Entry, name: number): number | undefined => { const v = e.at.get(name); return typeof v === 'number' ? v : undefined; };

  // --- Types

  const types = new Map<number, Type>();
  let complete: Map<string, Entry> | undefined;
  /** "struct Node" may only be announced here and described in another file. */
  const definition = (e: Entry): Entry => {
    if (!e.at.has(AT.declaration)) return e;
    complete ??= new Map([...entries.values()].filter((x) => /^(?:4|19|23)$/.test(String(x.tag)) && x.at.has(AT.name) && !x.at.has(AT.declaration)).map((x) => [`${x.tag} ${String(x.at.get(AT.name))}`, x]));
    return complete.get(`${e.tag} ${String(e.at.get(AT.name))}`) ?? e;
  };
  const typeOf = (e: Entry | undefined): Type => {
    const owner = holder(e, AT.type);
    const type = refer(owner, AT.type);
    return type ? describe(type) : OPAQUE;
  };
  const describe = (e: Entry): Type => {
    const known = types.get(e.offset);
    if (known) return known;
    const type = build(definition(e));
    types.set(e.offset, type);
    return type;
  };
  const build = (e: Entry): Type => {
    const own = e.at.get(AT.name) as string | undefined;
    const size = number(e, AT.size) ?? 0;
    switch (e.tag) {
      case TAG.base: {
        const encoding = number(e, AT.encoding) ?? 7;
        const kind = encoding === 2 ? 'bool' : encoding === 4 ? 'float' : encoding === 6 || encoding === 8 ? 'char' : 'integer';
        return { kind, name: own ?? '?', size, signed: encoding === 5 || encoding === 6 || encoding === 0x0d };
      }
      case TAG.pointer:
      case TAG.reference: {
        const target = typeOf(e);
        return { kind: 'pointer', name: target.kind === 'function' ? target.name.replace('()', '(*)()') : `${target.name}${target.name.endsWith('*') ? '' : ' '}*`, size: 4, target };
      }
      case TAG.structure:
      case TAG.union: {
        let fields: Field[] | undefined;
        return { kind: 'struct', name: `${e.tag === TAG.union ? 'union' : 'struct'}${own ? ` ${own}` : ''}`, size, fields: () => (fields ??= e.children.filter((c) => c.tag === TAG.member).map(field)) };
      }
      case TAG.enumeration:
        return { kind: 'enum', name: `enum${own ? ` ${own}` : ''}`, size, signed: false, values: new Map(e.children.filter((c) => c.tag === TAG.enumerator).map((c) => [(number(c, AT.constant) ?? 0) >>> 0, String(c.at.get(AT.name))])) };
      case TAG.array: {
        const item = typeOf(e);
        const counts = e.children.filter((c) => c.tag === TAG.subrange).map((c) => number(c, AT.count) ?? (number(c, AT.upperBound) ?? -1) + 1).map((n) => (n > 0x7fffffff ? 0 : n));
        // name[2][3]: an array of 2 with arrays of 3 in it.
        return counts.reduceRight<Type>((target, count, i) => ({ kind: 'array', name: `${item.name}${counts.slice(i).map((n) => `[${n || ''}]`).join('')}`, size: target.size * count, count, target }), item);
      }
      case TAG.functionType: return { kind: 'function', name: `${typeOf(e).name} ()`, size: 0 };
      case TAG.typedef: return { ...typeOf(e), name: own ?? '?' };
      default: return typeOf(e); // const, volatile …
    }
  };
  const field = (e: Entry): Field => {
    const type = typeOf(e);
    const place = e.at.get(AT.memberLocation);
    let offset = typeof place === 'number' ? place : place instanceof Uint8Array && place[0] === 0x23 ? new Reader(place, 1).uleb() : 0;
    const width = number(e, AT.bitSize);
    let bits: Field['bits'];
    if (width !== undefined) {
      // From the highest bit on; version 2 counts within the unit of storage, the others within the structure.
      const first = number(e, AT.dataBitOffset) ?? offset * 8 + (number(e, AT.bitOffset) ?? 0);
      offset = first >> 3;
      bits = { first: first & 7, width };
    }
    return { name: String(e.at.get(AT.name) ?? ''), type, offset, bits };
  };

  // --- Functions and what is declared in them

  const units = new Set([...entries.values()].map((e) => e.unit));
  for (const { entry } of units) {
    const program = entry && number(entry, AT.statements);
    if (program !== undefined) directories.set(program, String(entry!.at.get(AT.directory) ?? ''));
  }
  const { rows, files } = readLines(s, directories);
  const baseOf = (unit: Unit): number => (unit.entry && number(unit.entry, AT.low)) ?? 0;
  const rangesOf = (e: Entry): Ranges => {
    const low = number(e, AT.low);
    const list = number(e, AT.ranges);
    if (list !== undefined) return readRanges(s, e.unit.version, list, baseOf(e.unit));
    if (low === undefined) return [];
    const high = number(e, AT.high) ?? 0;
    return [[low, e.form.get(AT.high) === 0x01 ? high : low + high]];
  };
  const variable = (e: Entry): Variable[] => {
    const name = find(e, AT.name);
    if (typeof name !== 'string') return [];
    const type = typeOf(e);
    const where = e.at.get(AT.location);
    const fixed = find(e, AT.constant);
    return [{
      name, type,
      where: (pc) => (where instanceof Uint8Array ? where : typeof where === 'number' ? findLocation(s, where, baseOf(e.unit), pc) : undefined),
      constant: where !== undefined ? undefined : typeof fixed === 'number' ? inMemory(fixed, type.size) : fixed instanceof Uint8Array ? fixed : undefined,
    }];
  };
  const scope = (e: Entry): Scope => {
    const kind = e.tag === TAG.function ? 'function' : e.tag === TAG.inlined ? 'inlined' : 'block';
    const base = e.at.get(AT.frameBase);
    const line = number(e, AT.callLine);
    return {
      kind, ranges: rangesOf(e),
      name: kind === 'block' ? undefined : String(find(e, AT.name) ?? '?'),
      line: kind === 'block' ? undefined : (find(e, AT.line) as number | undefined),
      frameBase: base instanceof Uint8Array ? base : undefined,
      call: line === undefined ? undefined : { line, file: files.get(number(e.unit.entry!, AT.statements) ?? -1)?.[number(e, AT.callFile) ?? 1] ?? '' },
      variables: e.children.filter((c) => c.tag === TAG.variable || c.tag === TAG.parameter).flatMap(variable),
      children: e.children.filter((c) => c.tag === TAG.block || c.tag === TAG.inlined).map(scope).flatMap((c) => (c.ranges.length ? [c] : c.children)),
    };
  };
  const scopes: Scope[] = [];

  for (const e of entries.values()) {
    const name = find(e, AT.name);
    if (typeof name !== 'string') continue;
    if (e.tag === TAG.function) {
      const ranges = rangesOf(e);
      for (const [start, end] of ranges) functions.push({ name, start, end });
      if (ranges.length) scopes.push(scope(e));
    } else if (e.tag === TAG.variable) {
      const where = e.at.get(AT.location);
      if (where instanceof Uint8Array && where.length === 5 && where[0] === OP_ADDRESS) {
        const type = typeOf(e);
        let item: Type | undefined = type;
        while (item?.kind === 'array') item = item.target;
        variables.push({ name, addr: new Reader(where, 1).u32(), size: item?.size || 1, type });
      }
    }
  }

  const lines: DwarfInfo['lines'] = [];
  rows.forEach((row, i) => {
    const end = rows[i + 1]?.addr;
    if (!row.line || end === undefined || end <= row.addr) return;
    const last = lines.at(-1);
    if (last && last.end === row.addr && last.file === row.file && last.line === row.line && !functions.some((f) => f.start === row.addr)) last.end = end;
    else lines.push({ file: row.file, line: row.line, start: row.addr, end, stop: false });
  });
  // The code of one line is often in several places, such as the head of a loop. A breakpoint belongs to the first one in each function.
  const first = new Map<string, DwarfInfo['lines'][number]>();
  for (const l of lines) {
    const key = `${l.file}:${l.line}:${functions.find((f) => l.start >= f.start && l.start < f.end)?.start}`;
    if (!first.has(key) || first.get(key)!.start > l.start) first.set(key, l);
  }
  for (const l of first.values()) l.stop = true;
  return { lines, functions, variables, scopes, unwind: readUnwind(s.frame) };
}
