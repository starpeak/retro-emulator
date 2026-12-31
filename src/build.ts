// Building a program, with the command from its retro.json or from BASIC in text form: when, how, and reading the messages.
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { dialectOf, isText, programOf, sourceOf, tokenize, type Dialect } from './basic';
import { computerFor, type Emulation } from './core/libretro/machines';
import { MANIFEST, readManifest, resolveProgram } from './manifest';
import { KICKASS } from './toolchain';
import { assemble, z80Source } from './z80';

export const SOURCES = /\.(?:c|cc|cpp|h|hpp|asm|s|i|inc|a|a65|a80|s65|m68k|68k|bas)$/i;
const DEPTH = 4;
/** A fresh checkout writes sources and programs in any order within a few seconds. */
export const CHECKOUT = 10_000;

/** The sources of a folder, also in folders below unless they have a retro.json of their own. */
export function sourcesIn(folder: string, depth = DEPTH): string[] {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(folder, entry.name);
    if (entry.isFile()) return SOURCES.test(entry.name) ? [file] : [];
    if (!entry.isDirectory() || !depth || /^\.|^node_modules$/.test(entry.name) || fs.existsSync(path.join(file, MANIFEST))) return [];
    return sourcesIn(file, depth - 1);
  });
}

export interface Plan {
  folder: string;
  program: string;
  /** shell command from the retro.json */
  command?: string;
  /** a source in BASIC, which we build ourselves */
  dialect?: Dialect;
  /** an assembler that comes with us; its sources can also run commands and write files */
  assembler?: string;
  /** changes if the same sources give another program */
  key: string;
  sources: () => string[];
  /** bin: folder with the Amiga tools */
  run(bin: string | undefined, signal: AbortSignal, write: (text: string) => void): Promise<Result>;
}

/** How to build a program, or the one that a retro.json names; undefined if we do not know. */
export function planFor(file: string, configuration?: string, /** beats the retro.json */ emulation?: Emulation): Plan | undefined {
  const { program, manifest } = resolveProgram(file, configuration);
  const folder = path.dirname(file);
  if (manifest?.build) {
    const command = manifest.build;
    if (!manifest.program || path.relative(manifest.program, program) !== '') return undefined;
    return { folder, program, command, key: command, sources: () => sourcesIn(folder), run: (bin, signal, write) => runBuild(command, folder, bin, signal, write) };
  }
  const machine = { ...manifest, ...emulation };
  const z80 = z80Source(program, machine);
  if (z80) {
    const { model } = machine;
    return { folder: path.dirname(program), program, assembler: 'sjasmplus', key: `sjasmplus ${model ?? ''}`, sources: () => sourcesIn(path.dirname(program)), run: (_, signal, write) => assemble(z80, program, model, signal, write) };
  }
  const source = sourceOf(program);
  if (!source || !fs.existsSync(source)) return undefined;
  const dialect = dialectOf(computerFor(path.basename(program), undefined, { ...manifest, ...emulation }));
  if (!dialect || !isText(fs.readFileSync(source))) return undefined;
  return {
    folder: path.dirname(program), program, dialect, key: `basic ${dialect.version} ${dialect.address}`, sources: () => [source],
    run: async () => {
      const built = tokenize(fs.readFileSync(source, 'utf8'), dialect);
      if (!built.mistakes.length) fs.writeFileSync(program, built.program);
      return { code: built.mistakes.length ? 1 : 0, output: built.mistakes.map((m) => `${path.basename(source)}:${m.line}: error: ${m.message}\n`).join('') };
    },
  };
}

/**
 * The program from a BASIC source next to it, without writing a file: for tests and MCP server. undefined if there is no such
 * source or the program is up to date. variant: it may have been built for another computer.
 */
export function basicInMemory(program: string, configuration: string | undefined, emulation: Emulation = {}): { data: Uint8Array; source: string } | undefined {
  const plan = planFor(program, configuration, emulation);
  if (!plan?.dialect) return undefined;
  const [source] = plan.sources();
  const variant = configuration !== undefined || Object.keys(emulation).length > 0;
  if (!variant && !needsBuild(plan, undefined, new Set([source]))) return undefined;
  const built = tokenize(fs.readFileSync(source, 'utf8'), plan.dialect);
  if (built.mistakes.length) throw new Error(built.mistakes.map((m) => `${path.basename(source)}:${m.line}: ${m.message}`).join('\n'));
  return { data: built.program, source };
}

/** Which BASIC a source file is written in. */
export function dialectFor(file: string): Dialect | undefined {
  try {
    return dialectOf(computerFor(programOf(path.basename(file)), undefined, readManifest(path.dirname(file))));
  } catch { // a mistake in the retro.json is reported when the program starts
    return undefined;
  }
}

