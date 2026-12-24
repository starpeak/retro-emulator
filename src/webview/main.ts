// Runs in the webview of the emulator tab: load the core, picture, sound, keyboard.
// Messages from the extension host: see HostMessage in ../panel/messages.ts.

import { LibretroCore, type CoreFactory } from '../core/libretro/LibretroCore';
import { retroKey } from '../core/libretro/keymap';
import type { HostMessage, WebviewMessage } from '../panel/messages';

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

function setStatus(text: string): void {
  status.textContent = text;
}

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
    audio.reset(core.av.sampleRate);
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
  if (acc > frameTime * 4) acc = 0; // too far behind (tab in the background): do not catch up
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

// --- Sound: ring buffer that the ScriptProcessor reads from. Starts only after a user action.
const audio = (() => {
  let ac: AudioContext | null = null;
  let rate = 48000;
  const size = 1 << 15;
  const left = new Float32Array(size);
  const right = new Float32Array(size);
  let readPos = 0;
  let writePos = 0;
  const fill = () => (writePos - readPos + size) % size;

  function ensure(): void {
    if (ac) { void ac.resume(); return; }
    ac = new AudioContext({ sampleRate: rate });
    const node = ac.createScriptProcessor(2048, 0, 2);
    node.onaudioprocess = (e) => {
      const l = e.outputBuffer.getChannelData(0);
      const r = e.outputBuffer.getChannelData(1);
      for (let i = 0; i < l.length; i++) {
        if (fill() > 0) {
          l[i] = left[readPos]; r[i] = right[readPos];
          readPos = (readPos + 1) % size;
        } else {
          l[i] = 0; r[i] = 0;
        }
      }
    };
    node.connect(ac.destination);
  }

  return {
    ensure,
    reset(sampleRate: number): void {
      readPos = writePos = 0;
      if (sampleRate !== rate) {
        rate = sampleRate;
        void ac?.close();
        ac = null;
      }
    },
    push(samples: Int16Array): void {
      if (!ac || ac.state !== 'running') return;
      for (let i = 0; i + 1 < samples.length; i += 2) {
        if (fill() >= size - 1) break; // buffer full: drop instead of building up latency
        left[writePos] = samples[i] / 32768;
        right[writePos] = samples[i + 1] / 32768;
        writePos = (writePos + 1) % size;
      }
    },
  };
})();

// --- Keyboard: on the canvas, so that VS Code shortcuts keep working outside of it.
canvas.addEventListener('keydown', (e) => {
  audio.ensure();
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
canvas.addEventListener('mousedown', () => { audio.ensure(); canvas.focus(); });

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
      setStatus(paused ? 'Paused' : 'Running');
      break;
  }
});

vscode.postMessage({ type: 'ready' });
void start();
