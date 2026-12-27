// The ROMs of the 8-bit computers and their drives. They are under copyright, so the extension does not contain them; the user
// installs them, by a download from the project of the emulator or from a folder. Every file is known by its checksum, whatever it is
// called. The Commodore computers need all of theirs; for the Atari there are free replacements in the core.
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { crc32 } from 'zlib';
import { machineName, type MachineKind } from './core/libretro/machines';
import { t } from './l10n';
import { fetchTo, fromZip, STORAGE, type Package } from './toolchain';

/** Official mirror of the source of VICE, at revision 46552. */
export const VICE_PAGE = 'https://github.com/VICE-Team/svn-mirror';
const SOURCE = 'https://raw.githubusercontent.com/VICE-Team/svn-mirror/1795d399fb1aab72633e32e611c9069b291bc902/vice/data/';

/** Folder and name as in VICE: size and SHA-256. */
export const ROMS: Readonly<Record<string, readonly [size: number, sha256: string]>> = {
  'C128/basichi-318019-04.bin': [16384, '121b7c7f15f9b72e83f293f8fb3c4686730ee02359cea71d18a72c6f489cd2d7'],
  'C128/basiclo-318018-04.bin': [16384, 'ccb0d516219f12857fef3ae7409fff072e47b9480d7eafb5eea7e0b188c958f5'],
  'C128/chargen-390059-01.bin': [8192, 'f08d8f525b44f5cbb3f5776739fcdff737886e1813f1eb7a20aedb128db1d4a8'],
  'C128/kernal-318020-05.bin': [16384, '64ed21ad31da2840aa90eab70c6ed4731f63268a1b3c5cf85273e28d6cfa6d4d'],
  'C64/basic-901226-01.bin': [8192, '89878cea0a268734696de11c4bae593eaaa506465d2029d619c0e0cbccdfa62d'],
  'C64/chargen-901225-01.bin': [4096, 'fd0d53b8480e86163ac98998976c72cc58d5dd8eb824ed7b829774e74213b420'],
  'C64/chargen-906143-02.bin': [4096, '0f4a5b0f9ec0d86639ba316053e330fdd849692623a41f8de4a420fcd47c55ee'],
  'C64/kernal-251104-04.bin': [8192, '81ad3a08920f2782ab031bb3ae02789d1f5f216c3d24d262e752a2b13e9faf73'],
  'C64/kernal-390852-01.bin': [8192, '0a644f5e7f6ef8cb67b07e7a80f3f9a35584d9b131294c64f6e747a7e5c8a789'],
  'C64/kernal-901227-03.bin': [8192, '83c60d47047d7beab8e5b7bf6f67f80daa088b7a6a27de0d7e016f6484042721'],
  'C64/kernal-901246-01.bin': [8192, 'b2b430a134514af11f3ed64c0929fc5241d8436ba7b12514ec02d1b2cb2fd533'],
  'C64/kernal-906145-02.bin': [8192, '48af48070ec9adda79ae7f65b772c422062eb12e69214a7cf788e6947a3b4117'],
  'DRIVES/dos1001-901887+8-01.bin': [16384, '63884dceaa746524d2579d35b9c07b5d5285e860d9daba8106778e391e20251b'],
  'DRIVES/dos1540-325302+3-01.bin': [16384, 'a966e3ff6fd2db7b8f6d57e4d105c589a92e88a6705201215604ac864cc3c27f'],
  'DRIVES/dos1541-325302-01+901229-05.bin': [16384, 'd1d45afb46fd4e2b48d93ca367b889d75654a3b7acf73044e51f6d880c09369e'],
  'DRIVES/dos1541ii-251968-03.bin': [16384, '326c289c38753323d7e8167897447cf61ef35189d82eb8d75210ece949adda7c'],
  'DRIVES/dos1551-318008-01.bin': [16384, '187554776846349896cca6b1fd23e327606d11046d4ca56c895607d798f7d84f'],
  'DRIVES/dos1570-315090-01.bin': [32768, '948e042a17578446124f8982857e9a77d9de86fd5f8d939ba5785e62faef6870'],
  'DRIVES/dos1571-310654-05.bin': [32768, '1fd73459b54a72a737609a879c283645acc37835de2c121633153db9fac81d45'],
  'DRIVES/dos1571cr-318047-01.bin': [32768, '5ecaa4906147c5f5e0a6a7f64b020b5ba09e50074a32c664b325c5c722f24d67'],
  'DRIVES/dos1581-318045-02.bin': [32768, '8f689277f36be357f5f105e6e606c35c42e73c581cdeec14b58f31850dfbcfcb'],
  'DRIVES/dos2031-901484-03+05.bin': [16384, 'af4e1175ec8afa6853d8d5dfa5af5b7fd3bcacc03c8a67d0e067f020ac0b423c'],
  'DRIVES/dos2040-901468-06+07.bin': [8192, 'b6a05b015b2e9bad4784a148f11b5bf00818dbb6509cab366e3663852e8bc753'],
  'DRIVES/dos3040-901468-11-13.bin': [12288, '168a3044e4bae738dee90d1648d6f601b1b7f04315799f3325a409206b12e8af'],
  'DRIVES/dos4040-901468-14-16.bin': [12288, '7b5c98f884012173e2c4450b7dd5bde45cf5a63920119f1ffc98e6b29371c2e4'],
  'DRIVES/dos9000-300516+7-revC.bin': [16384, '69a6d670caa0db7e50e5902b5c6d07df04dd28a3a6ea5648a097c17db590e3cd'],
  'PET/basic-1.901439-09-05-02-06.bin': [8192, '629b630f695d004b788aa23bcfa4acb84d405d4b22d136c7cf93571dd89ee4a1'],
  'PET/basic-2.901465-01-02.bin': [8192, '5b426b5c50350e5d50c4308a81288bb34f310d7384bcc43c66a0e18716a4cdbe'],
  'PET/basic-4.901465-23-20-21.bin': [12288, '71bb94523f666fc10a2da1b15790620d07ef0ed9696a37922cbea28d8f468025'],
  'PET/characters-1.901447-08.bin': [2048, '697390d9cd7da9e77d71935b0bf71d1181f624e0be802cbfb472803861443340'],
  'PET/characters-2.901447-10.bin': [2048, 'da3374c21d6ea440cef5f338ce3f524e0a1e40dcb1ef64446c695f92c636f1fa'],
  'PET/characters.901640-01.bin': [4096, 'e6a9d1b829ef498c3d69e5c892a06a947a9baf5d4e6f43f60ef814371038a311'],
  'PET/edit-1-n.901439-03.bin': [2048, '86dc50795651de9f99c886ea61bd412f5372fa4940eec7b550a9fa2d2dfffc13'],
  'PET/edit-2-b.901474-01.bin': [2048, '448483549a95c5828ca509081d9f621a569fdcd3fcd9bbacdeef036ea18ea628'],
  'PET/edit-2-n.901447-24.bin': [2048, '5338b1dffebd695f6110c9995e16f7536bb63a909c2a0062b4789de46904ade9'],
  'PET/edit-4-40-b-50Hz.ts.bin': [2048, 'eaf7889580a437869b69b2cf4443d7971645c0e1ebc22199921b4749a07369d1'],
  'PET/edit-4-40-n-50Hz.901498-01.bin': [2048, 'e851f8c61b9ae8d81236e093ba9efbb21576d7eeab4f82435ba3be5e081d8d48'],
  'PET/edit-4-80-b-50Hz.901474-04_.bin': [2048, 'c4863ecf4a61e9c1d1e600b6dcefe4672b386072ef1033f12c0ead814de4ad9c'],
  'PET/edit-4-b-noCRTC.901474-02.bin': [2048, 'd3b7b8fd3405055df62b265e01141464532fd0500b907bb9b9164740b2210bac'],
  'PET/kernal-1.901439-04-07.bin': [4096, '397b8ca539372d6e731ebd426077976c00e714cd140dc00e66b6af7e0fc0b3de'],
  'PET/kernal-2.901465-03.bin': [4096, '056d5e84a6e4f2b5b40a4109f49515c2496a4bf99139a9f59abe486ded5cd03d'],
  'PET/kernal-4.901465-22.bin': [4096, '7cf8678b748bda1ffedee69ea54888feb3f5ec66dca8143375cbdf8c3de4d573'],
  'PET/waterloo-a000.901898-01.bin': [4096, 'a55aace69825d605e89bb177f0b749325418f4c22250d35e53d567cc63919404'],
  'PET/waterloo-b000.901898-02.bin': [4096, 'd815b0d554c4998e9acfe23fc81ea4027e0f422c095d642f3d589bffb0b8fc47'],
  'PET/waterloo-c000.901898-03.bin': [4096, 'f8d2bc9eae09da569983236706139d0a11e1cfc626f701124c92b610d1ebe86e'],
  'PET/waterloo-d000.901898-04.bin': [4096, '11df5991bbbfd2f2b7a708a4327dc3f7593834c48292abfde9f91d0485f21acf'],
  'PET/waterloo-e000.901897-01.bin': [2048, '9d733b7a2938532aabaf614750563f9bf3f76223c584014fe0fec4d5733f7682'],
  'PET/waterloo-f000.901898-05.bin': [4096, 'e0cf60892ffa404e33828ea1175822d196272c88b5a8c1fde12823e886a31f31'],
  'PLUS4/3plus1-317053-01.bin': [16384, '628eb4b01b8701e6fc5bd4b7e9e6573deae47e0b0f8b150b4022596501d5131d'],
  'PLUS4/3plus1-317054-01.bin': [16384, '2e83bfdfd93a2d9e8adfe4bb302869a30eac12015f6b41302c9d1ed3bb83de16'],
  'PLUS4/basic-318006-01.bin': [16384, 'cbf0c4dec44e3e203beaf09690e5c7f859b0eca164e789884161c8cb0e596567'],
  'PLUS4/c2lo-364.bin': [16384, '25271429c27d507d03f1a67e5a50f5d3988b1c5755c519153ecfc857d5aec6ac'],
  'PLUS4/kernal-318004-01.bin': [16384, '8e2cb1db9aa8083bd296a0484bf7580a96934bd9c911cb0b32f33ca4bd6c2884'],
  'PLUS4/kernal-318004-05.bin': [16384, '1f07270c43fc84d1556978e5bb3a6b08aa7b1253f2e46d1a452c89c972ae506b'],
  'PLUS4/kernal-318005-05.bin': [16384, '5c094751e8bbac217726e25e0864769aacb76f606f2ab807e10d420a5209aaf3'],
  'PLUS4/kernal-364.bin': [16384, 'c683d498b2d5feecd64bbb8add548e17f9b62bee80a0baf1f66ecacf712b6092'],
  'SCPU64/scpu64': [65536, '1ca7732d7d61d1e6463e140068c32f34d14b8cc3af98f3af0526a4ee081b5803'],
  'VIC20/basic-901486-01.bin': [8192, '8be2d882e0eeb1c6923a43660236ea69d43ca8a3bd0613b1b6c910601584fbed'],
  'VIC20/chargen-901460-03.bin': [4096, 'bda280726cfe069ca70ef5e2f2d95a29f69d3950c859a12e6979464963fcf502'],
  'VIC20/kernal.901486-06.bin': [8192, '8fc94bd895f488ac0ae1a52abdc32988cd63c777770b89a9d415513098535cc2'],
  'VIC20/kernal.901486-07.bin': [8192, 'ff6d1416b91a71f5240a5bb8adc9fdc1b955374c48322ca47b3e436334f168fb'],
};
export const TOTAL_SIZE = Object.values(ROMS).reduce((sum, [size]) => sum + size, 0);

