// Runs in the webview of the emulator tab: load the core, picture, sound, input, toolbar.
// Messages from the extension host: see HostMessage in ../panel/messages.ts.

import { LED, LibretroCore, type Columns, type CoreFactory } from '../core/libretro/LibretroCore';
import { computerFor, machineName, MACHINES, type Computer, type Emulation, type MachineKind } from '../core/libretro/machines';
import { coreOptions } from '../core/libretro/coreOptions';
import { preferredPort } from '../core/libretro/viceOptions';
import { DebugController } from '../debug/DebugController';
import { isExecutable, readHunks, signatureOf } from '../debug/hunks';
import { Keyboard } from '../input/Keyboard';
import { gamepadState, joystickKey } from '../input/joystick';
import { setBundle, t } from '../l10n';
import { LiveControl } from '../live/LiveControl';
import type { DebugRequest } from '../debug/protocol';
import type { LiveRequest } from '../live/protocol';
import type { HostMessage, KickstartInfo, WebviewMessage, WebviewState } from '../panel/messages';
import { AudioOutput } from './AudioOutput';
import { Settings } from './settings';
import { packSnapshot, unpackSnapshot } from './snapshotCodec';

declare const acquireVsCodeApi: () => { postMessage(msg: WebviewMessage): void; setState(state: WebviewState): void; getState(): WebviewState | undefined };

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const vscode = acquireVsCodeApi();
const root = byId('app');
setBundle(JSON.parse(root.dataset.l10n!));
/** where the core of the computer is */
let coresBase = '';
let missingPack = false;
const canvas = byId<HTMLCanvasElement>('screen');
const status = byId('status');
const pauseButton = byId<HTMLButtonElement>('pause');
const soundButton = byId<HTMLButtonElement>('sound');
const speedSelect = byId<HTMLSelectElement>('speed');
const joystickSelect = byId<HTMLSelectElement>('joystick');
const configurationSelect = byId<HTMLSelectElement>('configuration');
const columnsSelect = byId<HTMLSelectElement>('columns');
const driveLed = byId('drive');
/** C128 with both pictures: the VDC. The first one shows the VIC-II then, otherwise the only picture. */
const second = byId<HTMLCanvasElement>('screen2');

let core: LibretroCore | null = null;
let running = false;
let paused = false;
let generation = 0;
let title = '';

const audio = new AudioOutput(root.dataset.worklet!, (message) => vscode.postMessage({ type: 'error', message }));
// When the debugger stops, the computer stands still as with pause; the two states are separate.
const debug = new DebugController((event) => {
  vscode.postMessage({ type: 'debugEvent', event });
  live.event(event);
  if (event.event === 'log' || event.event === 'script') return;
  audio.reset();
  updatePauseButton();
  if (event.event !== 'stopped' || !core) return;
  releaseInputs(); // otherwise the release would only arrive after continuing
  draw(core);
  void saveState();
});
let keyboard = new Keyboard(() => {});
/** For the MCP server. */
const live: LiveControl = new LiveControl(debug, {
  core: () => (running ? core : null), keyboard: () => keyboard, paused: () => paused, setPaused: (value) => setPaused(value), loading: () => core !== null && isLoading(core),
});
let connected = false;

/** Every core script defines createCore; load the one for this machine once. */
const cores = new Map<string, Promise<CoreFactory>>();
function loadCore(machine: MachineKind): Promise<CoreFactory> {
  const file = MACHINES[machine].core;
  let core = cores.get(file);
  if (!core) {
    core = new Promise<CoreFactory>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = `${coresBase}${file}.js`;
      script.onload = () => resolve((globalThis as unknown as { createCore: CoreFactory }).createCore);
      script.onerror = () => { cores.delete(file); reject(new Error(t('Core not found: {0}', file))); };
      document.head.append(script);
    });
    cores.set(file, core);
  }
  return core;
}

interface Content { name: string; file?: string; data: Uint8Array; emulation?: Emulation; configuration?: string; configurations?: string[]; system?: Record<string, Uint8Array>; unsaved?: boolean; manifest?: boolean; kickstart?: KickstartInfo }

