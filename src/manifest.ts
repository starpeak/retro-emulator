// retro.json in the folder of a program: which computer it needs. Schema: schemas/retro.schema.json.
import * as fs from 'fs';
import * as path from 'path';
import { programOf } from './basic';
import { canZorro3, CHOICE_KEYS, expansionsOf } from './core/libretro/choices';
import { AMIGA_ENTRIES, MACHINES, MORE_DRIVES, type Emulation, type MachineKind } from './core/libretro/machines';
import { romRoles } from './core/libretro/romRoles';
import { isExecutableFile } from './debug/symbols';
import { t } from './l10n';
import { z80Program } from './z80';

export const MANIFEST = 'retro.json';

export interface Manifest extends Emulation {
  /** absolute */
  program?: string;
  /** absolute */
  symbols?: string;
  /** command that builds the program, run in the folder of the manifest */
  build?: string;
  /** the chosen variant and all there are, in their order; empty if the manifest has none */
  configuration?: string;
  configurations: string[];
}
type Entries = Omit<Manifest, 'configuration' | 'configurations'> & { configurations?: Record<string, Entries> };

interface Property { type?: string; enum?: (string | number)[]; properties?: object }
let known: Record<string, Property> | undefined;
/** The schema that VS Code uses for suggestions is also the one that decides here. */
const properties = () => (known ??= (JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'schemas', 'retro.schema.json'), 'utf8')) as { properties: Record<string, Property> }).properties);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The manifest of this folder; undefined if there is none. configuration: one of its variants, otherwise the first one. */
export function readManifest(folder: string, configuration?: string): Manifest | undefined {
  const file = path.join(folder, MANIFEST);
  return fs.existsSync(file) ? parseManifest(file, fs.readFileSync(file, 'utf8'), configuration) : undefined;
}

