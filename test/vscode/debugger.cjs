// Runs in the extension host of a VS Code test instance (run.mjs).
'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');

// The one that is tested: this folder, or an unpacked package.
const extension = vscode.extensions.all.find((e) => /\.retro-emulator$/.test(e.id)).extensionPath;
/** The module that VS Code has loaded. On Windows the letter of its drive may be written differently, and Node would load it once more. */
const built = (name) => {
  const file = path.join(extension, 'out', `${name}.js`);
  return require(Object.keys(require.cache).find((f) => f.toLowerCase() === file.toLowerCase()) ?? file);
};

const examples = process.env.RETRO_EXAMPLES; // a copy, see run.mjs
const demo = path.join(examples, 'c64/demo-asm');
const asm = vscode.Uri.file(path.join(demo, 'demo.asm'));
const lines = fs.readFileSync(asm.fsPath, 'utf8').split('\n');
const lineAfter = (label) => lines.indexOf(`${label}:`) + 1; // 0-based, first line after the label
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const events = [];
const received = [];
const replies = [];
let lastText = "";
const shownText = (d) => { lastText = d.getText(); return true; };
let wake = () => {};

async function event(name, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const i = events.findIndex((e) => e.event === name);
    if (i >= 0) return events.splice(i, 1)[0].body;
    if (Date.now() > end) throw new Error(`event ${name} did not arrive; got: ${JSON.stringify(events)}`);
    await Promise.race([sleep(100), new Promise((r) => { wake = r; })]);
  }
}
const until = async (what, fn) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await sleep(50); } throw new Error(`did not happen: ${what}`); };
// Not activeDebugSession: VS Code may go on naming a session that has ended although the next one is running.
let current;
const session = () => current;
/** Ends the session and waits until VS Code is really done with it; before that it refuses a new one. */
const stop = async () => {
  const ended = new Promise((r) => { const s = vscode.debug.onDidTerminateDebugSession(() => { s.dispose(); r(); }); });
  await vscode.debug.stopDebugging(session());
  await ended;
  await until('no session', () => !session());
};
/** Shows a file and waits until it really is the active one: without the focus of the system, VS Code may stay in another editor. */
const show = async (uri) => {
  let editor;
  await until(`${path.basename(uri.fsPath)} is active`, async () => {
    editor = await vscode.window.showTextDocument(uri, { viewColumn: vscode.ViewColumn.One });
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    return vscode.window.activeTextEditor?.document.uri.toString() === uri.toString();
  });
  return editor;
};
const top = async () => (await session().customRequest('stackTrace', { threadId: 1 })).stackFrames;
const only = process.env.ONLY && new RegExp(process.env.ONLY); // single steps
const test = async (name, fn) => { if (only && !only.test(name)) return; const t = Date.now(); await fn(); console.log(`ok  ${name} (${Date.now() - t} ms)`); };