async function start(content?: Content, saved?: WebviewState, prompt: Computer = saved?.computer ?? { machine: 'c64' }, system = content?.system, kickstart = content?.kickstart): Promise<void> {
  const gen = ++generation;
  running = false;
  releaseInputs();
  releaseMouse();
  setDriveLed(false);
  const computer = content ? computerFor(content.name, content.data, content.emulation) : prompt;
  const { machine } = computer;
  const name = content ? `${content.name} (${machineName(computer)})` : machineName(computer);
  status.textContent = t('Starting {0} …', name);
  missing.hidden = true;
  const awaited = content && !saved?.snapshot ? awaitedProgram(content.data) : undefined; // in a saved state it already runs
  if (awaited) showLoading(content!.name, computer);
  else loadingScreen.hidden = true;
  try {
    const from = coresBase;
    const next = await LibretroCore.create(await loadCore(machine), {
      ...coreOptions(computer, content, system),
      locateFile: (p) => from + p,
      log: (line) => { if (/\[(WARN|ERROR)\]/.test(line)) console.warn(line); },
      onLed: (led, state) => { if (gen === generation && led === LED.DRIVE) setDriveLed(state !== 0); },
    });
    if (gen !== generation) return; // another start was requested in the meantime
    if (saved?.snapshot) {
      try {
        next.runFrame(); // the core accepts snapshots only once it is running
        next.loadSnapshot(await unpackSnapshot(saved.snapshot));
      } catch (e) {
        // For example after a core update: start fresh without the saved state.
        console.warn('Saved state not loaded', e);
        if (gen === generation) await start(content, undefined, prompt, system, kickstart);
        return;
      }
      if (gen !== generation) return;
      next.runFrame();
      next.takeAudio();
    }
    byId('columnsLabel').hidden = machine !== 'c128';
    columnsSelect.value = saved?.columns ?? String(computer.columns ?? (content?.file === currentFile ? columnsSelect.value : 40));
    if (machine === 'c128') next.show(wantedPicture());
    core = next;
    keyboard = new Keyboard((k, down) => next.key(k, down), computer);
    currentComputer = computer;
    debug.setCore(next, awaited);
    live.started();
    currentFile = content?.file;
    const { configurations = [] } = content ?? {};
    byId('configurationLabel').hidden = configurations.length < 2;
    configurationSelect.replaceChildren(...configurations.map((c) => new Option(c, c, false, c === content?.configuration)));
    currentConfiguration = content?.configuration;
    trial = content?.unsaved ? content.emulation : undefined;
    settings.update(computer, { program: content?.file?.startsWith('file:') ?? false, remote: content !== undefined && !content.file?.startsWith('file:'), manifest: content?.manifest ?? false, unsaved: content?.unsaved, kickstart, system });
    lastSnapshot = saved?.snapshot;
    // Programs mostly need the joystick, the BASIC prompt needs the cursor keys.
    const { ports } = MACHINES[machine];
    byId('joystickLabel').hidden = !ports.length;
    for (const o of Array.from(joystickSelect.options)) o.hidden = o.disabled = o.value !== '0' && !ports.includes(Number(o.value) as 1 | 2);
    joystickSelect.value = content && ports.length ? String(computer.joystick ?? preferredPort(content.name, computer)) : '0';
    if (saved) {
      joystickSelect.value = saved.joystick ?? joystickSelect.value;
      speedSelect.value = saved.speed ?? '1';
      speed = Number(speedSelect.value);
      soundWanted = saved.sound ?? soundWanted;
    }
    setPaused(saved?.paused ?? false);
    configureAudio();
    running = true;
    draw(core);
    void saveState();
    title = name;
    status.textContent = title;
    canvas.focus();
  } catch (e) {
    if (gen === generation) loadingScreen.hidden = true;
    status.textContent = t('Error: {0}', (e as Error).message);
    vscode.postMessage({ type: 'error', message: (e as Error).message });
  }
}

