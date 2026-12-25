// Kickstart ROMs of the user for the Amiga. We do not ship any; without one AROS starts, the free replacement in the core.
import * as fs from 'fs';
import * as path from 'path';
import { modelOf, type Computer } from './core/libretro/machines';

/** Versions that fit a model, best first. */
const VERSIONS: Record<string, string[]> = {
  A500: ['34.5', '33.180'], A2000: ['34.5', '33.180', '37.175', '40.63'], 'A500+': ['37.175', '40.63'], A600: ['37.350', '37.300', '37.299', '40.63'],
  A1200: ['40.68', '39.106'], A4000: ['40.68', '40.70', '39.106'],
};
const SIZES = [256 * 1024, 512 * 1024];
/** What the versions were sold as. */
const RELEASES: [RegExp, string][] = [[/^33\./, '1.2'], [/^34\./, '1.3'], [/^37\.175/, '2.04'], [/^37\./, '2.05'], [/^39\./, '3.0'], [/^40\./, '3.1']];

/** "40.68", undefined if this is no Kickstart. The ROM names its version at offset 12. */
export function kickstartVersion(data: Uint8Array): string | undefined {
  if (!SIZES.includes(data.length) || data[0] !== 0x11) return undefined;
  const v = new DataView(data.buffer, data.byteOffset);
  return `${v.getUint16(12)}.${v.getUint16(14)}`;
}

/** "3.1 (40.68)" */
export function kickstartName(data: Uint8Array): string {
  const version = kickstartVersion(data);
  const release = RELEASES.find(([v]) => v.test(version ?? ''))?.[1];
  return release ? `${release} (${version})` : version ?? '?';
}

/** All ROMs in a folder. */
export const kickstartsIn = (folder: string): string[] => [...new Set(fs.readdirSync(folder).flatMap((name) => {
  const file = path.join(folder, name);
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || !SIZES.includes(stat.size)) return [];
  const data = new Uint8Array(fs.readFileSync(file));
  return kickstartVersion(data) ? [kickstartName(data)] : [];
}))].sort();

/** The ROM for this computer from a folder, however the file is called; ready for LibretroOptions.system. */
export function findKickstart(folder: string | undefined, computer: Computer): Record<string, Uint8Array> | undefined {
  const model = computer.machine === 'amiga' ? modelOf(computer)! : undefined;
  if (!folder || !model) return undefined;
  const found = fs.readdirSync(folder, { withFileTypes: true }).flatMap(({ name }) => {
    const file = path.join(folder, name);
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || !SIZES.includes(stat.size)) return [];
    const data = new Uint8Array(fs.readFileSync(file));
    const rank = VERSIONS[model].indexOf(kickstartVersion(data) ?? '');
    // The ROMs of A1200 and A4000 have the same version but do not fit the other one; only the name tells.
    const other = /4000/.test(name) !== (model === 'A4000') && (model === 'A1200' || model === 'A4000');
    return rank < 0 ? [] : [{ data, rank: rank + (other ? 100 : 0) }];
  }).filter(({ rank }) => rank < 100 || model === 'A4000').sort((a, b) => a.rank - b.rank);
  return found.length ? { 'kickstart.rom': found[0].data } : undefined;
}
