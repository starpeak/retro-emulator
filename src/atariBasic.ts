// Atari BASIC from text to a program as SAVE writes it. Unlike in the BASIC of Commodore, the tokens depend on the grammar: there are
// four kinds of "=" and seven of "(". Names of variables and lower case outside of quotes become capital letters.
import type { Mistake } from './basic';
import { t } from './l10n';

/** Where the interpreter keeps a program without DOS; its files count from here. */
export const ATARI_LOMEM = 0x0700;
const HEADER = 14;
const BUFFER = 0x100;

const STATEMENTS = `REM DATA INPUT COLOR LIST ENTER LET IF FOR NEXT GOTO GO_TO GOSUB TRAP BYE CONT COM CLOSE CLR DEG DIM END NEW OPEN LOAD
  SAVE STATUS NOTE POINT XIO ON POKE PRINT RAD READ RESTORE RETURN RUN STOP POP ? GET PUT GRAPHICS PLOT POSITION DOS DRAWTO SETCOLOR
  LOCATE SOUND LPRINT CSAVE CLOAD`.split(/\s+/);
export const RETURN = STATEMENTS.indexOf('RETURN');
const [LET, ASSIGN] = [6, 0x36];
const FUNCTIONS: Record<string, number> = Object.fromEntries('STR$ CHR$ USR ASC VAL LEN ADR ATN COS PEEK SIN RND FRE EXP LOG CLOG SQR SGN ABS INT PADDLE STICK PTRIG STRIG'.split(' ').map((n, i) => [n, 0x3d + i]));
/** Those with a text in the brackets. */
const OF_TEXT = ['ASC', 'VAL', 'LEN', 'ADR'];
const NUMBER = 0x0e, TEXT = 0x0f, COMMA = 0x12, COLON = 0x14, SEMICOLON = 0x15, END = 0x16, HASH = 0x1c, OPEN = 0x2b, CLOSE = 0x2c;
const JUMPS: Record<string, number> = { GOTO: 0x17, GOSUB: 0x18 };
const [TO, STEP, THEN] = [0x19, 0x1a, 0x1b];
const COMPARE = ['<=', '<>', '>=', '<', '>', '=']; // from $1d on for numbers, from $2f on for texts
const ARITHMETIC: Record<string, number> = { '^': 0x23, '*': 0x24, '+': 0x25, '-': 0x26, '/': 0x27, OR: 0x29, AND: 0x2a };
const PAREN = { text: 0x37, array: 0x38, dim: 0x39, function: 0x3a, dimText: 0x3b };
const ELEMENT_COMMA = 0x3c;

/** What follows a statement. e: number, s: text, v: variable for a number, a: any variable, # a channel; [ ] may be missing, * more of the same. */
const ARGUMENTS: Record<string, string> = {
  COLOR: 'e', ENTER: 's', NEXT: 'v', GOTO: 'e', GO_TO: 'e', GOSUB: 'e', TRAP: 'e', CLOSE: '#', OPEN: '#,e,e,s', LOAD: 's', SAVE: 's', STATUS: '#,v', NOTE: '#,v,v',
  POINT: '#,v,v', XIO: 'e,#,e,e,s', POKE: 'e,e', READ: 'a*', RESTORE: '[e', RUN: '[s', GET: '#,v', PUT: '#,e', GRAPHICS: 'e', PLOT: 'e,e', POSITION: 'e,e',
  DRAWTO: 'e,e', SETCOLOR: 'e,e,e', LOCATE: 'e,e,v', SOUND: 'e,e,e,e',
};

/** Characters that a listing for people cannot contain, as in {clear} or {5 down}. */
const CODES: Record<string, number> = {
  heart: 0, esc: 0x1b, up: 0x1c, down: 0x1d, left: 0x1e, right: 0x1f, diamond: 0x60, spade: 0x7b, clear: 0x7d, clr: 0x7d, back: 0x7e, del: 0x7e, tab: 0x7f,
  'del line': 0x9c, 'ins line': 0x9d, 'clr tab': 0x9e, 'set tab': 0x9f, bell: 0xfd, 'del char': 0xfe, 'ins char': 0xff,
};
for (let i = 1; i <= 26; i++) CODES[`ctrl-${String.fromCharCode(0x60 + i)}`] = i;
const NAMES: Record<number, string> = Object.fromEntries(Object.entries(CODES).reverse().map(([name, code]) => [code, name]));

