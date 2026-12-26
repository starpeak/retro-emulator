// MCP server and emulator tab: the server as a process of its own, the tab played by a core in Node that runs against the clock.
'use strict';
const assert = require('assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { LibretroCore } = require('../out/core/libretro/LibretroCore');
const { coreOptions } = require('../out/core/libretro/coreOptions');
const { computerFor } = require('../out/core/libretro/machines');
const { DebugController } = require('../out/debug/DebugController');
const { nodeCores } = require('../out/headless/nodeCores');
const { Keyboard } = require('../out/input/Keyboard');
const { LiveControl } = require('../out/live/LiveControl');
const { serveTab } = require('../out/live/server');
const { decode, encode } = require('../out/live/codec');
const { resolveProgram } = require('../out/manifest');
const { romFolder } = require('../out/roms');

const root = path.join(__dirname, '..');
const demo = path.join(root, 'examples', 'c64', 'demo-asm', 'demo.prg');
const basic = path.join(root, 'examples', 'c64', 'demo-bas', 'demo.prg');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 're-mcp-tab-'));
const tabs = path.join(home, '.retro-emulator', 'tabs');
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));
const test = async (name, fn) => { const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** As main.ts in the webview, four times as fast. */
class Tab {
  core = null; keyboard = new Keyboard(() => {}); paused = false; debugging = false; connected = []; asked = [];
  debug = new DebugController((e) => this.live.event(e));
  live = new LiveControl(this.debug, { core: () => this.core, keyboard: () => this.keyboard, paused: () => this.paused, setPaused: (v) => { this.paused = v; }, loading: () => this.core.autostartBusy });
  timer = setInterval(() => {
    for (let i = 0; i < 4 && this.core && !this.paused && !this.debug.stopped; i++) {
      for (const port of [1, 2]) this.core.joystick(port, this.live.joystick(port));
      if (this.debug.runFrame()) break;
      this.keyboard.frame();
      this.live.frame();
    }
    if (this.core) this.live.sound(this.core.takeAudio());
  }, 20);
  async start({ program: wanted, configuration, computer }) {
    const program = wanted && resolveProgram(wanted, configuration).program;
    const data = program && new Uint8Array(fs.readFileSync(program));
    const name = program && path.basename(program);
    computer ??= computerFor(name, data, {});
    const core = await LibretroCore.create(await nodeCores(computer.machine), coreOptions(computer, program && { name, data }));
    this.file = program;
    this.keyboard = new Keyboard((k, down) => core.key(k, down), computer);
    this.debug.setCore(core);
    this.core = core;
    this.paused = false;
    this.live.started();
  }
  host = {
    info: async () => ({ ...this.live.handle({ op: 'info' }), file: this.file, debugging: this.debugging }),
    start: (what) => this.start(what),
    debug: async (r) => { this.asked.push(r.op); return this.debug.handle(r); },
    live: async (r) => this.live.handle(r),
    connected: (on) => { this.connected.push(on); if (!on) { this.live.release(); this.debug.handle({ op: 'detach' }); } },
  };
}

const child = spawn(process.execPath, [path.join(root, 'out', 'mcp', 'server.js')], { cwd: root, stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, HOME: home, USERPROFILE: home, RETRO_EMULATOR_ROMS: romFolder() } });
const waiting = new Map();
let rest = '', id = 0;
child.stdout.setEncoding('utf8').on('data', (d) => {
  const parts = (rest + d).split('\n');
  rest = parts.pop();
  for (const p of parts) { const m = JSON.parse(p); waiting.get(m.id)(m.result); waiting.delete(m.id); }
});
const raw = (name, args = {}) => new Promise((r) => { waiting.set(++id, r); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n'); });
const call = async (name, args) => { const r = await raw(name, args); assert.ok(!r.isError, `${name}: ${r.content[0].text}`); return r.content[0].text ?? r.content[0]; };
const fails = async (name, args, text) => { const r = await raw(name, args); assert.equal(r.isError, true, r.content[0].text); assert.match(r.content[0].text, text); };

(async () => {
  const tab = new Tab();
  let end;
  await test('Bytes survive the way over the socket', () => {
    const v = { a: new Uint8Array([0, 255, 10]), b: [Buffer.from('x')], c: { $bytes: 1 } };
    const back = decode(encode({ a: v.a, n: null }));
    assert.deepEqual(back, { a: v.a, n: null });
    assert.ok(!encode({ s: 'a\nb', a: v.a }).includes('\n'));
  });
  await test('Without a tab: a hint; files of windows that have crashed go away', async () => {
    await fails('tab', { action: 'attach' }, /No emulator tab found/);
    fs.mkdirSync(tabs, { recursive: true });
    fs.writeFileSync(path.join(tabs, 'old.json'), JSON.stringify({ pid: 2 ** 30, address: path.join(home, 'none'), token: 'x', folders: [root] }));
    await fails('tab', { action: 'attach' }, /No emulator tab found/);
    assert.deepEqual(fs.readdirSync(tabs), []);
    await fails('tab', { action: 'pause' }, /action attach first/);
  });
  await test('Only with the token, and only for this user', async () => {
    end = await serveTab(tab.host, [root], tabs);
    const [file] = fs.readdirSync(tabs);
    const r = JSON.parse(fs.readFileSync(path.join(tabs, file), 'utf8'));
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(path.join(tabs, file)).mode & 0o77, 0);
      assert.equal(fs.statSync(path.dirname(r.address)).mode & 0o77, 0);
    }
    for (const token of ['', 'x'.repeat(64), `${r.token}0`]) {
      const s = net.connect(r.address);
      let got = '';
      s.on('data', (d) => { got += d; }).on('error', () => {});
      s.write(`${token}\n${encode({ id: 1, method: 'info' })}\n`);
      await new Promise((ok) => s.once('close', ok));
      assert.equal(got, '');
    }
    assert.deepEqual(tab.connected, []);
  });
  await test('Attach to what runs: text, picture, typing, it goes on between calls', async () => {
    await fails('tab', { action: 'attach' }, /Nothing is running in the tab yet/);
    await tab.start({ computer: { machine: 'c64' } });
    assert.match(await call('tab', { action: 'attach' }), /In the tab: BASIC on a C64[^]*runs on/);
    assert.deepEqual(tab.connected, [true]);
    await call('run', { frames: 150 });
    assert.match(await call('screen_text'), /COMMODORE 64 BASIC V2/);
    assert.match(await call('type', { text: 'print 6*7\n' }), /10 keys typed[^]*runs on/);
    assert.match(await call('screen_text'), /\| 42 /);
    assert.equal((await call('screenshot')).mimeType, 'image/png');
    const before = tab.debug.handle({ op: 'cells', list: [[0xa1, 2]] })[0];
    await sleep(400);
    assert.notDeepEqual(tab.debug.handle({ op: 'cells', list: [[0xa1, 2]] })[0], before);
    await fails('type', { text: '€' }, /no character/);
    await call('joystick', { press: ['fire'], hold: true });
    assert.equal(await call('evaluate', { expression: '[$dc00] & 16' }), '$00 (0)');
    await call('joystick', { press: [] });
    assert.equal(await call('evaluate', { expression: '[$dc00] & 16' }), '$10 (16)');
    await fails('evaluate', { expression: 'a' }, /pause/);
    await fails('step', {}, /pause/);
  });
  await test('Halt, exact frames, snapshot, go on; the pause button of the user', async () => {
    assert.match(await call('tab', { action: 'pause' }), /Paused[^]*PC \$/);
    const cycles = () => tab.debug.handle({ op: 'state' }).cycles;
    const from = cycles();
    await sleep(100);
    assert.equal(cycles(), from);
    await call('snapshot', { action: 'save' });
    assert.match(await call('run', { frames: 10 }), /No stop after 10 frames[^]*PC \$/);
    assert.ok(Math.abs(cycles() - from - 10 * 19656) < 19656, `${cycles() - from}`);
    await call('snapshot', { action: 'load' });
    assert.equal(cycles(), from);
    await call('type', { text: 'a' });
    assert.ok(tab.debug.stopped);
    await call('tab', { action: 'continue' });
    assert.ok(!tab.debug.stopped);
    setTimeout(() => { tab.paused = true; tab.live.userPaused(); }, 100);
    assert.match(await call('run', { frames: 5000 }), /^Paused after/);
    assert.match(await call('tab', { action: 'pause' }), /PC/); // the debugger takes over
    assert.equal(tab.paused, false);
  });
  await test('Start a program in the tab: symbols, breakpoint, step, source', async () => {
    await fails('start', { tab: true, program: demo, stop_at_entry: true }, /Not together with tab/);
    assert.match(await call('start', { tab: true, program: demo }), /demo\.prg on a C64[^]*Symbols: demo\.dbg/);
    await call('breakpoints', { list: [{ at: 'nextRow' }] });
    const stop = await call('run', { frames: 500 });
    assert.match(stop, /Stopped at breakpoint[^]*nextRow[^]*> +\d+/);
    assert.match(await call('step', { count: 2 }), /Path:[^]*Step done/);
    assert.match(await call('disassemble', { count: 3 }), /^> /m);
    assert.match(await call('video'), /VIC-II/);
    await call('write_memory', { at: '$c000', bytes: [1, 2, 255] });
    assert.match(await call('read_memory', { at: '$c000', length: 3 }), /01 02 FF/);
    assert.match(await call('set_register', { name: 'x', value: '$42' }), /X \$42|X=\$42|X:42|42/);
    await call('breakpoints', { list: [{ at: 'half', on: 'write' }] });
    assert.match(await call('run', { frames: 500 }), /Stopped at data breakpoint/);
  });
  await test('The user starts something else, or debugs it', async () => {
    await call('breakpoints', { list: [] });
    await call('tab', { action: 'continue' });
    const run = raw('run', { frames: 5000 });
    await sleep(100);
    await tab.start({ program: basic });
    assert.match((await run).content[0].text, /Another program was started/);
    await call('run', { frames: 250 });
    await call('tab', { action: 'pause' });
    assert.match(await call('symbols'), /^s = /m);
    await call('breakpoints', { list: [{ at: '420' }] });
    assert.match(await call('run', { frames: 3000 }), /BASIC line 420/);
    tab.debugging = true;
    await fails('breakpoints', { list: [] }, /user is debugging/);
    assert.match(await call('tab', { action: 'attach' }), /The user is debugging it/);
    tab.debugging = false;
  });
  await test('Amiga: the addresses are known as soon as the program is in memory', async () => {
    assert.match(await call('start', { tab: true, program: path.join(root, 'examples', 'amiga', 'demo-asm', 'demo.adf') }), /demo\.adf on an Amiga/);
    await fails('breakpoints', { list: [{ at: 'showCube' }] }, /showCube/);
    for (let i = 0; !/showCube/.test(await call('symbols', { filter: 'showCube' })); i++) {
      assert.ok(i < 60);
      await call('run', { frames: 50 });
    }
    await call('breakpoints', { list: [{ at: 'showCube' }] });
    assert.match(await call('run', { frames: 1000 }), /Stopped at breakpoint[^]*showCube/);
    assert.match(await call('mouse', { dx: 5, frames: 3 }), /frames/);
    await call('breakpoints', { list: [] });
    // Somebody else has attached to it: the program is found in memory.
    await call('tab', { action: 'release' });
    await call('tab', { action: 'attach' });
    await call('breakpoints', { list: [{ at: 'showCube' }] });
    assert.match(await call('run', { frames: 100 }), /Stopped at breakpoint[^]*showCube/);
    await call('breakpoints', { list: [] });
  });
  await test('Release and the computer of its own; closing VS Code', async () => {
    assert.match(await call('tab', { action: 'release' }), /released/);
    await sleep(100);
    assert.deepEqual(tab.connected, [true, false, true, false]);
    assert.ok(!tab.debug.stopped);
    await fails('state', {}, /Call start first/);
    await call('start', { program: demo, stop_at_entry: true });
    const own = await call('state');
    await call('tab', { action: 'attach' });
    await call('tab', { action: 'release' });
    assert.equal(await call('state'), own);
    await call('tab', { action: 'attach' });
    end();
    await sleep(100);
    await fails('screen_text', {}, /connection to VS Code has ended/);
    assert.deepEqual(fs.readdirSync(tabs), []);
    await call('tab', { action: 'release' });
    assert.equal(await call('state'), own);
  });
  clearInterval(tab.timer);
  child.stdin.end();
  process.exit(0);
})().catch((e) => { console.error(e); child.kill(); process.exit(1); });