// --- Loading screen: until AmigaDOS has loaded the program, instead of the shell window that does it.
const loadingScreen = byId('loading');
const progress = byId('progress');
/** Instead of the picture if the ROMs are not there. */
const missing = byId('missing');
byId('installRoms').addEventListener('click', () => vscode.postMessage({ type: missingPack ? 'installPack' : 'installRoms' }));
/** Frames that AmigaDOS took the last time, by program and computer; the first time an estimate. */
const loadingTimes = new Map<string, number>();
const usualFrames = ({ model }: Computer): number => (model === 'A1200' || model === 'A4000' ? 400 : 1100);
let loadingKey = '';
let expectedFrames = 1;
let loadedFrames = 0;

function awaitedProgram(data: Uint8Array): Parameters<DebugController['setCore']>[1] {
  if (!isExecutable(data)) return;
  try {
    const program = signatureOf(readHunks(data));
    // The slowest computer needs about 1200 frames to boot, and its drive reads more than 200 bytes per frame.
    return program.bytes.length ? { program, limit: 2000 + Math.ceil(data.length / 200) } : undefined;
  } catch { // damaged: the shell says so
    return;
  }
}

function showLoading(program: string, computer: Computer): void {
  const name = machineName(computer);
  loadingKey = `${program}\n${name}`;
  expectedFrames = loadingTimes.get(loadingKey) ?? usualFrames(computer);
  byId('loadingName').textContent = t('Loading {0} …', program);
  byId('loadingComputer').textContent = name;
  setProgress(0);
  loadingScreen.hidden = false;
}

function setProgress(part: number): void {
  const percent = Math.round(part * 100);
  progress.setAttribute('aria-valuenow', String(percent));
  (progress.firstElementChild as HTMLElement).style.width = `${percent}%`;
}

/** Stopped in the debugger, the picture is more interesting. */
function updateLoading(): void {
  const frames = debug.loadingFrames;
  if (frames === undefined && !loadingScreen.hidden && loadedFrames) loadingTimes.set(loadingKey, expectedFrames = loadedFrames);
  loadedFrames = frames ?? 0;
  loadingScreen.hidden = frames === undefined || debug.stopped;
  if (frames === undefined) return;
  const part = frames / expectedFrames;
  setProgress(part < 0.9 ? part : 1 - 0.1 * Math.exp(9 - part * 10)); // never full too early
}

const isLoading = (c: LibretroCore): boolean => c.autostartBusy || debug.loadingFrames !== undefined;

// --- Saved state: kept in the webview state, which VS Code carries across a window reload.
// There is no reliable "about to reload" event, hence at regular intervals.
let currentFile: string | undefined;
let currentConfiguration: string | undefined;
let currentComputer: Computer | undefined;
/** settings that are not in the retro.json */
let trial: Emulation | undefined;
let lastSnapshot: string | undefined;
let saving = false;
let nextSave = 0;

async function saveState(): Promise<void> {
  if (!core || !running || saving) return;
  saving = true;
  const gen = generation;
  const from = performance.now();
  try {
    // While it loads there is no usable state; the program then starts again.
    const snapshot = isLoading(core) ? undefined : await packSnapshot(core.saveSnapshot());
    if (gen !== generation) return;
    lastSnapshot = snapshot;
    storeState();
  } catch (e) {
    console.warn('State not saved', e);
  } finally {
    saving = false;
    // An Amiga with much memory has a large state: save it less often, so that it does not cost more than a tenth.
    nextSave = performance.now() + (performance.now() - from) * 10;
  }
}

function storeState(): void {
  vscode.setState({
    file: currentFile, configuration: currentConfiguration, emulation: trial, computer: currentFile ? undefined : currentComputer, snapshot: lastSnapshot, paused: paused || debug.stopped,
    speed: speedSelect.value, joystick: joystickSelect.value, sound: soundWanted, columns: columnsSelect.value,
  });
}

setInterval(() => { if (performance.now() > nextSave && !paused && !debug.stopped) void saveState(); }, 2000);

