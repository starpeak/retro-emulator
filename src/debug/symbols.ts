// Symbols and lines from the files of the assemblers:
//   KickAssembler  -debugdump   .dbg (XML)      lines and labels
//   cc65           --dbgfile    .dbg (text)     lines and labels
//   VICE labels    .vs .lbl .labels             labels only (ld65 -Ln, ACME --vicelabels, 64tass)
//   KickAssembler  -symbolfile  .sym            labels only
//   scripts/asm68k.mjs          .dbg (JSON)     Amiga: lines, labels and constants, for each part of the program
//   sjasmplus      --sld       .sld (text)     Z80: lines, labels and constants
//   vasm, vlink, gcc, SAS/C     the program     Amiga: labels, and lines in the formats LINE (hunks.ts) and DWARF (dwarf.ts)
import * as fs from 'fs';
import * as path from 'path';
import { t } from '../l10n';
import { M68000, MOS6502, Z80, type Cpu, type Size } from './cpu';
import { dwarfSections, readDwarf, type DwarfInfo } from './dwarf';
import { Program } from './frames';
import { isExecutable, readHunks, signatureOf } from './hunks';
import type { Entries, Signature } from './protocol';

export interface LineRange {
  file: string;
  line: number;
  start: number;
  /** last address, inclusive */
  end: number;
  /** no place for a breakpoint, because the line begins somewhere else */
  rest?: boolean;
}

/**
 * A part of a program that the operating system loads somewhere. Until the CPU gets there, its labels and lines have no
 * address.
 */
export interface Section {
  name: string;
  /** as assembled, like the addresses of its labels and lines */
  start: number;
  size: number;
  entry: number;
  /** the first bytes from the entry on; without it another section tells where this one is */
  signature?: Signature;
}

interface Extras {
  cpu?: Cpu;
  constants?: ReadonlyMap<string, number>;
  start?: number;
  /** what a label stands for: 0 code, otherwise the bytes of one item of data */
  sizes?: ReadonlyMap<string, Size | 0>;
}

const samePath = (file: string) => {
  const p = path.resolve(file);
  return process.platform === 'linux' ? p : p.toLowerCase();
};

export class SymbolTable {
  readonly labels = new Map<string, number>();
  /** Values that are no addresses. */
  readonly constants: ReadonlyMap<string, number>;
  readonly cpu: Cpu;
  private readonly sizes: ReadonlyMap<string, Size | 0>;
  private readonly starts: number[];
  /** Where a program for the Z80 begins. */
  readonly start: number | undefined;
  private areas: [number, number][] | undefined;
  private readonly byAddr = new Map<number, string>();
  private sorted: [number, string][] = [];
  private readonly at = new Map<number, LineRange>();
  private readonly byFile = new Map<string, LineRange[]>();

  constructor(labels: Iterable<[string, number]> = [], readonly ranges: LineRange[] = [], extras: Extras = {}) {
    this.cpu = extras.cpu ?? MOS6502;
    this.start = extras.start;
    this.constants = extras.constants ?? new Map();
    this.sizes = extras.sizes ?? new Map();
    this.starts = [...new Set(ranges.map((r) => r.start))].sort((a, b) => a - b);
    for (const [name, addr] of labels) {
      this.labels.set(name, addr);
      if (!this.byAddr.has(addr)) this.byAddr.set(addr, name);
    }
    this.sorted = [...this.byAddr].sort((a, b) => a[0] - b[0]);
    for (const r of ranges) {
      // With macros, call and body overlap; the smaller piece is the more precise line.
      for (let a = r.start; a <= r.end; a++) {
        const old = this.at.get(a);
        if (!old || r.end - r.start < old.end - old.start) this.at.set(a, r);
      }
      const key = samePath(r.file);
      (this.byFile.get(key) ?? this.byFile.set(key, []).get(key)!).push(r);
    }
  }

  /** Parts that are loaded somewhere, in the order of the source; empty: all addresses are fixed. */
  get sections(): readonly Section[] { return []; }

  /** All parts of the program are in memory. */
  get complete(): boolean { return true; }

  /** How to recognise the sections. */
  get signatures(): Signature[] { return this.sections.flatMap((s) => s.signature ?? []); }

  /** The same program, now that the entries of the sections from an index on are known. */
  located(_index: number, _entries: Entries): SymbolTable { return this; }

  /** The line with code for a breakpoint, even if its part of the program is not in memory yet. */
  expects(_file: string, _line: number): number | undefined { return undefined; }

