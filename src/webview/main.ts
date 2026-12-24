// Runs in the webview of the emulator tab: load the core, picture, sound, input, toolbar.
// Messages from the extension host: see HostMessage in ../panel/messages.ts.

import { LED, LibretroCore, type CoreFactory } from '../core/libretro/LibretroCore';
import { preferredPort, viceOptions } from '../core/libretro/viceOptions';
import { C64Keyboard } from '../input/C64Keyboard';
import { gamepadState, joystickKey } from '../input/joystick';
import type { HostMessage, WebviewMessage, WebviewState } from '../panel/messages';
import { AudioOutput } from './AudioOutput';

declare const acquireVsCodeApi: () => { postMessage(msg: WebviewMessage): void; setState(state: WebviewState): void };
declare const createCore: CoreFactory; // from media/cores/<core>.js

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const vscode = acquireVsCodeApi();
const root = byId('app');
const coresBase = root.dataset.cores!;
const canvas = byId<HTMLCanvasElement>('screen');
const status = byId('status');
const pauseButton = byId<HTMLButtonElement>('pause');
const soundButton = byId<HTMLButtonElement>('sound');
const speedSelect = byId<HTMLSelectElement>('speed');
const joystickSelect = byId<HTMLSelectElement>('joystick');
const driveLed = byId('drive');
const ctx = canvas.getContext('2d')!;

let core: LibretroCore | null = null;
let running = false;
let paused = false;
let generation = 0;
let title = '';

const audio = new AudioOutput(root.dataset.worklet!, (message) => vscode.postMessage({ type: 'error', message }));
const keyboard = new C64Keyboard((k, down) => core?.key(k, down));

async function start(content?: { name: string; data: Uint8Array }): Promise<void> {
  const gen = ++generation;
  running = false;
  releaseInputs();
  setDriveLed(false);
  status.textContent = content ? `Starting ${content.name} …` : 'Starting C64 …';
  try {
    const next = await LibretroCore.create(createCore, {
      ...viceOptions(content?.name),
      content,
      locateFile: (p) => coresBase + p,
      log: (line) => { if (/\[(WARN|ERROR)\]/.test(line)) console.warn(line); },
      onLed: (led, state) => { if (gen === generation && led === LED.DRIVE) setDriveLed(state !== 0); },
    });
    if (gen !== generation) return; // another start was requested in the meantime
    core = next;
    // Programs mostly need the joystick, the BASIC prompt needs the cursor keys.
    joystickSelect.value = content ? String(preferredPort(content.name)) : '0';
    setPaused(false);
    configureAudio();
    running = true;
    title = content ? content.name : 'C64';
    status.textContent = title;
    canvas.focus();
  } catch (e) {
    status.textContent = `Error:  ${(e as Error).message}`;
    vscode.postMessage({ type: 'error', message: (e as Error).message });
  }
}

// --- Clock: frames at the speed of the core, independent of the refresh rate of the monitor.
let speed = 1; // 0 = as fast as possible
let lastTime = performance.now();
let acc = 0;
let framesRun = 0;

function runFrame(c: LibretroCore): void {
  c.runFrame();
  keyboard.frame();
  framesRun++;
}