function parseManifest(file: string, text: string, configuration?: string): Manifest {
  const folder = path.dirname(file);
  const fail = (why: string) => new Error(`${file}: ${why}`);
  let data: unknown;
  try {
    data = JSON.parse(text);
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
  if (emulation.roms) emulation.roms = Object.fromEntries(Object.entries(emulation.roms).map(([role, f]) => [role, near(f)!]));
  if (emulation.disks) emulation.disks = emulation.disks.map((f) => near(f)!);
  return { ...emulation, program: near(program), symbols: near(symbols), configuration: chosen, configurations: names };
}

/**
 * The text of a manifest with other settings; everything else in it stays. configuration: the variant that gets them, a new
 * one if there is none of this name. from: the variant whose other entries a new one takes over. program: for a new file.
 */
export function changeManifest(text: string | undefined, emulation: Emulation, { configuration, from, program }: { configuration?: string; from?: string; program?: string } = {}): string {
  const { configurations: old, ...data } = (text === undefined ? {} : JSON.parse(text)) as Entries;
  const common = data as Record<string, unknown>;
  let variants = old as Record<string, Record<string, unknown>> | undefined;
  if (configuration !== undefined) {
    variants ??= { [t('Default')]: {} }; // the first one is what was there before
    variants[configuration] ??= Object.fromEntries(Object.entries(variants[from ?? ''] ?? {}).filter(([key]) => !(CHOICE_KEYS as readonly string[]).includes(key)));
  }
  const own = configuration === undefined ? common : variants![configuration];
  for (const key of CHOICE_KEYS) {
    const value = emulation[key];
    if (own === common) {
      if (value === undefined) delete common[key]; else common[key] = value;
    } else if (value === common[key]) delete own[key];
    else if (value !== undefined) own[key] = value;
    else {
      // The others have it from above; this one cannot take it back, so it moves to them.
      for (const other of Object.values(variants!)) if (other !== own && !(key in other)) other[key] = common[key];
      delete common[key];
      delete own[key];
    }
  }
  if (text === undefined && program !== undefined) common.program = program;
  return `${JSON.stringify({ ...common, ...(variants && { configurations: variants }) }, null, indentOf(text))}\n`;
}

const indentOf = (text?: string): string => /^([ \t]+)"/m.exec(text ?? '')?.[1] ?? '  ';

/** Writes settings into the manifest next to a program. A mistake is noticed before the file is touched. */
export function saveManifest(folder: string, emulation: Emulation, options: Parameters<typeof changeManifest>[2]): string {
  const file = path.join(folder, MANIFEST);
  const text = changeManifest(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined, emulation, options);
  parseManifest(file, text, options?.configuration);
  fs.writeFileSync(file, text);
  return file;
}

/**
 * Sets a ROM of the user for a program in the manifest next to it, or removes it. A variant names all of its ROMs, because
 * its list replaces the one above.
 */
export function saveRom(folder: string, role: string, rom: string | undefined, { configuration, machine, program }: { configuration?: string; machine: MachineKind; program: string }): void {
  const file = path.join(folder, MANIFEST);
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
  const data = (text === undefined ? { machine, program } : JSON.parse(text)) as Entries;
  const own = configuration === undefined ? data : data.configurations![configuration];
  const roms = { ...(own.roms ?? data.roms) };
  delete roms[role];
  if (rom !== undefined) {
    const relative = path.relative(folder, rom);
    roms[role] = path.sep === '\\' ? relative.replace(/\\/g, '/') : relative;
  }
  if (Object.keys(roms).length || (own !== data && data.roms)) own.roms = roms; else delete own.roms;
  const { configurations, ...common } = data;
  const changed = `${JSON.stringify({ ...common, ...(configurations && { configurations }) }, null, indentOf(text))}\n`;
  parseManifest(file, changed, configuration);
  fs.writeFileSync(file, changed);
}

/** C is everywhere; only next to a retro.json for the Amiga it is about its system. */
export function isAmiga(file: string): boolean {
  try {
    return readManifest(path.dirname(file))?.machine === 'amiga';
  } catch { // a mistake in the retro.json is reported when the program starts
    return false;
  }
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
    if (name === 'disks' && !(Array.isArray(value) && value.length <= MORE_DRIVES && value.every((d) => typeof d === 'string' && d))) {
      throw fail(t('"{0}" has to be a list of up to {1} files.', name, MORE_DRIVES));
    }
    if (name === 'roms') {
      const roles = Object.keys(p.properties!);
      for (const [role, rom] of Object.entries(value as object)) {
        if (!roles.includes(role)) throw fail(t('Unknown entry "{0}". Possible: {1}', `roms: ${role}`, roles.join(', ')));
        if (typeof rom !== 'string' || !rom) throw fail(t('"{0}" has to be text.', `roms: ${role}`));
      }
    }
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
  if (entries.zorro3Ram && !canZorro3({ ...entries, machine })) throw fail(t('"{0}" needs a CPU from 68020 on.', 'zorro3Ram'));
  if (entries.disks && machine !== 'atari') throw wrong('disks');
  const strange = Object.keys(entries.roms ?? {}).find((role) => !(role in romRoles({ ...entries, machine })));
  if (strange) throw wrong(`roms: ${strange}`);
  if (joystick && !info.ports.includes(joystick)) throw wrong(`joystick: ${joystick}`);
  if (ramExpansion && !expansionsOf({ ...entries, machine })?.includes(ramExpansion)) throw wrong(`ramExpansion: ${ramExpansion}`);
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
  if (/\.(prg|d64|crt|adf|xex|atr|a26|a52|a78|sav|sna|tap)$/i.test(file) || isExecutableFile(file)) return file;
  const manifest = readManifest(path.dirname(file), configuration);
  const { program, machine } = manifest ?? {};
  if (program || path.basename(file) === MANIFEST) return program;
  if (machine === 'atari' && /\.bas$/i.test(file)) return programOf(file, machine);
  const z80 = z80Program(file, manifest);
  if (z80) return z80; // we can build it
  const built = ['.prg', '.xex', '.a26', '.a52', '.a78', '.adf', '.exe', ''].map((ending) => file.replace(/\.[^./\\]+$/, ending)).filter((f) => f !== file);
  return built.find((f) => fs.existsSync(f) && (/\.(prg|xex|a26|a52|a78|adf)$/.test(f) || isExecutableFile(f))) ?? (/\.bas$/i.test(file) ? built[0] : undefined); // BASIC we can build
}