/** last: the key of the last build of this program, if that was us. edited: sources that have certainly changed by hand. */
export function needsBuild({ program, key, sources }: Plan, last: string | undefined, edited: ReadonlySet<string> = new Set()): boolean {
  if (!fs.existsSync(program) || (last !== undefined && last !== key)) return true;
  const built = fs.statSync(program).mtimeMs;
  return sources().some((f) => fs.statSync(f).mtimeMs > built + (last === undefined && !edited.has(f) ? CHECKOUT : 0));
}

export interface Result {
  /** undefined if it was cancelled */
  code: number | undefined;
  output: string;
}

/** One retro.json for all systems: cmd.exe writes $NAME as %NAME%. Only our own variables, anything else may be meant as it is. */
export const forShell = (command: string, windows = process.platform === 'win32'): string => (windows ? command.replace(/\$(?:\{(KICKASS|AMIGA_INCLUDE)\}|(KICKASS|AMIGA_INCLUDE)\b)/g, (_, a, b) => `%${a ?? b}%`) : command);

/** Runs the command in a shell. bin: folder with the Amiga tools, behind what the user has in the PATH. */
export function runBuild(command: string, folder: string, bin: string | undefined, signal: AbortSignal, write: (text: string) => void): Promise<Result> {
  const env: NodeJS.ProcessEnv = { KICKASS, ...process.env };
  if (bin) {
    const name = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    env[name] = [env[name], bin].filter(Boolean).join(path.delimiter);
    env.AMIGA_INCLUDE = path.join(bin, '..', 'm68k-amigaos', 'ndk-include');
  }
  return new Promise((resolve, reject) => {
    const group = process.platform !== 'win32'; // so that cancelling also ends what the shell has started
    // Without input: vasm without a file would wait for it.
    const child = spawn(forShell(command), { cwd: folder, env, shell: true, detached: group, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (d: string) => { output += d; write(d); });
    const stop = () => {
      if (!child.pid) return;
      // Windows has no groups; ending only the shell would leave the compiler running, with our pipes open.
      if (!group) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }).on('error', () => child.kill());
      else try { process.kill(-child.pid); } catch { /* has just ended */ }
    };
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    child.on('error', reject);
    child.on('close', (code) => { signal.removeEventListener('abort', stop); resolve({ code: signal.aborted ? undefined : code ?? 1, output }); });
  });
}

export interface Problem {
  file: string;
  /** from 1 */
  line: number;
  column?: number;
  severity: 'error' | 'warning' | 'note';
  message: string;
}

const FORMATS = [
  // gcc, cc65, ACME: demo.c:5:3: error: …
  /^(?<file>(?:[A-Za-z]:)?[^:\s][^:]*):(?<line>\d+):(?:(?<column>\d+):)? *(?<kind>fatal error|error|warning|note): *(?<message>.+)$/i,
  // vasm: error 2 in line 2 of "a.asm": …
  /^(?<kind>fatal error|error|warning|message) \d+ in line (?<line>\d+) of "(?<file>[^"]+)": *(?<message>.+)$/i,
  // sjasmplus: a.asm(2): error: …
  /^(?<file>[^()]+(?:\([^()]*\)[^()]*)*)\((?<line>\d+)\): (?<kind>error|warning)(?:\[\w+\])?: *(?<message>.+)$/,
  // scripts/asm68k.mjs: a.asm, line 2: …
  /^(?<file>[^,]+), line (?<line>\d+): *(?<message>.+)$/,
  // KickAssembler if there are several: (/x/demo.asm 3:2) Error: …
  /^\s*\((?<file>.+) (?<line>\d+):(?<column>\d+)\) (?<kind>error|warning): *(?<message>.+)$/i,
];

/** The messages of compilers and assemblers that name a line. */
export function problemsIn(output: string, folder: string): Problem[] {
  // KickAssembler in detail, with the place in the next line; brought into the form above.
  const lines = output.replace(/^(Error|Warning): *(.+)\r?\nat line (\d+), column (\d+) in (.+?)\r?$/gm, '($5 $3:$4) $1: $2').split(/\r?\n/);
  const seen = new Set<string>(); // it names the first one twice, once with the full path
  return lines.flatMap((text) => {
    const m = FORMATS.map((f) => f.exec(text)?.groups).find((g) => g);
    if (!m) return [];
    const key = [path.basename(m.file), m.line, m.column, m.message].join('|');
    if (seen.has(key)) return [];
    seen.add(key);
    const kind = (m.kind ?? 'error').toLowerCase();
    return [{
      file: path.resolve(folder, m.file), line: Math.max(1, +m.line), column: m.column ? +m.column : undefined, message: m.message,
      severity: kind.includes('error') ? 'error' as const : kind === 'warning' ? 'warning' as const : 'note' as const,
    }];
  });
}
