// The includes of the Amiga for the C/C++ extension of Microsoft; without them it marks every #include as an error.
import * as path from 'path';
import * as vscode from 'vscode';
import { t } from './l10n';
import { isAmiga } from './manifest';
import { installedBin, STORAGE } from './toolchain';

const CPPTOOLS = 'ms-vscode.cpptools';
const PROVIDER = 'default.configurationProvider';
const DECLINED = 'cppProviderDeclined';
/** So long the C/C++ extension has time to ask us before we offer the setting; it starts slowly. */
const PATIENCE = 15_000;

// The part of its API that we use, https://github.com/microsoft/vscode-cpptools-api
interface Configuration { includePath: string[]; defines: string[]; compilerPath: string; compilerArgs: string[]; intelliSenseMode: string }
interface Provider extends vscode.Disposable {
  name: string;
  extensionId: string;
  canProvideConfiguration(uri: vscode.Uri): Promise<boolean>;
  provideConfigurations(uris: vscode.Uri[]): Promise<{ uri: vscode.Uri; configuration: Configuration }[]>;
  canProvideBrowseConfiguration(): Promise<boolean>;
  provideBrowseConfiguration(): Promise<{ browsePath: string[] }>;
  canProvideBrowseConfigurationsPerFolder(): Promise<boolean>;
  provideFolderBrowseConfiguration(uri: vscode.Uri): Promise<{ browsePath: string[] }>;
}
interface Api extends vscode.Disposable {
  registerCustomConfigurationProvider(provider: Provider): void;
  notifyReady(provider: Provider): void;
}

/** C next to a retro.json for the Amiga, and the includes themselves. */
function isOurs(uri: vscode.Uri): boolean {
  const bin = installedBin(STORAGE);
  return uri.scheme === 'file' && bin !== undefined && (isAmiga(uri.fsPath) || uri.fsPath.startsWith(path.join(bin, '..') + path.sep));
}

/**
 * How to read a file. The C/C++ extension asks the compiler for includes and macros. nix20 and not nix13 as in our examples:
 * its includes know the newer systems, too, and programs for 1.3 are fine with them.
 */
export const configurationFor = (bin: string): Configuration => ({
  includePath: [], defines: [], compilerPath: path.join(bin, 'm68k-amigaos-gcc'), compilerArgs: ['-mcrt=nix20'], intelliSenseMode: 'linux-gcc-x86', // 32 bits, there is no mode for the 68000
});

export function registerCppIncludes(context: vscode.ExtensionContext): void {
  let registered: Promise<void> | undefined;
  /** folders in which the C/C++ extension uses us */
  const served = new Set<string | undefined>();
  const folderOf = (uri: vscode.Uri) => vscode.workspace.getWorkspaceFolder(uri)?.uri.toString();

  const provider: Provider = {
    name: 'Retro Emulator',
    extensionId: context.extension.id,
    canProvideConfiguration: async (uri) => { served.add(folderOf(uri)); return isOurs(uri); },
    provideConfigurations: async (uris) => {
      const bin = installedBin(STORAGE);
      return bin ? uris.filter(isOurs).map((uri) => ({ uri, configuration: configurationFor(bin) })) : [];
    },
    canProvideBrowseConfiguration: async () => false,
    provideBrowseConfiguration: async () => ({ browsePath: [] }),
    canProvideBrowseConfigurationsPerFolder: async () => false,
    provideFolderBrowseConfiguration: async () => ({ browsePath: [] }),
    dispose: () => {},
  };
  const register = async () => {
    const exported = await vscode.extensions.getExtension<{ getApi(version: number): Api }>(CPPTOOLS)!.activate();
    const api = exported.getApi(6);
    context.subscriptions.push(api);
    api.registerCustomConfigurationProvider(provider);
    api.notifyReady(provider);
  };

  /** Only the first Amiga file brings us into play, so that nothing changes for other projects. */
  const look = async (editor: vscode.TextEditor | undefined) => {
    if (!editor || !/^c(pp)?$/.test(editor.document.languageId) || !isOurs(editor.document.uri) || !vscode.extensions.getExtension(CPPTOOLS)) return;
    await (registered ??= register());
    await offer(editor.document.uri);
  };

  /** It takes the only provider by itself; if CMake Tools or others are active, too, it needs a setting. */
  const offered = new Set<string>();
  const offer = async (uri: vscode.Uri) => {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (!folder || offered.has(folder.uri.toString()) || context.workspaceState.get<string[]>(DECLINED)?.includes(folder.uri.toString())) return;
    offered.add(folder.uri.toString());
    await new Promise((r) => setTimeout(r, PATIENCE));
    const settings = vscode.workspace.getConfiguration('C_Cpp', uri);
    if (served.has(folder.uri.toString()) || settings.get(PROVIDER)) return;
    const [yes, no] = [t('Set Up'), t('No')];
    const answer = await vscode.window.showInformationMessage(t('Shall Retro Emulator tell the C/C++ extension where the includes of the Amiga are? This adds a setting to the folder "{0}"; other C files stay as they are.', folder.name), yes, no);
    if (answer === yes) await settings.update(PROVIDER, context.extension.id, vscode.ConfigurationTarget.WorkspaceFolder);
    // Closed without an answer: asked again after the next start.
    if (answer === no) await context.workspaceState.update(DECLINED, [...context.workspaceState.get<string[]>(DECLINED, []), folder.uri.toString()]);
  };

  const start = (editor: vscode.TextEditor | undefined) => void look(editor).catch((e: Error) => vscode.window.showErrorMessage(`Retro Emulator: ${e.message}`));
  start(vscode.window.activeTextEditor);
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(start));
}
