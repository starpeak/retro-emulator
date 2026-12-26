// The copper list as a document beside the emulator tab, with the colours as in CSS files. Up to date after every stop.
import * as vscode from 'vscode';
import { t } from '../l10n';
import { EmulatorPanel } from '../panel/EmulatorPanel';
import { COPPER_SCHEME as SCHEME, copperLines, readCopper } from './copper';


/** The lines that are shown. */
let lines: ReturnType<typeof copperLines> = [];

/** line: from 1 on */
export const copperAddress = (line: number): number | undefined => lines[line - 1]?.addr;

async function read(): Promise<string> {
  const panel = EmulatorPanel.active;
  const info = await panel?.info();
  if (!panel || info?.computer?.machine !== 'amiga') throw new Error(t('No Amiga is running in the emulator tab.'));
  lines = copperLines(await readCopper((r) => panel.debug(r) as Promise<Uint8Array>));
  return lines.map((l) => l.text).join('\n');
}

export function registerCopperView(context: vscode.ExtensionContext): void {
  const uri = vscode.Uri.from({ scheme: SCHEME, path: `/${t('Copper list')}` });
  const changed = new vscode.EventEmitter<vscode.Uri>();
  const here = vscode.window.createTextEditorDecorationType({ isWholeLine: true, backgroundColor: new vscode.ThemeColor('editor.stackFrameHighlightBackground') });
  const isShown = () => vscode.window.visibleTextEditors.some((e) => e.document.uri.scheme === SCHEME);
  const mark = () => {
    const at = lines.findIndex((l) => l.current);
    for (const e of vscode.window.visibleTextEditors) if (e.document.uri.scheme === SCHEME) e.setDecorations(here, at < 0 ? [] : [new vscode.Range(at, 0, at, 0)]);
  };
  let watched: EmulatorPanel | undefined;
  /** The tab may be opened after the document. */
  const watch = () => {
    const panel = EmulatorPanel.active;
    if (!panel || panel === watched) return;
    watched = panel;
    panel.onDebugEvent((e) => { if (e.event === 'stopped' && isShown()) changed.fire(uri); });
  };
  context.subscriptions.push(
    changed, here,
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
      onDidChange: changed.event,
      provideTextDocumentContent: async () => {
        watch();
        try { return await read(); } catch (e) { lines = []; return (e as Error).message; }
      },
    }),
    vscode.workspace.onDidChangeTextDocument((e) => { if (e.document.uri.scheme === SCHEME) mark(); }),
    vscode.window.onDidChangeVisibleTextEditors(mark),
    vscode.languages.registerColorProvider({ scheme: SCHEME }, {
      provideDocumentColors: () => lines.flatMap(({ text, colour }, i) => {
        if (colour === undefined) return [];
        const at = text.indexOf('MOVE $') + 5;
        const part = (shift: number) => ((colour >> shift) & 15) / 15;
        return [new vscode.ColorInformation(new vscode.Range(i, at, i, at + 5), new vscode.Color(part(8), part(4), part(0), 1))];
      }),
      provideColorPresentations: (_colour, { document, range }) => [new vscode.ColorPresentation(document.getText(range))], // only to look at
    }),
    vscode.commands.registerCommand('retroEmulator.copperList', async () => {
      const editor = vscode.window.visibleTextEditors.find((e) => e.document.uri.scheme === SCHEME);
      changed.fire(uri); // an open document would stay as it was
      const document = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(document, { viewColumn: editor?.viewColumn ?? vscode.ViewColumn.Beside, preserveFocus: true, preview: false });
      mark();
    })
  );
}
