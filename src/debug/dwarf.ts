// Debug information of gcc (DWARF 2 to 5, big-endian, 32 bits): lines, functions and variables with a fixed address.
// Locals are not read: they need the call frame information and location lists.

export interface DwarfInfo {
  /** end: exclusive; stop: where a breakpoint for the line belongs */
  lines: { file: string; line: number; start: number; end: number; stop: boolean }[];
  functions: { name: string; start: number; end: number }[];
  /** size: bytes of one item */
  variables: { name: string; addr: number; size: number }[];
}

/** The linker of m68k-amigaos puts the sections one after the other, each with its length in front, empty ones too. */
const SLOTS = 14;
const SLOT = { info: 1, abbrev: 2, line: 6, str: 7, lineStr: 8 };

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

class Reader {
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

const TAG = { array: 0x01, pointer: 0x0f, unit: 0x11, function: 0x2e, variable: 0x34 };
const AT = { location: 0x02, name: 0x03, size: 0x0b, statements: 0x10, low: 0x11, high: 0x12, directory: 0x1b, origin: 0x31, specification: 0x47, type: 0x49 };
const OP_ADDRESS = 3;

interface Entry { tag: number; at: Map<number, Value>; unit: number; form: Map<number, number> }

function readEntries(s: Sections): Map<number, Entry> {
  const entries = new Map<number, Entry>();
  const r = new Reader(s.info);
  while (r.at < s.info.length) {
    const unit = r.at;
    const next = r.u32() + unit + 4;
    const version = r.u16();
    const type = version >= 5 ? r.u8() : 1;
    if (version >= 5) r.u8(); // size of an address
    const abbreviations = readAbbreviations(s.abbrev, r.u32());
    if (version < 5) r.u8();
    while (type === 1 && r.at < next) {
      const offset = r.at;
      const kind = abbreviations.get(r.uleb());
      if (!kind) continue; // end of a list of children
      const at = new Map<number, Value>();
      const form = new Map<number, number>();
      for (const f of kind.fields) {
        at.set(f.name, readForm(r, f.form, s, f.constant));
        form.set(f.name, f.form);
      }
      entries.set(offset, { tag: kind.tag, at, unit, form });
    }
    r.at = next;
  }
  return entries;
}

function readAbbreviations(data: Uint8Array, offset: number) {
  const out = new Map<number, { tag: number; fields: { name: number; form: number; constant: number }[] }>();
  const r = new Reader(data, offset);
  for (let code = r.uleb(); code; code = r.uleb()) {
    const kind = { tag: r.uleb(), fields: [] as { name: number; form: number; constant: number }[] };
    r.u8(); // has children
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

/** Runs the line programs. Returns rows in order; line 0 ends a stretch. directories: by offset of the line program. */
function readLines(s: Sections, directories: ReadonlyMap<number, string>): Row[] {
  const rows: Row[] = [];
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
  return rows;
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

export function readDwarf(s: Sections): DwarfInfo {
  const entries = readEntries(s);
  const directories = new Map<number, string>();
  const functions: DwarfInfo['functions'] = [];
  const variables: DwarfInfo['variables'] = [];

  /** An attribute of an entry, or of the one that it completes. */
  const find = (e: Entry | undefined, name: number): Value | undefined => {
    for (let n = 0; e && n < 8; n++) {
      if (e.at.has(name)) return e.at.get(name);
      e = refer(e, AT.origin) ?? refer(e, AT.specification);
    }
    return undefined;
  };
  const refer = (e: Entry, name: number): Entry | undefined => {
    const to = e.at.get(name);
    return typeof to === 'number' ? entries.get(e.form.get(name) === 0x10 ? to : to + e.unit) : undefined;
  };
  const sizeOf = (e: Entry): number => {
    let type = refer(e, AT.type) ?? refer(refer(e, AT.origin) ?? refer(e, AT.specification) ?? e, AT.type);
    for (let n = 0; type && n < 16; n++) {
      if (type.tag === TAG.pointer) return 4;
      if (type.tag !== TAG.array && type.at.has(AT.size)) return Number(type.at.get(AT.size));
      type = refer(type, AT.type);
    }
    return 1;
  };

  for (const e of entries.values()) {
    const name = find(e, AT.name);
    const low = e.at.get(AT.low);
    if (e.tag === TAG.unit && typeof e.at.get(AT.statements) === 'number') directories.set(e.at.get(AT.statements) as number, String(e.at.get(AT.directory) ?? ''));
    if (typeof name !== 'string') continue;
    if (e.tag === TAG.function && typeof low === 'number') {
      const high = Number(e.at.get(AT.high) ?? 0);
      functions.push({ name, start: low, end: e.form.get(AT.high) === 0x01 ? high : low + high });
    } else if (e.tag === TAG.variable) {
      const where = e.at.get(AT.location);
      if (where instanceof Uint8Array && where.length === 5 && where[0] === OP_ADDRESS) variables.push({ name, addr: new Reader(where, 1).u32(), size: sizeOf(e) });
    }
  }

  const lines: DwarfInfo['lines'] = [];
  const rows = readLines(s, directories);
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
  return { lines, functions, variables };
}
