// Symbols and lines from the files of the assemblers:
//   KickAssembler  -debugdump   .dbg (XML)      lines and labels
//   cc65           --dbgfile    .dbg (text)     lines and labels
//   VICE labels    .vs .lbl .labels             labels only (ld65 -Ln, ACME --vicelabels, 64tass)
//   KickAssembler  -symbolfile  .sym            labels only
//   scripts/asm68k.mjs          .dbg (JSON)     Amiga: lines, labels and constants, for each part of the program
import * as fs from 'fs';
import * as path from 'path';
import { t } from '../l10n';
import { M68000, MOS6502, type Cpu, type Size } from './cpu';

export interface LineRange {
  file: string;
  line: number;
  start: number;
  /** last address, inclusive */
  end: number;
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
  /** the first bytes from the entry on, to recognise it */
  signature: Uint8Array;
}

interface Extras {
  cpu?: Cpu;
  constants?: ReadonlyMap<string, number>;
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
  private areas: [number, number][] | undefined;
  private readonly byAddr = new Map<number, string>();
  private sorted: [number, string][] = [];
  private readonly at = new Map<number, LineRange>();
  private readonly byFile = new Map<string, LineRange[]>();

  constructor(labels: Iterable<[string, number]> = [], readonly ranges: LineRange[] = [], extras: Extras = {}) {
    this.cpu = extras.cpu ?? MOS6502;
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

  /** The same program with a section whose entry is at a known place. */
  located(_index: number, _entry: number): SymbolTable { return this; }

  /** The line with code for a breakpoint, even if its part of the program is not in memory yet. */
  expects(_file: string, _line: number): number | undefined { return undefined; }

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
    const target = Math.min(...ranges.filter((r) => r.line >= line).map((r) => r.line));
    if (!Number.isFinite(target)) return undefined;
    // One line can produce code several times (macro, assembler loop).
    return { line: target, addrs: [...new Set(ranges.filter((r) => r.line === target).map((r) => r.start))] };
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

interface Image { labels: [string, number, Size | 0][]; constants: [string, number][]; ranges: LineRange[]; sections: Section[] }

/** A program in parts that the operating system loads somewhere. bases: where the entry of each section is, if known. */
class RelocatableTable extends SymbolTable {
  constructor(private readonly image: Image, private readonly bases: readonly (number | undefined)[] = []) {
    const { labels, ranges, sections } = image;
    /** How far a section is from where it was assembled. */
    const shift = (addr: number, end = addr): number | undefined => {
      const i = sections.findIndex((s) => addr >= s.start && end <= s.start + s.size && (addr < s.start + s.size || s === sections.at(-1)));
      const base = bases[i];
      return base === undefined ? undefined : base - sections[i].entry;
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

  override get sections(): readonly Section[] { return this.image.sections; }

  override get complete(): boolean { return this.sections.every((_, i) => this.bases[i] !== undefined); }

  override located(index: number, entry: number): SymbolTable {
    return new RelocatableTable(this.image, this.sections.map((_, i) => (i === index ? entry : this.bases[i])));
  }

  override expects(file: string, line: number): number | undefined {
    const lines = this.image.ranges.filter((r) => samePath(r.file) === samePath(file) && r.line >= line).map((r) => r.line);
    return lines.length ? Math.min(...lines) : undefined;
  }
}

/** Looks for the symbol file of a program. */
export function findSymbolFile(program: string): string | undefined {
  const base = program.replace(/\.[^./\\]+$/, '');
  return ['.dbg', '.vs', '.lbl', '.labels', '.sym'].map((e) => base + e).find((f) => fs.existsSync(f));
}

export function loadSymbols(file: string): SymbolTable {
  const text = fs.readFileSync(file, 'utf8');
  const resolve = resolver(path.dirname(path.resolve(file)));
  if (text.includes('<C64debugger')) return parseKickAss(text, resolve);
  if (/^version\tmajor=/.test(text)) return parseCc65(text, resolve);
  if (text.startsWith('{')) return parse68000(text, resolve);
  return new SymbolTable(parseLabels(text));
}

/** Paths in debug files refer to the machine and the directory of the assembler. */
function resolver(dir: string): (name: string) => string {
  return (name) => {
    const parts = name.split(/[/\\]/);
    const candidates = [path.resolve(dir, name), ...parts.map((_, i) => path.join(dir, ...parts.slice(i)))];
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

const FORMAT_68000 = 'retro-emulator 68000';

function parse68000(text: string, resolve: (name: string) => string): SymbolTable {
  const d = JSON.parse(text) as { format: string; file: string; sections: (Omit<Section, 'signature'> & { signature: string })[]; labels: Image['labels']; constants: Image['constants']; lines: [number, number, number][] };
  if (d.format !== FORMAT_68000) throw new Error(t('Unknown format of the symbol file.'));
  const file = resolve(d.file);
  return new RelocatableTable({
    labels: d.labels,
    constants: d.constants,
    ranges: d.lines.map(([start, length, line]) => ({ file, line, start, end: start + length - 1 })),
    sections: d.sections.map((s) => ({ ...s, signature: Uint8Array.from(Buffer.from(s.signature, 'hex')) })),
  });
}

function parseLabels(text: string): [string, number][] {
  return [
    ...[...text.matchAll(/^al\s+(?:C:)?([0-9a-f]+)\s+\.?(\S+)/gim)].map((m): [string, number] => [m[2], parseInt(m[1], 16)]),
    ...[...text.matchAll(/^\s*\.label\s+(\w+)\s*=\s*\$([0-9a-f]+)/gim)].map((m): [string, number] => [m[1], parseInt(m[2], 16)]),
  ];
}