  /** Where the source begins if that is not where the program begins: main() behind the startup code of C. */
  get main(): number | undefined { return undefined; }

  /** Where to stop at the beginning: the 8502 of the C128 starts programs for its Z80. */
  entry(cpu: Cpu, start: number | undefined): number | undefined { return start === undefined || this.cpu === cpu ? start : this.start ?? start; }

  /** Functions with their variables, for programs in C. */
  get program(): Program | undefined { return undefined; }

  /** The bytes that a label is about: 0 for code of the 68000, always 1 on the 6502. */
  sizeOf(label: string): Size | 0 {
    return this.sizes.get(label) ?? 1;
  }

  /** Up to count known starts of instructions before an address, in ascending order. */
  startsBefore(addr: number, count: number): number[] {
    let low = 0;
    let high = this.starts.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.starts[mid] < addr) low = mid + 1; else high = mid;
    }
    const near = this.lineAt(this.starts[low - 1] ?? -1);
    return near && near.end >= addr - 1 ? this.starts.slice(Math.max(0, low - count), low) : [];
  }

  lineAt(addr: number): LineRange | undefined {
    return this.at.get(addr);
  }

  labelAt(addr: number): string | undefined {
    return this.byAddr.get(addr);
  }

  /** Closest label before it, as the name of a routine. */
  nearest(addr: number): string | undefined {
    const inCode = this.at.size === 0 || this.at.has(addr);
    if (!inCode) return this.labelAt(addr);
    let found: [number, string] | undefined;
    for (const e of this.sorted) { if (e[0] > addr) break; found = e; }
    if (!found || addr - found[0] > 0x400) return undefined;
    return found[1];
  }

  /** Addresses for a breakpoint: the line itself, otherwise the next one with code. */
  addressesFor(file: string, line: number): { line: number; addrs: number[] } | undefined {
    const ranges = this.byFile.get(samePath(file)) ?? [];
    const target = Math.min(...ranges.filter((r) => r.line >= line && !r.rest).map((r) => r.line));
    if (!Number.isFinite(target)) return undefined;
    // One line can produce code several times (macro, assembler loop).
    return { line: target, addrs: [...new Set(ranges.filter((r) => r.line === target && !r.rest).map((r) => r.start))] };
  }

  /** Address with label and source line, as far as known. */
  place(addr: number): string {
    const line = this.lineAt(addr);
    const name = this.nearest(addr);
    return `${this.cpu.address(addr)}${name ? ` ${name}` : ''}${line ? ` (${path.basename(line.file)}:${line.line})` : ''}`;
  }

  /** Addresses for "demo.asm:42"; undefined if the text is not a source line. */
  sourceLine(at: string): number[] | undefined {
    const m = /^(.+):(\d+)$/.exec(at.trim());
    if (!m) return undefined;
    const files = [...new Set(this.ranges.map((r) => r.file))];
    const file = files.find((f) => f === m[1]) ?? files.find((f) => f.endsWith(path.sep + m[1]));
    if (!file) throw new Error(t('No source file {0} in the symbols. Available: {1}', m[1], files.map((f) => path.basename(f)).join(', ') || '-'));
    const found = this.addressesFor(file, Number(m[2]));
    if (!found) throw new Error(t('{0} has no code from line {1} on.', m[1], m[2]));
    return found.addrs;
  }

  /** Contiguous areas with source. */
  code(): [number, number][] {
    if (this.areas) return this.areas;
    const out: [number, number][] = this.areas = [];
    for (const a of [...this.at.keys()].sort((x, y) => x - y)) {
      const last = out[out.length - 1];
      if (last && a === last[1] + 1) last[1] = a; else out.push([a, a]);
    }
    return out;
  }
}

interface Image { labels: [string, number, Size | 0][]; constants: [string, number][]; ranges: LineRange[]; sections: Section[]; main?: string; c?: Pick<DwarfInfo, 'scopes' | 'unwind' | 'variables'> & { /** where each section begins for the debug information */ links: number[] } }

