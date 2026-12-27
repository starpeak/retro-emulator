// The lines of a BASIC program for the debugger: which part of the text in memory belongs to which line of the source.
import * as fs from 'fs';
import * as path from 'path';
import { atariLines } from '../atariBasic';
import { isText, sourceOf } from '../basic';
import { isBasicStart, type Computer } from '../core/libretro/machines';
import { t } from '../l10n';
import { parseConditions, type ConditionInput } from './conditions';
import type { Expr } from './expression';
import { interpreterOf, rounded, type Interpreter } from './interpreter';
import type { BasicProgram } from './protocol';
import { SymbolTable, type LineRange } from './symbols';

export class BasicTable extends SymbolTable {
  private readonly numbers = new Map<number, LineRange>();

  constructor(ranges: LineRange[], numbers: number[], readonly basic: BasicProgram) {
    super([], ranges);
    ranges.forEach((r, i) => this.numbers.set(numbers[i], r));
  }

  get interpreter(): Interpreter { return this.basic.interpreter; }

  /** By the address in the text, otherwise by the number of the line. */
  lineOf(place: { number: number; text: number }): LineRange | undefined {
    return this.lineAt(place.text) ?? this.numbers.get(place.number);
  }

  /** Text of the MCP server: a line of the program, otherwise as with other programs. */
  override place(addr: number): string {
    const line = this.lineAt(addr);
    const number = line && [...this.numbers].find(([, r]) => r === line)?.[0];
    return number === undefined ? super.place(addr) : this.nameOf({ number, text: addr });
  }

  nameOf(place: { number: number; text: number }): string {
    const line = this.lineOf(place);
    return `line ${place.number}${line ? ` (${path.basename(line.file)}:${line.line})` : ''}`;
  }

  /** Address of "100" or "line 100"; undefined if the text is something else. */
  addressOf(text: string): number | undefined {
    const number = /^(?:line\s*)?(\d+)$/i.exec(text.trim())?.[1];
    if (number === undefined) return undefined;
    const line = this.numbers.get(Number(number));
    if (!line) throw new Error(t('The program has no line {0}.', number));
    return line.start;
  }
}

/** The source next to a program: demo.bas for demo.prg or demo.sav. undefined if this is no program in BASIC with its source. */
export function basicProgram(program: string, data: Uint8Array, computer: Computer): BasicTable | undefined {
  const interpreter = interpreterOf(computer);
  const file = sourceOf(program);
  if (!interpreter || !file || !fs.existsSync(file)) return undefined;
  const source = fs.readFileSync(file);
  const found = interpreter.atari ? atariLines(data) : linesOf(data);
  if (!found?.lines.length || !isText(source)) return undefined;
  const rows = new Map<number, number>();
  source.toString('utf8').split(/\r?\n|\r/).forEach((text, i) => {
    const number = /^\ufeff?\s*(\d+)/.exec(text)?.[1];
    if (number) rows.set(Number(number), i + 1);
  });
  const { lines, first, last } = found;
  const known = lines.filter(({ number }) => rows.has(number));
  const ranges = known.map(({ number, start, end }): LineRange => ({ file: path.resolve(file), line: rows.get(number)!, start, end }));
  return ranges.length ? new BasicTable(ranges, known.map((l) => l.number), { interpreter, first, last }) : undefined;
}

/** Lines of a program for Commodore: number, addresses of the text and of the 0 behind it. */
function linesOf(data: Uint8Array): ReturnType<typeof atariLines> {
  const start = data[0] | (data[1] << 8);
  if (data.length < 6 || !isBasicStart(start)) return undefined;
  const lines = [];
  for (let at = 2; at + 4 < data.length && (data[at] || data[at + 1]);) {
    const end = data.indexOf(0, at + 4);
    if (end < 0) break;
    lines.push({ number: data[at + 2] | (data[at + 3] << 8), start: start + at + 2, end: start + end - 2 });
    at = end + 1;
  }
  return { lines, first: start + 4, last: start + data.length - 3 };
}

const WORDS: Record<string, string> = { and: '&&', or: '||', not: '!', '=': '==', '<>': '!=', '><': '!=' };

/** From an expression as in BASIC, i=5 and a%<>3, to the one of the debugger; values gets the variables in it. keep: names that are no variables. */
export function fromBasic(text: string, values: Map<string, Expr>, interpreter: Interpreter, keep: readonly string[] = []): string {
  return text.replace(/\$[0-9a-f]+(?![a-z])|\d*\.\d+|\d+|w\[|[a-z][a-z0-9]*[$%]?|==|!=|<>|><|<=|>=|=|"[^"]*"/gi, (token) => {
    if (keep.includes(token)) return token;
    const word = WORDS[token.toLowerCase()];
    if (word) return word;
    if (/^"|\$$/.test(token)) throw new Error(t('Only numbers can be compared here: {0}', token));
    if (/^\d*\./.test(token)) {
      const name = `basic_n${token.replace('.', '_')}`;
      values.set(name, { t: 'num', v: rounded(interpreter, Number(token)) });
      return name;
    }
    if (!/^[a-z]/i.test(token) || token.endsWith('[')) return token;
    const name = `basic_${token.toLowerCase().replace('%', '_i')}`;
    values.set(name, { t: 'var', name: token });
    return name;
  });
}

/** Conditions of a breakpoint as BASIC writes them. */
export function conditionsFromBasic(b: ConditionInput, { labels, cpu, interpreter }: BasicTable): ReturnType<typeof parseConditions> {
  const values = new Map<string, Expr>();
  const input = {
    condition: b.condition && fromBasic(b.condition, values, interpreter), hitCondition: b.hitCondition,
    logMessage: b.logMessage?.replace(/\{([^}]*)\}/g, (_, e: string) => `{${fromBasic(e, values, interpreter)}}`),
  };
  return parseConditions(input, { labels, cpu, values });
}
