// Commodore BASIC (that of Atari: atariBasic.ts) from text to a program: keywords become tokens as in the editor of the computer, {names} control codes.
// Tables and notation come from petcat of VICE (GPL-2.0-or-later). Unlike petcat, but like the ROM: REM and DATA keep their
// text, "?" is PRINT, and an abbreviation means the first keyword in the table (pO is POKE).
import { ATARI_LOMEM, atariVariablesInLine, tokenizeAtari } from './atariBasic';
import type { Computer, MachineKind } from './core/libretro/machines';
import { t } from './l10n';

type Commodore = '2' | '3.5' | '4' | '7';
export type Version = Commodore | 'atari';
export interface Dialect { version: Version; address: number }
export interface Mistake { line: number; message: string }

const V2 = `end for next data input# input dim read let goto run if restore gosub return rem stop on wait load save verify def poke
  print# print cont list clr cmd sys open close get new tab( to fn spc( then not step + - * / ^ and or > = < sgn int abs usr
  fre pos sqr rnd log exp cos sin tan atn peek len str$ val asc chr$ left$ right$ mid$ go`.split(/\s+/);
// "" is a place without a keyword; $ce and $fe are prefixes in version 7.
const V35 = `rgr rclr rlum joy rdot dec hex$ err$ instr else resume trap tron troff sound vol auto pudef graphic paint char box
  circle gshape sshape draw locate color scnclr scale help do loop exit directory dsave dload header scratch collect copy rename
  backup delete renumber key monitor using until while`.split(/\s+/);
const V4 = `concat dopen dclose record header collect backup copy append dsave dload catalog rename scratch directory dclear bank
  bload bsave`.split(/\s+/);
const CE = ['', '', ...'pot bump pen rsppos rsprite rspcolor xor rwindow pointer'.split(' ')];
const FE = ['', '', ...`bank filter play tempo movspr sprite sprcolor rreg envelope sleep catalog dopen append dclose bsave bload
  record concat dverify dclear sprsav collision begin bend window boot width sprdef quit stash`.split(/\s+/), '', 'fetch', '', 'swap', 'off', 'fast', 'slow'];
const table = (words: string[], ...before: number[]) => words.map((word, i) => ({ word, bytes: before.length ? [...before, i] : [0x80 + i] })).filter((k) => k.word);
const KEYWORDS: Record<Commodore, { word: string; bytes: number[] }[]> = {
  2: table(V2), 4: table([...V2, ...V4]), 3.5: table([...V2, ...V35]),
  7: [...table(FE, 0xfe), ...table(CE, 0xce), ...table([...V2, ...V35.map((w) => (w === 'rlum' ? '' : w))])],
};
const REM = 0x8f, DATA = 0x83, PRINT = 0x99, QUOTE = 0x22, COLON = 0x3a;

/** Names of the control codes, those of petcat first, then the usual ones from magazines. */
const CODES: Record<string, number> = {};
const name = (from: number, names: string) => names.split(' ').forEach((entry, i) => entry.split('|').forEach((n) => { if (n !== '-') CODES[n.replace(/_/g, ' ')] = from + i; }));
name(0x00, `- ctrl-a ctrl-b stop|ctrl-c ctrl-d wht|white|ctrl-e ctrl-f ctrl-g dish|up/lo_lock_on|ctrl-h ensh|up/lo_lock_off|ctrl-i ctrl-j ctrl-k ctrl-l return|ctrl-m swlc|lower_case|ctrl-n ctrl-o`);
name(0x10, `ctrl-p down|ctrl-q rvon|rvs_on|rvson|reverse_on|ctrl-r home|ctrl-s del|delete|ctrl-t ctrl-u ctrl-v ctrl-w ctrl-x ctrl-y ctrl-z esc red rght|right grn|green blu|blue`);
name(0x20, 'space');
name(0x80, `- orng|orange - - - f1 f3 f5 f7 f2 f4 f6 f8 sret|shift_return swuc|upper_case - blk|black up rvof|rvs_off|rvsoff|reverse_off clr|clear inst|insert brn|brown`);
name(0x96, `lred|lt.red|lig.red|pink gry1|grey1|grey_1|dark_gray gry2|grey2|grey_2|gray lgrn|lt_green|lig.green|light_green lblu|lt.blue|lig.blue|light_blue gry3|grey3|grey_3|light_gray pur|purple left yel|yellow cyn|cyan`);
name(0xa0, `shift-space cbm-k cbm-i cbm-t cbm-@ cbm-g cbm-+ cbm-m cbm-pound shift-pound cbm-n cbm-q cbm-d cbm-z cbm-s cbm-p`);
name(0xb0, `cbm-a cbm-e cbm-r cbm-w cbm-h cbm-j cbm-l cbm-y cbm-u cbm-o shift-@ cbm-f cbm-c cbm-x cbm-v cbm-b`);
name(0xc0, `shift-* ${'abcdefghijklmnopqrstuvwxyz'.replace(/./g, 'shift-$& ')}shift-+ cbm-- shift-- shift-^|cbm-^ cbm-*`);
/** C16 and Plus/4 have other colours at some places. */
const TED_CODES: Record<string, number> = { dblu: 0x1f, flon: 0x82, flof: 0x84, help: 0x8c, pink: 0x97, blgn: 0x98, lblu: 0x99, lgrn: 0x9b };
const SIGNS: Record<string, number> = { '~': 0xff, π: 0xff, '£': 0x5c, '↑': 0x5e, '←': 0x5f };
const LONGEST = 250; // the editor of the computer cannot link longer lines
const HIGHEST = 63999;
const HIGHEST_ATARI = 32767;