/** A program in parts that the operating system loads somewhere. bases: where the entry of each section is, if known. */
class RelocatableTable extends SymbolTable {
  constructor(private readonly image: Image, private readonly bases: readonly (number | null | undefined)[] = []) {
    const { labels, ranges, sections } = image;
    /** How far a section is from where it was assembled. */
    const shift = (addr: number, end = addr): number | undefined => {
      let i = sections.findIndex((s) => addr >= s.start && addr < s.start + s.size && end <= s.start + s.size);
      if (i < 0 && addr === end) i = sections.findIndex((s) => addr === s.start + s.size); // a label at the end
      const base = bases[i];
      return base === undefined || base === null ? undefined : base - sections[i].entry;
    };
    super(
      labels.flatMap(([name, addr]): [string, number][] => {
        const by = shift(addr);
        return by === undefined ? [] : [[name, addr + by]];
      }),
      ranges.flatMap((r) => {
        const by = shift(r.start, r.end + 1);
        return by === undefined ? [] : [{ ...r, start: r.start + by, end: r.end + by }];
      }),
      { cpu: M68000, constants: new Map(image.constants), sizes: new Map(labels.map(([name, , size]) => [name, size])) }
    );
  }

  private cached: Program | undefined;
  override get program(): Program | undefined {
    const { image: { c, sections }, bases } = this;
    if (!c || this.cached) return this.cached;
    const convert = (from: readonly (number | null | undefined)[], to: readonly (number | null | undefined)[]) => (addr: number): number | undefined => {
      const i = sections.findIndex((s, n) => typeof from[n] === 'number' && addr >= from[n]! && addr < from[n]! + s.size);
      return i < 0 || typeof to[i] !== 'number' ? undefined : addr - from[i]! + to[i]!;
    };
    const toMemory = convert(c.links, bases);
    const globals = c.variables.flatMap(({ name, type, addr }): [string, { type: DwarfInfo['variables'][number]['type']; addr: number }][] => {
      const at = toMemory(addr);
      return at === undefined ? [] : [[name, { type, addr: at }]];
    });
    return this.cached = new Program(c.scopes, c.unwind, new Map(globals), toMemory, convert(bases, c.links));
  }

  override get sections(): readonly Section[] { return this.image.sections; }

  override get main(): number | undefined { return this.image.main === undefined ? undefined : this.labels.get(this.image.main); }

  override get complete(): boolean { return this.sections.every((s, i) => !s.size || typeof this.bases[i] === 'number'); }

  override located(index: number, entries: Entries): SymbolTable {
    return new RelocatableTable(this.image, this.sections.map((_, i) => entries[i - index] ?? this.bases[i]));
  }

  override expects(file: string, line: number): number | undefined {
    const lines = this.image.ranges.filter((r) => samePath(r.file) === samePath(file) && r.line >= line && !r.rest).map((r) => r.line);
    return lines.length ? Math.min(...lines) : undefined;
  }
}

export function isExecutableFile(file: string): boolean {
  const start = new Uint8Array(32);
  try {
    const f = fs.openSync(file, 'r');
    try { return isExecutable(start.subarray(0, fs.readSync(f, start))); } finally { fs.closeSync(f); }
  } catch { // missing, or a folder
    return false;
  }
}

/** Looks for the symbol file of a program. */
export function findSymbolFile(program: string): string | undefined {
  if (isExecutableFile(program)) return program;
  const base = program.replace(/\.[^./\\]+$/, '');
  return ['.dbg', '.vs', '.lbl', '.labels', '.sld', '.sym'].map((e) => base + e).find((f) => fs.existsSync(f));
}

export function loadSymbols(file: string): SymbolTable {
  const data = fs.readFileSync(file);
  const resolve = resolver(path.dirname(path.resolve(file)));
  if (isExecutable(data)) return fromHunks(data, resolver(path.dirname(path.resolve(file)), true));
  const text = data.toString('utf8');
  if (text.includes('<C64debugger')) return parseKickAss(text, resolve);
  if (/^version\tmajor=/.test(text)) return parseCc65(text, resolve);
  if (text.startsWith('|SLD.data.version|')) return parseSld(text, resolve);
  if (text.startsWith('{')) return parse68000(text, resolve);
  return new SymbolTable(parseLabels(text));
}

/** Paths in debug files refer to the machine and the directory of the assembler. */
function resolver(dir: string, moved = false): (name: string) => string {
  return (name) => {
    const parts = name.split(/[/\\]/);
    const candidates = [path.resolve(dir, name), ...parts.map((_, i) => path.join(dir, ...parts.slice(i)))];
    if (moved) candidates.push(candidates.shift()!); // a copy of the project has its own sources
    // cc65 writes paths relative to the working directory, the file is often in build/.
    for (let d = path.dirname(dir), n = 0; n < 4 && d !== path.dirname(d); d = path.dirname(d), n++) candidates.push(path.resolve(d, name));
    return candidates.find((c) => fs.existsSync(c)) ?? candidates[0];
  };
}

