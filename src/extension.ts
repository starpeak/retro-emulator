import * as vscode from 'vscode';
import { registerAmigaHover } from './amigaHover';
import { registerDebugger } from './debug/register';
import { AMIGA_FILES, COMPUTERS, machineName, VICE_FILES } from './core/libretro/machines';
import { EmulatorPanel } from './panel/EmulatorPanel';
import { setBundle, t } from './l10n';
import { MANIFEST, programFor } from './manifest';
import { registerTests } from './test/explorer';
import { registerToolchain } from './toolchainCommand';
import type { WebviewState } from './panel/messages';

const PROGRAMS = [...VICE_FILES, ...AMIGA_FILES];

export function activate(context: vscode.ExtensionContext): void {
  setBundle(vscode.l10n.bundle);
  const uri = context.extensionUri;
  registerDebugger(context);
  registerTests(context);
  registerToolchain(context);
  context.subscriptions.push(...registerAmigaHover(context));
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer(EmulatorPanel.viewType, {
      deserializeWebviewPanel: (panel, state: WebviewState | undefined) => EmulatorPanel.restore(panel, uri, state),
    }),
    vscode.commands.registerCommand('retroEmulator.open', () => {
      EmulatorPanel.show(uri);
    }),
    vscode.commands.registerCommand('retroEmulator.boot', async () => {
      const items = COMPUTERS.map((computer) => ({ label: machineName(computer), description: computer.ramExpansion ? `+${computer.ramExpansion} KB` : undefined, computer }));
      const picked = await vscode.window.showQuickPick(items, { placeHolder: t('Which computer?') });
      if (picked) EmulatorPanel.show(uri).boot(picked.computer);
    }),
    vscode.commands.registerCommand('retroEmulator.run', async (file?: vscode.Uri) => {
      if (!(file instanceof vscode.Uri)) {
        const picked = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { [t('Commodore programs')]: [...PROGRAMS, 'exe'], [t('All files')]: ['*'] } });
        if (!picked) return;
        file = picked[0];
      }
      // From a source file such as demo.bas: the program that was built from it.
      if (file.scheme === 'file' && !PROGRAMS.includes(file.path.split('.').at(-1)!.toLowerCase()) && !file.path.endsWith(`/${MANIFEST}`)) {
        const program = programFor(file.fsPath);
        if (!program) throw new Error(t('There is no built program for {0}.', vscode.workspace.asRelativePath(file)));
        file = vscode.Uri.file(program);
      }
      await EmulatorPanel.show(uri).load(file);
    }),
    vscode.commands.registerCommand('retroEmulator.fullscreen', () => EmulatorPanel.show(uri).toggleFullscreen()),
    vscode.commands.registerCommand('retroEmulator.reset', () => {
      EmulatorPanel.active?.post({ type: 'reset' });
    })
  );
}

export function deactivate(): void {}
