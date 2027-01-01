// The cores come in extensions of their own, one for each family of computers (ADR-EMU-0018). They have no code, only cores/ and a
// package.json with "retroEmulator". Found in the folder where VS Code has installed this one, so also from outside of VS Code.
import * as fs from 'fs';
import * as path from 'path';
import { familyOf, MACHINES, type MachineKind } from './core/libretro/machines';
import { t } from './l10n';

/** Of the exports of our cores. Goes up when an older pack no longer works with this version, or the other way round. */
export const INTERFACE = 2;
const ROOT = path.resolve(__dirname, '..');

export type Pack = ReturnType<typeof familyOf>;
const NAMES: Record<Pack, string> = { commodore: 'Commodore', amiga: 'Amiga', atari: 'Atari', sinclair: 'Sinclair' };

const own = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { publisher: string; name: string };
/** As the Marketplace calls it. */
export const packId = (pack: Pack): string => `${own.publisher}.${own.name}-${pack}`;
export const packName = (pack: Pack): string => `Retro Emulator: ${NAMES[pack]}`;

const json = (file: string): Record<string, unknown> | undefined => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; } };
const byVersion = (a: number[], b: number[]) => a.map((n, i) => b[i] - n).find((d) => d) ?? 0;

/** The files that belong into it. */
export const coresOf = (pack: Pack): string[] => [...new Set((Object.keys(MACHINES) as MachineKind[]).filter((m) => familyOf(m) === pack).map((m) => MACHINES[m].core))];

/** Newest first. extensions: where VS Code has them; removed ones may stay there until the next start. */
function installed(pack: Pack, extensions: string): string[] {
  const start = `${packId(pack)}-`.toLowerCase();
  const removed = json(path.join(extensions, '.obsolete')) ?? {};
  let names: string[];
  try { names = fs.readdirSync(extensions); } catch { return []; }
  return names
    .filter((n) => n.toLowerCase().startsWith(start) && /^\d+\.\d+\.\d+$/.test(n.slice(start.length)) && !removed[n])
    .sort((a, b) => byVersion(...[a, b].map((n) => n.slice(start.length).split('.').map(Number)) as [number[], number[]]))
    .map((n) => path.join(extensions, n))
    .filter((folder) => (json(path.join(folder, 'package.json'))?.retroEmulator as { interface?: number } | undefined)?.interface === INTERFACE)
    .map((folder) => path.join(folder, 'cores'));
}

/** The folder with the core of a computer: built here, or from its pack. undefined: the pack is missing or does not fit. */
export function coresFor(machine: MachineKind, { root = ROOT, extensions = process.env.RETRO_EMULATOR_PACKS || path.dirname(root) } = {}): string | undefined {
  const file = `${MACHINES[machine].core}.js`;
  return [path.join(root, 'media', 'cores'), ...installed(familyOf(machine), extensions)].find((folder) => fs.existsSync(path.join(folder, file)));
}

/** All of them, for what the webview may read. */
export const coreFolders = (): string[] =>
  [...new Set((Object.keys(MACHINES) as MachineKind[]).map((m) => coresFor(m)).filter((f): f is string => f !== undefined))];

export const missingPack = (machine: MachineKind): string => t('The {0} needs the extension "{1}" ({2}).', MACHINES[machine].name, packName(familyOf(machine)), packId(familyOf(machine)));