// --- Clock: frames at the speed of the core, independent of the refresh rate of the monitor.
let speed = 1; // 0 = as fast as possible
let lastTime = performance.now();
let acc = 0;
let framesRun = 0;

/** One frame; false if the debugger stopped in the middle of it. */
function runFrame(): boolean {
  framesRun++;
  if (debug.runFrame()) return false;
  keyboard.frame();
  live.frame();
  return true;
}

function tick(now: number): void {
  requestAnimationFrame(tick);
  advance(now);
}

// When the source covers the tab, requestAnimationFrame rests. While debugging, or if a model waits, the program must run on.
// Chromium then throttles timers to one call per second, so catch up with the whole gap.
setInterval(() => {
  const now = performance.now();
  if ((debug.attached || live.busy) && now - lastTime > 100) advance(now, 1.5);
}, 50);

/** catchUp: at most this many seconds may be caught up, otherwise four frames. */
function advance(now: number, catchUp = 0): void {
  if (!core || !running || paused || debug.stopped) { lastTime = now; acc = 0; return; }
  if (!debug.scripted) pollGamepads();
  const before = framesRun;
  // Load without waiting: the typed LOAD and RUN, or the start of AmigaDOS, run as fast as possible, without sound.
  const loading = isLoading(core);
  if (speed === 0 || loading) {
    const end = performance.now() + (catchUp ? 250 : 11); // the rest of the 16 ms frame is left for display and input
    while (runFrame() && performance.now() < end);
  } else {
    const frameTime = 1 / core.av.fps / speed;
    const maxFrames = Math.ceil(Math.max(4 * Math.max(1, speed), catchUp / frameTime));
    acc += (now - lastTime) / 1000;
    for (let n = 0; acc >= frameTime && n < maxFrames; n++) {
      acc -= frameTime;
      if (!runFrame()) break;
    }
    if (acc > frameTime * maxFrames) acc = 0; // too far behind (hang, tab in the background): do not catch up
  }
  lastTime = now;
  if (framesRun !== before) {
    draw(core);
    const pcm = core.takeAudio();
    live.sound(pcm);
    if (speed !== 0 && !loading) audio.push(pcm); // silent at maximum speed
  }
}
requestAnimationFrame(tick);

const wantedPicture = (): Columns | 'both' => (columnsSelect.value === 'both' ? 'both' : columnsSelect.value === '80' ? 80 : 40);

function draw(c: LibretroCore): void {
  updateLoading();
  if (!loadingScreen.hidden) return;
  const { shown } = c;
  second.hidden = shown.length < 2;
  shown.forEach((of, i) => paint(c, of, i ? second : canvas, shown.length > 1));
}

/** Width by height of half a pixel: the PAL VIC draws 4.43 million pixels per second, where 7.375 million would be square. */
const VIC_PIXEL = 0.83;
const images = new WeakMap<HTMLCanvasElement, ImageData>();
/**
 * The VDC picture has more border than the one of the VIC-II. Next to each other only as much of it is shown that both
 * pictures and both text areas (320 × 200 and 640 × 400) have the same size. Its text starts at 112, 78 (NTSC 38), that
 * of the VIC-II at 32, 35 (NTSC 23).
 */
function paint(c: LibretroCore, of: Columns, to: HTMLCanvasElement, sameSize: boolean): void {
  const picture = c.picture(of);
  if (!picture) return;
  const { width, height, data } = picture;
  const ctx = to.getContext('2d')!;
  const crop = sameSize && of === 80 && width === 856;
  const w = crop ? 768 : width;
  const h = crop ? (height > 500 ? 544 : 494) : height;
  // The pixels of the VIC-20 are wide, and VICE draws two for each. Those of the Amiga and the Atari are nearly square, with NTSC tall.
  const tv = c.av.fps > 55 ? 0.86 : 1.04;
  const pixel = { vic20: VIC_PIXEL, amiga: tv, atari: tv }[c.computer.machine as string];
  to.classList.toggle('shaped', pixel !== undefined);
  if (pixel) to.style.setProperty('--ratio', String((w / h) * pixel));
  if (to.width !== w || to.height !== h) {
    to.width = w;
    to.height = h;
  }
  let image = images.get(to);
  if (!image || image.width !== width || image.height !== height) images.set(to, image = ctx.createImageData(width, height));
  image.data.set(data);
  ctx.putImageData(image, crop ? -48 : 0, crop ? (height > 500 ? -8 : 8) : 0);
  if (debug.stopped && of === 40 && c.chips[0] === 'vicii' && c.av.fps < 55) drawRaster(c, ctx); // only the VIC-II; NTSC pictures start at another line
}

