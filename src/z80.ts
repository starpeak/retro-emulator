// Programs for computers with a Z80: sjasmplus is built as WebAssembly and comes with the extension, so nothing has to be installed.
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Emulation } from './core/libretro/machines';
import { loadSymbols } from './debug/symbols';

export const SJASMPLUS = path.resolve(__dirname, '..', 'media', 'tools', 'sjasmplus.js');
export const Z80_SOURCES = /\.(?:asm|s|a80)$/i;
const SPECTRUM = /^[ \t]+device[ \t]+zxspectrum/im;
/** Instructions that no assembler for the 6502 knows: a source for the C128 can be for either CPU. */
const Z80_CODE = /^(?:[\w.]+:?)?[ \t]+(?:ld[ \t]+[^,;\r\n]+,|djnz\b|ldir\b|exx\b|device\b)/im;
/** A source that writes its program itself. */
const SAVES = /^[ \t]+save(?:sna|tap|bin)[ \t]+"([^"]+\.(?:sna|tap|prg))"/gim;
/** Otherwise the program begins at one of these labels, or with the first instruction that is placed somewhere. */
const START = /^(start|main)\b(?!\s*(?:equ\b|=))/im;
const ORG = /^[ \t]+org[ \t]+([^;\r\n]+?)[ \t]*(?:;.*)?$/im;

const read = (file: string): string | undefined => { try { return fs.readFileSync(file, 'latin1'); } catch { return undefined; } };
const savedBy = (file: string, text: string): string[] => [...text.matchAll(SAVES)].map((m) => path.resolve(path.dirname(file), m[1]));

type Z80Machine = 'spectrum' | 'c128';
/** The computer with a Z80 that a source is for: by its retro.json, or by what it says itself. */
const machineOf = (text: string, emulation?: Emulation): Z80Machine | undefined =>
  (emulation?.machine === 'c128' ? (Z80_CODE.test(text) ? 'c128' : undefined)
    : (emulation?.machine ? emulation.machine === 'spectrum' : SPECTRUM.test(text)) ? 'spectrum' : undefined);

/** The program that a source gives, without a retro.json that names it. */
export function z80Program(source: string, emulation?: Emulation): string | undefined {
  const text = Z80_SOURCES.test(source) ? read(source) : undefined;
  const machine = text === undefined ? undefined : machineOf(text, emulation);
  return machine && (savedBy(source, text!)[0] ?? source.replace(Z80_SOURCES, machine === 'c128' ? '.prg' : '.sna'));
}

/** The source of a program: the one that writes it, or the one with the same name. */
export function z80Source(program: string, emulation?: Emulation): string | undefined {
  if (!/\.(?:sna|tap|prg)$/i.test(program)) return undefined;
  const folder = path.dirname(program);
  let names: string[];
  try { names = fs.readdirSync(folder).filter((n) => Z80_SOURCES.test(n)); } catch { return undefined; }
  const sources = names.map((n) => path.join(folder, n)).filter((f) => machineOf(read(f) ?? '', emulation));
  const same = (f: string) => path.parse(f).name === path.parse(program).name;
  return sources.find((f) => savedBy(f, read(f)!).some((p) => path.relative(p, program) === ''))
    ?? sources.find((f) => same(f) && !savedBy(f, read(f)!).length);
}

// --- C128: a PRG that BASIC can start

const BASIC_START = 0x1c01;
/** Where a source without ORG begins, behind the part for the 8502. */
const C128_ORG = 0x1c40;

/**
 * 10 SYS 7181, and what the 8502 does there: bank 0 with I/O, a jump to the program where the Z80 goes on after the start of the
 * computer, and the switch. If the program switches back, the 8502 returns to BASIC.
 */
function starter(start: number): number[] {
  const [low, high] = [start & 255, start >> 8];
  return [
    0x0b, 0x1c, 10, 0, 0x9e, ...[...'7181'].map((c) => c.charCodeAt(0)), 0, 0, 0,
    0x78, 0xa9, 0x3e, 0x8d, 0x00, 0xff, // sei; lda #$3e; sta $ff00
    0xa9, 0xc3, 0x8d, 0xee, 0xff, 0xa9, low, 0x8d, 0xef, 0xff, 0xa9, high, 0x8d, 0xf0, 0xff, // jp start at $ffee
    0xa9, 0xb0, 0x8d, 0x05, 0xd5, 0xea, // lda #$b0; sta $d505; nop
    0xa9, 0x00, 0x8d, 0x00, 0xff, 0x58, 0x60, // lda #0; sta $ff00; cli; rts
  ];
}

