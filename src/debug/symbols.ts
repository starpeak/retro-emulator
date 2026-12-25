// Symbols and lines from the files of the assemblers:
//   KickAssembler  -debugdump   .dbg (XML)      lines and labels
//   cc65           --dbgfile    .dbg (text)     lines and labels
//   VICE labels    .vs .lbl .labels             labels only (ld65 -Ln, ACME --vicelabels, 64tass)
//   KickAssembler  -symbolfile  .sym            labels only
import * as fs from 'fs';
import * as path from 'path';
import { t } from '../l10n';
import { hex } from './disasm6502';

export interface LineRange {
  file: string;
  line: number;
  start: number;
  /** last address, inclusive */
  end: number;
}

const samePath = (file: string) => {
  const p = path.resolve(file);
  return process.platform === 'linux' ? p : p.toLowerCase();
};

export class SymbolTable {
  readonly labels = new Map<string, number>();
  private readonly byAddr = new Map<number, string>();
  private sorted: [number, string][] = [];
  private readonly at = new Map<number, LineRange>();
  private readonly byFile = new Map<string, LineRange[]>();

  constructor(labels: Iterable<[string, number]> = [], readonly ranges: LineRange[] = []) {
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
    return `$${hex(addr, 4)}${name ? ` ${name}` : ''}${line ? ` (${path.basename(line.file)}:${line.line})` : ''}`;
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
    const out: [number, number][] = [];
    for (const a of [...this.at.keys()].sort((x, y) => x - y)) {
      const last = out[out.length - 1];
      if (last && a === last[1] + 1) last[1] = a; else out.push([a, a]);
    }
    return out;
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

function parseLabels(text: string): [string, number][] {
  return [
    ...[...text.matchAll(/^al\s+(?:C:)?([0-9a-f]+)\s+\.?(\S+)/gim)].map((m): [string, number] => [m[2], parseInt(m[1], 16)]),
    ...[...text.matchAll(/^\s*\.label\s+(\w+)\s*=\s*\$([0-9a-f]+)/gim)].map((m): [string, number] => [m[1], parseInt(m[2], 16)]),
  ];
}
