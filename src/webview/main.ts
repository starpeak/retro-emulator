// Runs in the webview of the emulator tab: load the core, picture, sound, keyboard.
// Messages from the extension host: see HostMessage in ../panel/messages.ts.

import { LibretroCore, type CoreFactory } from '../core/libretro/LibretroCore';
import { retroKey } from '../core/libretro/keymap';
import type { HostMessage, WebviewMessage } from '../panel/messages';
import { AudioOutput } from './AudioOutput';

declare const acquireVsCodeApi: () => { postMessage(msg: WebviewMessage): void };
declare const createCore: CoreFactory; // from media/cores/<core>.js

const vscode = acquireVsCodeApi();
const root = document.getElementById('app')!;
const coresBase = root.dataset.cores!;
const canvas = document.getElementById('screen') as HTMLCanvasElement;
const status = document.getElementById('status')!;
const ctx = canvas.getContext('2d')!;

let core: LibretroCore | null = null;
let running = false;
let paused = false;
let generation = 0;

const audio = new AudioOutput(root.dataset.worklet!, (message) => vscode.postMessage({ type: 'error', message }));

let title = '';
function setStatus(text: string): void {
  title = text;
  status.textContent = text;
}

// Once per second: show the state of the sound output next to the title.
setInterval(() => {
  if (!running) return;
  const s = audio.stats;
  let sound = 'sound off, click the picture to turn it on';
  if (paused) sound = 'paused';
  else if (audio.running && s) {
    sound = `sound on, buffer ${Math.round(s.fill * 1000)} ms`;
    if (s.underruns) sound += `, dropouts ${s.underruns}`;
  } else if (audio.running) sound = 'sound on';
  status.textContent = `${title} · ${sound}`;
}, 1000);

async function start(content?: { name: string; data: Uint8Array }): Promise<void> {
  const gen = ++generation;
  running = false;
  setStatus(content ? `Starting ${content.name} …` : 'Starting C64 …');
  try {
    const next = await LibretroCore.create(createCore, {
      content,
      locateFile: (p) => coresBase + p,
      log: (line) => { if (/\[(WARN|ERROR)\]/.test(line)) console.warn(line); },
    });
    if (gen !== generation) return; // another start was requested in the meantime
    core = next;
    canvas.width = core.av.width;
    canvas.height = core.av.height;
    audio.configure(core.av.sampleRate);
    running = true;
    paused = false;
    lastTime = performance.now();
    acc = 0;
    setStatus(content ? content.name : 'C64');
    canvas.focus();
  } catch (e) {
    setStatus(`Error:  ${(e as Error).message}`);
    vscode.postMessage({ type: 'error', message: (e as Error).message });
  }
}

// --- Clock: frames at the speed of the core, independent of the refresh rate of the monitor.
let lastTime = 0;
let acc = 0;
function tick(now: number): void {
  requestAnimationFrame(tick);
  if (!core || !running || paused) { lastTime = now; return; }
  acc += (now - lastTime) / 1000;
  lastTime = now;
  const frameTime = 1 / core.av.fps;
  let n = 0;
  while (acc >= frameTime && n < 4) {
    core.runFrame();
    acc -= frameTime;
    n++;
  }
  if (acc > frameTime * 4) acc = 0; // too far behind (hang, tab in the background): do not catch up
  if (n > 0) {
    draw(core);
    audio.push(core.takeAudio());
  }
}
requestAnimationFrame(tick);

let image: ImageData | null = null;
function draw(c: LibretroCore): void {
  const { width, height } = c.frameSize();
  if (!width) return;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  if (!image || image.width !== width || image.height !== height) image = ctx.createImageData(width, height);
  image.data.set(c.framebuffer());
  ctx.putImageData(image, 0, 0);
}

// --- Keyboard: on the canvas, so that VS Code shortcuts keep working outside of it.
canvas.addEventListener('keydown', (e) => {
  audio.start();
  const k = retroKey(e.code);
  if (k === undefined || e.metaKey) return;
  e.preventDefault();
  core?.key(k, true);
});
canvas.addEventListener('keyup', (e) => {
  const k = retroKey(e.code);
  if (k === undefined) return;
  e.preventDefault();
  core?.key(k, false);
});
canvas.addEventListener('blur', () => {
  for (let k = 0; k < 512; k++) core?.key(k, false);
});
canvas.addEventListener('mousedown', () => { audio.start(); canvas.focus(); });

// --- Messages from the extension host.
window.addEventListener('message', (e: MessageEvent<HostMessage>) => {
  const msg = e.data;
  switch (msg.type) {
    case 'load':
      void start({ name: msg.name, data: new Uint8Array(msg.data) });
      break;
    case 'reset':
      core?.reset(true);
      break;
    case 'pause':
      paused = msg.paused;
      audio.reset();
      break;
  }
});

vscode.postMessage({ type: 'ready' });
void start();