/** Name in the system folder of Atari800, which takes the best for each model: size and CRC-32, by which it knows them, too. */
export const ATARI_ROMS: Readonly<Record<string, readonly [size: number, crc32: number]>> = {
  'osa-ntsc.rom': [10240, 0xc1b3bb02],
  'osa-pal.rom': [10240, 0x72b3fed4],
  'osb-ntsc.rom': [10240, 0x0e86d61d],
  'atariosb.rom': [10240, 0x3e28a1fe], // that of PC Xformer; Atari800 only knows it by this name
  'xl-bb00r1.rom': [16384, 0x643bcc98],
  'xl-bb01r2.rom': [16384, 0x1f9cd270],
  'xl-bb01r3.rom': [16384, 0x29f133f7],
  'xl-bb01r4.rom': [16384, 0x1eaf4002],
  'xl-bb02r3.rom': [16384, 0x0d477aa1],
  'xl-bb02r3v4.rom': [16384, 0xd425a9cf],
  'xl-cc01r4.rom': [16384, 0x0e000b99],
  'basic-a.rom': [8192, 0x4bec4de2],
  'basic-b.rom': [8192, 0xf0202fb3],
  'basic-c.rom': [8192, 0x7d684184],
};
/** The project of Atari800 passes on the freeware PC Xformer 2.5, because its archive contains the ROMs; it may only be distributed as a whole. */
export const ATARI_PAGE = 'https://sourceforge.net/projects/atari800/files/ROM/';
export const ATARI_PACKAGE: Package = {
  url: 'https://downloads.sourceforge.net/project/atari800/ROM/Original%20XL%20ROM/xf25.zip',
  size: 188_942,
  sha256: '98ae0ad10413dd6f35ed80f5662dba6d790def70c7829046e52012a03b574b8a',
};
const IN_PACKAGE = ['ATARIOSB.ROM', 'ATARIXL.ROM', 'ATARIBAS.ROM'];
const ATARI = 'ATARI';