const num = (s: string) => (s.startsWith('$') ? parseInt(s.slice(1), 16) : Number(s));

function parseKickAss(text: string, resolve: (name: string) => string): SymbolTable {
  const files = new Map<number, string>();
  const labels: [string, number][] = [];
  const ranges: LineRange[] = [];
  const rows = (body: string) => body.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('<'));
  for (const row of rows(/<Sources[^>]*>([^]*?)<\/Sources>/.exec(text)?.[1] ?? '')) {
    const comma = row.indexOf(',');
    const name = row.slice(comma + 1);
    if (!name.startsWith('KickAss.jar:')) files.set(Number(row.slice(0, comma)), resolve(name));
  }
  for (const m of text.matchAll(/<Segment [^>]*>([^]*?)<\/Segment>/g)) {
    for (const row of rows(m[1])) {
      const [start, end, file, line] = row.split(',').map(num);
      const name = files.get(file);
      if (name) ranges.push({ file: name, line, start, end });
    }
  }
  for (const row of rows(/<Labels[^>]*>([^]*?)<\/Labels>/.exec(text)?.[1] ?? '')) {
    const [, addr, name] = row.split(',');
    labels.push([name, num(addr)]);
  }
  return new SymbolTable(labels, ranges);
}

function parseCc65(text: string, resolve: (name: string) => string): SymbolTable {
  const tables: Record<string, Map<number, Record<string, string>>> = {};
  for (const row of text.split('\n')) {
    const tab = row.indexOf('\t');
    if (tab < 0) continue;
    const fields: Record<string, string> = {};
    for (const m of row.slice(tab + 1).matchAll(/(\w+)=("[^"]*"|[^,]*)/g)) fields[m[1]] = m[2].replace(/^"|"$/g, '');
    if (fields.id !== undefined) (tables[row.slice(0, tab)] ??= new Map()).set(Number(fields.id), fields);
  }
  const rows = (name: string) => tables[name] ?? new Map<number, Record<string, string>>();
  const ranges: LineRange[] = [];
  const files = new Map([...rows('file')].map(([id, f]) => [id, resolve(f.name)]));
  // C source (type=1) takes precedence over the generated assembler.
  const cSpans = new Set([...rows('line').values()].filter((l) => l.type === '1' && l.span).flatMap((l) => l.span.split('+')));
  for (const l of rows('line').values()) {
    if (!l.span) continue;
    for (const id of l.span.split('+')) {
      const span = rows('span').get(Number(id));
      const seg = span && rows('seg').get(Number(span.seg));
      if (!span || !seg || (l.type !== '1' && cSpans.has(id))) continue;
      const start = Number(seg.start) + Number(span.start);
      ranges.push({ file: files.get(Number(l.file))!, line: Number(l.line), start, end: start + Number(span.size) - 1 });
    }
  }
  const labels = [...rows('sym').values()]
    .filter((s) => s.val !== undefined && !s.name.startsWith('CPU_'))
    .map((s): [string, number] => [s.name, Number(s.val)]);
  return new SymbolTable(labels, ranges);
}

/** Rows of source|line|definition file|line|page|value|type|data. T: an instruction, F: a label with all its parts, D: a value. */
function parseSld(text: string, resolve: (name: string) => string): SymbolTable {
  const files = new Map<string, string>();
  const labels: [string, number][] = [];
  const constants = new Map<string, number>();
  const code = new Map<number, LineRange>();
  for (const row of text.split(/\r?\n/).slice(1)) {
    const [name, at, , , , value, type, data] = row.split('|');
    const addr = Number(value);
    if (type === 'F') labels.push([data, addr]);
    else if (type === 'D') constants.set(data, addr);
    else if (type === 'T') {
      if (!files.has(name)) files.set(name, resolve(name));
      if (!code.has(addr)) code.set(addr, { file: files.get(name)!, line: parseInt(at, 10), start: addr, end: addr });
    }
  }
  // It does not say how long an instruction is: at most four bytes, up to the next one or a label.
  const starts = [...new Set([...code.keys(), ...labels.map(([, addr]) => addr)])].sort((a, b) => a - b);
  starts.forEach((start, i) => { const range = code.get(start); if (range) range.end = Math.min(start + 3, (starts[i + 1] ?? Infinity) - 1); });
  const start = labels.find(([name]) => /^(?:start|main)$/i.test(name))?.[1] ?? [...code.keys()].sort((a, b) => a - b)[0];
  return new SymbolTable(labels, [...code.values()], { cpu: Z80, constants, start });
}

const FORMAT_68000 = 'retro-emulator 68000';

function parse68000(text: string, resolve: (name: string) => string): SymbolTable {
  const d = JSON.parse(text) as { format: string; file: string; sections: (Omit<Section, 'signature'> & { signature: string })[]; labels: Image['labels']; constants: Image['constants']; lines: [number, number, number][] };
  if (d.format !== FORMAT_68000) throw new Error(t('Unknown format of the symbol file.'));
  const file = resolve(d.file);
  return new RelocatableTable({
    labels: d.labels,
    constants: d.constants,
    ranges: d.lines.map(([start, length, line]) => ({ file, line, start, end: start + length - 1 })),
    sections: d.sections.map((s) => ({ ...s, signature: { bytes: Uint8Array.from(Buffer.from(s.signature, 'hex')) } })),
  });
}

/** The hunks one after the other, as if they were loaded from address 0 on. */
function fromHunks(data: Uint8Array, resolve: (name: string) => string): SymbolTable {
  const hunks = readHunks(data);
  const image: Image = { labels: [], constants: [], ranges: [], sections: [] };
  /** gcc counts through all hunks, without gaps. */
  const place = (addr: number, end = addr): number | undefined => {
    let from = 0;
    for (const [i, { size }] of hunks.entries()) {
      if (addr >= from && addr < from + size && end <= from + size) return addr - from + image.sections[i].start;
      from += size;
    }
    return undefined;
  };
  let start = 0;
  hunks.forEach((hunk, i) => {
    const { kind, size } = hunk;
    const signature = i ? undefined : signatureOf(hunks); // execution starts in the first one; the others may never be executed
    image.sections.push({ name: `${kind} ${i}`, start, size, entry: start, signature });

    const offsets = [...new Set(hunk.labels.map(([, offset]) => offset))].sort((a, b) => a - b);
    for (const [name, offset] of hunk.labels) {
      const room = (offsets.find((o) => o > offset) ?? size) - offset;
      image.labels.push([name, start + offset, kind === 'code' ? 0 : room >= 4 ? 4 : room >= 2 ? 2 : 1]);
    }
    // A line reaches to the next one, but not over a label: the code behind it may come from a file without lines.
    const lines = hunk.sources.flatMap(({ file, lines: list }) => list.map((l) => ({ ...l, file: resolve(file) }))).sort((a, b) => a.offset - b.offset);
    lines.forEach(({ file, line, offset }, n) => {
      const end = Math.min(lines[n + 1]?.offset ?? Infinity, offsets.find((o) => o > offset) ?? Infinity, hunk.bytes.length);
      if (end > offset) image.ranges.push({ file, line, start: start + offset, end: start + end - 1 });
    });
    start += size + 16; // apart, so that the end of one is not the beginning of the next
  });
  for (const block of hunks.flatMap((h) => h.debug)) {
    const sections = dwarfSections(block);
    if (!sections) continue;
    const { lines, functions, variables, scopes, unwind } = readDwarf(sections);
    let from = 0;
    image.c = { scopes, unwind, variables, links: hunks.map(({ size }) => (from += size) - size) };
    for (const l of lines) {
      const at = place(l.start, l.end);
      if (at !== undefined) image.ranges.push({ file: resolve(l.file), line: l.line, start: at, end: at + l.end - l.start - 1, ...(!l.stop && { rest: true }) });
    }
    const names = [...functions.map(({ name, start: addr }) => ({ name, addr, size: 0 })), ...variables].flatMap(({ name, addr, size }): Image['labels'] => {
      const at = place(addr);
      return at === undefined ? [] : [[name, at, size === 0 ? 0 : size >= 4 ? 4 : size >= 2 ? 2 : 1]];
    });
    // The linker knows them as _name.
    const known = new Set(names.map(([name, at]) => `_${name} ${at}`));
    image.labels = [...names, ...image.labels.filter(([name, at]) => !known.has(`${name} ${at}`))];
    if (functions.some((f) => f.name === 'main')) image.main = 'main';
  }
  return new RelocatableTable(image);
}

function parseLabels(text: string): [string, number][] {
  return [
    ...[...text.matchAll(/^al\s+(?:C:)?([0-9a-f]+)\s+\.?(\S+)/gim)].map((m): [string, number] => [m[2], parseInt(m[1], 16)]),
    ...[...text.matchAll(/^\s*\.label\s+(\w+)\s*=\s*\$([0-9a-f]+)/gim)].map((m): [string, number] => [m[1], parseInt(m[2], 16)]),
  ];
}
