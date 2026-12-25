// "Install Amiga Tools": asks, installs and puts the programs into the PATH of the terminals. "Install KickAssembler".
import * as path from 'path';
import * as vscode from 'vscode';
import { t } from './l10n';
import { hasJava, HOMEPAGE, install, installAutodocs, installedAutodocs, installedBin, installKickAss, KICKASS, KICKASS_PACKAGE, KICKASS_PAGE, NDK, PACKAGES, RELEASE_PAGE, STORAGE, VERSION } from './toolchain';

const JAVA_PAGE = 'https://adoptium.net';

async function installKickAssembler(): Promise<void> {
  const [go, page] = [t('Install'), t('Open Web Page')];
  const answer = await vscode.window.showInformationMessage(t('Install KickAssembler?'),
    { modal: true, detail: t('Assembler for the 6502 by Mads Nielsen, download {0} MB from {1}. It comes to {2} and needs Java.', (KICKASS_PACKAGE.size / 1e6).toFixed(1), KICKASS_PAGE, KICKASS) }, go, page);
  if (answer === page) await vscode.env.openExternal(vscode.Uri.parse(KICKASS_PAGE));
  if (answer !== go) return;
  try {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: t('Installing KickAssembler'), cancellable: true }, async (_, token) => {
      const abort = new AbortController();
      token.onCancellationRequested(() => abort.abort());
      try {
        await installKickAss(STORAGE, KICKASS_PACKAGE, abort.signal, () => {});
      } catch (e) {
        if (!abort.signal.aborted) throw e;
      }
      if (abort.signal.aborted) return;
      if (await hasJava()) return void vscode.window.showInformationMessage(t('KickAssembler is installed. "build" in the retro.json finds it as $KICKASS.'));
      void vscode.window.showWarningMessage(t('KickAssembler is installed, but Java is missing.'), page)
        .then((x) => { if (x === page) void vscode.env.openExternal(vscode.Uri.parse(JAVA_PAGE)); });
    });
  } catch (e) {
    const x = await vscode.window.showErrorMessage(`Retro Emulator: ${(e as Error).message}`, page);
    if (x === page) await vscode.env.openExternal(vscode.Uri.parse(KICKASS_PAGE));
  }
}

export function registerToolchain(context: vscode.ExtensionContext): void {
  let installing: Promise<void> | undefined;
  context.subscriptions.push(vscode.commands.registerCommand('retroEmulator.installKickAssembler', () => (installing ??= installKickAssembler().finally(() => { installing = undefined; }))));
  const setPath = () => {
    const variables = context.environmentVariableCollection;
    const bin = installedBin(STORAGE);
    variables.clear();
    if (!bin) return;
    variables.description = t('Assembler and C compiler for the Amiga');
    // Behind what the user has installed. With shell integration once more, because login shells build PATH anew.
    variables.append('PATH', `:${bin}`, { applyAtProcessCreation: true, applyAtShellIntegration: true });
    // For vasm, which has no folder of its own: vasmm68k_mot -I$AMIGA_INCLUDE
    variables.replace('AMIGA_INCLUDE', path.join(bin, '..', 'm68k-amigaos', 'ndk-include'));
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
    const tools = installedBin(STORAGE) !== undefined;
    const again = tools && installedAutodocs(STORAGE) !== undefined;
    const onlyDocs = tools && !again;
    const go = again ? t('Install Again') : t('Install');
    const answer = await vscode.window.showInformationMessage(
      again ? t('The Amiga tools {0} are already installed.', VERSION) : onlyDocs ? t('Install the documentation of the Amiga system?') : t('Install assembler, C compiler and documentation for the Amiga?'),
      { modal: true, detail: onlyDocs ? t('Autodocs from the NDK 3.2 by Hyperion Entertainment, download {0} MB from Aminet. They appear when you point at a system function.', Math.round(NDK.size / 1e6)) : t('vasm, vlink and gcc {0} from {1}, download {2} MB. They are only available in the terminals of VS Code. Each program has its own license; vasm must not be used for training AI. Also the autodocs from the NDK 3.2 by Hyperion Entertainment, {3} MB from Aminet.', VERSION, HOMEPAGE, Math.round(pack.size / 1e6), Math.round(NDK.size / 1e6)) },
      go, page
    );
    if (answer === page) await vscode.env.openExternal(vscode.Uri.parse(RELEASE_PAGE));
    if (answer !== go) return;
    running = true;
    try {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: t('Installing the Amiga tools'), cancellable: true }, async (progress, token) => {
        const abort = new AbortController();
        token.onCancellationRequested(() => abort.abort());
        /** One download after the other, each from 0 to 100 %. */
        const counter = (what: string) => {
          let shown = -1;
          return (part: number) => {
            const percent = Math.floor(part * 100);
            if (percent !== shown) progress.report({ message: `${what}, ${percent < 100 ? `${percent} %` : t('unpacking')}` });
            shown = percent;
          };
        };
        try {
          if (!onlyDocs) await install(STORAGE, pack, abort.signal, counter('vasm, gcc'));
          setPath();
          await installAutodocs(STORAGE, NDK, abort.signal, counter('Autodocs'));
        } catch (e) {
          if (abort.signal.aborted) return;
          throw e;
        }
        if (onlyDocs) return void vscode.window.showInformationMessage(t('The documentation is installed. Point at a system function such as OpenLibrary to see it.'));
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
