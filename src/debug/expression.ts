// Expressions for conditions, logpoints and watch: A == $05 && [counter] > 3, w[$0314], on the 68000 l[frame(a5)].
// As in the assembler, a label means its address. The adapter translates, the controller computes.
import { t } from '../l10n';
import { MOS6502, numberFrom, type Cpu, type Size } from './cpu';

export type Expr =
  | { t: 'num'; v: number; label?: string }
  | { t: 'reg'; name: string }
  /** variable of BASIC */
  | { t: 'var'; name: string; /** element of an array */ indices?: Expr[] }
  | { t: 'mem'; at: Expr; size: Size }
  | { t: 'un'; op: string; a: Expr }
  /** address: written as frame(a5) */
  | { t: 'bin'; op: string; a: Expr; b: Expr; address?: true };

export interface ExprEnv {
  reg(name: string): number;
  read(addr: number, len: number): Uint8Array;
  variable?(name: string, indices?: number[]): number;
}

/** The names that an expression can use; a SymbolTable is one. */
export interface Scope {
  labels: ReadonlyMap<string, number>;
  /** Values that are no addresses. */
  constants?: ReadonlyMap<string, number>;
  cpu?: Cpu;
  /** Names of C, which mean their value. Between brackets a label still is its address. */
  values?: ReadonlyMap<string, Expr>;
}