exports.run = async () => {
  try {
    vscode.debug.onDidStartDebugSession((x) => { current = x; });
    vscode.debug.onDidTerminateDebugSession((x) => { if (x === current) current = undefined; });
    vscode.debug.registerDebugAdapterTrackerFactory('c64', {
      createDebugAdapterTracker: () => ({ onWillReceiveMessage: (m) => received.push([m.command, m.arguments]), onDidSendMessage: (m) => { if (m.type === 'response') replies.push(m); if (m.type === 'response') received.push([`-> ${m.command}`, m.success, m.message]); if (m.type === 'event') { events.push(m); wake(); } } }),
    });
    const doc = await vscode.workspace.openTextDocument(asm);
    const bp = new vscode.SourceBreakpoint(new vscode.Location(asm, new vscode.Position(lineAfter('nextRow'), 0)));

    await test('F5 on the source file: breakpoint in the interrupt stops, source shows the line', async () => {
      await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
      assert.equal(doc.languageId, 'asm6502');
      vscode.debug.addBreakpoints([bp]);
      // Without launch.json: empty configuration, the program is next to the source.
      assert.ok(await vscode.debug.startDebugging(undefined, { type: 'c64', request: 'launch', name: 'C64' }));
      assert.equal((await event('stopped')).reason, 'breakpoint');
      const frames = await top();
      assert.deepEqual([frames[0].name, frames[0].line, frames[0].source.path], ['nextRow', lineAfter('nextRow') + 1, asm.fsPath]);
      await until('cursor on the line', () => vscode.window.activeTextEditor?.selection.active.line === lineAfter('nextRow'));
      await until('selected stack frame', () => vscode.debug.activeStackItem);
    });

    await test(`Interface in the display language (${vscode.env.language})`, async () => {
      const { html } = built('panel/EmulatorPanel').EmulatorPanel.active.panel.webview;
      const { title } = vscode.extensions.all.find((e) => e.packageJSON.name === 'retro-emulator').packageJSON.contributes.commands.find((c) => c.command === 'retroEmulator.fullscreen');
      const german = vscode.env.language === 'de';
      assert.ok(html.includes(german ? 'Zurücksetzen' : 'Reset'));
      assert.equal(title.value ?? title, german ? 'Vollbild umschalten' : 'Toggle Fullscreen');
    });

    await test('Values in the source and start button', async () => {
      const values = await vscode.commands.executeCommand('vscode.executeInlineValueProvider', asm, new vscode.Range(0, 0, lines.length - 1, 0),
        { frameId: 1, stoppedLocation: new vscode.Range(lineAfter('nextRow'), 0, lineAfter('nextRow'), 0) }).then((v) => v, (e) => e.message);
      if (Array.isArray(values)) {
        assert.ok(values.some((v) => /^musicRow = \$/.test(v.text)));
        assert.ok(values.some((v) => /^A \$.. {2}X/.test(v.text)));
      } else {
        const v = await session().customRequest('inlineValues', { labels: ['musicRow'] });
        assert.match(v.labels.musicRow, /^\$/);
        console.log('  (provider not directly reachable, only the request was checked)');
      }
      assert.ok((await vscode.commands.getCommands()).includes('retroEmulator.fullscreen'));
      assert.ok((await vscode.commands.getCommands()).includes('retroEmulator.installAmigaTools'));
    });

    await test('Steps through the commands of VS Code', async () => {
      const line = async () => (await top())[0].line;
      const before = await line();
      await vscode.commands.executeCommand('workbench.action.debug.stepOver');
      assert.equal((await event('stopped')).reason, 'step');
      assert.equal(await line(), before + 1);
      await vscode.commands.executeCommand('workbench.action.debug.stepOut');
      await event('stopped');
      assert.match(lines[(await line()) - 1], /jsr playBass/);
    });

    await test('Hidden emulator tab: keeps running while debugging', async () => {
      const tab = vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((t) => t.label === 'Retro Emulator');
      fs.writeFileSync(path.join(demo, 'cover.txt'), 'hides the emulator');
      await vscode.window.showTextDocument(vscode.Uri.file(path.join(demo, 'cover.txt')), { viewColumn: tab.group.viewColumn, preview: false });
      await until('tab hidden', () => !tab.isActive);
      for (let i = 0; i < 5; i++) {
        await vscode.commands.executeCommand('workbench.action.debug.continue');
        assert.equal((await event('stopped', 10000)).reason, 'breakpoint');
      }
    });

    await test('A stop without source opens the disassembly', async () => {
      vscode.debug.removeBreakpoints([bp]);
      await sleep(300);
      events.length = 0;
      await session().customRequest('setInstructionBreakpoints', { breakpoints: [{ instructionReference: '0xFCE2' }] });
      await vscode.commands.executeCommand('workbench.action.debug.continue');
      await vscode.commands.executeCommand('retroEmulator.reset');
      await event('stopped');
      await until('Disassembly', () => vscode.window.tabGroups.all.some((g) => /^disassembl/i.test(g.activeTab?.label)));
    });

    await test('Restart and end', async () => {
      await session().customRequest('setInstructionBreakpoints', { breakpoints: [] });
      events.length = 0;
      vscode.debug.addBreakpoints([bp]);
      await sleep(300);
      await vscode.commands.executeCommand('workbench.action.debug.restart');
      assert.equal((await event('stopped')).reason, 'breakpoint');
      const ended = new Promise((r) => vscode.debug.onDidTerminateDebugSession(r));
      await vscode.commands.executeCommand('workbench.action.debug.stop');
      await ended;
      assert.ok(vscode.window.tabGroups.all.flatMap((g) => g.tabs).some((t) => t.label === 'Retro Emulator'), 'tab stays open');
    });

    await test('Test explorer: runs the tests of the demo, new file, single test, unsaved change, continuous run', async () => {
      const { onDidFinishRun } = built('test/explorer');
      // Without the focus of the system, VS Code would go on naming this one as the active editor.
      await vscode.window.tabGroups.close(vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.label === 'cover.txt'));
      const run = async (command) => {
        const done = new Promise((r) => { const s = onDidFinishRun((e) => { s.dispose(); r(e); }); });
        await vscode.commands.executeCommand(command);
        return Promise.race([done, sleep(30000).then(() => { throw new Error('test run did not finish'); })]);
      };
      const all = await run('testing.runAll');
      assert.deepEqual([...all.failed], []);
      assert.equal(all.passed.length, 6);
      // A single test at the cursor, in a file of its own that is new in the workspace.
      const file = vscode.Uri.file(path.join(demo, 'temporary.c64test'));
      try {
        await vscode.workspace.fs.writeFile(file, Buffer.from('program demo.prg\ntest "good"\n  call nextColumn\ntest "bad"\n  expect [half] == 1\n'));
        const editor = await show(file);
        assert.equal(editor.document.languageId, 'c64test');
        editor.selection = new vscode.Selection(4, 0, 4, 0);
        await sleep(500);
        const one = await run('testing.runAtCursor');
        assert.deepEqual([one.passed, [...one.failed.keys()]], [[], ['bad']]);
        assert.match(one.failed.get('bad'), vscode.env.language === 'de' ? /ist \$00/ : /is \$00/);
        await editor.edit((e) => e.replace(new vscode.Range(4, 0, 4, 100), '  expect [half] == 0'));
        assert.deepEqual((await run('testing.runCurrentFile')).passed.sort(), ['bad', 'good']);
        // Continuous run: a new build starts the tests by itself.
        await vscode.commands.executeCommand('testing.startContinuousRun');
        await sleep(1000);
        const again = new Promise((r) => { const s = onDidFinishRun((e) => { s.dispose(); r(e); }); });
        fs.utimesSync(path.join(demo, 'demo.prg'), new Date(), new Date());
        const built = await Promise.race([again, sleep(30000).then(() => { throw new Error('no run after the build'); })]);
        assert.deepEqual([built.passed.length, built.failed.size], [8, 0]);
        await vscode.commands.executeCommand('testing.stopContinuousRun');
      } finally {
        await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
        await vscode.workspace.fs.delete(file);
      }
    });

    console.log(`  window focused: ${vscode.window.state.focused}`);
    await test('Debug a test at the cursor: breakpoints in the test and in the program, failure, pass', async () => {
      const { onDidFinishRun } = built('test/explorer');
      // Not the file of the step before: VS Code may reload its old text late, which moves breakpoints.
      const file = vscode.Uri.file(path.join(demo, 'breakpoints.c64test'));
      vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
      const debugTest = async (line) => {
        vscode.window.activeTextEditor.selection = new vscode.Selection(line, 0, line, 0);
        await sleep(300); // until VS Code itself knows the new position
        events.length = 0;
        const done = new Promise((r) => { const s = onDidFinishRun((e) => { s.dispose(); r(e); }); });
        await vscode.commands.executeCommand('testing.debugAtCursor');
        return Promise.race([done, sleep(30000).then(() => 'not finished')]);
      };
      const go = () => vscode.commands.executeCommand('workbench.action.debug.continue');
      try {
        await vscode.workspace.fs.writeFile(file, Buffer.from('program demo.prg\ntest "good"\n  call nextColumn\ntest "bad"\n  call nextColumn\n  expect [half] == 9\n'));
        await show(file);
        const inTest = new vscode.SourceBreakpoint(new vscode.Location(file, new vscode.Position(4, 0)));
        const inProgram = new vscode.SourceBreakpoint(new vscode.Location(asm, new vscode.Position(lineAfter('nextColumn'), 0)));
        vscode.debug.addBreakpoints([inTest, inProgram]);
        await sleep(500);
        const bad = debugTest(5);
        assert.equal((await event('stopped')).reason, 'breakpoint');
        assert.deepEqual((await top()).slice(0, 1).map((f) => [f.name, f.line, f.source.path]), [['test "bad"', 5, file.fsPath]]);
        await go();
        assert.equal((await event('stopped')).reason, 'breakpoint');
        assert.deepEqual((await top()).slice(0, 2).map((f) => f.name), ['nextColumn', 'test "bad"']);
        await go();
        const stopped = await event('stopped');
        assert.equal(stopped.reason, 'exception');
        assert.equal((await top())[0].line, 6);
        await until('cursor on the failing line', () => vscode.window.activeTextEditor?.document.uri.fsPath === file.fsPath && vscode.window.activeTextEditor.selection.active.line === 5);
        await go(); // ends the test
        assert.deepEqual([...(await bad).failed.keys()], ['bad']);
        vscode.debug.removeBreakpoints([inTest, inProgram]);
        await show(file);
        assert.deepEqual((await debugTest(2)).passed, ['good']);
        // Several in a row: the next session starts right after the end of the one before.
        await show(file);
        await sleep(300);
        events.length = 0;
        const all = new Promise((r) => { const s = onDidFinishRun((e) => { s.dispose(); r(e); }); });
        void vscode.commands.executeCommand('testing.debugCurrentFile'); // returns only at the end of the run
        assert.equal((await event('stopped')).reason, 'exception');
        await go();
        const { passed, failed } = await Promise.race([all, sleep(30000).then(() => { throw new Error('not finished'); })]);
        assert.deepEqual([passed, [...failed.keys()]], [['good'], ['bad']]);
      } finally {
        vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
        await show(file);
        await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
        await vscode.workspace.fs.delete(file);
      }
    });

    await test('Data breakpoint through VS Code', async () => {
      events.length = 0;
      // With the disassembly of an earlier test in front, VS Code would stay there.
      const editor = await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One });
      editor.selection = new vscode.Selection(0, 0, 0, 0);
      assert.ok(await vscode.debug.startDebugging(undefined, { type: 'c64', request: 'launch', name: 'C64', program: path.join(demo, 'demo.prg') }));
      const id = await session().customRequest('dataBreakpointInfo', { variablesReference: 2, name: 'half' });
      await session().customRequest('setDataBreakpoints', { breakpoints: [{ dataId: id.dataId, accessType: 'write' }] });
      const stopped = await event('stopped');
      assert.equal(stopped.reason, 'data breakpoint');
      assert.match(stopped.text, /^half \(\$[0-9A-F]{4}\) .*demo\.asm:\d+\)$/);
      const { line } = (await top())[0];
      await until('cursor on the line behind the write', () => vscode.window.activeTextEditor?.document.uri.fsPath === asm.fsPath && vscode.window.activeTextEditor.selection.active.line === line - 1);
      await stop();
    });

    await test('C128 through retro.json: own core, 80 columns, VDC in the variables; afterwards the C64 again', async () => {
      const program = path.resolve(demo, '../../c128/demo-asm/retro.json');
      for (const [prg, name] of [[program, 'C128'], [path.join(demo, 'demo.prg'), 'C64']]) {
        events.length = 0;
        assert.ok(await vscode.debug.startDebugging(undefined, { type: 'c64', request: 'launch', name, program: prg, stopOnEntry: true }));
        assert.equal((await event('stopped', 15000)).reason, 'entry');
        const [frame] = await top();
        assert.equal(frame.name, 'start');
        assert.equal(frame.source.path, path.join(path.dirname(prg), 'demo.asm'));
        const { scopes } = await session().customRequest('scopes', { frameId: frame.id });
        assert.equal(scopes.some((s) => s.name === 'VDC'), name === 'C128');
        await stop();
      }
    });

    await test('Pack: missing at first, its computer starts once it is there, without a new window', async () => {
      const folder = path.dirname(extension);
      const pack = fs.readdirSync(folder).find((n) => /\.retro-emulator-amiga-/.test(n));
      if (!pack || fs.existsSync(path.join(extension, 'media', 'cores'))) { console.log('  skipped: only with EXTENSION, and with the packs next to it'); return; }
      const { EmulatorPanel } = built('panel/EmulatorPanel');
      EmulatorPanel.active?.panel.dispose();
      const away = path.join(folder, 'away');
      fs.renameSync(path.join(folder, pack), away);
      const sent = [], errors = [];
      try {
        const tab = EmulatorPanel.show(vscode.Uri.file(extension));
        const { webview } = tab.panel;
        const post = webview.postMessage.bind(webview);
        webview.postMessage = (m) => { sent.push(m); return post(m); };
        webview.onDidReceiveMessage((m) => { if (m.type === 'error') errors.push(m); });
        tab.boot({ machine: 'amiga', model: 'A500' });
        await until('message about the pack', () => sent.some((m) => m.type === 'missing' && /retro-emulator-amiga/.test(m.pack)));
        await tab.info(); // The page is there, as for a user who clicks on its button. VS Code can lose one that begins again while it still loads.
      } finally { fs.renameSync(away, path.join(folder, pack)); }
      const tab = EmulatorPanel.active;
      tab.restart();
      await until('the Amiga is sent to the page', () => sent.some((m) => m.type === 'boot'));
      // Only a page that was allowed to load the core can answer with pictures that have run.
      const info = () => Promise.race([tab.info(), sleep(1000)]);
      for (let end = Date.now() + 20000; !(await info())?.computer;) {
        if (Date.now() > end) assert.fail(`does not start: ${JSON.stringify([sent.map((m) => m.type), errors])}`);
        await sleep(100);
      }
      assert.equal((await tab.info()).computer.machine, 'amiga');
      await tab.live({ op: 'run', frames: 50 });
      assert.deepEqual(errors, []);
    });

    await test('ZX Spectrum: attach the debugger to BASIC in the tab, registers of the Z80, disassembly, step', async () => {
      const { EmulatorPanel } = built('panel/EmulatorPanel');
      const tab = EmulatorPanel.show(vscode.Uri.file(extension));
      tab.boot({ machine: 'spectrum' });
      const info = () => Promise.race([tab.info(), sleep(1000)]).catch(() => undefined);
      for (let end = Date.now() + 20000; (await info())?.computer?.machine !== 'spectrum';) { assert.ok(Date.now() < end, 'does not start'); await sleep(100); }
      events.length = 0;
      assert.ok(await vscode.debug.startDebugging(undefined, { type: 'c64', request: 'attach', name: 'Spectrum' }));
      await until('attached', () => session());
      await session().customRequest('pause', { threadId: 1 });
      await event('stopped');
      const { variables } = await session().customRequest('variables', { variablesReference: 1 });
      assert.deepEqual(variables.map((v) => v.name).slice(0, 9), ['PC', 'A', 'F', 'BC', 'DE', 'HL', 'IX', 'IY', 'SP']);
      const { result } = await session().customRequest('evaluate', { expression: 'hl', context: 'watch' });
      assert.equal(result, variables[5].value);
      const { instructions } = await session().customRequest('disassemble', { memoryReference: '0x38', instructionCount: 3 });
      assert.match(instructions.map((i) => i.instruction).join('; '), /^PUSH AF; PUSH HL; /);
      await session().customRequest('next', { threadId: 1, granularity: 'instruction' });
      assert.equal((await event('stopped')).reason, 'step');
      await stop();
    });

    for (const [name, machine, example, label] of [['ZX Spectrum', 'spectrum', 'spectrum/demo-asm', 'stripes'], ['Z80 of the C128', 'c128', 'c128/demo-z80', 'bars']]) await test(`${name}: F5 on the source builds it, breakpoint in the source, values, step`, async () => {
      const folder = path.join(demo, machine); // only within the open folder something is built
      fs.mkdirSync(folder);
      for (const f of ['demo.asm', 'retro.json']) fs.copyFileSync(path.join(examples, example, f), path.join(folder, f));
      const file = vscode.Uri.file(path.join(folder, 'demo.asm'));
      const source = await vscode.workspace.openTextDocument(file);
      await show(file);
      await until('language Z80', () => vscode.window.activeTextEditor?.document.languageId === 'asmz80');
      const all = source.getText().split('\n');
      const row = all.findIndex((l) => l.startsWith(`${label}:`)) + 1;
      const atLabel = new vscode.SourceBreakpoint(new vscode.Location(file, new vscode.Position(row, 0)));
      events.length = 0;
      vscode.debug.addBreakpoints([atLabel]);
      try {
        assert.ok(await vscode.debug.startDebugging(undefined, { type: 'c64', request: 'launch', name }));
        assert.equal((await event('stopped', 20000)).reason, 'breakpoint');
        const [frame] = await top();
        assert.deepEqual([frame.name, frame.line, frame.source.path], [label, row + 1, file.fsPath]);
        const { variables } = await session().customRequest('variables', { variablesReference: 1 });
        assert.deepEqual(variables.map((v) => v.name).slice(0, 4), ['PC', 'A', 'F', 'BC']);
        const inline = await vscode.commands.executeCommand('vscode.executeInlineValueProvider', file, new vscode.Range(0, 0, all.length - 1, 0), { frameId: frame.id, stoppedLocation: new vscode.Range(row, 0, row, 0) });
        assert.ok(inline.some((v) => v.range.start.line === row), 'value of [frame] in its line');
        await session().customRequest('next', { threadId: 1 });
        assert.equal((await event('stopped')).reason, 'step');
        assert.equal((await top())[0].line, row + 2);
      } finally {
        vscode.debug.removeBreakpoints([atLabel]);
        if (session()) await stop();
        fs.rmSync(folder, { recursive: true, force: true });
      }
    });

    await test('VIC-20, Plus/4, PET, Atari and its consoles through retro.json, then BASIC of a chosen computer', async () => {
      const { EmulatorPanel } = built('panel/EmulatorPanel');
      /** The display list of the running demo: a document that follows the debugger, with a breakpoint in it. */
      const displayList = async () => {
        await session().customRequest('continue', { threadId: 1 });
        await sleep(1000); // until the demo shows its own list
        events.length = 0;
        await session().customRequest('pause', { threadId: 1 });
        await event('stopped');
        await vscode.commands.executeCommand('retroEmulator.displayList');
        const list = vscode.window.visibleTextEditors.find((e) => e.document.uri.scheme === 'retro-display-list').document;
        await until('display list', () => shownText(list) && /\$2C02 .*BLANK DLI[^]*  JVB \$2C00/.test(list.getText()));
        assert.equal(list.languageId, 'displaylist');
        const row = list.getText().split('\n').findIndex((l) => l.includes('$2C02 '));
        const inList = new vscode.SourceBreakpoint(new vscode.Location(list.uri, new vscode.Position(row, 0)));
        const answered = () => replies.filter((m) => m.command === 'setBreakpoints').at(-1)?.body.breakpoints;
        replies.length = 0;
        vscode.debug.addBreakpoints([inList]);
        try {
          await until('breakpoint in the display list', () => answered()?.[0]?.verified);
          events.length = 0;
          await session().customRequest('continue', { threadId: 1 });
          assert.match((await event('stopped', 15000)).text, /\$2C02  .*BLANK DLI/);
          await until('mark at the breakpoint', () => shownText(list) && list.getText().split('\n')[row].startsWith('>'));
        } finally {
          vscode.debug.removeBreakpoints([inList]);
        }
        // Not the active editor: that can be the emulator.
        await vscode.window.tabGroups.close(vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((x) => x.input?.uri?.toString() === list.uri.toString()));
      };
      for (const [machine, chip] of [['vic20', 'VIC'], ['plus4', 'TED'], ['pet', 'CRTC'], ['atari', 'ANTIC/GTIA'], ['atari2600', 'TIA'], ['atari5200', 'ANTIC/GTIA'], ['atari7800', 'MARIA']]) {
        events.length = 0;
        const folder = path.join(examples, machine, 'demo-asm');
        assert.ok(await vscode.debug.startDebugging(undefined, { type: 'c64', request: 'launch', name: machine, program: path.join(folder, 'retro.json'), stopOnEntry: true }));
        assert.equal((await event('stopped', 15000)).reason, 'entry');
        const [frame] = await top();
        assert.equal(frame.source.path, path.join(folder, 'demo.asm'));
        const { scopes } = await session().customRequest('scopes', { frameId: frame.id });
        assert.deepEqual(scopes.map((s) => s.name), ['Registers', 'Symbols', chip].map((s, i) => (vscode.env.language === 'de' ? ['Register', 'Symbole', chip][i] : s)));
        if (machine === 'atari') {
          await displayList();
          assert.deepEqual((await vscode.commands.executeCommand('retroEmulator.sprites')).sort(), ['Player 0', 'Player 1', 'Player 2', 'Player 3']);
          const tab = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((t) => t.label === 'Sprites');
          await until('tab with the sprites', tab);
          await vscode.window.tabGroups.close(tab());
        }
        await stop();
      }
      // Atari BASIC: F5 on the source builds the program.
      const file = vscode.Uri.file(path.join(examples, 'atari/demo-bas/demo.bas'));
      fs.rmSync(file.fsPath.replace('.bas', '.sav'), { force: true });
      const source = await vscode.workspace.openTextDocument(file);
      await vscode.window.showTextDocument(source, vscode.ViewColumn.One);
      const row = source.getText().split('\n').findIndex((l) => l.startsWith('610 '));
      const stop610 = new vscode.SourceBreakpoint(new vscode.Location(file, new vscode.Position(row, 0)));
      events.length = 0;
      vscode.debug.addBreakpoints([stop610]);
      try {
        assert.ok(await vscode.debug.startDebugging(undefined, { type: 'c64', request: 'launch', name: 'Atari BASIC' }));
        assert.equal((await event('stopped', 30000)).reason, 'breakpoint');
        const frames = await top();
        assert.deepEqual([frames.length, frames[0].line, frames[0].source.path], [2, row + 1, file.fsPath]);
        assert.equal((await session().customRequest('evaluate', { expression: 't$(1,5)', frameId: 1 })).result, '"ATARI"');
      } finally {
        vscode.debug.removeBreakpoints([stop610]);
        if (session()) await stop();
      }
      EmulatorPanel.active.boot({ machine: 'c16' });
      await sleep(2500);
      events.length = 0;
      assert.ok(await vscode.debug.startDebugging(undefined, { type: 'c64', request: 'attach', name: 'C16' }));
      await session().customRequest('pause', { threadId: 1 });
      await event('stopped');
      const { scopes } = await session().customRequest('scopes', { frameId: 1 });
      assert.equal(scopes.at(-1).name, 'TED');
      await stop();
    });

    await test('Amiga: F5 on the source debugs it once it is loaded; configurations, also during a debug session', async () => {
      const { EmulatorPanel } = built('panel/EmulatorPanel');
      const posted = [];
      const { panel } = EmulatorPanel.active;
      const post = panel.webview.postMessage.bind(panel.webview);
      const spy = (m) => { if (m.type === 'load') posted.push([path.basename(m.name), m.emulation.model, m.configuration]); return post(m); };
      panel.webview.postMessage = spy;
      try {
        const uri = vscode.Uri.file(path.join(examples, 'amiga/demo-asm/demo.asm'));
        await vscode.window.showTextDocument(uri, vscode.ViewColumn.One);
        await until('language 68000', () => vscode.window.activeTextEditor?.document.languageId === 'asm68k');
        const source = vscode.window.activeTextEditor.document;
        const line = source.getText().split('\n').findIndex((l) => l.startsWith('showCube:'));
        const breakpoint = new vscode.SourceBreakpoint(new vscode.Location(uri, new vscode.Position(line, 0)));
        vscode.debug.addBreakpoints([breakpoint]);
        events.length = 0;
        assert.ok(await vscode.debug.startDebugging(undefined, { type: 'c64', request: 'launch', name: 'Amiga' }));
        assert.equal((await event('stopped', 40000)).reason, 'breakpoint');
        assert.deepEqual(posted, [['demo.adf', 'A500', 'OCS (A500)']]);
        const frames = await top();
        assert.deepEqual([frames[0].name, frames[0].line, frames[1].name], ['showCube', line + 1, 'irq']);
        const { scopes } = await session().customRequest('scopes', { frameId: 1 });
        assert.equal(scopes.length, 3);
        assert.match((await session().customRequest('evaluate', { expression: 'frame(a5)' })).result, /0001/);
        // The commands go to the session that is shown, which may still be the one before.
        await until('this session is shown', () => vscode.debug.activeStackItem?.session === session());
        events.length = 0;
        await vscode.commands.executeCommand('workbench.action.debug.stepOver');
        assert.equal((await event('stopped')).reason, 'step');
        assert.equal((await top())[0].line, line + 2);
        // The copper list: a document with colours that follows the debugger.
        await vscode.commands.executeCommand('retroEmulator.copperList');
        const list = vscode.window.visibleTextEditors.find((e) => e.document.uri.scheme === 'retro-copper').document;
        const marked = () => list.getText().split('\n').findIndex((l) => l.startsWith('>'));
        await until('copper list', () => /DIWSTRT[^]*  END/.test(list.getText()));
        const colours = await vscode.commands.executeCommand('vscode.executeDocumentColorProvider', list.uri);
        assert.ok(colours.length > 100, String(colours.length));
        const { version } = list;
        assert.ok(marked() > 0);
        const reads = [];
        const sub = vscode.workspace.onDidChangeTextDocument((e) => { if (e.document === list) reads.push(e); });
        events.length = 0;
        await vscode.commands.executeCommand('workbench.action.debug.continue');
        await event('stopped', 15000);
        await until('new copper list', () => reads.length && list.version > version);
        sub.dispose();
        // A breakpoint in it, at the start of a line in the middle of the picture.
        assert.equal(list.languageId, 'copperlist');
        const wait = list.getText().split('\n').findIndex((l) => l.includes('WAIT line 100'));
        const inList = new vscode.SourceBreakpoint(new vscode.Location(list.uri, new vscode.Position(wait, 0)));
        const answered = () => replies.filter((m) => m.command === 'setBreakpoints').at(-1)?.body.breakpoints;
        vscode.debug.removeBreakpoints([breakpoint]);
        vscode.debug.addBreakpoints([inList]);
        await until('breakpoint of the copper', () => answered()?.[0]?.verified);
        events.length = 0;
        await vscode.commands.executeCommand('workbench.action.debug.continue');
        assert.match((await event('stopped', 15000)).text, /^\$\w{6}  WAIT line 100/);
        vscode.debug.removeBreakpoints([inList]);
        // The blits: names of the program, links to the source, a breakpoint where one was started.
        await vscode.commands.executeCommand('retroEmulator.blits');
        const blits = vscode.window.visibleTextEditors.find((e) => e.document.uri.scheme === 'retro-blitter').document;
        await until('blits', () => shownText(blits) && /copy +352 x 16 .*moveText.*\(demo\.asm:\d+\)/.test(blits.getText()));
        assert.equal(blits.languageId, 'blitlist');
        const copy = blits.getText().split('\n').findIndex((l) => /  copy /.test(l));
        const link = (await vscode.commands.executeCommand('vscode.executeLinkProvider', blits.uri)).find((l) => l.range.start.line === copy);
        assert.equal(link.target.path, uri.path);
        const inBlits = new vscode.SourceBreakpoint(new vscode.Location(blits.uri, new vscode.Position(copy, 0)));
        replies.length = 0;
        vscode.debug.addBreakpoints([inBlits]);
        await until('breakpoint of a blit', () => answered()?.[0]?.verified);
        events.length = 0;
        await vscode.commands.executeCommand('workbench.action.debug.continue');
        assert.equal((await event('stopped', 15000)).reason, 'breakpoint');
        assert.equal((await top())[0].line, Number(/L(\d+)/.exec(link.target.fragment)[1]));
        vscode.debug.removeBreakpoints([inBlits]);
        await vscode.window.tabGroups.close(vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((x) => x.input?.uri?.scheme === 'retro-blitter'));
        const { tab } = vscode.window.tabGroups.all.flatMap((g) => g.tabs).map((x) => ({ tab: x })).find((x) => x.tab.input?.uri?.scheme === 'retro-copper');
        await vscode.window.tabGroups.close(tab);
        await stop();
        vscode.debug.removeBreakpoints([breakpoint]);
        EmulatorPanel.active.configure('AGA (A1200)');
        await until('other Amiga', () => posted.length > 1);
        assert.deepEqual(posted[1], ['demo.adf', 'A1200', 'AGA (A1200)']);
        await sleep(3000); // until it really runs: it must not get the breakpoints of the next session, which are for a C64
        // While debugging, another configuration starts a new session of the same program.
        posted.length = events.length = 0;
        assert.ok(await vscode.debug.startDebugging(undefined, { type: 'c64', request: 'launch', name: 'C64', program: path.join(demo, 'retro.json'), stopOnEntry: true }));
        assert.equal((await event('stopped', 15000)).reason, 'entry');
        const first = session();
        EmulatorPanel.active.configure('C64C (SID 8580)');
        await until('new session', () => session() && session() !== first);
        assert.equal((await event('stopped', 15000)).reason, 'entry');
        assert.equal(session().configuration.configuration, 'C64C (SID 8580)');
        await stop();
      } finally {
        delete panel.webview.postMessage;
      }
    });

    await test('Executable for the Amiga: F5 on its source starts it without a disk and stops at a breakpoint', async () => {
      const { SOURCE, executable } = require('../fixtures/amiga-program.cjs');
      const dir = path.join(examples, 'amiga/program');
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
      const file = path.join(dir, 'src/main.asm');
      fs.writeFileSync(file, SOURCE);
      fs.writeFileSync(path.join(dir, 'src/main'), await executable());
      const uri = vscode.Uri.file(file);
      await vscode.window.showTextDocument(uri, vscode.ViewColumn.One);
      const line = SOURCE.split('\n').findIndex((l) => l.includes('addq.l'));
      const breakpoint = new vscode.SourceBreakpoint(new vscode.Location(uri, new vscode.Position(line, 0)));
      vscode.debug.addBreakpoints([breakpoint]);
      events.length = 0;
      assert.ok(await vscode.debug.startDebugging(undefined, { type: 'c64', request: 'launch', name: 'Amiga' }));
      assert.equal((await event('stopped', 40000)).reason, 'breakpoint');
      const [frame] = await top();
      assert.deepEqual([frame.name, frame.line, frame.source.path], ['add', line + 1, file]);
      assert.equal((await session().customRequest('evaluate', { expression: 'l[sum]' })).result, '$05 (5)');
      await stop();
      vscode.debug.removeBreakpoints([breakpoint]);
    });

    await test('Amiga in C: F5 on the source, breakpoint in a function, static variable, call list', async () => {
      const uri = vscode.Uri.file(path.join(examples, 'amiga/demo-c/demo.c'));
      const editor = await vscode.window.showTextDocument(uri, vscode.ViewColumn.One);
      assert.equal(editor.document.languageId, 'c');
      const line = editor.document.getText().split('\n').findIndex((l) => l.includes('rotation(&m, time'));
      const breakpoint = new vscode.SourceBreakpoint(new vscode.Location(uri, new vscode.Position(line, 0)));
      vscode.debug.addBreakpoints([breakpoint]);
      events.length = 0;
      assert.ok(await vscode.debug.startDebugging(undefined, { type: 'c64', request: 'launch', name: 'Amiga' }));
      assert.equal((await event('stopped', 40000)).reason, 'breakpoint');
      const frames = await top();
      assert.deepEqual([frames[0].name, frames[0].line, frames[0].source.path], ['drawShape', line + 1, uri.fsPath]);
      assert.ok(frames.some((f) => f.name === 'run') && frames.some((f) => f.name === 'main'), frames.map((f) => f.name).join());
      assert.match((await session().customRequest('evaluate', { expression: 'w[frames]' })).result, /^\$/);
      const { scopes } = await session().customRequest('scopes', { frameId: frames[0].id });
      const { variables } = await session().customRequest('variables', { variablesReference: scopes[0].variablesReference });
      assert.match(scopes[0].name, /^(Locals|Lokale Variablen)$/);
      assert.equal(variables.find((v) => v.name === 'planes').type, 'UBYTE *');
      const inline = await vscode.commands.executeCommand('vscode.executeInlineValueProvider', uri, new vscode.Range(line - 6, 0, line, 0), { frameId: frames[0].id, stoppedLocation: new vscode.Range(line, 0, line, 0) }).then((v) => v, () => undefined);
      if (inline) assert.ok(inline.some((v) => /time = \d/.test(v.text)), JSON.stringify(inline));
      await stop();
      vscode.debug.removeBreakpoints([breakpoint]);
    });

    await test('BASIC: F5 on the source, breakpoint in a line, step, variables in the source and changed', async () => {
      const file = vscode.Uri.file(path.join(examples, 'c64/demo-bas/demo.bas'));
      const basic = await vscode.workspace.openTextDocument(file);
      await vscode.window.showTextDocument(basic, vscode.ViewColumn.One);
      const all = basic.getText().split('\n');
      const row = (number) => all.findIndex((l) => l.startsWith(`${number} `));
      const stop420 = new vscode.SourceBreakpoint(new vscode.Location(file, new vscode.Position(row(420), 0)));
      events.length = 0;
      vscode.debug.addBreakpoints([stop420]);
      try {
        assert.ok(await vscode.debug.startDebugging(undefined, { type: 'c64', request: 'launch', name: 'C64' }));
        assert.equal((await event('stopped', 20000)).reason, 'breakpoint');
        const frames = await top();
        assert.deepEqual([frames[0].line, frames[0].source.path], [row(420) + 1, file.fsPath]);
        await until('cursor on the line', () => vscode.window.activeTextEditor?.selection.active.line === row(420));
        const value = async (expression) => (await session().customRequest('evaluate', { expression, frameId: 1 })).result;
        assert.deepEqual([await value('n'), await value('s')], ['1', '54272']);
        const inline = await vscode.commands.executeCommand('vscode.executeInlineValueProvider', file, new vscode.Range(0, 0, all.length - 1, 0),
          { frameId: 1, stoppedLocation: new vscode.Range(row(420), 0, row(420), 0) }).then((v) => v, () => undefined);
        if (inline) assert.ok(inline.some((v) => /^n = 1$/.test(v.text)), JSON.stringify(inline));
        else console.log('  (provider for the values not directly reachable)');
        await vscode.commands.executeCommand('workbench.action.debug.stepOver');
        assert.equal((await event('stopped')).reason, 'step');
        assert.equal((await top())[0].line, row(430) + 1);
      } finally {
        vscode.debug.removeBreakpoints([stop420]);
        if (session()) await stop();
      }
    });

    await test('BASIC in the test explorer: run at the cursor, debug with a breakpoint in a line', async () => {
      const { onDidFinishRun } = built('test/explorer');
      const folder = path.join(examples, 'c64/demo-bas');
      const [file, source] = ['demo.c64test', 'demo.bas'].map((f) => vscode.Uri.file(path.join(folder, f)));
      const editor = await show(file);
      const row = (text) => editor.document.getText().split('\n').findIndex((l) => l.includes(text));
      const at = async (text, command) => {
        vscode.window.activeTextEditor.selection = new vscode.Selection(row(text), 0, row(text), 0);
        await sleep(300);
        events.length = 0;
        const done = new Promise((r) => { const s = onDidFinishRun((e) => { s.dispose(); r(e); }); });
        await vscode.commands.executeCommand(command);
        return Promise.race([done, sleep(30000).then(() => 'not finished')]);
      };
      const shape = await at('test "sprite shape', 'testing.runAtCursor');
      assert.deepEqual([shape.passed.length, shape.failed.size], [1, 0]);
      const line = fs.readFileSync(source.fsPath, 'utf8').split('\n').findIndex((l) => l.startsWith('490 '));
      const bp = new vscode.SourceBreakpoint(new vscode.Location(source, new vscode.Position(line, 0)), true, 'x>150');
      vscode.debug.addBreakpoints([bp]);
      try {
        const moves = at('test "the joystick', 'testing.debugAtCursor');
        assert.equal((await event('stopped', 15000)).reason, 'breakpoint');
        const frames = await top();
        assert.deepEqual([frames[0].line, frames.at(-1).name], [line + 1, 'test "the joystick moves the ball by six"']);
        vscode.debug.removeBreakpoints([bp]);
        await sleep(300);
        await vscode.commands.executeCommand('workbench.action.debug.continue');
        assert.equal((await moves).passed.length, 1);
        await until('no session', () => !session());
      } finally { vscode.debug.removeBreakpoints([bp]); if (session()) await stop(); }
    });

    await test('Own ROM without a program: from the setting into the computer in the tab', async () => {
      const { EmulatorPanel } = built('panel/EmulatorPanel');
      const rom = fs.readFileSync(path.join(built('roms').romFolder(), 'C64/kernal-901227-03.bin'));
      rom.set([1, 2, 3, 4], 0x1f00); // not used after the start
      const file = path.join(path.dirname(examples), 'own-kernal.bin');
      fs.writeFileSync(file, rom);
      const settings = () => vscode.workspace.getConfiguration('retroEmulator');
      const start = async (own) => {
        const tab = EmulatorPanel.show(vscode.Uri.file(extension));
        const before = (await Promise.race([tab.info(), sleep(1000)]).catch(() => undefined))?.start ?? 0;
        tab.boot({ machine: 'c64' });
        const info = () => Promise.race([tab.info(), sleep(1000)]).catch(() => undefined);
        let now;
        for (let end = Date.now() + 20000; now = await info(), !(now?.start > before && now.computer?.machine === 'c64');) { assert.ok(Date.now() < end, 'does not start'); await sleep(100); }
        assert.equal(now.computer.roms?.kernal, own);
        await tab.live({ op: 'run', frames: 50 });
        return [...await tab.debug({ op: 'read', addr: 0xff00, len: 4 })];
      };
      await settings().update('ownRoms', { C64: { kernal: file } }, vscode.ConfigurationTarget.Global);
      try {
        assert.deepEqual(await start(file), [1, 2, 3, 4]);
      } finally { await settings().update('ownRoms', undefined, vscode.ConfigurationTarget.Global); }
      assert.notDeepEqual(await start(undefined), [1, 2, 3, 4]);
    });

    await test('F5 with a configuration without a program: the open file decides, also from the emulator tab', async () => {
      const { EmulatorPanel } = built('panel/EmulatorPanel');
      const launch = async (expected) => {
        received.length = 0;
        // As in launch.json: neither program nor stopOnEntry
        assert.ok(await vscode.debug.startDebugging(undefined, { type: 'c64', request: 'launch', name: 'Open file' }));
        await until('launched', () => received.some(([c, ok]) => c === '-> launch' && ok));
        assert.equal(received.find(([c]) => c === 'launch')[1].program, path.join(examples, expected));
        await stop();
      };
      for (const [source, program] of [['c64/demo-bas/demo.bas', 'c64/demo-bas/demo.prg'], ['c128/demo-asm/demo.asm', 'c128/demo-asm/demo.prg'], ['c64/demo-asm/demo.asm', 'c64/demo-asm/demo.prg'], ['c64/demo-bas/demo.bas', 'c64/demo-bas/demo.prg']]) {
        await vscode.window.showTextDocument(vscode.Uri.file(path.join(examples, source)), vscode.ViewColumn.One);
        await launch(program);
      }
      if (!vscode.window.state.focused) { console.log('  skipped: start from the emulator tab, this window does not have the focus'); return; }
      // In the same group as the emulator tab, which then covers it: independent of the focus of the window.
      const { panel } = EmulatorPanel.active;
      await vscode.window.showTextDocument(vscode.Uri.file(path.join(examples, 'c64/demo-bas/demo.bas')), panel.viewColumn);
      panel.reveal(undefined, false);
      await until('emulator tab is active', () => !vscode.window.activeTextEditor);
      await launch('c64/demo-bas/demo.prg');
    });

    await test('MCP server: attaches to the tab, starts a program there, breakpoint, the user sees it; not over the breakpoints of the user', async () => {
      const { EmulatorPanel } = built('panel/EmulatorPanel');
      const { spawn } = require('child_process');
      const child = spawn(process.execPath, [path.join(extension, 'out', 'mcp', 'server.js')], { cwd: demo, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
      const waiting = new Map();
      let id = 0, rest = '';
      child.stdout.setEncoding('utf8').on('data', (d) => {
        const parts = (rest + d).split('\n');
        rest = parts.pop();
        for (const m of parts.map((x) => JSON.parse(x))) { waiting.get(m.id)(m.result); waiting.delete(m.id); }
      });
      const call = async (name, args = {}, error = false) => {
        const r = await new Promise((ok) => { waiting.set(++id, ok); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })}\n`); });
        assert.equal(Boolean(r.isError), error, `${name}: ${r.content[0].text}`);
        return r.content[0].text ?? r.content[0];
      };
      const tab = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((t) => t.label === 'Retro Emulator');
      try {
        EmulatorPanel.active.boot({ machine: 'c64' });
        await until('attached to the new computer', async () => /BASIC on a C64/.test(await call('tab', { action: 'attach' }).catch(() => '')));
        await call('run', { frames: 200 });
        await call('type', { text: 'print 6*7\n' });
        assert.match(await call('screen_text'), /\| 42 /);
        const picture = await call('screenshot', { scale: 1 });
        assert.ok(picture.data.length > 1000);
        assert.match(await call('start', { tab: true, program: path.join(demo, 'demo.prg') }), /Symbols: demo\.dbg/);
        await call('breakpoints', { list: [{ at: `demo.asm:${lineAfter('nextRow') + 1}` }] });
        assert.match(await call('run', { frames: 500 }), /Stopped at breakpoint[^]*nextRow/);
        assert.match(await call('step'), /Step done/);
        // Behind another tab it runs on while somebody waits.
        await call('breakpoints', { list: [] });
        await vscode.window.showTextDocument(vscode.Uri.file(path.join(demo, 'retro.json')), { viewColumn: tab().group.viewColumn, preview: false });
        await until('tab hidden', () => !tab().isActive);
        const from = Date.now();
        assert.match(await call('run', { frames: 100 }), /No stop after 100 frames/);
        assert.ok(Date.now() - from < 8000, `${Date.now() - from} ms`);
        // The user debugs: the model may look, but the breakpoints stay.
        events.length = 0;
        assert.ok(await vscode.debug.startDebugging(undefined, { type: 'c64', request: 'launch', name: 'C64', program: path.join(demo, 'demo.prg'), stopOnEntry: true }));
        await event('stopped');
        assert.match(await call('tab', { action: 'attach' }), /The user is debugging it[^]*PC \$/);
        assert.match(await call('breakpoints', { list: [] }, true), /user is debugging/);
        events.length = 0;
        assert.match(await call('step', { instruction: true }), /Step done/);
        assert.equal((await event('stopped')).reason, 'step');
        await stop();
        await call('tab', { action: 'release' });
        await call('state', {}, true);
      } finally {
        child.kill();
        await vscode.window.tabGroups.close(vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.label === 'retro.json'));
        if (session()) await stop();
      }
    });

    await test('Fullscreen: tab fills the window, afterwards the layout is as before', async () => {
      const { EmulatorPanel } = built('panel/EmulatorPanel'); // the same instance as in the extension
      const panel = EmulatorPanel.active;
      const sizes = [];
      const sub = panel.panel.webview.onDidReceiveMessage((m) => { if (m.type === 'fullscreenSize') sizes.push(m.fills); });
      const groups = vscode.window.tabGroups.all.length;
      for (const how of ['with groups', 'single group']) {
        if (how === 'single group') await vscode.commands.executeCommand('workbench.action.joinAllGroups');
        sizes.length = 0;
        await vscode.commands.executeCommand('retroEmulator.fullscreen');
        await until(`${how}: fills the window (${sizes})`, () => sizes.at(-1) === true);
        await sleep(1500);
        assert.equal(panel.fullscreen, 'on', `${how}: ${sizes}`);
        assert.equal(sizes.at(-1), true);
        console.log(`  ${how}: messages ${sizes}`);
        await vscode.commands.executeCommand('retroEmulator.fullscreen');
        assert.equal(panel.fullscreen, 'off');
        if (how === 'with groups') assert.equal(vscode.window.tabGroups.all.length, groups);
        await sleep(1200);
      }
      sub.dispose();
    });
  } catch (e) {
    console.log(`FAIL ${e.stack}`);
    if (lastText) console.log(lastText.replace(/^/gm, "  | "));
    // What is the C64 doing? Halt twice and compare the cycles.
    const ask = (command, args) => Promise.race([session().customRequest(command, args), sleep(3000).then(() => 'no answer')]).catch((x) => x.message);
    for (let i = 0; i < 2 && session(); i++) {
      await ask('pause', { threadId: 1 });
      const r = await ask('variables', { variablesReference: 1 });
      console.log(`  ${Date.now() % 100000} ms: ${r.variables?.map((v) => `${v.name}=${v.value}`).join(' ') ?? r}`);
      await ask('continue', { threadId: 1 });
      await sleep(3000);
    }
    const stack = vscode.debug.activeStackItem;
    console.log(`  editor: ${vscode.window.activeTextEditor?.document.uri}, all: ${vscode.window.visibleTextEditors.map((e) => e.document.uri)}, stack: ${stack?.frameId ?? stack?.threadId ?? 'none'}`);
    console.log(`  window active: ${vscode.window.state.active}, focused: ${vscode.window.state.focused}`);
    console.log(`  messages: ${JSON.stringify(received.filter(([c]) => !/^->|initialize|inlineValues|threads|disassemble/.test(c)).slice(-30))}`);
    throw e;
  }
};