/** Text of the computer as in a listing; {inv} and {norm} around inverse characters. */
export function fromAtascii(bytes: Uint8Array): string {
  let inverse = false;
  let out = '';
  for (const b of bytes) {
    const plain = (c: number) => c >= 0x20 && c <= 0x7a && c !== 0x60;
    const own = NAMES[b] ?? (b === 0x9b ? '$9b' : undefined);
    if (own === undefined && b >= 0x80 !== inverse) out += (inverse = !inverse) ? '{inv}' : '{norm}';
    const c = own === undefined ? b & 0x7f : b;
    out += own === undefined && plain(c) ? String.fromCharCode(c) : `{${own ?? NAMES[c] ?? `$${c.toString(16).padStart(2, '0')}`}}`;
  }
  return out;
}

/** Ten digits in five bytes of two each, in front of them the exponent for 100 and the sign. undefined: too large. */
export function decimalBytes(text: string): Uint8Array | undefined {
  const [, sign, whole, part, power] = /^(-?)(\d*)\.?(\d*)(?:E([+-]?\d+))?$/i.exec(text) ?? [];
  if (whole === undefined) return undefined;
  const zeros = /^0*/.exec(whole + part)![0].length;
  let digits = (whole + part).slice(zeros);
  if (!digits) return new Uint8Array(6);
  let point = whole.length - zeros + Number(power ?? 0); // digits before the point
  if (point & 1) { digits = `0${digits}`; point++; }
  const exponent = point / 2 - 1 + 64;
  if (exponent > 112) return undefined;
  if (exponent < 15) return new Uint8Array(6);
  return Uint8Array.of(exponent | (sign ? 0x80 : 0), ...digits.padEnd(10, '0').slice(0, 10).match(/../g)!.map((d) => parseInt(d, 16)));
}

/** The other way round; exactly the number that the same digits are in JavaScript. */
export function decimalFrom(b: Uint8Array): number {
  if (!b[0]) return 0;
  const digits = Array.from(b.subarray(1, 6), (x) => x.toString(16).padStart(2, '0')).join('');
  return Number(`${b[0] & 0x80 ? '-' : ''}${digits}e${((b[0] & 0x7f) - 64) * 2 - 8}`);
}

/** A mistake in a line. */
class Wrong extends Error {}

const nameAt = (text: string, at: number) => /^[a-z][a-z0-9]*\$?/i.exec(text.slice(at))?.[0].toUpperCase();

class Parser {
  private at = 0;
  out: number[] = [];

  constructor(private readonly text: string, private readonly variables: string[]) {}

  /** The statements of a line, each with the distance to the next one in front. */
  line(): number[] {
    const line: number[] = [];
    do {
      const from = line.length;
      this.out = [];
      const ends = this.statement();
      line.push(from + this.out.length + 4, ...this.out);
      if (ends) break;
    } while (this.peek());
    return line;
  }