/** Precedence as in C, weakest first. */
const LEVELS = [['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<=', '>=', '<', '>'], ['<<', '>>'], ['+', '-'], ['*']];
const COMPARE = new Set(['==', '!=', '<', '>', '<=', '>=']);
const TOKEN = /\s*(\$[0-9a-f]+|0x[0-9a-f]+|%[01]+|\d+|[wl]\[|[a-z_][\w.]*|\|\||&&|==|!=|<=|>=|<<|>>|[-+*&|^~!<>()[\],])/iy;

/** names: further values that env.reg knows, besides the registers */
export function parseExpression(text: string, { labels, constants, cpu = MOS6502, values }: Scope, names: readonly string[] = []): Expr {
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  for (let at = 0; text.slice(at).trim(); at = TOKEN.lastIndex) {
    const m = TOKEN.exec(text);
    if (!m) throw new Error(t('Not understood: {0}', text.slice(at).trim()));
    tokens.push(m[1]);
  }
  let i = 0;
  let brackets = 0;
  const expect = (token: string) => { if (tokens[i++] !== token) throw new Error(t('{0} is missing in: {1}', token, text)); };

  const binary = (level: number): Expr => {
    if (level === LEVELS.length) return unary();
    let a = binary(level + 1);
    while (LEVELS[level].includes(tokens[i])) {
      const op = tokens[i++];
      const b = binary(level + 1);
      if (COMPARE.has(op)) checkAddress(a, b, cpu);
      a = { t: 'bin', op, a, b };
    }
    return a;
  };
  const unary = (): Expr => (['!', '~'].includes(tokens[i]) ? { t: 'un', op: tokens[i++], a: unary() } : displaced(negated()));
  const negated = (): Expr => (tokens[i] === '-' ? { t: 'un', op: tokens[i++], a: negated() } : primary());
  /** frame(a5) as in the source: an address relative to a register */
  const displaced = (e: Expr): Expr => {
    const reg = tokens[i + 1]?.toLowerCase();
    if (tokens[i] !== '(' || tokens[i + 2] !== ')' || !/^(a[0-7]|sp)$/.test(reg) || !(reg in cpu.registers) || !cpu.bigEndian) return e;
    i += 3;
    return { t: 'bin', op: '+', a: e, b: { t: 'reg', name: reg }, address: true };
  };
  const primary = (): Expr => {
    const token = tokens[i++];
    if (token === undefined) throw new Error(t('Incomplete expression: {0}', text));
    if (token === '(') { const e = binary(0); expect(')'); return e; }
    const size = ({ '[': 1, 'w[': 2, 'l[': 4 } as Record<string, Size>)[token.toLowerCase()];
    if (size) { brackets++; const at = binary(0); brackets--; expect(']'); return { t: 'mem', at, size }; }
    if (/^(\$|0x)/i.test(token)) return { t: 'num', v: parseInt(token.replace(/^(\$|0x)/i, ''), 16) };
    if (token[0] === '%') return { t: 'num', v: parseInt(token.slice(1), 2) };
    if (/^\d/.test(token)) return { t: 'num', v: Number(token) };
    if (names.includes(token)) return { t: 'reg', name: token };
    const label = labels.get(token);
    const value = brackets && label !== undefined ? undefined : values?.get(token);
    if (value?.t === 'var' && tokens[i] === '(') {
      const indices: Expr[] = [];
      do { i++; indices.push(binary(0)); } while (tokens[i] === ',');
      expect(')');
      return { ...value, indices };
    }
    if (value) return value;
    if (label !== undefined) return { t: 'num', v: label, label: token };
    const constant = constants?.get(token);
    if (constant !== undefined) return { t: 'num', v: constant };
    const name = token.toLowerCase();
    if (name in cpu.registers) return { t: 'reg', name };
    // d0.w: the lower half
    const part = /^([ad][0-7])\.([bw])$/.exec(name);
    if (part && part[1] in cpu.registers) return { t: 'bin', op: '&', a: { t: 'reg', name: part[1] }, b: { t: 'num', v: part[2] === 'b' ? 0xff : 0xffff } };
    throw new Error(t('Unknown: {0}', token));
  };
  const result = binary(0);
  if (i < tokens.length) throw new Error(t('Not understood: {0}', tokens.slice(i).join(' ')));
  return result;
}

/** "counter == 3" would compare the address and never be true. */
function checkAddress(a: Expr, b: Expr, cpu: Cpu): void {
  for (const [l, r] of [[a, b], [b, a]]) {
    if (l.t === 'num' && l.label && l.v > 0xff && ((r.t === 'num' && !r.label && r.v <= 0xff) || (r.t === 'reg' && cpu.registers[r.name] === 1))) {
      throw new Error(t('{0} is the address ${1}. Use [{0}] to read its content.', l.label, l.v.toString(16).toUpperCase()));
    }
  }
}

export function evaluateExpression(e: Expr, env: ExprEnv, cpu: Cpu = MOS6502): number {
  /** Registers with 32 bits have no sign of their own: d0 == -1 is meant as $ffffffff. */
  const wide = cpu.memory > 0x10000;
  const bits = (v: number) => (wide ? v >>> 0 : v);
  const run = (x: Expr): number => {
    switch (x.t) {
      case 'num': return x.v;
      case 'reg': return env.reg(x.name);
      case 'var': return env.variable?.(x.name, x.indices?.map(run)) ?? 0;
      case 'mem': {
        const at = bits(wide ? run(x.at) : run(x.at) & 0xffff);
        if (at + x.size <= cpu.memory) return numberFrom(cpu, env.read(at, x.size));
        return numberFrom(cpu, Array.from({ length: x.size }, (_, i) => env.read((at + i) % cpu.memory, 1)[0]));
      }
      case 'un': { const v = run(x.a); return x.op === '-' ? -v : x.op === '~' ? bits(~v) : Number(!v); }
    }
    const a = run(x.a);
    if (x.op === '&&') return Number(Boolean(a && run(x.b)));
    if (x.op === '||') return Number(Boolean(a || run(x.b)));
    const b = run(x.b);
    switch (x.op) {
      case '==': return Number(bits(a) === bits(b));
      case '!=': return Number(bits(a) !== bits(b));
      case '<': return Number(a < b);
      case '>': return Number(a > b);
      case '<=': return Number(a <= b);
      case '>=': return Number(a >= b);
      case '|': return bits(a | b);
      case '^': return bits(a ^ b);
      case '&': return bits(a & b);
      case '<<': return bits(a << b);
      case '>>': return wide ? bits(a) >>> b : a >> b;
      case '+': return a + b;
      case '-': return a - b;
      default: return a * b;
    }
  };
  return run(e);
}

/** $FF, 0xFF, #$FF, %1010 or decimal. */
export function parseNumber(text: string): number | undefined {
  const s = text.trim().replace(/^#/, '');
  const m = /^(?:\$|0x)([0-9a-f]+)$/i.exec(s);
  if (m) return parseInt(m[1], 16);
  if (/^%[01]+$/.test(s)) return parseInt(s.slice(1), 2);
  return /^\d+$/.test(s) ? Number(s) : undefined;
}
