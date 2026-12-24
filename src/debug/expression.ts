// Expressions for conditions, logpoints and watch: A == $05 && [counter] > 3, w[$0314].
// As in the assembler, labels stand for their address. The adapter parses, the controller evaluates.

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

export function parseExpression(text: string, labels: ReadonlyMap<string, number>): Expr {
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  for (let at = 0; text.slice(at).trim(); at = TOKEN.lastIndex) {
    const m = TOKEN.exec(text);
    if (!m) throw new Error(`Not understood: ${text.slice(at).trim()}`);
    tokens.push(m[1]);
  }
  let i = 0;
  const expect = (t: string) => { if (tokens[i++] !== t) throw new Error(`${t} is missing in: ${text}`); };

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
    const t = tokens[i++];
    if (t === undefined) throw new Error(`Incomplete expression: ${text}`);
    if (t === '(') { const e = binary(0); expect(')'); return e; }
    if (t === '[' || t.toLowerCase() === 'w[') { const at = binary(0); expect(']'); return { t: 'mem', at, word: t !== '[' }; }
    if (/^(\$|0x)/i.test(t)) return { t: 'num', v: parseInt(t.replace(/^(\$|0x)/i, ''), 16) };
    if (t[0] === '%') return { t: 'num', v: parseInt(t.slice(1), 2) };
    if (/^\d/.test(t)) return { t: 'num', v: Number(t) };
    const label = labels.get(t);
    if (label !== undefined) return { t: 'num', v: label, label: t };
    if (REGISTERS.has(t.toLowerCase())) return { t: 'reg', name: t.toLowerCase() };
    throw new Error(`Unknown: ${t}`);
  };
  const result = binary(0);
  if (i < tokens.length) throw new Error(`Not understood: ${tokens.slice(i).join(' ')}`);
  return result;
}

/** "counter == 3" would compare the address and never be true. */
function checkAddress(a: Expr, b: Expr): void {
  for (const [l, r] of [[a, b], [b, a]]) {
    if (l.t === 'num' && l.label && l.v > 0xff && ((r.t === 'num' && !r.label && r.v <= 0xff) || (r.t === 'reg' && r.name !== 'pc'))) {
      throw new Error(`${l.label} is the address $${l.v.toString(16).toUpperCase()}. Use [${l.label}] to read its content.`);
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
