// Programs for computers with a Z80: sjasmplus is built as WebAssembly and comes with the extension, so nothing has to be installed.
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Emulation } from './core/libretro/machines';

export const SJASMPLUS = path.resolve(__dirname, '..', 'media', 'tools', 'sjasmplus.js');
export const Z80_SOURCES = /\.(?:asm|s|a80)$/i;
const SPECTRUM = /^[ \t]+device[ \t]+zxspectrum/im;
/** A source that writes its program itself. */
const SAVES = /^[ \t]+save(?:sna|tap)[ \t]+"([^"]+)"/gim;
/** Otherwise the program begins at one of these labels, or with the first instruction that is placed somewhere. */
const START = /^(start|main)\b(?!\s*(?:equ\b|=))/im;
const ORG = /^[ \t]+org[ \t]+([^;\r\n]+?)[ \t]*(?:;.*)?$/im;

const read = (file: string): string | undefined => { try { return fs.readFileSync(file, 'latin1'); } catch { return undefined; } };
const savedBy = (file: string, text: string): string[] => [...text.matchAll(SAVES)].map((m) => path.resolve(path.dirname(file), m[1]));

/** Whether a source is for a computer that we build Z80 programs for: by its retro.json, or by what it says itself. */
const isZ80 = (text: string, emulation?: Emulation): boolean => (emulation?.machine ? emulation.machine === 'spectrum' : SPECTRUM.test(text));

/** The program that a source gives, without a retro.json that names it. */
export function z80Program(source: string, emulation?: Emulation): string | undefined {
  const text = Z80_SOURCES.test(source) ? read(source) : undefined;
  if (text === undefined || !isZ80(text, emulation)) return undefined;
  return savedBy(source, text)[0] ?? source.replace(Z80_SOURCES, '.sna');
}

/** The source of a program: the one that writes it, or the one with the same name. */
export function z80Source(program: string, emulation?: Emulation): string | undefined {
  if (!/\.(?:sna|tap)$/i.test(program)) return undefined;
  const folder = path.dirname(program);
  let names: string[];
  try { names = fs.readdirSync(folder).filter((n) => Z80_SOURCES.test(n)); } catch { return undefined; }
  const sources = names.map((n) => path.join(folder, n)).filter((f) => isZ80(read(f) ?? '', emulation));
  const same = (f: string) => path.parse(f).name === path.parse(program).name;
  return sources.find((f) => savedBy(f, read(f)!).some((p) => path.relative(p, program) === ''))
    ?? sources.find((f) => same(f) && !savedBy(f, read(f)!).length);
}

/** Runs it on one source, in its folder. Node is that of VS Code or of the MCP server. */
export function assemble(source: string, program: string, model: string | undefined, signal: AbortSignal, write: (text: string) => void): Promise<{ code: number | undefined; output: string }> {
  const text = read(source) ?? '';
  const folder = path.dirname(source);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 're-z80-'));
  const files = [source];
  // It writes a program in spite of mistakes, so ours only goes to its place afterwards. What a source writes itself is removed.
  const built = path.join(work, 'built'), lines = path.join(work, 'sld');
  if (!savedBy(source, text).length) {
    const before = path.join(work, 'before.asm'), after = path.join(work, 'after.asm');
    const start = START.exec(text)?.[1] ?? ORG.exec(text)?.[1] ?? '$8000';
    fs.writeFileSync(before, `  DEVICE ${!model || /^(?:16|48)K$/.test(model) ? 'ZXSPECTRUM48' : 'ZXSPECTRUM128'}\n  ORG $8000\n`);
    fs.writeFileSync(after, `  ${/\.tap$/i.test(program) ? 'SAVETAP' : 'SAVESNA'} "${built}",${start}\n`);
    files.unshift(before);
    files.push(after);
  }
  return new Promise<{ code: number | undefined; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [SJASMPLUS, '--nologo', '--msg=war', '--color=off', '--fullpath=rel', '--cleanonerror', `--sld=${lines}`, ...files],
      { cwd: folder, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'], signal });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (d: string) => { output += d; write(d); });
    child.on('error', (e) => { if (!signal.aborted) reject(e); });
    child.on('close', (code) => resolve({ code: signal.aborted ? undefined : code ?? 1, output }));
  }).then((result) => {
    if (result.code !== 0) return result;
    if (files.length > 1) fs.copyFileSync(built, program);
    fs.copyFileSync(lines, program.replace(/\.[^.]*$/, '.sld'));
    return result;
  }).finally(() => fs.rmSync(work, { recursive: true, force: true }));
}
