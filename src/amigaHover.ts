// Help for the functions of the Amiga system on hover, in assembler and C.
import * as path from 'path';
import * as vscode from 'vscode';
import { AmigaDocs } from './amigaDocs';
import { isAmiga } from './manifest';
import { installedAutodocs, installedBin, STORAGE } from './toolchain';

const LANGUAGES = ['asm68k', 'c', 'cpp'];
const SETTING = 'retroEmulator.autodocFolder';

const isAbout = (document: vscode.TextDocument) => document.languageId === 'asm68k' || (document.uri.scheme === 'file' && isAmiga(document.uri.fsPath));

export function registerAmigaHover(): vscode.Disposable[] {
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
  return [
    vscode.languages.registerHoverProvider(LANGUAGES, {
      provideHover(document, position) {
        const range = document.getWordRangeAtPosition(position, /\w+/);
        const text = range && isAbout(document) ? load()?.describe(document.getText(range)) : undefined;
        return text ? new vscode.Hover(new vscode.MarkdownString(text), range) : undefined;
      },
    }),
  ];
}
