// The setting with the folder of the Kickstart ROMs.
import * as vscode from 'vscode';
import type { Computer } from '../core/libretro/machines';
import { withHome } from '../customRoms';
import { findKickstart, kickstartName, kickstartsIn } from '../kickstart';
import { t } from '../l10n';

const folder = (): string | undefined => withHome(vscode.workspace.getConfiguration('retroEmulator').get<string>('kickstartFolder') ?? '') || undefined;

/** A wrong folder is worth a warning, but AROS can still start. */
export function kickstartFor(computer: Computer): Record<string, Uint8Array> | undefined {
  if (computer.machine !== 'amiga') return undefined;
  try {
    return findKickstart(folder(), computer);
  } catch (e) {
    void vscode.window.showWarningMessage(t('Retro Emulator: the folder with the Kickstart ROMs cannot be read ({0}). The free AROS starts instead.', (e as Error).message));
    return undefined;
  }
}

/** For the settings in the tab: what runs and where it comes from. */
export const describeKickstart = (system: Record<string, Uint8Array> | undefined): { name?: string; folder?: string } => ({ name: system && kickstartName(Object.values(system)[0]), folder: folder() });

/** Lets the user choose the folder. Returns whether it changed. */
export async function chooseKickstarts(): Promise<boolean> {
  const now = folder();
  const picked = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, title: t('Folder with Kickstart ROMs'), openLabel: t('Use this folder'), defaultUri: now ? vscode.Uri.file(now) : undefined });
  if (!picked) return false;
  const roms = kickstartsIn(picked[0].fsPath);
  if (!roms.length) {
    void vscode.window.showWarningMessage(t('Retro Emulator: there is no Kickstart ROM in this folder (256 or 512 KB, not encrypted).'));
    return false;
  }
  await setFolder(picked[0].fsPath);
  void vscode.window.showInformationMessage(t('Retro Emulator: Kickstart ROMs found: {0}', roms.join(', ')));
  return true;
}

/** undefined: back to AROS */
export async function setFolder(value: string | undefined): Promise<void> {
  await setSetting('kickstartFolder', value);
}

/** Lets the user choose the folder with the autodocs. */
export async function chooseAutodocs(): Promise<void> {
  const picked = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, title: t('Folder with autodocs'), openLabel: t('Use this folder') });
  if (picked) await setSetting('autodocFolder', picked[0].fsPath);
}

export async function setSetting(name: string, value: string | object | undefined): Promise<void> {
  const settings = vscode.workspace.getConfiguration('retroEmulator');
  // A setting of the workspace would win over that of the user.
  const target = settings.inspect(name)?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
  await settings.update(name, value, target);
}

/** For test runs in a process of their own. */
export const kickstartEnvironment = (): Record<string, string> => { const f = folder(); return f ? { RETRO_EMULATOR_KICKSTARTS: f } : {}; };
