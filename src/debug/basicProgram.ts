// The lines of a BASIC program for the debugger: which part of the text in memory belongs to which line of the source.
import * as fs from 'fs';
import * as path from 'path';
import { isText } from '../basic';
import { isBasicStart, type Computer } from '../core/libretro/machines';
import { t } from '../l10n';
import { parseConditions, type ConditionInput } from './conditions';
import type { Expr } from './expression';
import { floatBytes, floatFrom, interpreterOf, type Interpreter } from './interpreter';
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

/** The source next to a program: demo.bas for demo.prg. undefined if this is no program in BASIC with its source. */
export function basicProgram(program: string, data: Uint8Array, computer: Computer): BasicTable | undefined {
  const interpreter = interpreterOf(computer);
  const file = program.replace(/\.prg$/i, '.bas');
  if (!interpreter || file === program || data.length < 6 || !fs.existsSync(file)) return undefined;
  const start = data[0] | (data[1] << 8);
  const source = fs.readFileSync(file);
  if (!isBasicStart(start) || !isText(source)) return undefined;
  const rows = new Map<number, number>();
  source.toString('utf8').split(/\r?\n|\r/).forEach((text, i) => {
    const number = /^\ufeff?\s*(\d+)/.exec(text)?.[1];
    if (number) rows.set(Number(number), i + 1);
  });
  const ranges: LineRange[] = [];
  const numbers: number[] = [];
  const last = start + data.length - 3;
  for (let at = 2; at + 4 < data.length && (data[at] || data[at + 1]);) {
    const number = data[at + 2] | (data[at + 3] << 8);
    const end = data.indexOf(0, at + 4);
    if (end < 0) break;
    const line = rows.get(number);
    if (line) {
      ranges.push({ file: path.resolve(file), line, start: start + at + 2, end: start + end - 2 });
      numbers.push(number);
    }
    at = end + 1;
  }
  return ranges.length ? new BasicTable(ranges, numbers, { interpreter, first: start + 4, last }) : undefined;
}

const WORDS: Record<string, string> = { and: '&&', or: '||', not: '!', '=': '==', '<>': '!=', '><': '!=' };

/** From an expression as in BASIC, i=5 and a%<>3, to the one of the debugger; values gets the variables in it. keep: names that are no variables. */
export function fromBasic(text: string, values: Map<string, Expr>, keep: readonly string[] = []): string {
  return text.replace(/\$[0-9a-f]+(?![a-z])|\d*\.\d+|\d+|w\[|[a-z][a-z0-9]*[$%]?|==|!=|<>|><|<=|>=|=|"[^"]*"/gi, (token) => {
    if (keep.includes(token)) return token;
    const word = WORDS[token.toLowerCase()];
    if (word) return word;
    if (/^"|\$$/.test(token)) throw new Error(t('Only numbers can be compared here: {0}', token));
    if (/^\d*\./.test(token)) { // with the precision of BASIC, otherwise 0.1 is not 0.1
      const name = `basic_n${token.replace('.', '_')}`;
      values.set(name, { t: 'num', v: floatFrom(floatBytes(Number(token))!) });
      return name;
    }
    if (!/^[a-z]/i.test(token) || token.endsWith('[')) return token;
    const name = `basic_${token.toLowerCase().replace('%', '_i')}`;
    values.set(name, { t: 'var', name: token });
    return name;
  });
}

/** Conditions of a breakpoint as BASIC writes them. */
export function conditionsFromBasic(b: ConditionInput, { labels, cpu }: SymbolTable): ReturnType<typeof parseConditions> {
  const values = new Map<string, Expr>();
  const input = {
    condition: b.condition && fromBasic(b.condition, values), hitCondition: b.hitCondition,
    logMessage: b.logMessage?.replace(/\{([^}]*)\}/g, (_, e: string) => `{${fromBasic(e, values)}}`),
  };
  return parseConditions(input, { labels, cpu, values });
}