  /** Returns whether it takes the rest of the line. */
  private statement(): boolean {
    const word = this.keyword();
    if (word === 'REM' || word === 'DATA') {
      this.out.push(STATEMENTS.indexOf(word), ...characters(this.text.slice(this.at).trimStart()), 0x9b);
      this.at = this.text.length;
      return true;
    }
    this.out.push(word === undefined ? ASSIGN : STATEMENTS.indexOf(word));
    if (word === undefined || word === 'LET') this.assignment();
    else if (word === 'IF') {
      this.number();
      this.word('THEN', THEN);
      if (/\d/.test(this.peek())) this.constant();
      else if (this.peek() && this.peek() !== ':') return false; // the next statement follows without a colon
      else throw new Wrong(t('A statement or the number of a line is missing after {0}.', 'THEN'));
    } else if (word === 'FOR') {
      this.simple(false);
      this.sign('=', 0x2d);
      this.number();
      this.word('TO', TO);
      this.number();
      if (this.isWord('STEP')) { this.word('STEP', STEP); this.number(); }
    } else if (word === 'ON') {
      this.number();
      const jump = this.isWord('GOSUB') ? 'GOSUB' : 'GOTO';
      this.word(jump, JUMPS[jump]);
      do this.number(); while (this.takes(',', COMMA));
    } else if (word === 'DIM' || word === 'COM') {
      do this.dimension(); while (this.takes(',', COMMA));
    } else if (word === 'PRINT' || word === '?' || word === 'LPRINT') this.print(word !== 'LPRINT');
    else if (word === 'INPUT') {
      if (this.peek() === '#') { this.channel(); if (!this.takes(';', SEMICOLON)) this.sign(',', COMMA); }
      do this.simple(); while (this.takes(',', COMMA));
    } else if (word === 'LIST') {
      if (!this.ends() && this.isText()) { this.string(); if (this.takes(',', COMMA)) this.number(); else return this.end(); }
      else if (!this.ends()) this.number();
      if (this.takes(',', COMMA)) this.number();
    } else this.arguments(ARGUMENTS[word] ?? '');
    return this.end();
  }

  private end(): boolean {
    const c = this.peek();
    if (c && c !== ':') throw new Wrong(t('Not expected here: {0}', this.text.slice(this.at).trim()));
    this.at++;
    this.out.push(c && this.peek() ? COLON : END);
    return !c || !this.peek();
  }

  private arguments(pattern: string): void {
    for (const p of pattern) {
      if (p === '[') { if (this.ends()) return; }
      else if (p === ',') this.sign(',', COMMA);
      else if (p === '#') this.channel();
      else if (p === 'e') this.number();
      else if (p === 's') this.string();
      else if (p === 'v') this.simple(false);
      else if (p === 'a') this.simple();
      else while (this.takes(',', COMMA)) this.simple();
    }
  }

  private channel(): void { this.sign('#', HASH); this.number(); }

  private print(channel: boolean): void {
    if (channel && this.peek() === '#') {
      this.channel();
      if (this.ends()) return;
      if (!this.takes(';', SEMICOLON)) this.sign(',', COMMA);
    }
    while (!this.ends()) {
      if (this.takes(',', COMMA) || this.takes(';', SEMICOLON)) continue;
      this.expression();
      if (!this.ends() && !this.takes(',', COMMA)) this.sign(';', SEMICOLON);
    }
  }

  private assignment(): void {
    const text = this.variable();
    this.sign('=', text ? 0x2e : 0x2d);
    if (text) this.string(); else this.number();
  }

  private dimension(): void {
    const name = this.name();
    const text = name.endsWith('$');
    this.push(text ? name : `${name}(`);
    this.sign('(', text ? PAREN.dimText : PAREN.dim);
    this.number();
    if (!text && this.takes(',', ELEMENT_COMMA)) this.number();
    this.sign(')', CLOSE);
  }

  /** A variable where BASIC allows no element of an array. text: whether it has to be one. */
  private simple(text?: boolean): void {
    if (this.variable() && text === false) throw this.kind(false);
    if (this.out.at(-1) === CLOSE) throw new Wrong(t('Only a variable is possible here, no element.'));
  }

  /** Returns whether it is a text. */
  private variable(): boolean {
    const name = this.name();
    const isText = name.endsWith('$');
    const paren = this.peek() === '(';
    this.push(paren && !isText ? `${name}(` : name);
    if (paren) {
      this.sign('(', isText ? PAREN.text : PAREN.array);
      this.number();
      if (this.takes(',', ELEMENT_COMMA)) this.number();
      this.sign(')', CLOSE);
    }
    return isText;
  }