/** Where VICE looks for the files of a machine, and which it needs from the folders above. */
const FOLDERS: Partial<Record<MachineKind, [folder: string, files: RegExp]>> = {
  c64: ['C64', /^C64\//],
  scpu64: ['SCPU64', /^SCPU64\/|^C64\/chargen/],
  c128: ['C128', /^C128\/|^C64\/(basic-901226-01|kernal-901227-03)/],
  vic20: ['VIC20', /^VIC20\//],
  plus4: ['PLUS4', /^PLUS4\//],
  c16: ['PLUS4', /^PLUS4\//],
  c116: ['PLUS4', /^PLUS4\//],
  pet: ['PET', /^PET\//],
};

/** Tests can name another folder. */
export const romFolder = (): string => process.env.RETRO_EMULATOR_ROMS || path.join(STORAGE, 'roms');

/** Where the core of a machine looks for a file of ROMS or ATARI_ROMS. */
export function systemPath(machine: MachineKind, name: string): string {
  const needs = FOLDERS[machine];
  return needs ? `vice/${name.startsWith('DRIVES/') ? 'DRIVES' : needs[0]}/${path.posix.basename(name)}` : name;
}

/** For LibretroOptions.system; undefined: they are not installed. {}: the machine can do without. */
export function romsFor(machine: MachineKind, folder = romFolder()): Record<string, Uint8Array> | undefined {
  if (machine === 'atari') return atariRoms(folder);
  const needs = FOLDERS[machine];
  if (!needs) return {};
  const roms: Record<string, Uint8Array> = {};
  for (const [name, [size]] of Object.entries(ROMS)) {
    if (!name.startsWith('DRIVES/') && !needs[1].test(name)) continue;
    let data: Uint8Array;
    try { data = new Uint8Array(fs.readFileSync(path.join(folder, name))); } catch { return undefined; }
    if (data.length !== size) return undefined;
    roms[systemPath(machine, name)] = data;
  }
  return roms;
}

export const missingMessage = (machine: MachineKind): string => t('The ROMs of the {0} are not installed. The command "Retro Emulator: Install Commodore ROMs" does that.', machineName({ machine }));

async function put(folder: string, name: string, data: Uint8Array): Promise<void> {
  const file = path.join(folder, name);
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(`${file}.new`, data);
  await fs.promises.rename(`${file}.new`, file); // never half a file under the right name
}

/** progress: part of the download, 0 to 1. */
export async function downloadRoms(signal: AbortSignal, progress: (part: number) => void, folder = romFolder(), source = SOURCE): Promise<void> {
  await fs.promises.mkdir(folder, { recursive: true });
  const work = await fs.promises.mkdtemp(path.join(folder, 'new-'));
  const all = Object.entries(ROMS);
  const waiting = [...all.entries()];
  let done = 0;
  try {
    const worker = async () => {
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        const [i, [name, [size, sha256]]] = next;
        const file = path.join(work, String(i));
        await fetchTo(file, { url: source + name.split('/').map(encodeURIComponent).join('/'), size, sha256 }, signal, () => {});
        progress((done += size) / TOTAL_SIZE);
      }
    };
    const workers = await Promise.allSettled(Array.from({ length: 6 }, () => worker().catch((e) => { waiting.length = 0; throw e; })));
    const failed = workers.find((w) => w.status === 'rejected');
    if (failed) throw failed.reason;
    for (const [i, [name]] of all.entries()) await put(folder, name, await fs.promises.readFile(path.join(work, String(i))));
  } finally {
    await fs.promises.rm(work, { recursive: true, force: true });
  }
}

/** Calls use with every file of one of these sizes in a folder and those in it. */
async function search(from: string, sizes: ReadonlySet<number>, use: (data: Buffer) => Promise<void>, depth = 4): Promise<void> {
  for (const entry of await fs.promises.readdir(from, { withFileTypes: true })) {
    const file = path.join(from, entry.name);
    if (entry.isDirectory()) {
      if (depth) await search(file, sizes, use, depth - 1).catch(() => {}); // not readable: the others may be enough
      continue;
    }
    const stat = await fs.promises.stat(file).catch(() => undefined);
    if (stat?.isFile() && sizes.has(stat.size)) await use(await fs.promises.readFile(file));
  }
}

const sizesOf = (roms: Readonly<Record<string, readonly [size: number, sum: unknown]>>) => new Set(Object.values(roms).map(([size]) => size));

/** From a folder and those in it, for example that of VICE. Returns the names of the files that are still missing. */
export async function copyRoms(from: string, folder = romFolder()): Promise<string[]> {
  const missing = new Set(Object.keys(ROMS).filter((name) => !fs.existsSync(path.join(folder, name))));
  await search(from, sizesOf(ROMS), async (data) => {
    const sum = createHash('sha256').update(data).digest('hex');
    for (const [name, [, sha256]] of Object.entries(ROMS)) {
      if (sha256 === sum && missing.delete(name)) await put(folder, name, data);
    }
  });
  return [...missing];
}

/** The installed ones. */
export function atariRoms(folder = romFolder()): Record<string, Uint8Array> {
  const roms: Record<string, Uint8Array> = {};
  for (const [name, [size]] of Object.entries(ATARI_ROMS)) {
    try {
      const data = new Uint8Array(fs.readFileSync(path.join(folder, ATARI, name)));
      if (data.length === size) roms[name] = data;
    } catch { /* not installed */ }
  }
  return roms;
}

const atariName = (data: Uint8Array): string | undefined => {
  const sum = crc32(data);
  return Object.keys(ATARI_ROMS).find((name) => ATARI_ROMS[name][0] === data.length && ATARI_ROMS[name][1] === sum);
};

/** progress: part of the download, 0 to 1. */
export async function downloadAtariRoms(signal: AbortSignal, progress: (part: number) => void, folder = romFolder(), pack = ATARI_PACKAGE): Promise<void> {
  await fs.promises.mkdir(folder, { recursive: true });
  const work = await fs.promises.mkdtemp(path.join(folder, 'new-'));
  try {
    const file = path.join(work, 'package');
    await fetchTo(file, pack, signal, progress);
    const zip = await fs.promises.readFile(file);
    const found = IN_PACKAGE.map((name) => {
      const data = fromZip(zip, name);
      const known = data && atariName(data);
      if (!known) throw new Error(t('The package does not contain the expected files.'));
      return [known, data] as const;
    });
    for (const [name, data] of found) await put(folder, `${ATARI}/${name}`, data);
  } finally {
    await fs.promises.rm(work, { recursive: true, force: true });
  }
}

/** From a folder and those in it. Returns the names of those it found. */
export async function copyAtariRoms(from: string, folder = romFolder()): Promise<string[]> {
  const found = new Set<string>();
  await search(from, sizesOf(ATARI_ROMS), async (data) => {
    const name = atariName(data);
    if (!name || found.has(name)) return;
    found.add(name);
    await put(folder, `${ATARI}/${name}`, data);
  });
  return [...found];
}

/** Back to the free replacements. Leaves files alone that are not from here. */
export async function removeAtariRoms(folder = romFolder()): Promise<void> {
  for (const name of Object.keys(ATARI_ROMS)) await fs.promises.rm(path.join(folder, ATARI, name), { force: true });
}