/** The bytes of an Intel HEX file, by their addresses. */
function* bytesIn(hex: string): Generator<[number, Buffer]> {
  for (const [, length, addr, data] of hex.matchAll(/^:(\w\w)(\w{4})00(\w*)\w\w\s*$/gm)) yield [parseInt(addr, 16), Buffer.from(data, 'hex').subarray(0, parseInt(length, 16))];
}

/** Returns what is wrong instead, if it does not fit. */
function prgForC128(hex: string, start: number): Uint8Array | string {
  const memory = Buffer.alloc(0x10000);
  let [first, end] = [0x10000, 0];
  for (const [addr, bytes] of bytesIn(hex)) {
    bytes.copy(memory, addr);
    first = Math.min(first, addr);
    end = Math.max(end, addr + bytes.length);
  }
  if (first < C128_ORG) return `the program begins at $${first.toString(16)}, but BASIC and the start by the 8502 need the memory up to $${C128_ORG.toString(16)}`;
  Buffer.from(starter(start)).copy(memory, BASIC_START);
  return Buffer.concat([Buffer.of(BASIC_START & 255, BASIC_START >> 8), memory.subarray(BASIC_START, end)]);
}

// --- Assembler

/** On Windows the assembler sees C:\x as /C:/x and \\server as /UNC:/server (wasm/frontend/sjasmplus-windows.js), also in messages and debug data. */
const native = (text: string): string => (process.platform === 'win32' ? text.replace(/(^|\|)\/(?=[A-Za-z]:\/)/gm, '$1').replace(/(^|\|)\/UNC:\//gm, '$1//') : text);

interface Result { code: number | undefined; output: string }

/** Runs it on one source, in its folder. Node is that of VS Code or of the MCP server. */
export async function assemble(source: string, program: string, model: string | undefined, signal: AbortSignal, write: (text: string) => void): Promise<Result> {
  const text = read(source) ?? '';
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 're-z80-'));
  // It writes a program in spite of mistakes, so ours only goes to its place afterwards. What a source writes itself is removed.
  const [before, after, built, lines] = ['before.asm', 'after.asm', 'built', 'sld'].map((n) => path.join(work, n));
  const own = savedBy(source, text).length > 0;
  const c128 = /\.prg$/i.test(program);
  try {
    const options = ['--nologo', '--msg=war', '--color=off', '--fullpath=rel', '--cleanonerror', `--sld=${lines}`];
    if (!own) {
      const device = c128 ? 'NOSLOT64K' : !model || /^(?:16|48)K$/.test(model) ? 'ZXSPECTRUM48' : 'ZXSPECTRUM128';
      fs.writeFileSync(before, `  DEVICE ${device}\n  ORG ${c128 ? C128_ORG : 0x8000}\n`);
      const start = START.exec(text)?.[1] ?? ORG.exec(text)?.[1] ?? '$8000';
      fs.writeFileSync(after, c128 ? '' : `  ${/\.tap$/i.test(program) ? 'SAVETAP' : 'SAVESNA'} "${built.replace(/\\/g, '/')}",${start}\n`);
      if (c128) options.push(`--hex=${built}`);
    }
    const result = await run([...options, ...(own ? [source] : [before, source, after])], path.dirname(source), signal, write);
    if (result.code !== 0) return result;
    if (!own && c128) {
      const start = loadSymbols(lines).start;
      const prg = start === undefined ? 'there is no instruction' : prgForC128(fs.readFileSync(built, 'latin1'), start);
      if (typeof prg === 'string') {
        const message = `${path.basename(source)}(1): error: ${prg}\n`;
        write(message);
        return { code: 1, output: result.output + message };
      }
      fs.writeFileSync(program, prg);
    } else if (!own) fs.copyFileSync(built, program);
    fs.writeFileSync(program.replace(/\.[^.]*$/, '.sld'), native(fs.readFileSync(lines, 'utf8')));
    return result;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function run(args: string[], cwd: string, signal: AbortSignal, write: (text: string) => void): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SJASMPLUS, ...args], { cwd, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'], signal });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (d: string) => { const text = native(d); output += text; write(text); });
    child.on('error', (e) => { if (!signal.aborted) reject(e); });
    child.on('close', (code) => resolve({ code: signal.aborted ? undefined : code ?? 1, output }));
  });
}