/** Which BASIC the computer has and where its programs begin. */
export function dialectOf({ machine, model, ramExpansion }: Computer): Dialect | undefined {
  switch (machine) {
    case 'amiga': case 'atari2600': case 'atari5200': case 'atari7800': return undefined;
    case 'atari': return { version: 'atari', address: ATARI_LOMEM };
    case 'c128': return { version: '7', address: 0x1c01 };
    case 'c16': case 'c116': case 'plus4': return { version: '3.5', address: 0x1001 };
    case 'pet': return { version: /^(2001|30)/.test(model ?? '') ? '2' : '4', address: 0x0401 };
    case 'vic20': return { version: '2', address: !ramExpansion ? 0x1001 : ramExpansion === 3 ? 0x0401 : 0x1201 };
    default: return { version: '2', address: 0x0801 };
  }
}

/** Not a BASIC program that is already in tokens, or something else with this extension. */
/** What we call the program that is built from demo.bas. */
export const programOf = (source: string, machine?: MachineKind): string => source.replace(/\.bas$/i, machine === 'atari' ? '.sav' : '.prg');
/** The other way round; undefined if it cannot be from BASIC. */
export const sourceOf = (program: string): string | undefined => (/\.(prg|sav)$/i.test(program) ? program.replace(/\.\w+$/, '.bas') : undefined);

export const isText = (data: Uint8Array) => !data.some((b) => b < 0x20 && b !== 9 && b !== 10 && b !== 13);

export function tokenize(source: string, { version, address }: Dialect): { program: Uint8Array; mistakes: Mistake[] } {
  const mistakes: Mistake[] = [];
  const out = [address & 255, address >> 8];
  // Listings are often in capital letters throughout; otherwise these are the shifted characters.
  const capitals = !/[a-z]/.test(source.replace(/\{[^}]*\}/g, ''));
  const highest = version === 'atari' ? HIGHEST_ATARI : HIGHEST;
  const atari: Parameters<typeof tokenizeAtari>[0][number][] = [];
  const seen = new Set<number>();
  let last = -1;
  source.replace(/^\ufeff/, '').split(/\r?\n|\r/).forEach((text, i) => {
    const mistake = (message: string) => { mistakes.push({ line: i + 1, message }); };
    if (!text.trim() || text[0] === ';') return;
    const [, digits, rest] = /^\s*(\d*)\s*(.*)$/.exec(text)!;
    if (!digits) return mistake(t('The line has no number.'));
    const number = Number(digits);
    if (number > highest) return mistake(t('The highest line number is {0}.', highest));
    if (seen.has(number)) return mistake(t('Line {0} exists twice.', number));
    if (number < last) return mistake(t('Line {0} has to be before line {1}.', number, last));
    seen.add(number);
    last = number;
    if (!rest) return;
    if (version === 'atari') { atari.push({ row: i + 1, number, text: rest }); return; }
    const line = lineOf(capitals ? rest.replace(/\{[^}]*\}|[A-Z]/g, (s) => (s[0] === '{' ? s : s.toLowerCase())) : rest, version, mistake);
    if (line.length > LONGEST) return mistake(t('The line is too long: {0} bytes, at most {1}.', line.length, LONGEST));
    const next = address + out.length - 2 + line.length + 5;
    out.push(next & 255, next >> 8, number & 255, number >> 8, ...line, 0);
  });
  if (version === 'atari') return { program: tokenizeAtari(atari, mistakes), mistakes: mistakes.sort((a, b) => a.line - b.line) };
  out.push(0, 0);
  return { program: Uint8Array.from(out), mistakes };
}

