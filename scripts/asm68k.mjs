// Small 68000 assembler (Motorola syntax) that builds the Amiga example without any other tool.
// Usage: node scripts/asm68k.mjs demo.asm [demo.adf]
// The output is a bootable disk image: the source starts with the 1024 bytes of the boot block, whose checksum is
// filled in here; the rest follows on the disk. There are no relocations, so the source has to be position independent.
// Supported: the instructions of the 68000, labels, local labels (.name), "=" and equ, dc, ds, dcb, even, section.
// Next to the disk a file for the debugger is written, demo.dbg (JSON, read by src/debug/symbols.ts). The operating system
// decides where a program is in memory, so its addresses are those of the disk; "section NAME" marks a part that is
// loaded on its own, and the debugger recognises it by its first bytes once the CPU gets there.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

const ADF_SIZE = 80 * 2 * 11 * 512;
const SIZES = { b: 0, w: 1, l: 2 };
const CONDITIONS = ['t', 'f', 'hi', 'ls', 'cc', 'cs', 'ne', 'eq', 'vc', 'vs', 'pl', 'mi', 'ge', 'lt', 'gt', 'le'];
const BOOT_ENTRY = 12; // "DOS", checksum, address of the root block
const SIGNATURE = 16;
const condition = (name) => (name === 'ra' ? 0 : CONDITIONS.indexOf({ hs: 'cc', lo: 'cs' }[name] ?? name));

/** Splits at commas outside of brackets and quotes. */
function split(text) {
  const out = [];
  let depth = 0, quote = '', from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote) quote = ''; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && !depth) { out.push(text.slice(from, i).trim()); from = i + 1; }
  }
  const last = text.slice(from).trim();
  if (last || out.length) out.push(last);
  return out;
}

function withoutComment(line) {
  if (/^\s*\*/.test(line)) return '';
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    if (quote) { if (line[i] === quote) quote = ''; }
    else if (line[i] === '"' || line[i] === "'") quote = line[i];
    else if (line[i] === ';') return line.slice(0, i);
  }
  return line;
}

