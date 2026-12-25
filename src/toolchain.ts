// Assembler, C compiler and documentation for the Amiga, installed on request: the packages of AmigaPorts, which contain vasm,
// vlink and gcc, and the autodocs from the NDK that Hyperion publishes on Aminet.
// We do not ship them; vasm in particular may only be passed on unmodified and is not free software.
import { spawn } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { t } from './l10n';

export interface Package {
  url: string;
  sha256: string;
  /** bytes */
  size: number;
}

export const VERSION = '16.2-rc28';
export const HOMEPAGE = 'https://github.com/AmigaPorts/m68k-amigaos-gcc';
export const RELEASE_PAGE = `${HOMEPAGE}/releases/tag/v${VERSION}`;
const download = (platform: string) => `${HOMEPAGE}/releases/download/v${VERSION}/m68k-amigaos-gcc-${VERSION}-${platform}.tar.xz`;

/** By process.platform and process.arch. Windows has an installer of its own instead of an archive. */
export const PACKAGES: Readonly<Record<string, Package>> = {
  'darwin-arm64': { url: download('arm64-darwin'), sha256: '039065066f0ed646ae932e73e2efdee85d568e487a1f1198e4578e3b61b36348', size: 55_210_160 },
  'linux-x64': { url: download('x86_64-linux'), sha256: '2aebb27d4f31ce25b6cbbc2dd82a1184b69898cfa18ea1bce807bd7e352003ea', size: 68_950_260 },
};
/** Native Developer Kit 3.2 R4. Only its autodocs are kept, the includes are in the packages above. */
export const NDK: Package = { url: 'https://aminet.net/dev/misc/NDK3.2.lha', sha256: '96cabd4ad683dced632e147bf86dee0f50dcb1254386216c25c362916a6409bb', size: 8_448_365 };
const REQUIRED = ['vasmm68k_mot', 'm68k-amigaos-gcc'];

/** Not the storage folder of the extension: on macOS its path has a space, and gcc cannot link then. */
export const STORAGE = path.join(os.homedir(), '.retro-emulator');
const homeOf = (storage: string) => path.join(storage, 'amiga-tools');

/** KickAssembler, which the user puts there. */
export const KICKASS = path.join(STORAGE, 'kickassembler', 'KickAss.jar');
export const KICKASS_PAGE = 'http://theweb.dk/KickAssembler';

/** The folder with the programs if this version is installed. */
export function installedBin(storage: string): string | undefined {
  const bin = path.join(homeOf(storage), VERSION, 'bin');
  return REQUIRED.every((name) => fs.existsSync(path.join(bin, name))) ? bin : undefined;
}

/** The folder with the autodocs of the system if they are installed. */
export function installedAutodocs(storage: string): string | undefined {
  const folder = path.join(homeOf(storage), 'ndk-3.2', 'Autodocs');
  return fs.existsSync(path.join(folder, 'exec.doc')) ? folder : undefined;
}

type Progress = (part: number) => void;

/** Downloads an archive and calls use with it and an empty folder; nothing of both is left afterwards. */
async function withArchive<T>(storage: string, pack: Package, signal: AbortSignal, progress: Progress, use: (archive: string, unpacked: string, home: string) => Promise<T>): Promise<T> {
  const home = homeOf(storage);
  await fs.promises.mkdir(home, { recursive: true });
  const work = await fs.promises.mkdtemp(path.join(home, 'new-'));
  try {
    const archive = path.join(work, 'package');
    await fetchTo(archive, pack, signal, progress);
    const unpacked = path.join(work, 'unpacked');
    await fs.promises.mkdir(unpacked);
    return await use(archive, unpacked, home);
  } finally {
    await fs.promises.rm(work, { recursive: true, force: true });
  }
}

/** Needs the tools, because they contain the program to unpack it. */
export function installAutodocs(storage: string, pack: Package, signal: AbortSignal, progress: Progress): Promise<string> {
  return withArchive(storage, pack, signal, progress, async (archive, unpacked, home) => {
    const bin = installedBin(storage);
    if (!bin) throw new Error(t('The package does not contain the expected programs.'));
    await run(path.join(bin, 'lha'), [`xqw=${unpacked}`, archive, 'Autodocs/*.doc'], signal);
    if (!fs.existsSync(path.join(unpacked, 'Autodocs', 'exec.doc'))) throw new Error(t('The package does not contain the expected files.'));
    const target = path.join(home, 'ndk-3.2');
    await fs.promises.rm(target, { recursive: true, force: true });
    await fs.promises.rename(unpacked, target);
    return path.join(target, 'Autodocs');
  });
}

/** Returns the folder with the programs. progress: part of the download, 0 to 1. */
export function install(storage: string, pack: Package, signal: AbortSignal, progress: Progress): Promise<string> {
  return withArchive(storage, pack, signal, progress, async (archive, unpacked, home) => {
    await run('tar', ['-xf', archive, '-C', unpacked], signal);
    const [top, ...others] = await fs.promises.readdir(unpacked);
    const complete = top && !others.length && REQUIRED.every((name) => fs.existsSync(path.join(unpacked, top, 'bin', name)));
    if (!complete) throw new Error(t('The package does not contain the expected programs.'));
    const target = path.join(home, VERSION);
    await fs.promises.rm(target, { recursive: true, force: true }); // an incomplete one, see installedBin
    await fs.promises.rename(path.join(unpacked, top), target);
    return path.join(target, 'bin');
  });
}

async function fetchTo(file: string, { url, sha256, size }: Package, signal: AbortSignal, progress: Progress): Promise<void> {
  const failed = (why: string) => new Error(t('Download failed: {0}', why));
  const hash = createHash('sha256');
  const out = await fs.promises.open(file, 'w');
  try {
    const response = await fetch(url, { signal });
    if (!response.ok || !response.body) throw failed(`HTTP ${response.status}`);
    let done = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      hash.update(chunk);
      await out.writeFile(chunk);
      progress(Math.min(1, (done += chunk.length) / size));
    }
  } catch (e) {
    signal.throwIfAborted();
    const { cause, message } = e as Error; // fetch only says "fetch failed"
    throw cause instanceof Error ? failed(cause.message) : e instanceof TypeError ? failed(message) : e;
  } finally {
    await out.close();
  }
  if (hash.digest('hex') !== sha256) throw new Error(t('The downloaded file is not the expected one (wrong checksum). Nothing was installed.'));
}

function run(command: string, args: string[], signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { signal, stdio: ['ignore', 'ignore', 'pipe'] });
    let errors = '';
    child.stderr.on('data', (d) => { errors = (errors + d).slice(-500); });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(t('Unpacking failed: {0}', errors.trim() || `${command}: ${code}`)))));
  });
}
