// The sprites on the screen as pictures beside the emulator tab: new after every stop, and several times a second while the computer runs.
import * as vscode from 'vscode';
import { t } from '../l10n';
import { EmulatorPanel } from '../panel/EmulatorPanel';
import { MACHINES } from '../core/libretro/machines';
import { hasSprites, readSprites, spriteParts } from './sprites';

const PERIOD = 250;

interface Card { title: string; lines: string[]; colours: string[]; width: number; height: number; pixels: Uint8Array; scale: [number, number] }
type Message = { cards: Card[] } | { text: string };

async function read(): Promise<Message> {
  const panel = EmulatorPanel.active;
  const computer = panel && (await panel.info()).computer;
  if (!panel || !computer) return { text: t('No computer is running in the emulator tab.') };
  const { chips, name } = MACHINES[computer.machine];
  if (!hasSprites(chips)) return { text: t('The {0} has no sprites.', name) };
  const sprites = await readSprites(chips, (r) => panel.debug(r));
  if (!sprites.length) return { text: t('No sprite is on the screen.') };
  return {
    cards: sprites.map((s) => {
      const { place, data, notes } = spriteParts(s);
      return { title: s.name, lines: [place, data, notes].filter((l): l is string => Boolean(l)), colours: s.colours, width: s.width, height: s.height, pixels: s.pixels, scale: s.scale };
    }),
  };
}

const page = (nonce: string) => `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">
  body { padding: 12px; }
  #cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 12px; }
  figure { margin: 0; }
  canvas { display: block; image-rendering: pixelated; max-width: 100%; outline: 1px solid var(--vscode-panel-border, #8884);
    background: repeating-conic-gradient(#8883 0 25%, #8881 0 50%) 0 0 / 12px 12px; }
  figcaption { margin-top: 4px; font-size: 0.9em; user-select: text; }
  figcaption span { display: block; color: var(--vscode-descriptionForeground); white-space: pre-line; }
  figcaption i { display: inline-block; width: 0.8em; height: 0.8em; margin-right: 0.3em; outline: 1px solid #8888; }
  figcaption code { display: inline-block; margin-right: 0.8em; }
</style>
</head>
<body>
<p id="text"></p>
<div id="cards"></div>
<script nonce="${nonce}">
  const cards = document.getElementById('cards');
  const text = document.getElementById('text');
  const make = () => {
    const figure = document.createElement('figure');
    figure.append(document.createElement('canvas'), document.createElement('figcaption'));
    figure.lastChild.append(document.createElement('b'), document.createElement('span'), document.createElement('div'));
    return figure;
  };
  // Only what is different changes, so that selected text stays selected.
  const set = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  addEventListener('message', ({ data }) => {
    const list = data.cards ?? [];
    set(text, data.text ?? '');
    text.hidden = !data.text;
    while (cards.childElementCount > list.length) cards.lastChild.remove();
    while (cards.childElementCount < list.length) cards.append(make());
    list.forEach((s, i) => {
      const [canvas, caption] = cards.children[i].children;
      if (canvas.width !== s.width || canvas.height !== s.height) [canvas.width, canvas.height] = [s.width, s.height];
      const zoom = Math.max(1, Math.min(4, Math.floor(170 / (s.width * s.scale[0]))));
      canvas.style.width = s.width * s.scale[0] * zoom + 'px';
      canvas.style.height = s.height * s.scale[1] * zoom + 'px';
      canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(s.pixels), s.width, s.height), 0, 0);
      const [title, lines, colours] = caption.children;
      set(title, s.title);
      set(lines, s.lines.join('\\n'));
      if (colours.textContent === s.colours.join('')) return;
      colours.replaceChildren(...s.colours.map((c) => {
        const [code, box] = [document.createElement('code'), document.createElement('i')];
        box.style.background = c.slice(-7);
        code.append(box, c);
        return code;
      }));
    });
  });
</script>
</body>
</html>`;

export function registerSpriteView(context: vscode.ExtensionContext): void {
  let view: vscode.WebviewPanel | undefined;
  let watched: EmulatorPanel | undefined;
  let busy = false;
  let again = false;
  let last: Message | undefined;
  const update = async () => {
    if (busy) { again = true; return; }
    busy = true;
    try {
      do {
        again = false;
        watch();
        const message = await read().catch((e: Error): Message => ({ text: e.message }));
        last = message;
        await view?.webview.postMessage(message);
      } while (again && view);
    } finally { busy = false; }
  };
  /** The emulator tab may be opened later. */
  const watch = () => {
    const panel = EmulatorPanel.active;
    if (!panel || panel === watched) return;
    watched = panel;
    panel.onDebugEvent((e) => { if (e.event === 'stopped' && view?.visible) void update(); });
  };
  context.subscriptions.push(
    vscode.commands.registerCommand('retroEmulator.sprites', async () => {
      if (view) return view.reveal(undefined, true);
      const nonce = Array.from({ length: 32 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
      const panel = vscode.window.createWebviewPanel('retroEmulator.sprites', t('Sprites'), { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, { enableScripts: true, localResourceRoots: [] });
      panel.webview.html = page(nonce);
      view = panel;
      const timer = setInterval(() => { if (panel.visible && !busy) void update(); }, PERIOD);
      panel.onDidDispose(() => { clearInterval(timer); view = undefined; });
      await update();
      return last && 'cards' in last ? last.cards.map((c) => c.title) : last?.text; // for tests
    })
  );
}