/** While stopped in the debugger: where the raster beam is. The picture starts at raster line 16. */
function drawRaster(c: LibretroCore, ctx: CanvasRenderingContext2D): void {
  const { rasterLine, rasterCycle } = c.readRegisters();
  const y = rasterLine - 16 + 0.5;
  const x = (rasterCycle - 11) * 8;
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255, 80, 80, 0.8)';
  ctx.beginPath();
  ctx.moveTo(0, y);
  ctx.lineTo(ctx.canvas.width, y);
  ctx.stroke();
  ctx.fillStyle = '#ff5050';
  ctx.fillRect(x - 2, y - 2.5, 5, 5);
}

// --- Sound. The browser allows it only after a user action.
let soundWanted = root.dataset.sound !== 'false';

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
  storeState();
  canvas.focus();
});

function updateSoundButton(): void {
  const on = soundWanted && audio.running;
  setButton(soundButton, on ? 'unmute' : 'mute', on ? t('Turn sound off') : t('Turn sound on'));
}
updateSoundButton();

// --- Toolbar. After every use back to the picture so that the keyboard reaches the emulator.
/** Icon buttons as in VS Code: the name is in the tooltip and for screen readers. */
function setButton(button: HTMLButtonElement, icon: string, label: string): void {
  button.firstElementChild!.className = `codicon codicon-${icon}`;
  button.title = label;
  button.setAttribute('aria-label', label);
}

function setPaused(value: boolean): void {
  paused = value;
  updatePauseButton();
  audio.reset();
}

function updatePauseButton(): void {
  const halted = paused || debug.stopped;
  setButton(pauseButton, halted ? 'debug-continue' : 'debug-pause', halted ? t('Continue') : t('Pause'));
}

function togglePause(): void {
  if (debug.stopped) debug.resume(); // also without a debugger: a model has halted it
  else if (!debug.attached || !core) { setPaused(!paused); if (paused) live.userPaused(); }
  else debug.pause();
}

function reset(): void {
  debug.resume();
  core?.reset(true);
  debug.reloaded();
  if (core && running) draw(core); // also while paused
}

function setDriveLed(on: boolean): void {
  driveLed.classList.toggle('on', on);
  const label = on ? t('Drive active') : t('Drive idle');
  driveLed.setAttribute('aria-label', label);
  driveLed.title = label;
}

pauseButton.addEventListener('click', () => { togglePause(); void saveState(); canvas.focus(); });
byId('reset').addEventListener('click', () => { reset(); canvas.focus(); });
speedSelect.addEventListener('change', () => {
  speed = Number(speedSelect.value);
  acc = 0;
  configureAudio();
  storeState();
  canvas.focus();
});
joystickSelect.addEventListener('change', () => { releaseInputs(); storeState(); canvas.focus(); });

const settings = new Settings((msg) => vscode.postMessage(msg), () => canvas.focus());
byId('settingsButton').addEventListener('click', () => settings.toggle());

configurationSelect.addEventListener('change', () => { vscode.postMessage({ type: 'configure', name: configurationSelect.value }); canvas.focus(); });

