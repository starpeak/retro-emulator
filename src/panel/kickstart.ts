// The setting with the folder of the Kickstart ROMs.
import * as os from 'os';
import * as vscode from 'vscode';
import type { Computer } from '../core/libretro/machines';
import { findKickstart } from '../kickstart';
import { t } from '../l10n';

const folder = (): string | undefined => vscode.workspace.getConfiguration('retroEmulator').get<string>('kickstartFolder')?.trim().replace(/^~(?=[/\\]|$)/, os.homedir()) || undefined;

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

/** For test runs in a process of their own. */
export const kickstartEnvironment = (): Record<string, string> => { const f = folder(); return f ? { RETRO_EMULATOR_KICKSTARTS: f } : {}; };
