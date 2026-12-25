// retro.json in the folder of a program: which computer it needs. Schema: schemas/retro.schema.json.
import * as fs from 'fs';
import * as path from 'path';
import type { Emulation } from './core/libretro/machines';
import { t } from './l10n';

export const MANIFEST = 'retro.json';

export interface Manifest extends Emulation {
  /** absolute */
  program?: string;
  /** absolute */
  symbols?: string;
}

interface Property { type?: string; enum?: (string | number)[] }
let known: Record<string, Property> | undefined;
/** The schema that VS Code uses for suggestions is also the one that decides here. */
const properties = () => (known ??= (JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'schemas', 'retro.schema.json'), 'utf8')) as { properties: Record<string, Property> }).properties);

/** The manifest of this folder; undefined if there is none. */
export function readManifest(folder: string): Manifest | undefined {
  const file = path.join(folder, MANIFEST);
  if (!fs.existsSync(file)) return undefined;
  const fail = (why: string) => new Error(`${file}: ${why}`);
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) { throw fail((e as Error).message); }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw fail(t('An object is expected.'));
  for (const [name, value] of Object.entries(data)) {
    if (!Object.hasOwn(properties(), name)) throw fail(t('Unknown entry "{0}". Possible: {1}', name, Object.keys(properties()).filter((k) => k[0] !== '$').join(', ')));
    const p = properties()[name];
    if (p.enum && !p.enum.includes(value as string)) throw fail(t('"{0}" can be: {1}', name, p.enum.join(', ')));
    if (p.type && typeof value !== p.type) throw fail(t('"{0}" has to be text.', name));
  }
  const m = data as Manifest;
  if ((m.columns === 80 || m.columns === 'both') && m.machine === 'c64') throw fail(t('80 columns need the C128.'));
  const { machine, video, sid, ramExpansion, columns, joystick } = m;
  const near = (f?: string) => f && path.resolve(folder, f);
  return { machine, video, sid, ramExpansion, columns, joystick, program: near(m.program), symbols: near(m.symbols) };
}

/** What to start: the program itself, or the one that a retro.json names; with the manifest next to it. */
export function resolveProgram(file: string): { program: string; manifest?: Manifest } {
  const manifest = readManifest(path.dirname(file));
  if (path.basename(file) !== MANIFEST) {
    // symbols belong to the program of the manifest, not to every program in the folder
    return { program: file, manifest: manifest?.program && path.relative(manifest.program, file) !== '' ? { ...manifest, symbols: undefined } : manifest };
  }
  if (!manifest?.program) throw new Error(t('{0} does not name a program.', file));
  return { program: manifest.program, manifest };
}

/** The built program for a source file: from the manifest, otherwise the one with the same name. */
export function programFor(file: string): string | undefined {
  if (/\.(prg|d64|crt)$/i.test(file)) return file;
  const program = readManifest(path.dirname(file))?.program;
  if (program || path.basename(file) === MANIFEST) return program;
  const prg = file.replace(/\.[^./\\]+$/, '.prg');
  return prg !== file && fs.existsSync(prg) ? prg : undefined;
}