columnsSelect.addEventListener('change', () => {
  if (core) {
    core.show(wantedPicture());
    draw(core); // also while paused
  }
  storeState();
  canvas.focus();
});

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
  const parts = [title, debug.stopped ? t('stopped in the debugger, raster line {0}', core.readRegisters().rasterLine) : paused ? t('paused') : isLoading(core) ? t('loading …') : `${Math.round((fps / core.av.fps) * 100)} %`];
  if (connected) parts.push('MCP');
  const s = audio.stats;
  if (audio.running && s && !paused && speed !== 0) {
    parts.push(t('Sound buffer {0} ms', Math.round(s.fill * 1000)));
    if (s.underruns) parts.push(t('Dropouts {0}', s.underruns));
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
  core?.joystick(main, (joystickPort() ? joyKeys : 0) | (pads[0] ? gamepadState(pads[0]) : 0) | live.joystick(main));
  core?.joystick(other, (pads[1] ? gamepadState(pads[1]) : 0) | live.joystick(other));
}

function releaseInputs(): void {
  keyboard.releaseAll();
  joyKeys = 0;
}

// --- Mouse of the Amiga: a click catches the pointer, Esc releases it. Then the movement no longer ends at the edge.
const hasMouse = () => running && core !== null && MACHINES[core.computer.machine].mouse === true;
let mouseButtons = 0;
/** Mouse pixels per pixel of the browser: the picture is larger than the 640 x 256 that the Amiga counts. */
const MOUSE_SPEED = 0.7;

canvas.addEventListener('mousedown', (e) => {
  if (!hasMouse()) return;
  // The click that catches the pointer does not reach the program.
  if (document.pointerLockElement !== canvas) { void Promise.resolve(canvas.requestPointerLock()).catch(() => {}); return; }
  setButtons(e.buttons);
});
window.addEventListener('mouseup', (e) => { if (mouseButtons) setButtons(e.buttons); });
canvas.addEventListener('mousemove', (e) => {
  if (hasMouse() && document.pointerLockElement === canvas) core!.mouse(e.movementX * MOUSE_SPEED, e.movementY * MOUSE_SPEED, mouseButtons);
});
canvas.addEventListener('contextmenu', (e) => { if (hasMouse()) e.preventDefault(); });
document.addEventListener('pointerlockchange', () => { if (document.pointerLockElement !== canvas) setButtons(0); });

function setButtons(buttons: number): void {
  mouseButtons = buttons & 3;
  if (hasMouse()) core!.mouse(0, 0, mouseButtons);
}

function releaseMouse(): void {
  mouseButtons = 0;
  if (document.pointerLockElement) document.exitPointerLock();
}

// --- Keyboard, only with focus on the picture. stopPropagation: VS Code would otherwise also pass
// webview keys to its shortcuts (F1, F5 …). Cmd and Ctrl+Shift shortcuts go to VS Code.
const DEBUG_KEYS = new Set(['F5', 'F6', 'F10', 'F11']);
canvas.addEventListener('keydown', (e) => {
  userAction();
  if (e.code === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) vscode.postMessage({ type: 'toggleFullscreen' });
    return;
  }
  // While debugging, continue, pause and step belong to VS Code even if the emulator has the focus.
  if (debug.attached && DEBUG_KEYS.has(e.code)) return;
  if (e.metaKey || (e.ctrlKey && e.shiftKey)) { releaseInputs(); return; }
  const joy = joystickPort() ? joystickKey(e.code, core ? MACHINES[core.computer.machine].fireButtons : 1) : undefined;
  if (joy !== undefined) joyKeys |= joy;
  else if (!e.repeat && !keyboard.press(e)) return;
  e.preventDefault();
  e.stopPropagation();
});
canvas.addEventListener('keyup', (e) => {
  const joy = joystickPort() ? joystickKey(e.code, core ? MACHINES[core.computer.machine].fireButtons : 1) : undefined;
  if (joy !== undefined) joyKeys &= ~joy;
  else keyboard.release(e.code);
  e.preventDefault();
});
canvas.addEventListener('blur', releaseInputs);

// --- Fullscreen. Only the extension host can toggle it (EmulatorPanel.toggleFullscreen).
const fullscreenButton = byId<HTMLButtonElement>('fullscreen');
let fullscreen = false;
let idleTimer = 0;
let sizeTimer = 0;