function lineOf(text: string, version: Commodore, mistake: (message: string) => void): number[] {
  const line: number[] = [];
  let quoted = false, data = false;
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '{') {
      const end = text.indexOf('}', i);
      const code = end < 0 ? undefined : controlCode(text.slice(i + 1, end), version);
      if (!code) { mistake(t('Unknown control code: {0}', text.slice(i, end < 0 ? undefined : end + 1))); return []; }
      line.push(...code);
      i = end + 1;
      continue;
    }
    const keyword: Keyword | undefined = quoted || data ? undefined : keywordAt(text, i, version);
    if (keyword) {
      line.push(...keyword.bytes);
      i += keyword.length;
      if (keyword.bytes[0] === REM) {
        for (const x of text.slice(i).trimEnd()) line.push(character(x) ?? 0x3f); // whatever is in a comment is no mistake
        return line;
      }
      data = keyword.bytes[0] === DATA;
      continue;
    }
    const sign = String.fromCodePoint(text.codePointAt(i)!);
    const byte = character(sign);
    if (byte === undefined) { mistake(t('Commodore computers do not have the character "{0}".', sign)); return []; }
    if (byte === QUOTE) quoted = !quoted;
    if (byte === COLON && !quoted) data = false;
    line.push(byte);
    i += sign.length;
  }
  return line;
}

interface Keyword { bytes: number[]; length: number }
/** The variables in a line of the source, with their places: for the values behind it and on hover. */
export function variablesInLine(source: string, version: Version): { name: string; at: number; array: boolean }[] {
  if (version === 'atari') return atariVariablesInLine(source);
  const text = /[a-z]/.test(source.replace(/"[^"]*"?|\{[^}]*\}/g, '')) ? source : source.toLowerCase();
  const out: { name: string; at: number; array: boolean }[] = [];
  let quoted = false, data = false, fn = false;
  for (let i = 0; i < text.length;) {
    if (text[i] === '"') quoted = !quoted;
    if (text[i] === ':') data = false;
    const keyword: Keyword | undefined = quoted || data ? undefined : keywordAt(text, i, version);
    if (keyword) {
      if (keyword.bytes[0] === REM) break;
      data = keyword.bytes[0] === DATA;
      fn = text.startsWith('fn', i);
      i += keyword.length;
      continue;
    }
    if (quoted || data || !/[a-z]/i.test(text[i])) { i++; continue; }
    const at = i;
    // A keyword ends the name, as in "ifathen".
    do i++; while (/[a-z0-9]/i.test(text[i] ?? '') && !keywordAt(text, i, version));
    if (/[$%]/.test(text[i] ?? '')) i++;
    if (!fn) out.push({ name: source.slice(at, i), at, array: text[i] === '(' });
    fn = false;
  }
  return out;
}

function keywordAt(text: string, at: number, version: Commodore): Keyword | undefined {
  if (text[at] === '?') return { bytes: [PRINT], length: 1 };
  if (!/[a-z+\-*/^>=<↑]/.test(text[at])) return undefined;
  if (text[at] === '↑') return { bytes: [0x80 + V2.indexOf('^')], length: 1 };
  const table = KEYWORDS[version];
  const whole = table.find(({ word }) => text.startsWith(word, at));
  if (whole) return { bytes: whole.bytes, length: whole.word.length };
  // Abbreviated: the last letter is a shifted one, as in pO or stR.
  const letters = /^[a-z]+[A-Z]/.exec(text.slice(at, at + 10))?.[0];
  const short = letters && table.find(({ word }) => word.length >= letters.length && word.startsWith(letters.toLowerCase()));
  return short ? { bytes: short.bytes, length: letters.length } : undefined;
}

function character(c: string): number | undefined {
  if (SIGNS[c] !== undefined) return SIGNS[c];
  const code = c.codePointAt(0)!;
  if (c === '\t') return 0x20;
  if (code > 0x7e) return undefined;
  return c >= 'A' && c <= 'Z' ? code | 0x80 : code >= 0x60 ? code ^ 0x20 : code;
}

/** What is between the braces: a name, $hex or a decimal number; "5 down" and "down*5" repeat it. */
function controlCode(text: string, version: Commodore): number[] | undefined {
  if (/^\d+$/.test(text)) return Number(text) < 256 ? [Number(text)] : undefined;
  let [, count, code] = /^(?:(\d+) ?)?(.+)$/.exec(text) ?? [];
  const after = /^(.+)\*(\d+)$/.exec(code ?? '');
  if (after) [, code, count] = after;
  if (!code) return undefined;
  const key = code.toLowerCase();
  const byte = /^\$[\da-f]{2}$/.test(key) ? parseInt(key.slice(1), 16) : (version === '3.5' ? TED_CODES[key] : undefined) ?? CODES[key];
  const times = Number(count ?? 1);
  return byte === undefined || times > LONGEST ? undefined : Array<number>(times).fill(byte);
}
