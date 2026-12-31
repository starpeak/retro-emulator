import * as vscode from 'vscode';
import { familyOf, type MachineKind } from './core/libretro/machines';
import { t } from './l10n';
import { coresFor, missingPack, packId } from './packs';

/** Asks first. false: the core is still missing. asked: the user has just clicked on a button for it. */
export async function installPack(machine: MachineKind, asked = false): Promise<boolean> {
  const install = t('Install');
  if (!asked && await vscode.window.showInformationMessage(missingPack(machine), { modal: true }, install) !== install) return false;
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: t('Installing the extension …') },
    () => vscode.commands.executeCommand('workbench.extensions.installExtension', packId(familyOf(machine))));
  return coresFor(machine) !== undefined;
}