  private push(name: string): void {
    let index = this.variables.indexOf(name);
    if (index < 0) index = this.variables.push(name) - 1;
    if (index > 127) throw new Wrong(t('Atari BASIC has at most 128 variables.'));
    this.out.push(0x80 + index);
  }

  private name(): string {
    this.peek();
    const name = nameAt(this.text, this.at);
    if (!name) throw new Wrong(this.ends() ? t('The line ends too early.') : t('A variable is expected instead of {0}', this.text.slice(this.at).trim()));
    this.at += name.length;
    return name;
  }

  private kind(text: boolean): Wrong { return new Wrong(text ? t('A text is expected here, not a number.') : t('A number is expected here, not a text.')); }
  private number(): void { if (this.expression()) throw this.kind(false); }
  private string(): void { if (!this.expression()) throw this.kind(true); }

  /** Whether the operand here is a text. */
  private isText(): boolean {
    const c = this.peek();
    return c === '"' || Boolean(nameAt(this.text, this.at)?.endsWith('$'));
  }

  /** Returns whether it is a text. Priorities are the business of the interpreter. */
  private expression(): boolean {
    if (this.compared()) return true;
    for (;;) {
      if (!this.comparison(0x1d)) {
        const operator = Object.keys(ARITHMETIC).find((o) => this.isWord(o));
        if (!operator) return false;
        this.word(operator, ARITHMETIC[operator]);
      }
      this.numeric();
    }
  }

  /** An operand; two texts that are compared are one, and a number. */
  private compared(unary = false): boolean {
    if (!this.operand(unary)) return false;
    if (!this.comparison(0x2f)) return true;
    if (!this.operand()) throw this.kind(true);
    return false;
  }

  private comparison(first: number): boolean {
    this.peek();
    const index = COMPARE.findIndex((c) => this.text.startsWith(c, this.at));
    if (index < 0) return false;
    this.at += COMPARE[index].length;
    this.out.push(first + index);
    return true;
  }

