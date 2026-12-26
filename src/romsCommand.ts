// "Install Commodore ROMs": asks where from. Also offered when a computer needs them.
import * as vscode from 'vscode';
import type { MachineKind } from './core/libretro/machines';
import { t } from './l10n';
import { copyRoms, downloadRoms, romFolder, romsFor, ROMS, TOTAL_SIZE, VICE_PAGE } from './roms';

let asking: Promise<void> | undefined;

/** Returns whether the machine can start now. */
export async function installRoms(machine: MachineKind = 'c64'): Promise<boolean> {
  await (asking ??= ask().catch((e: Error) => { void vscode.window.showErrorMessage(`Retro Emulator: ${e.message}`); }).finally(() => { asking = undefined; }));
  return romsFor(machine) !== undefined;
}

async function ask(): Promise<void> {
  const [download, choose] = [t('Download'), t('Choose Folder …')];
  const answer = await vscode.window.showInformationMessage(t('Install the ROMs of the Commodore computers?'), {
    modal: true,
    detail: t('C64, C128, VIC-20, C16, Plus/4 and PET do not start without them. They are under the copyright of Commodore and its successors and therefore not part of this extension; install them only if you may use them.\n\nDownload: {0} KB from {1}, the official mirror of the emulator VICE.\nFolder: for example that of an installed VICE.\n\nThey come to {2}.', Math.round(TOTAL_SIZE / 1024), VICE_PAGE, romFolder()),
  }, download, choose);
  if (answer === download) await fetchAll();
  else if (answer === choose) await fromFolder();
}

function fetchAll(): Thenable<void> {
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: t('Installing the Commodore ROMs'), cancellable: true }, async (progress, token) => {
    const abort = new AbortController();
    token.onCancellationRequested(() => abort.abort());
    let shown = 0;
    try {
      await downloadRoms(abort.signal, (part) => { progress.report({ increment: part * 100 - shown }); shown = part * 100; });
    } catch (e) {
      if (!abort.signal.aborted) throw e;
    }
  });
}

async function fromFolder(): Promise<void> {
  const picked = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, title: t('Folder with the Commodore ROMs'), openLabel: t('Use this folder') });
  if (!picked) return;
  const missing = await copyRoms(picked[0].fsPath);
  const total = Object.keys(ROMS).length;
  if (missing.length === total) void vscode.window.showWarningMessage(t('Retro Emulator: there are no known Commodore ROMs in this folder.'));
  else if (missing.length) void vscode.window.showWarningMessage(t('Retro Emulator: {0} of {1} ROMs are installed. Missing: {2}', total - missing.length, total, missing.join(', ')));
}
