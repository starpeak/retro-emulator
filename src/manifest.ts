// retro.json in the folder of a program: which computer it needs. Schema: schemas/retro.schema.json.
import * as fs from 'fs';
import * as path from 'path';
import { AMIGA_ENTRIES, MACHINES, modelOf, type Emulation } from './core/libretro/machines';
import { isExecutableFile } from './debug/hunks';
import { t } from './l10n';

export const MANIFEST = 'retro.json';

export interface Manifest extends Emulation {
  /** absolute */
  program?: string;
  /** absolute */
  symbols?: string;
  /** the chosen variant and all there are, in their order; empty if the manifest has none */
  configuration?: string;
  configurations: string[];
}
type Entries = Omit<Manifest, 'configuration' | 'configurations'> & { configurations?: Record<string, Entries> };

interface Property { type?: string; enum?: (string | number)[] }
let known: Record<string, Property> | undefined;
/** The schema that VS Code uses for suggestions is also the one that decides here. */
const properties = () => (known ??= (JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'schemas', 'retro.schema.json'), 'utf8')) as { properties: Record<string, Property> }).properties);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The manifest of this folder; undefined if there is none. configuration: one of its variants, otherwise the first one. */
export function readManifest(folder: string, configuration?: string): Manifest | undefined {
  const file = path.join(folder, MANIFEST);
  if (!fs.existsSync(file)) return undefined;
  const fail = (why: string) => new Error(`${file}: ${why}`);
  let data: unknown;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) { throw fail((e as Error).message); }
  checkEntries(data, fail, Object.keys(properties()));
  const { configurations: variants, ...common } = data as Entries;
  const names = Object.keys(variants ?? {});
  if (variants && !names.length) throw fail(t('"{0}" is empty.', 'configurations'));
  // All of them, so that a mistake does not wait until its variant is chosen.
  for (const name of names) {
    const failIn = (why: string) => fail(`${name}: ${why}`);
    checkEntries(variants![name], failIn, Object.keys(properties()).filter((k) => k !== 'configurations' && k[0] !== '$'));
    checkMachine({ ...common, ...variants![name] }, failIn);
  }
  if (!variants) checkMachine(common, fail);
  if (configuration !== undefined && !names.includes(configuration)) throw fail(t('There is no configuration "{0}". Available: {1}', configuration, names.join(', ') || '–'));
  const chosen = configuration ?? names[0];
  const { program, symbols, ...emulation } = { ...common, ...variants?.[chosen] };
  delete (emulation as { $schema?: string }).$schema;
  const near = (f?: string) => f && path.resolve(folder, f);
  return { ...emulation, program: near(program), symbols: near(symbols), configuration: chosen, configurations: names };
}

/** The variants of the manifest in this folder. */
export const configurationsOf = (folder: string): string[] => readManifest(folder)?.configurations ?? [];

function checkEntries(data: unknown, fail: (why: string) => Error, allowed: string[]): void {
  if (!isObject(data)) throw fail(t('An object is expected.'));
  for (const [name, value] of Object.entries(data)) {
    if (!allowed.includes(name)) throw fail(t('Unknown entry "{0}". Possible: {1}', name, allowed.filter((k) => k[0] !== '$').join(', ')));
    const p = properties()[name]; // which models there are depends on the machine: checkMachine
    if (name !== 'model' && p.enum && !p.enum.includes(value as string)) throw fail(t('"{0}" can be: {1}', name, p.enum.join(', ')));
    if ((p.type === 'string' || name === 'model') && typeof value !== 'string') throw fail(t('"{0}" has to be text.', name));
    if (p.type === 'object' && !isObject(value)) throw fail(t('An object is expected.'));
  }
}

/** Entries that this machine does not have. Without a machine the program decides later, so only what fits none is wrong. */
function checkMachine(entries: Emulation, fail: (why: string) => Error): void {
  const { machine, model, video, sid, ramExpansion, columns, joystick } = entries;
  const amiga = AMIGA_ENTRIES.find((name) => entries[name] !== undefined);
  if (!machine) {
    if (model) throw fail(t('"{0}" needs "machine".', 'model'));
    return;
  }
  const info = MACHINES[machine];
  const wrong = (entry: string) => fail(t('"{0}" does not exist for the {1}.', entry, info.name));
  if (model && !info.models) throw wrong('model');
  if (model && !info.models!.includes(model)) throw fail(t('"{0}" can be: {1}', 'model', info.models!.join(', ')));
  if ((columns === 80 || columns === 'both') && machine !== 'c128') throw fail(t('80 columns need the C128.'));
  if (sid && !info.sid) throw wrong('sid');
  if (video && info.fixedVideo) throw wrong('video');
  if (amiga && machine !== 'amiga') throw wrong(amiga);
  if (entries.zorro3Ram && /^680[01]0$/.test(entries.cpu ?? (/^A(500\+?|600|2000)$/.test(modelOf({ machine, model })!) ? '68000' : '68020'))) throw fail(t('"{0}" needs a CPU from 68020 on.', 'zorro3Ram'));
  if (joystick && !info.ports.includes(joystick)) throw wrong(`joystick: ${joystick}`);
  if (ramExpansion && !info.ram?.includes(ramExpansion)) throw wrong(`ramExpansion: ${ramExpansion}`);
}

/** What to start: the program itself, or the one that a retro.json names; with the manifest next to it. */
export function resolveProgram(file: string, configuration?: string): { program: string; manifest?: Manifest } {
  const manifest = readManifest(path.dirname(file), configuration);
  if (path.basename(file) !== MANIFEST) {
    // symbols belong to the program of the manifest, not to every program in the folder
    return { program: file, manifest: manifest?.program && path.relative(manifest.program, file) !== '' ? { ...manifest, symbols: undefined } : manifest };
  }
  if (!manifest?.program) throw new Error(t('{0} does not name a program.', file));
  return { program: manifest.program, manifest };
}

/** The built program for a source file: from the manifest, otherwise the one with the same name. */
export function programFor(file: string, configuration?: string): string | undefined {
  if (/\.(prg|d64|crt|adf)$/i.test(file) || isExecutableFile(file)) return file;
  const program = readManifest(path.dirname(file), configuration)?.program;
  if (program || path.basename(file) === MANIFEST) return program;
  const built = ['.prg', '.adf', '.exe', ''].map((ending) => file.replace(/\.[^./\\]+$/, ending)).filter((f) => f !== file);
  return built.find((f) => fs.existsSync(f) && (/\.(prg|adf)$/.test(f) || isExecutableFile(f)));
}