function showBar(): void {
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  if (fullscreen) idleTimer = window.setTimeout(() => document.body.classList.add('idle'), 2000);
}

/** Report only once VS Code's animation is over. */
function reportSize(): void {
  clearTimeout(sizeTimer);
  if (fullscreen) sizeTimer = window.setTimeout(() => vscode.postMessage({ type: 'fullscreenSize', fills: innerWidth > outerWidth * 0.9 }), 1000);
}

function setFullscreen(on: boolean): void {
  fullscreen = on;
  document.body.classList.toggle('fullscreen', on);
  setButton(fullscreenButton, on ? 'screen-normal' : 'screen-full', on ? t('Exit fullscreen') : t('Fullscreen'));
  showBar();
  reportSize();
  canvas.focus();
}

fullscreenButton.addEventListener('click', () => vscode.postMessage({ type: 'toggleFullscreen' }));
root.addEventListener('dblclick', () => { if (!hasMouse()) vscode.postMessage({ type: 'toggleFullscreen' }); }); // on the Amiga a double click belongs to its mouse
window.addEventListener('mousemove', showBar);
window.addEventListener('resize', reportSize);
// The keyboard belongs to the first picture; a click anywhere must not take the focus away from it.
root.addEventListener('mousedown', (e) => { e.preventDefault(); userAction(); canvas.focus(); });

// --- Messages from the extension host.
window.addEventListener('message', (e: MessageEvent<HostMessage>) => {
  const msg = e.data;
  switch (msg.type) {
    case 'load':
      vscode.postMessage({ type: 'received' });
      coresBase = msg.cores;
      void start({ name: msg.name, file: msg.file, data: new Uint8Array(msg.data), emulation: msg.emulation, configuration: msg.configuration, configurations: msg.configurations, system: msg.system, unsaved: msg.unsaved, manifest: msg.manifest, kickstart: msg.kickstart }, msg.restore ? restored : undefined);
      break;
    case 'boot':
      vscode.postMessage({ type: 'received' });
      coresBase = msg.cores;
      void start(undefined, msg.restore ? restored : undefined, msg.computer, msg.system, msg.kickstart);
      break;
    case 'missing':
      generation++; // also ends a start that is under way
      running = false;
      audio.reset();
      loadingScreen.hidden = true;
      missing.hidden = false;
      status.textContent = byId('missingText').textContent = msg.pack ?? t('The ROMs of the {0} are missing.', msg.name);
      missingPack = msg.pack !== undefined;
      byId('installRoms').textContent = missingPack ? t('Install Extension') : t('Install ROMs …');
      break;
    case 'reset':
      reset();
      break;
    case 'fullscreen':
      setFullscreen(msg.on);
      break;
    case 'debug':
      handleDebug(msg.id, msg.request);
      break;
    case 'live':
      void handleLive(msg.id, msg.request);
      break;
    case 'connected':
      connected = msg.on;
      if (!connected) live.release();
      break;
    case 'pause':
      setPaused(msg.paused);
      void saveState();
      break;
  }
});

function handleDebug(id: number, request: DebugRequest): void {
  try {
    const result = debug.handle(request);
    // The debugger takes over a manual pause, otherwise it would be halted twice.
    if (request.op === 'attach' && paused) {
      setPaused(false);
      if (core) debug.pause();
    }
    updatePauseButton();
    vscode.postMessage({ type: 'debugResult', id, result });
  } catch (e) {
    vscode.postMessage({ type: 'debugResult', id, error: (e as Error).message });
  }
}

async function handleLive(id: number, request: LiveRequest): Promise<void> {
  try {
    const result = await live.handle(request);
    if (core && request.op === 'load') draw(core); // also while halted
    vscode.postMessage({ type: 'debugResult', id, result });
  } catch (e) {
    vscode.postMessage({ type: 'debugResult', id, error: (e as Error).message });
  }
}

// The host says what to start, because it has the ROMs. After a reload restored is what was saved for it.
const restored = vscode.getState();
vscode.postMessage({ type: 'ready' });