function tick(now: number): void {
  requestAnimationFrame(tick);
  if (!core || !running || paused) { lastTime = now; acc = 0; return; }
  pollGamepads();
  const before = framesRun;
  if (speed === 0) {
    const end = performance.now() + 11; // the rest of the 16 ms frame is left for display and input
    do runFrame(core); while (performance.now() < end);
  } else {
    const frameTime = 1 / core.av.fps / speed;
    const maxFrames = Math.ceil(4 * Math.max(1, speed));
    acc += (now - lastTime) / 1000;
    for (let n = 0; acc >= frameTime && n < maxFrames; n++) {
      runFrame(core);
      acc -= frameTime;
    }
    if (acc > frameTime * maxFrames) acc = 0; // too far behind (hang, tab in the background): do not catch up
  }
  lastTime = now;
  if (framesRun !== before) {
    draw(core);
    const pcm = core.takeAudio();
    if (speed !== 0) audio.push(pcm); // silent at maximum speed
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

// --- Sound. The browser allows it only after a user action.
let soundWanted = true;

function configureAudio(): void {
  // At 200 % twice as many samples are produced; they are played faster and thus higher.
  if (core) audio.configure(core.av.sampleRate * (speed || 1));
}

function userAction(): void {
  if (soundWanted && !audio.running) audio.start();
}

soundButton.addEventListener('click', () => {
  soundWanted = !(soundWanted && audio.running);
  if (soundWanted) audio.start(); else audio.stop();
  updateSoundButton();
  canvas.focus();
});

function updateSoundButton(): void {
  const on = soundWanted && audio.running;
  soundButton.setAttribute('aria-pressed', String(on));
  soundButton.textContent = on ? 'Sound on' : 'Sound off';
}
updateSoundButton();

// --- Toolbar. Back to the picture after every use, so that the keyboard reaches the C64.
function setPaused(value: boolean): void {
  paused = value;
  pauseButton.setAttribute('aria-pressed', String(value));
  pauseButton.textContent = value ? 'Continue' : 'Pause';
  audio.reset();
}

function setDriveLed(on: boolean): void {
  driveLed.classList.toggle('on', on);
  driveLed.setAttribute('aria-label', on ? 'Drive active' : 'Drive idle');
}

pauseButton.addEventListener('click', () => { setPaused(!paused); canvas.focus(); });
byId('reset').addEventListener('click', () => { core?.reset(true); canvas.focus(); });
speedSelect.addEventListener('change', () => {
  speed = Number(speedSelect.value);
  acc = 0;
  configureAudio();
  canvas.focus();
});
joystickSelect.addEventListener('change', () => { releaseInputs(); canvas.focus(); });

// Once per second: measured speed and state of the audio output.
let measuredAt = performance.now();
let measuredFrames = 0;
setInterval(() => {
  updateSoundButton();
  const now = performance.now();
  const fps = (framesRun - measuredFrames) / ((now - measuredAt) / 1000);
  measuredAt = now;
  measuredFrames = framesRun;
  if (!running || !core) return;
  const parts = [title, paused ? 'paused' : `${Math.round((fps / core.av.fps) * 100)} %`];
  const s = audio.stats;
  if (audio.running && s && !paused && speed !== 0) {
    parts.push(`Sound buffer ${Math.round(s.fill * 1000)} ms`);
    if (s.underruns) parts.push(`Dropouts ${s.underruns}`);
  }
  status.textContent = parts.join(' · ');
}, 1000);

// --- Joystick: cursor keys on the chosen port, plus up to two gamepads.
let joyKeys = 0;
const joystickPort = () => Number(joystickSelect.value) as 0 | 1 | 2;

function pollGamepads(): void {
  let pads: (Gamepad | null)[] = [];
  try { pads = navigator.getGamepads().filter((p) => p?.connected); } catch { /* blocked in this environment */ }
  const main = joystickPort() || 2;
  const other = main === 2 ? 1 : 2;
  core?.joystick(main, (joystickPort() ? joyKeys : 0) | (pads[0] ? gamepadState(pads[0]) : 0));
  core?.joystick(other, pads[1] ? gamepadState(pads[1]) : 0);
}

function releaseInputs(): void {
  keyboard.releaseAll();
  joyKeys = 0;
}

// --- Keyboard, only with focus on the picture. stopPropagation: VS Code would otherwise also pass
// webview keys to its shortcuts (F1, F5 …). Cmd and Ctrl+Shift shortcuts go to VS Code.
canvas.addEventListener('keydown', (e) => {
  userAction();
  if (e.metaKey || (e.ctrlKey && e.shiftKey)) { releaseInputs(); return; }
  const joy = joystickPort() ? joystickKey(e.code) : undefined;
  if (joy !== undefined) joyKeys |= joy;
  else if (!e.repeat && !keyboard.press(e)) return;
  e.preventDefault();
  e.stopPropagation();
});
canvas.addEventListener('keyup', (e) => {
  const joy = joystickPort() ? joystickKey(e.code) : undefined;
  if (joy !== undefined) joyKeys &= ~joy;
  else keyboard.release(e.code);
  e.preventDefault();
});
canvas.addEventListener('blur', releaseInputs);
canvas.addEventListener('mousedown', () => { userAction(); canvas.focus(); });

// --- Messages from the extension host.
window.addEventListener('message', (e: MessageEvent<HostMessage>) => {
  const msg = e.data;
  switch (msg.type) {
    case 'load':
      vscode.setState({ file: msg.file });
      void start({ name: msg.name, data: new Uint8Array(msg.data) });
      break;
    case 'reset':
      core?.reset(true);
      break;
    case 'pause':
      setPaused(msg.paused);
      break;
  }
});

vscode.postMessage({ type: 'ready' });
void start();
