// "Install Commodore ROMs" and "Install Atari ROMs": ask where from. The former is also offered when a computer needs them.
import * as vscode from 'vscode';
import type { MachineKind } from './core/libretro/machines';
import { t } from './l10n';
import { ATARI_PACKAGE, ATARI_PAGE, atariRoms, copyAtariRoms, copyRoms, downloadAtariRoms, downloadRoms, removeAtariRoms, romFolder, romsFor, ROMS, TOTAL_SIZE, VICE_PAGE } from './roms';

let asking: Promise<boolean> | undefined;

/** Returns whether the machine can start now. */
export async function installRoms(machine: MachineKind = 'c64'): Promise<boolean> {
  await changeRoms();
  return romsFor(machine) !== undefined;
}

/** Returns whether something was installed. */
export const changeRoms = (): Promise<boolean> =>
  (asking ??= ask().catch((e: Error) => { void vscode.window.showErrorMessage(`Retro Emulator: ${e.message}`); return false; }).finally(() => { asking = undefined; }));

async function ask(): Promise<boolean> {
  const [download, choose] = [t('Download'), t('Choose Folder …')];
  const answer = await vscode.window.showInformationMessage(t('Install the ROMs of the Commodore computers?'), {
    modal: true,
    detail: t('C64, C128, VIC-20, C16, Plus/4 and PET do not start without them. They are under the copyright of Commodore and its successors and therefore not part of this extension; install them only if you may use them.\n\nDownload: {0} KB from {1}, the official mirror of the emulator VICE.\nFolder: for example that of an installed VICE.\n\nThey come to {2}.', Math.round(TOTAL_SIZE / 1024), VICE_PAGE, romFolder()),
  }, download, choose);
  if (answer === download) return fetching(t('Installing the Commodore ROMs'), downloadRoms);
  return answer === choose && fromFolder();
}

/** Returns whether it was not cancelled. */
function fetching(title: string, download: (signal: AbortSignal, progress: (part: number) => void) => Promise<void>): Thenable<boolean> {
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true }, async (progress, token) => {
    const abort = new AbortController();
    token.onCancellationRequested(() => abort.abort());
    let shown = 0;
    try {
      await download(abort.signal, (part) => { progress.report({ increment: part * 100 - shown }); shown = part * 100; });
      return true;
    } catch (e) {
      if (!abort.signal.aborted) throw e;
      return false;
    }
  });
}

async function fromFolder(): Promise<boolean> {
  const picked = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, title: t('Folder with the Commodore ROMs'), openLabel: t('Use this folder') });
  if (!picked) return false;
  const missing = await copyRoms(picked[0].fsPath);
  const total = Object.keys(ROMS).length;
  if (missing.length === total) void vscode.window.showWarningMessage(t('Retro Emulator: there are no known Commodore ROMs in this folder.'));
  else if (missing.length) void vscode.window.showWarningMessage(t('Retro Emulator: {0} of {1} ROMs are installed. Missing: {2}', total - missing.length, total, missing.join(', ')));
  return missing.length < total;
}

/** The Atari starts without them, so nothing asks for them by itself. Returns whether something changed. */
export async function installAtariRoms(): Promise<boolean> {
  const [download, choose, remove] = [t('Download'), t('Choose Folder …'), t('Remove')];
  const installed = Object.keys(atariRoms());
  const answer = await vscode.window.showInformationMessage(t('Install the original ROMs of the Atari computers?'), {
    modal: true,
    detail: [
      t('The Atari starts without them, with the free AltirraOS and Altirra BASIC. Some old programs need the originals. They are under the copyright of Atari and its successors and therefore not part of this extension; install them only if you may use them.\n\nDownload: {0} KB from {1}, a page of the emulator Atari800. It is the freeware PC Xformer 2.5, which contains the operating systems of the 800 and the 800XL and Atari BASIC.\nFolder: other versions are recognised, too.\n\nThey come to {2}.', Math.round(ATARI_PACKAGE.size / 1024), ATARI_PAGE, romFolder()),
      ...(installed.length ? [t('Installed: {0}. "Remove" brings back the free ones.', installed.join(', '))] : []),
    ].join('\n\n'),
  }, download, choose, ...(installed.length ? [remove] : []));
  if (answer === download) {
    if (!await fetching(t('Installing the Atari ROMs'), downloadAtariRoms)) return false;
  } else if (answer === choose) {
    const picked = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, title: t('Folder with the Atari ROMs'), openLabel: t('Use this folder') });
    if (!picked) return false;
    if (!(await copyAtariRoms(picked[0].fsPath)).length) {
      void vscode.window.showWarningMessage(t('Retro Emulator: there are no known Atari ROMs in this folder.'));
      return false;
    }
  } else if (answer === remove) await removeAtariRoms();
  else return false;
  const names = Object.keys(atariRoms());
  void vscode.window.showInformationMessage(names.length
    ? t('Retro Emulator: Atari ROMs installed: {0}. They are used from the next start of the computer on.', names.join(', '))
    : t('Retro Emulator: the Atari starts with AltirraOS and Altirra BASIC again.'));
  return true;
}