  /** unary: there is an operator with only one operand in front of it. */
  private operand(unary = false): boolean {
    const c = this.peek();
    if (!unary && (c === '-' || c === '+')) { this.at++; this.out.push(c === '-' ? 0x36 : 0x35); return this.numeric(true); }
    if (/[\d.]/.test(c) || (unary && /^[+-]\s*[\d.]/.test(this.text.slice(this.at)))) { this.constant(); return false; }
    if (c === '"') { this.literal(); return true; }
    if (c === '(') {
      this.sign('(', OPEN);
      this.number();
      this.sign(')', CLOSE);
      return false;
    }
    const name = nameAt(this.text, this.at);
    if (!unary && this.isWord('NOT')) { this.word('NOT', 0x28); return this.numeric(true); }
    const token = name && Object.hasOwn(FUNCTIONS, name) && /^\s*\(/.test(this.text.slice(this.at + name.length)) ? FUNCTIONS[name] : undefined;
    if (token === undefined) return this.variable();
    this.at += name!.length;
    this.out.push(token);
    this.sign('(', PAREN.function);
    if (OF_TEXT.includes(name!)) this.string(); else this.number();
    while (name === 'USR' && this.takes(',', ELEMENT_COMMA)) this.number();
    this.sign(')', CLOSE);
    return name!.endsWith('$');
  }

  private numeric(unary = false): boolean {
    if (this.compared(unary)) throw this.kind(false);
    return false;
  }

  private constant(): void {
    this.peek();
    const digits = /^[+-]?\s*(?:\d+\.?\d*|\.\d+)(?:E[+-]?\d+)?/i.exec(this.text.slice(this.at))?.[0];
    const bytes = digits && decimalBytes(digits.replace(/[+\s]/g, ''));
    if (!bytes) throw new Wrong(t('This is no number: {0}', digits ?? this.text.slice(this.at)));
    this.at += digits.length;
    this.out.push(NUMBER, ...bytes);
  }

  private literal(): void {
    const end = this.text.indexOf('"', this.at + 1);
    const bytes = characters(this.text.slice(this.at + 1, end < 0 ? undefined : end));
    this.at = end < 0 ? this.text.length : end + 1;
    this.out.push(TEXT, bytes.length, ...bytes);
  }

  private keyword(): string | undefined {
    if (this.peek() === '?') { this.at++; return '?'; }
    const rest = this.text.slice(this.at);
    const short = /^([a-z]*)\./i.exec(rest);
    if (short) {
      const word = short[1] ? STATEMENTS.find((s) => s.startsWith(short[1].toUpperCase())) : 'REM';
      if (word) { this.at += short[0].length; return word; }
    }
    const go = /^go\s+to\b/i.exec(rest);
    if (go) { this.at += go[0].length; return 'GO_TO'; }
    // As in the ROM no space has to follow: GOTO100. Therefore PRINTER=5 is no assignment.
    const word = STATEMENTS.find((s) => this.isWord(s));
    if (word) this.at += word.length;
    else if (!/^[a-z][a-z0-9]*\$?\s*(=|\()/i.test(rest)) throw new Wrong(t('A statement is expected here: {0}', rest.trim()));
    return word;
  }

  private isWord(word: string): boolean { this.peek(); return this.text.slice(this.at, this.at + word.length).toUpperCase() === word; }

  private word(word: string, token: number): void {
    if (!this.isWord(word)) throw this.missing(word);
    this.at += word.length;
    this.out.push(token);
  }

  private missing(what: string): Wrong {
    return new Wrong(this.ends() ? t('{0} is missing.', what) : t('{0} is expected instead of {1}', what, this.text.slice(this.at).trim()));
  }

  private sign(c: string, token: number): void { if (!this.takes(c, token)) throw this.missing(c); }

  private takes(c: string, token: number): boolean {
    if (this.peek() !== c) return false;
    this.at++;
    this.out.push(token);
    return true;
  }

  private ends(): boolean { return !this.peek() || this.peek() === ':'; }

  /** The next character that is no space, empty at the end. */
  private peek(): string {
    while (/\s/.test(this.text[this.at] ?? '')) this.at++;
    return this.text[this.at] ?? '';
  }
}

/** Text with {names} to the characters of the Atari. */
function characters(text: string): number[] {
  const out: number[] = [];
  let inverse = 0;
  for (let i = 0; i < text.length;) {
    const sign = String.fromCodePoint(text.codePointAt(i)!);
    if (sign !== '{') {
      const code = sign.codePointAt(0)!;
      if (code < 0x20 || code > 0x7c || code === 0x60) throw new Wrong(t('The Atari does not have the character "{0}".', sign));
      out.push(code | inverse);
      i += sign.length;
      continue;
    }
    const end = text.indexOf('}', i);
    const name = end < 0 ? '' : text.slice(i + 1, end).trim().toLowerCase();
    const [, before, single = '', count = before] = /^(?:(\d+) +)?(.+?)(?: *\* *(\d+))?$/.exec(name) ?? [];
    const number = /^\$[\da-f]{1,2}$/.test(single) ? parseInt(single.slice(1), 16) : /^\d+$/.test(single) ? Number(single) : undefined;
    const code = number !== undefined ? (number < 256 ? number : undefined) : Object.hasOwn(CODES, single) ? CODES[single] : undefined;
    if (name === 'inv') inverse = 0x80;
    else if (name === 'norm') inverse = 0;
    else if (code === undefined || Number(count ?? 1) > 255) throw new Wrong(t('Unknown control code: {0}', text.slice(i, end < 0 ? undefined : end + 1)));
    else out.push(...Array<number>(Number(count ?? 1)).fill(code < 0x80 ? code | inverse : code));
    i = end + 1;
  }
  return out;
}

/** Lines are already in order, with their numbers. */
export function tokenizeAtari(lines: readonly { row: number; number: number; text: string }[], mistakes: Mistake[]): Uint8Array {
  const variables: string[] = [];
  const program: number[] = [];
  for (const { row, number, text } of lines) {
    try {
      const line = new Parser(text, variables).line();
      const length = line.length + 3;
      if (length > 255) throw new Wrong(t('The line is too long: {0} bytes, at most {1}.', length, 255));
      program.push(number & 255, number >> 8, length, ...line);
    } catch (e) {
      if (!(e instanceof Wrong)) throw e;
      mistakes.push({ line: row, message: e.message });
    }
  }
  const names = variables.flatMap((name) => [...name].map((c, i) => c.charCodeAt(0) | (i === name.length - 1 ? 0x80 : 0)));
  const values = variables.flatMap((name, i) => [name.endsWith('(') ? 0x40 : name.endsWith('$') ? 0x80 : 0, i, 0, 0, 0, 0, 0, 0]);
  const direct = [0, 0x80, 6, 6, STATEMENTS.indexOf('END'), END]; // SAVE also writes the line that was typed last
  const places = [names.length, names.length + 1, values.length, program.length, direct.length];
  let at = BUFFER;
  const header = [0, BUFFER, ...[at += places[0], at += 1, at += places[2], at += places[3], at += places[4]]].flatMap((v) => [v & 255, v >> 8]);
  return Uint8Array.from([...header, ...names, 0, ...values, ...program, ...direct]);
}

/** A program that SAVE has written. */
export const isSaved = (data: Uint8Array): boolean => data.length > HEADER + 8 && !data[0] && !data[1] && (data[2] | data[3]) !== 0;

/** The lines of a program from SAVE: number, address of the first statement and of the last byte, as they are without DOS. */
export function atariLines(data: Uint8Array): { first: number; last: number; lines: { number: number; start: number; end: number }[] } | undefined {
  const word = (at: number) => data[at] | (data[at + 1] << 8);
  if (!isSaved(data)) return undefined;
  const [names, program, direct] = [word(2), word(8), word(10)];
  const offset = HEADER - names;
  const lines = [];
  for (let at = program; at < direct && at + offset + 4 < data.length;) {
    const length = data[at + offset + 2];
    if (length < 5) return undefined;
    lines.push({ number: word(at + offset), start: ATARI_LOMEM + at + 3, end: ATARI_LOMEM + at + length - 1 });
    at += length;
  }
  return { first: ATARI_LOMEM + program + 3, last: ATARI_LOMEM + direct - 1, lines };
}

/** The variables in a line of the source, with their places. */
export function atariVariablesInLine(source: string): { name: string; at: number; array: boolean }[] {
  const out: { name: string; at: number; array: boolean }[] = [];
  let begin = true; // of a statement
  let operand = false; // behind one: a name cannot follow
  for (let i = /^\s*\d*\s*/.exec(source)![0].length; i < source.length;) {
    const rest = source.slice(i);
    const starts = (words: readonly string[]) => words.find((w) => rest.slice(0, w.length).toUpperCase() === w);
    const space = /^\s+/.exec(rest)?.[0];
    const constant = /^(?:"[^"]*"?|\d[\d.]*(?:E[+-]?\d+)?)/i.exec(rest)?.[0];
    if (space) { i += space.length; continue; }
    if (constant) { i += constant.length; operand = true; continue; }
    const word: string | undefined = begin ? starts(STATEMENTS) : operand ? starts(['THEN', 'TO', 'STEP', 'AND', 'OR', 'GOTO', 'GOSUB']) : starts(['NOT']);
    const name = nameAt(source, i);
    if (word) {
      if (word === 'REM' || word === 'DATA') break;
      i += word.length;
      begin = word === 'THEN';
      operand = false;
    } else if (name && !operand) {
      const bracket = /^\s*\(/.test(rest.slice(name.length));
      if (!bracket || !Object.hasOwn(FUNCTIONS, name)) out.push({ name: rest.slice(0, name.length), at: i, array: bracket && !name.endsWith('$') });
      i += name.length;
      begin = false;
      operand = true;
    } else {
      begin = rest[0] === ':';
      operand = rest[0] === ')';
      i++;
    }
  }
  return out;
}
