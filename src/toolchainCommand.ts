// "Install Amiga Tools": asks, installs and puts the programs into the PATH of the terminals.
import * as vscode from 'vscode';
import { t } from './l10n';
import { HOMEPAGE, install, installedBin, PACKAGES, RELEASE_PAGE, VERSION } from './toolchain';

export function registerToolchain(context: vscode.ExtensionContext): void {
  const storage = context.globalStorageUri.fsPath;
  const setPath = () => {
    const variables = context.environmentVariableCollection;
    const bin = installedBin(storage);
    variables.clear();
    if (!bin) return;
    variables.description = t('Assembler and C compiler for the Amiga');
    // Behind what the user has installed. With shell integration once more, because login shells build PATH anew.
    variables.append('PATH', `:${bin}`, { applyAtProcessCreation: true, applyAtShellIntegration: true });
  };
  setPath();
  let running = false;

  context.subscriptions.push(vscode.commands.registerCommand('retroEmulator.installAmigaTools', async () => {
    if (running) return;
    const pack = PACKAGES[`${process.platform}-${process.arch}`];
    const page = t('Open Web Page');
    if (!pack) {
      const message = process.platform === 'win32' ? t('For Windows there is an installer on the web page of the project.') : t('There is no ready-made package for this computer ({0}).', `${process.platform}-${process.arch}`);
      if (await vscode.window.showInformationMessage(message, page) === page) await vscode.env.openExternal(vscode.Uri.parse(RELEASE_PAGE));
      return;
    }
    const again = installedBin(storage) !== undefined;
    const go = again ? t('Install Again') : t('Install');
    const answer = await vscode.window.showInformationMessage(
      again ? t('The Amiga tools {0} are already installed.', VERSION) : t('Install assembler and C compiler for the Amiga?'),
      { modal: true, detail: t('vasm, vlink and gcc {0} from {1}, download {2} MB. They are only available in the terminals of VS Code. Each program has its own license; vasm must not be used for training AI.', VERSION, HOMEPAGE, Math.round(pack.size / 1e6)) },
      go, page
    );
    if (answer === page) await vscode.env.openExternal(vscode.Uri.parse(RELEASE_PAGE));
    if (answer !== go) return;
    running = true;
    try {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: t('Installing the Amiga tools'), cancellable: true }, async (progress, token) => {
        const abort = new AbortController();
        token.onCancellationRequested(() => abort.abort());
        let shown = 0;
        await install(storage, pack, abort.signal, (part) => {
          const percent = Math.floor(part * 100);
          if (percent === shown) return;
          progress.report({ increment: percent - shown, message: percent < 100 ? `${percent} %` : t('unpacking') });
          shown = percent;
        }).catch((e) => { if (!abort.signal.aborted) throw e; });
        if (abort.signal.aborted) return;
        setPath();
        const terminal = t('New Terminal');
        void vscode.window.showInformationMessage(t('The Amiga tools are installed. New terminals know vasmm68k_mot and m68k-amigaos-gcc.'), terminal)
          .then((x) => { if (x === terminal) vscode.window.createTerminal().show(); });
      });
    } catch (e) {
      void vscode.window.showErrorMessage(`Retro Emulator: ${(e as Error).message}`);
    } finally {
      running = false;
    }
  }));
}
