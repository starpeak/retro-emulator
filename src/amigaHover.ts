// Help for the functions of the Amiga system on hover, in assembler and C, and the includes for the C/C++ extension.
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { AmigaDocs } from './amigaDocs';
import { t } from './l10n';
import { readManifest } from './manifest';
import { installedAutodocs, installedBin, STORAGE } from './toolchain';

const LANGUAGES = ['asm68k', 'c', 'cpp'];
const SETTING = 'retroEmulator.autodocFolder';

/** C is everywhere; only next to a retro.json for the Amiga it is about its system. */
function isAmiga(document: vscode.TextDocument): boolean {
  if (document.languageId === 'asm68k') return true;
  try {
    return document.uri.scheme === 'file' && readManifest(path.dirname(document.uri.fsPath))?.machine === 'amiga';
  } catch { // a mistake in the retro.json is reported when the program starts
    return false;
  }
}

const COMPILER = 'default.compilerPath';
const DECLINED = 'includesDeclined';

/** The C/C++ extension asks the compiler for its includes; without that it marks every #include as an error. */
async function offerIncludes(context: vscode.ExtensionContext, editor: vscode.TextEditor | undefined): Promise<void> {
  const bin = installedBin(STORAGE);
  if (!editor || !bin || !/^c(pp)?$/.test(editor.document.languageId) || !isAmiga(editor.document) || !vscode.extensions.getExtension('ms-vscode.cpptools')) return;
  const folder = vscode.workspace.getWorkspaceFolder(editor.document.uri);
  const settings = vscode.workspace.getConfiguration('C_Cpp', editor.document.uri);
  if (!folder || settings.get(COMPILER) || context.workspaceState.get(DECLINED) || fs.existsSync(path.join(folder.uri.fsPath, '.vscode', 'c_cpp_properties.json'))) return;
  await context.workspaceState.update(DECLINED, true); // ask once
  const yes = t('Set Up');
  const answer = await vscode.window.showInformationMessage(t('Use the includes of the Amiga for C in the folder "{0}"? This sets m68k-amigaos-gcc as compiler of the C/C++ extension, in the settings of the folder.', folder.name), yes, t('No'));
  if (answer !== yes) return;
  await settings.update(COMPILER, path.join(bin, 'm68k-amigaos-gcc'), vscode.ConfigurationTarget.WorkspaceFolder);
  await settings.update('default.compilerArgs', ['-mcrt=nix13'], vscode.ConfigurationTarget.WorkspaceFolder);
}

export function registerAmigaHover(context: vscode.ExtensionContext): vscode.Disposable[] {
  let docs: { from: string; docs: AmigaDocs } | undefined;
  const load = (): AmigaDocs | undefined => {
    const bin = installedBin(STORAGE);
    if (!bin) return undefined;
    const own = vscode.workspace.getConfiguration().get<string>(SETTING);
    const system = installedAutodocs(STORAGE);
    const from = `${bin}|${own}|${system}`;
    if (docs?.from !== from) {
      const tools = path.join(bin, '..', 'm68k-amigaos');
      docs = { from, docs: new AmigaDocs(path.join(tools, 'ndk', 'lib', 'sfd'), [own, system, path.join(tools, 'doc')].filter((f) => !!f) as string[]) };
    }
    return docs.docs;
  };
  const offer = (editor: vscode.TextEditor | undefined) => void offerIncludes(context, editor).catch((e: Error) => vscode.window.showErrorMessage(`Retro Emulator: ${e.message}`));
  offer(vscode.window.activeTextEditor);
  return [
    vscode.window.onDidChangeActiveTextEditor(offer),
    vscode.languages.registerHoverProvider(LANGUAGES, {
      provideHover(document, position) {
        const range = document.getWordRangeAtPosition(position, /\w+/);
        const text = range && isAmiga(document) ? load()?.describe(document.getText(range)) : undefined;
        return text ? new vscode.Hover(new vscode.MarkdownString(text), range) : undefined;
      },
    }),
  ];
}
