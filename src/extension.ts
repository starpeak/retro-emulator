import * as vscode from 'vscode';
import { registerAmigaHover } from './amigaHover';
import { ensureBuilt, registerBuild } from './buildCommand';
import { registerCppIncludes } from './cppIncludes';
import { registerChipViews } from './debug/chipViews';
import { registerSpriteView } from './debug/spriteView';
import { registerDebugger } from './debug/register';
import { AMIGA_FILES, ATARI_FILES, COMPUTERS, CONSOLE_FILES, machineName, SPECTRUM_FILES, VICE_FILES } from './core/libretro/machines';
import { chooseAutodocs, chooseKickstarts } from './panel/kickstart';
import { EmulatorPanel } from './panel/EmulatorPanel';
import { installAtariRoms, installRoms } from './romsCommand';
import { setBundle, t } from './l10n';
import { MANIFEST, programFor } from './manifest';
import { registerLive } from './live/register';
import { registerTests } from './test/explorer';
import { registerToolchain } from './toolchainCommand';
import type { WebviewState } from './panel/messages';

const PROGRAMS = [...VICE_FILES, ...AMIGA_FILES, ...ATARI_FILES, ...Object.keys(CONSOLE_FILES), ...SPECTRUM_FILES];

export function activate(context: vscode.ExtensionContext): void {
  setBundle(vscode.l10n.bundle);
  const uri = context.extensionUri;
  registerBuild(context);
  registerDebugger(context);
  registerChipViews(context);
  registerSpriteView(context);
  registerTests(context);
  registerLive(context);
  registerToolchain(context);
  registerCppIncludes(context);
  context.subscriptions.push(...registerAmigaHover());
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer(EmulatorPanel.viewType, {
      deserializeWebviewPanel: (panel, state: WebviewState | undefined) => EmulatorPanel.restore(panel, uri, state),
    }),
    vscode.commands.registerCommand('retroEmulator.open', () => {
      const opened = EmulatorPanel.active !== undefined;
      const tab = EmulatorPanel.show(uri);
      const name = vscode.workspace.getConfiguration('retroEmulator').get<string>('defaultComputer');
      const computer = COMPUTERS.find((c) => machineName(c) === name);
      if (!opened && computer) tab.boot(computer);
    }),
    // Also links in the descriptions of the settings. The new ROMs are used from the next start on.
    vscode.commands.registerCommand('retroEmulator.chooseKickstartFolder', async () => { await chooseKickstarts(); }),
    vscode.commands.registerCommand('retroEmulator.installRoms', () => installRoms()),
    vscode.commands.registerCommand('retroEmulator.installAtariRoms', () => installAtariRoms().catch((e: Error) => { void vscode.window.showErrorMessage(`Retro Emulator: ${e.message}`); })),
    vscode.commands.registerCommand('retroEmulator.chooseAutodocFolder', chooseAutodocs),
    vscode.commands.registerCommand('retroEmulator.settings', () => vscode.commands.executeCommand('workbench.action.openSettings', 'retroEmulator')),
    vscode.commands.registerCommand('retroEmulator.boot', async () => {
      const items = COMPUTERS.map((computer) => ({ label: machineName(computer), description: computer.ramExpansion ? `+${computer.ramExpansion} KB` : undefined, computer }));
      const picked = await vscode.window.showQuickPick(items, { placeHolder: t('Which computer?') });
      if (picked) EmulatorPanel.show(uri).boot(picked.computer);
    }),
    vscode.commands.registerCommand('retroEmulator.run', async (file?: vscode.Uri) => {
      if (!(file instanceof vscode.Uri)) {
        const picked = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { [t('Programs')]: [...PROGRAMS, 'exe'], [t('All files')]: ['*'] } });
        if (!picked) return;
        file = picked[0];
      }
      // From a source file such as demo.bas: the program that was built from it.
      if (file.scheme === 'file' && !PROGRAMS.includes(file.path.split('.').at(-1)!.toLowerCase()) && !file.path.endsWith(`/${MANIFEST}`)) {
        const program = programFor(file.fsPath);
        if (!program) throw new Error(t('There is no built program for {0}.', vscode.workspace.asRelativePath(file)));
        file = vscode.Uri.file(program);
      }
      if (file.scheme === 'file' && !await ensureBuilt(file.fsPath, EmulatorPanel.choiceFor(file.fsPath))) return;
      await EmulatorPanel.show(uri).load(file);
    }),
    vscode.commands.registerCommand('retroEmulator.fullscreen', () => EmulatorPanel.show(uri).toggleFullscreen()),
    vscode.commands.registerCommand('retroEmulator.reset', () => {
      EmulatorPanel.active?.post({ type: 'reset' });
    })
  );
}

export function deactivate(): void {}
