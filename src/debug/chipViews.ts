// What copper and blitter of the Amiga and ANTIC of the Atari do, as documents beside the emulator tab. Up to date after every stop.
import * as vscode from 'vscode';
import { MACHINES } from '../core/libretro/machines';
import { t } from '../l10n';
import { EmulatorPanel } from '../panel/EmulatorPanel';
import { blitLines } from './blitter';
import { copperLines, readCopper } from './copper';
import { M68000 } from './cpu';
import { displayListLines, readDisplayList } from './displayList';
import { BLITTER_SCHEME, COPPER_SCHEME, DISPLAY_SCHEME, type ShownLine } from './listing';
import type { Blits } from './protocol';
import { SymbolTable } from './symbols';

const TYPE = 'c64';
/** What the documents show, by scheme. */
const shown = new Map<string, ShownLine[]>();

/** path: as VS Code gives it to the debug adapter; line: from 1 on */
export const listedAt = (path: string, line: number): ShownLine | undefined => shown.get(path.split(':')[0])?.[line - 1];

async function copper(panel: EmulatorPanel): Promise<ShownLine[]> {
  return copperLines(await readCopper((r) => panel.debug(r) as Promise<Uint8Array>));
}

async function display(panel: EmulatorPanel): Promise<ShownLine[]> {
  return displayListLines(await readDisplayList((r) => panel.debug(r) as Promise<Uint8Array>));
}

async function blits(panel: EmulatorPanel): Promise<ShownLine[]> {
  const session = vscode.debug.activeDebugSession;
  if (panel.debugging && session?.type === TYPE) return (await session.customRequest('blits')).lines; // knows the names
  return blitLines((await panel.debug({ op: 'blits' })) as Blits, new SymbolTable([], [], { cpu: M68000 }));
}

function register(scheme: string, command: string, title: string, chip: 'custom' | 'antic', read: (panel: EmulatorPanel) => Promise<ShownLine[]>): vscode.Disposable[] {
  const uri = vscode.Uri.from({ scheme, path: `/${title}` });
  const changed = new vscode.EventEmitter<vscode.Uri>();
  const here = vscode.window.createTextEditorDecorationType({ isWholeLine: true, backgroundColor: new vscode.ThemeColor('editor.stackFrameHighlightBackground') });
  const editors = () => vscode.window.visibleTextEditors.filter((e) => e.document.uri.scheme === scheme);
  const lines = () => shown.get(scheme) ?? [];
  const mark = () => {
    const at = lines().findIndex((l) => l.current);
    for (const e of editors()) e.setDecorations(here, at < 0 ? [] : [new vscode.Range(at, 0, at, 0)]);
  };
  let watched: EmulatorPanel | undefined;
  /** The tab may be opened after the document. */
  const watch = () => {
    const panel = EmulatorPanel.active;
    if (!panel || panel === watched) return;
    watched = panel;
    panel.onDebugEvent((e) => { if (e.event === 'stopped' && editors().length) changed.fire(uri); });
  };
  return [
    changed, here,
    vscode.workspace.registerTextDocumentContentProvider(scheme, {
      onDidChange: changed.event,
      async provideTextDocumentContent() {
        watch();
        shown.delete(scheme);
        const panel = EmulatorPanel.active;
        try {
          const { computer } = (await panel?.info()) ?? {};
          if (!computer || !MACHINES[computer.machine].chips.includes(chip)) return chip === 'custom' ? t('No Amiga is running in the emulator tab.') : t('No Atari is running in the emulator tab.');
          shown.set(scheme, await read(panel!));
          return lines().map((l) => l.text).join('\n');
        } catch (e) { return (e as Error).message; }
      },
    }),
    vscode.workspace.onDidChangeTextDocument((e) => { if (e.document.uri.scheme === scheme) mark(); }),
    vscode.window.onDidChangeVisibleTextEditors(mark),
    vscode.commands.registerCommand(command, async () => {
      const [editor] = editors();
      changed.fire(uri); // an open document would stay as it was
      const document = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(document, { viewColumn: editor?.viewColumn ?? vscode.ViewColumn.Beside, preserveFocus: true, preview: false });
      mark();
    }),
  ];
}

export function registerChipViews(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    ...register(COPPER_SCHEME, 'retroEmulator.copperList', t('Copper list'), 'custom', copper),
    ...register(BLITTER_SCHEME, 'retroEmulator.blits', t('Blits'), 'custom', blits),
    ...register(DISPLAY_SCHEME, 'retroEmulator.displayList', t('Display list'), 'antic', display),
    // Colours as in CSS files.
    vscode.languages.registerColorProvider({ scheme: COPPER_SCHEME }, {
      provideDocumentColors: () => (shown.get(COPPER_SCHEME) ?? []).flatMap(({ text, colour }, i) => {
        if (colour === undefined) return [];
        const at = text.indexOf('MOVE $') + 5;
        const part = (shift: number) => ((colour >> shift) & 15) / 15;
        return [new vscode.ColorInformation(new vscode.Range(i, at, i, at + 5), new vscode.Color(part(8), part(4), part(0), 1))];
      }),
      provideColorPresentations: (_colour, { document, range }) => [new vscode.ColorPresentation(document.getText(range))], // only to look at
    }),
    // From a blit to the line of the program that has started it.
    vscode.languages.registerDocumentLinkProvider({ scheme: BLITTER_SCHEME }, {
      provideDocumentLinks: () => (shown.get(BLITTER_SCHEME) ?? []).flatMap(({ text, source }, i) =>
        (source ? [new vscode.DocumentLink(new vscode.Range(i, text.lastIndexOf('; ') + 2, i, text.length), vscode.Uri.file(source.file).with({ fragment: `L${source.line}` }))] : [])),
    })
  );
}
