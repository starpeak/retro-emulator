// Expressions for conditions, logpoints and watch: A == $05 && [counter] > 3, w[$0314].
// As in the assembler, a label means its address. The adapter translates, the controller computes.
import { t } from '../l10n';

export type Expr =
  | { t: 'num'; v: number; label?: string }
  | { t: 'reg'; name: string }
  | { t: 'mem'; at: Expr; word: boolean }
  | { t: 'un'; op: string; a: Expr }
  | { t: 'bin'; op: string; a: Expr; b: Expr };

export interface ExprEnv {
  reg(name: string): number;
  byte(addr: number): number;
}

const REGISTERS = new Set(['pc', 'a', 'x', 'y', 'sp', 'p']);
/** Precedence as in C, weakest first. */
const LEVELS = [['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<=', '>=', '<', '>'], ['<<', '>>'], ['+', '-'], ['*']];
const COMPARE = new Set(['==', '!=', '<', '>', '<=', '>=']);
const TOKEN = /\s*(\$[0-9a-f]+|0x[0-9a-f]+|%[01]+|\d+|w\[|[a-z_][\w.]*|\|\||&&|==|!=|<=|>=|<<|>>|[-+*&|^~!<>()[\]])/iy;

/** names: further values that env.reg knows, besides the registers */
export function parseExpression(text: string, labels: ReadonlyMap<string, number>, names: readonly string[] = []): Expr {
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  for (let at = 0; text.slice(at).trim(); at = TOKEN.lastIndex) {
    const m = TOKEN.exec(text);
    if (!m) throw new Error(t('Not understood: {0}', text.slice(at).trim()));
    tokens.push(m[1]);
  }
  let i = 0;
  const expect = (token: string) => { if (tokens[i++] !== token) throw new Error(t('{0} is missing in: {1}', token, text)); };

  const binary = (level: number): Expr => {
    if (level === LEVELS.length) return unary();
    let a = binary(level + 1);
    while (LEVELS[level].includes(tokens[i])) {
      const op = tokens[i++];
      const b = binary(level + 1);
      if (COMPARE.has(op)) checkAddress(a, b);
      a = { t: 'bin', op, a, b };
    }
    return a;
  };
  const unary = (): Expr => (['-', '!', '~'].includes(tokens[i]) ? { t: 'un', op: tokens[i++], a: unary() } : primary());
  const primary = (): Expr => {
    const token = tokens[i++];
    if (token === undefined) throw new Error(t('Incomplete expression: {0}', text));
    if (token === '(') { const e = binary(0); expect(')'); return e; }
    if (token === '[' || token.toLowerCase() === 'w[') { const at = binary(0); expect(']'); return { t: 'mem', at, word: token !== '[' }; }
    if (/^(\$|0x)/i.test(token)) return { t: 'num', v: parseInt(token.replace(/^(\$|0x)/i, ''), 16) };
    if (token[0] === '%') return { t: 'num', v: parseInt(token.slice(1), 2) };
    if (/^\d/.test(token)) return { t: 'num', v: Number(token) };
    if (names.includes(token)) return { t: 'reg', name: token };
    const label = labels.get(token);
    if (label !== undefined) return { t: 'num', v: label, label: token };
    if (REGISTERS.has(token.toLowerCase())) return { t: 'reg', name: token.toLowerCase() };
    throw new Error(t('Unknown: {0}', token));
  };
  const result = binary(0);
  if (i < tokens.length) throw new Error(t('Not understood: {0}', tokens.slice(i).join(' ')));
  return result;
}

/** "counter == 3" would compare the address and never be true. */
function checkAddress(a: Expr, b: Expr): void {
  for (const [l, r] of [[a, b], [b, a]]) {
    if (l.t === 'num' && l.label && l.v > 0xff && ((r.t === 'num' && !r.label && r.v <= 0xff) || (r.t === 'reg' && r.name !== 'pc'))) {
      throw new Error(t('{0} is the address ${1}. Use [{0}] to read its content.', l.label, l.v.toString(16).toUpperCase()));
    }
  }
}

export function evaluateExpression(e: Expr, env: ExprEnv): number {
  const run = (x: Expr): number => {
    switch (x.t) {
      case 'num': return x.v;
      case 'reg': return env.reg(x.name);
      case 'mem': {
        const at = run(x.at) & 0xffff;
        return x.word ? env.byte(at) | (env.byte((at + 1) & 0xffff) << 8) : env.byte(at);
      }
      case 'un': { const v = run(x.a); return x.op === '-' ? -v : x.op === '~' ? ~v : Number(!v); }
    }
    const a = run(x.a);
    if (x.op === '&&') return Number(Boolean(a && run(x.b)));
    if (x.op === '||') return Number(Boolean(a || run(x.b)));
    const b = run(x.b);
    switch (x.op) {
      case '==': return Number(a === b);
      case '!=': return Number(a !== b);
      case '<': return Number(a < b);
      case '>': return Number(a > b);
      case '<=': return Number(a <= b);
      case '>=': return Number(a >= b);
      case '|': return a | b;
      case '^': return a ^ b;
      case '&': return a & b;
      case '<<': return a << b;
      case '>>': return a >> b;
      case '+': return a + b;
      case '-': return a - b;
      default: return a * b;
    }
  };
  return run(e);
}