export function assemble(source) {
  const symbols = new Map();
  /** For the debugger: what each label stands for ('' an equate, 0 code, otherwise bytes per item), lines with bytes, parts. */
  let kinds = new Map(), lines = [], sections = [], waiting = [];
  let out = [], pc = 0, scope = '', pass = 0, changed = false;

  // --- Expressions: C precedence, $ hexadecimal, % binary, 'x' characters, * is the current address.
  const LEVELS = [['|'], ['^'], ['&'], ['<<', '>>'], ['+', '-'], ['*', '/', '%']];
  function value(text) {
    const tokens = text.match(/\$[0-9a-f]+|%[01]+|\d+|'[^']*'|[.\w]+|<<|>>|[-+*/%&|^~()]/gi) ?? [];
    if (tokens.join('') !== text.replace(/\s+(?=(?:[^']*'[^']*')*[^']*$)/g, '')) throw new Error(`Expression: ${text}`);
    let i = 0;
    const atom = () => {
      const k = tokens[i++];
      if (k === undefined) throw new Error(`Expression ends early: ${text}`);
      if (k === '-') return -atom();
      if (k === '~') return ~atom();
      if (k === '(') { const v = level(0); if (tokens[i++] !== ')') throw new Error(`Bracket missing: ${text}`); return v; }
      if (k === '*') return pc;
      if (k[0] === '$') return parseInt(k.slice(1), 16);
      if (k[0] === '%') return parseInt(k.slice(1), 2);
      if (k[0] === "'") return [...k.slice(1, -1)].reduce((n, c) => n * 256 + c.charCodeAt(0), 0);
      if (/^\d/.test(k)) return Number(k);
      const v = symbols.get(k[0] === '.' ? scope + k : k);
      if (v === undefined) { if (pass > 1) throw new Error(`Unknown symbol: ${k}`); return pc; }
      return v;
    };
    const level = (n) => {
      if (n === LEVELS.length) return atom();
      let a = level(n + 1);
      while (LEVELS[n].includes(tokens[i])) {
        const op = tokens[i++], b = level(n + 1);
        a = { '|': a | b, '^': a ^ b, '&': a & b, '<<': a << b, '>>': a >> b, '+': a + b, '-': a - b, '*': a * b, '/': Math.trunc(a / b), '%': a % b }[op];
      }
      return a;
    };
    const v = level(0);
    if (i !== tokens.length) throw new Error(`Expression: ${text}`);
    return v;
  }
  const inRange = (v, low, high, what) => { if (pass > 1 && (v < low || v > high)) throw new Error(`${what} out of range: ${v}`); return v; };
  const define = (name, v) => { if (symbols.get(name) !== v) changed = true; symbols.set(name, v); };

  // --- Output
  const byte = (v) => { out.push(inRange(v, -128, 255, 'Byte') & 255); pc++; };
  const word = (v) => { if (pc & 1) throw new Error('Odd address'); inRange(v, -32768, 65535, 'Word'); out.push((v >> 8) & 255, v & 255); pc += 2; };
  const long = (v) => { word((v >>> 16) & 0xffff); word(v & 0xffff); };

  // --- Addressing modes: { mode, reg, ext(): writes the extension words }
  const register = (s) => { const m = /^(?:([ad])([0-7])|sp)$/i.exec(s); return m ? (m[1] ? (m[1].toLowerCase() === 'a' ? 8 : 0) + Number(m[2]) : 15) : -1; };
  const index = (s, displacement) => {
    const m = /^(\w+)(?:\.([wl]))?$/i.exec(s);
    return (register(m[1]) << 12) | (m[2]?.toLowerCase() === 'l' ? 0x800 : 0) | (inRange(displacement, -128, 127, 'Displacement') & 255);
  };
  function operand(s, size) {
    const r = register(s);
    if (r >= 0) return { mode: r >> 3, reg: r & 7, ext() {} };
    let m;
    if (s[0] === '#') return { mode: 7, reg: 4, immediate: s.slice(1), ext: () => { const v = value(s.slice(1)); if (size === 2) long(v); else if (size) word(v); else word(inRange(v, -128, 255, 'Byte') & 255); } };
    if ((m = /^\((\w+)\)(\+?)$/.exec(s)) && register(m[1]) > 7) return { mode: m[2] ? 3 : 2, reg: register(m[1]) & 7, ext() {} };
    if ((m = /^-\((\w+)\)$/.exec(s)) && register(m[1]) > 7) return { mode: 4, reg: register(m[1]) & 7, ext() {} };
    if ((m = /^(.*)\(\s*(\w+)\s*(?:,\s*([\w.]+)\s*)?\)$/.exec(s)) && (register(m[2]) > 7 || /^pc$/i.test(m[2]))) {
      const pcRelative = /^pc$/i.test(m[2]);
      const displacement = () => (m[1].trim() ? value(m[1]) - (pcRelative ? pc : 0) : 0);
      const ext = () => (m[3] ? word(index(m[3], displacement())) : word(inRange(displacement(), -32768, 32767, 'Displacement') & 0xffff));
      return pcRelative ? { mode: 7, reg: m[3] ? 3 : 2, ext } : { mode: m[3] ? 6 : 5, reg: register(m[2]) & 7, ext };
    }
    if ((m = /^(.*)\.w$/i.exec(s))) return { mode: 7, reg: 0, ext: () => word(value(m[1]) & 0xffff) };
    return { mode: 7, reg: 1, ext: () => long(value(s.replace(/\.l$/i, ''))) };
  }
  const ea = (o) => (o.mode << 3) | o.reg;
  const isMemory = (o) => o.mode > 1;
  const emit = (code, ...operands) => { word(code); for (const o of operands) o?.ext(); };

  const registerList = (text) => text.split('/').reduce((bits, part) => {
    const [a, b = a] = part.split('-').map(register);
    if (a < 0 || b < 0) throw new Error(`Register list: ${text}`);
    for (let r = a; r <= b; r++) bits |= 1 << r;
    return bits;
  }, 0);

  const ARITHMETIC = { add: [0xd000, 0x0600], sub: [0x9000, 0x0400], cmp: [0xb000, 0x0c00], and: [0xc000, 0x0200], or: [0x8000, 0x0000], eor: [0xb100, 0x0a00] };
  const SHIFTS = { as: 0, ls: 1, rox: 2, ro: 3 };
  const SINGLE = { negx: 0x4000, clr: 0x4200, neg: 0x4400, not: 0x4600, tst: 0x4a00 };
  const FIXED = { nop: 0x4e71, rts: 0x4e75, rte: 0x4e73, rtr: 0x4e77, reset: 0x4e70, trapv: 0x4e76, illegal: 0x4afc };
  const BITS = { btst: 0, bchg: 0x40, bclr: 0x80, bset: 0xc0 };

  function instruction(name, suffix, args) {
    const size = SIZES[suffix] ?? 1;
    const [s, d] = args;
    let m;
    if (name in FIXED) return emit(FIXED[name]);
    if (name === 'move' || name === 'movea') {
      if (/^sr$/i.test(d)) { const o = operand(s, 1); return emit(0x46c0 | ea(o), o); }
      if (/^sr$/i.test(s)) { const o = operand(d, 1); return emit(0x40c0 | ea(o), o); }
      if (/^usp$/i.test(d)) return emit(0x4e60 | (register(s) & 7));
      if (/^usp$/i.test(s)) return emit(0x4e68 | (register(d) & 7));
      const from = operand(s, size), to = operand(d, size);
      return emit(([1, 3, 2][size] << 12) | (to.reg << 9) | (to.mode << 6) | ea(from), from, to);
    }
    if (name === 'stop') { word(0x4e72); return word(value(s.slice(1))); }
    if (name === 'trap') return emit(0x4e40 | inRange(value(s.slice(1)), 0, 15, 'Trap'));
    if (name === 'link') { word(0x4e50 | (register(s) & 7)); return word(inRange(value(d.slice(1)), -32768, 32767, 'Frame') & 0xffff); }
    if (name === 'unlk') return emit(0x4e58 | (register(s) & 7));
    if (name === 'moveq') return emit(0x7000 | ((register(d) & 7) << 9) | (inRange(value(s.slice(1)), -128, 255, 'moveq') & 255));
    if (name === 'movem') {
      const save = /^[ad]\d|^sp/i.test(s) && !/\(/.test(s);
      const o = operand(save ? d : s, size);
      let list = registerList(save ? s : d);
      if (o.mode === 4) list = [...Array(16).keys()].reduce((bits, i) => bits | (((list >> i) & 1) << (15 - i)), 0);
      word((save ? 0x4880 : 0x4c80) | (size === 2 ? 0x40 : 0) | ea(o)); word(list); return o.ext();
    }
    if (name === 'lea') { const o = operand(s, 2); return emit(0x41c0 | ((register(d) & 7) << 9) | ea(o), o); }
    if (name === 'pea' || name === 'jsr' || name === 'jmp') { const o = operand(s, 2); return emit({ pea: 0x4840, jsr: 0x4e80, jmp: 0x4ec0 }[name] | ea(o), o); }
    if (name === 'swap') return emit(0x4840 | register(s));
    if (name === 'ext') return emit((size === 2 ? 0x48c0 : 0x4880) | register(s));
    if (name === 'exg') {
      const a = register(s), b = register(d);
      if ((a ^ b) < 8) return emit(0xc100 | ((a & 7) << 9) | (a > 7 ? 0x48 : 0x40) | (b & 7));
      return emit(0xc188 | (Math.min(a, b) << 9) | (Math.max(a, b) & 7));
    }
    if ((m = /^(mul|div)([us])$/.exec(name))) { const o = operand(s, 1); return emit((m[1] === 'mul' ? 0xc0c0 : 0x80c0) | (m[2] === 's' ? 0x100 : 0) | (register(d) << 9) | ea(o), o); }
    if (name in SINGLE) { const o = operand(s, size); return emit(SINGLE[name] | (size << 6) | ea(o), o); }
    if (name in BITS) {
      const o = operand(d, 0);
      if (s[0] !== '#') return emit(0x100 | BITS[name] | (register(s) << 9) | ea(o), o);
      word(0x800 | BITS[name] | ea(o)); word(value(s.slice(1)) & 31); return o.ext();
    }
    if ((m = /^(as|ls|rox|ro)([lr])$/.exec(name))) {
      const kind = SHIFTS[m[1]], left = m[2] === 'l' ? 0x100 : 0;
      if (d === undefined && register(s) < 0) { const o = operand(s, 1); return emit(0xe0c0 | (kind << 9) | left | ea(o), o); }
      const count = d === undefined ? 1 : s[0] === '#' ? inRange(value(s.slice(1)), 1, 8, 'Shift') & 7 : register(s);
      return emit(0xe000 | (count << 9) | left | (size << 6) | (d !== undefined && s[0] !== '#' ? 0x20 : 0) | (kind << 3) | register(d ?? s));
    }
    if ((m = /^db(\w+)$/.exec(name)) && (condition(m[1]) > 0 || m[1] === 'ra')) {
      word(0x50c8 | ((m[1] === 'ra' ? 1 : condition(m[1])) << 8) | register(s));
      return word(inRange(value(d) - pc, -32768, 32767, 'Branch') & 0xffff);
    }
    if ((m = /^b(sr|ra|..)$/.exec(name)) && (m[1] === 'sr' || condition(m[1]) >= 0)) {
      const code = 0x6000 | ((m[1] === 'sr' ? 1 : condition(m[1])) << 8);
      const distance = value(s) - (pc + 2);
      if (suffix === 's' || suffix === 'b') { if (pass > 1 && !distance) throw new Error('Short branch to the next instruction'); return word(code | (inRange(distance, -128, 127, 'Branch') & 255)); }
      word(code); return word(inRange(distance, -32768, 32767, 'Branch') & 0xffff);
    }
    if ((m = /^s(..?)$/.exec(name)) && condition(m[1]) >= 0) { const o = operand(s, 0); return emit(0x50c0 | (condition(m[1]) << 8) | ea(o), o); }
    if ((m = /^(add|sub)q$/.exec(name))) { const o = operand(d, size); return emit(0x5000 | ((inRange(value(s.slice(1)), 1, 8, 'Quick value') & 7) << 9) | (m[1] === 'sub' ? 0x100 : 0) | (size << 6) | ea(o), o); }
    if ((m = /^(add|sub|cmp|and|or|eor)([ai]?)$/.exec(name))) {
      const [code, immediate] = ARITHMETIC[m[1]];
      const from = operand(s, size), to = operand(d, size);
      if (to.mode === 1) return emit(code | (to.reg << 9) | (size === 2 ? 0x1c0 : 0xc0) | ea(from), from); // adda, suba, cmpa
      if (m[1] === 'cmp' && from.mode === 3 && to.mode === 3) return emit(0xb108 | (to.reg << 9) | (size << 6) | from.reg);
      if (from.immediate !== undefined && (m[2] === 'i' || isMemory(to) || m[1] === 'eor')) { word(immediate | (size << 6) | ea(to)); from.ext(); return to.ext(); }
      if (m[1] === 'eor') return emit(code | (from.reg << 9) | (size << 6) | ea(to), to);
      if (to.mode === 0) return emit(code | (to.reg << 9) | (size << 6) | ea(from), from);
      if (from.mode === 0) return emit(code | 0x100 | (from.reg << 9) | (size << 6) | ea(to), to);
    }
    throw new Error(`Unknown instruction or operands: ${name} ${args.join(',')}`);
  }

  function line(text) {
    let m;
    if ((m = /^(\.?\w+)\s*(?:=|\s+equ\s)\s*(.+)$/i.exec(text))) { kinds.set(m[1], ''); return define(m[1], value(m[2].trim())); }
    if ((m = /^(\.?\w+)(?::|(?=\s|$))\s*(.*)$/.exec(text))) {
      if (m[1][0] !== '.') scope = m[1];
      const name = m[1][0] === '.' ? scope + m[1] : m[1];
      define(name, pc);
      waiting.push(name);
      text = ` ${m[2]}`;
    }
    text = text.trim();
    if (!text) return undefined;
    const [, full, rest] = /^(\S+)\s*(.*)$/.exec(text);
    const [name, suffix = ''] = full.toLowerCase().split('.');
    const args = split(rest);
    const item = /^(dc|ds|dcb)$/.test(name) ? { b: 1, w: 2, l: 4 }[suffix || 'w'] : 0;
    if (name !== 'even' && name !== 'section') for (const label of waiting.splice(0)) kinds.set(label, item);
    const write = { b: byte, w: word, l: long }[suffix || 'w'];
    switch (name) {
      case 'section': sections.push({ name: args[0], start: pc }); return undefined;
      case 'even': if (pc & 1) byte(0); return undefined;
      case 'dc': for (const a of args) { if (a[0] === '"') for (const c of a.slice(1, -1)) byte(c.charCodeAt(0)); else write(value(a)); } return undefined;
      case 'ds': for (let n = value(args[0]) << (SIZES[suffix || 'w']); n > 0; n--) byte(0); return undefined;
      case 'dcb': { const [n, v = 0] = args.map(value); for (let i = 0; i < n; i++) write(v); return undefined; }
      default: return instruction(name, suffix, args);
    }
  }

  const texts = source.split(/\r?\n/).map(withoutComment);
  const translate = (text, i) => {
    const start = pc;
    line(text.trimEnd());
    if (pc > start) lines.push([start, pc - start, i + 1]);
  };
  do {
    pass++; changed = false; out = []; pc = 0; scope = '';
    kinds = new Map(); lines = []; waiting = []; sections = [{ name: 'boot', start: 0 }];
    texts.forEach((text, i) => { try { if (text.trim()) translate(text, i); } catch (e) { throw new Error(`line ${i + 1}: ${e.message}\n  ${text.trim()}`); } });
    if (pass > 9) throw new Error('Labels do not settle');
  } while (changed || pass < 2);
  for (const label of waiting) kinds.set(label, 0); // at the very end
  const code = Uint8Array.from(out);
  return { code, symbols, debug: (file) => debugInfo(file, { code, symbols, kinds, lines, sections }) };
}

/** Content of the file for the debugger. Labels: [name, address, bytes per item (0: code)], lines: [address, bytes, line]. */
function debugInfo(file, { code, symbols, kinds, lines, sections }) {
  const named = [...symbols].map(([name, v]) => [name, v, kinds.get(name)]);
  return {
    format: 'retro-emulator 68000',
    version: 1,
    file,
    sections: sections.map(({ name, start }, i) => {
      const end = sections[i + 1]?.start ?? code.length;
      const entry = i ? start : BOOT_ENTRY;
      return { name, start, size: end - start, entry, signature: Buffer.from(code.slice(entry, Math.min(end, entry + SIGNATURE))).toString('hex') };
    }),
    labels: named.filter(([, , kind]) => kind !== ''),
    constants: named.filter(([, , kind]) => kind === '').map(([name, v]) => [name, v]),
    lines,
  };
}

/** The boot block needs a checksum: the sum with carry of its 256 longwords is $ffffffff. */
export function bootDisk(code) {
  if (code.length > ADF_SIZE) throw new Error('Too long for a disk');
  const disk = Buffer.alloc(ADF_SIZE);
  disk.set(code);
  disk.writeUInt32BE(0, 4);
  let sum = 0;
  for (let i = 0; i < 1024; i += 4) { sum += disk.readUInt32BE(i); if (sum > 0xffffffff) sum = (sum + 1) % 0x100000000; }
  disk.writeUInt32BE(~sum >>> 0, 4);
  return disk;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [source, target = source?.replace(/\.\w+$/, '.adf')] = process.argv.slice(2);
  if (!source) { console.error('Usage: node scripts/asm68k.mjs demo.asm [demo.adf]'); process.exit(2); }
  try {
    const { code, debug } = assemble(readFileSync(source, 'utf8'));
    writeFileSync(target, bootDisk(code));
    // One line each for labels and lines, so that a new build gives a readable difference.
    const info = JSON.stringify(debug(basename(source)), null, 1).replace(/\[\s+([^[\]{}]*?)\s+\]/g, (_, items) => `[${items.replace(/\s+/g, ' ')}]`);
    writeFileSync(target.replace(/\.\w+$/, '.dbg'), info + '\n');
    console.log(`${target}: ${code.length} bytes`);
  } catch (e) { console.error(`${source}, ${e.message}`); process.exit(1); }
}
