// Test files (*.c64test) in the test explorer of VS Code. They run in processes of their own: the core
// computes without a break and would block the extension host.
import { ensureBuilt } from '../buildCommand';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';
import * as vscode from 'vscode';
import { t } from '../l10n';
import { TEST_EVENT } from '../debug/DebugSession';
import { kickstartEnvironment } from '../panel/kickstart';
import { EmulatorPanel } from '../panel/EmulatorPanel';
import { parseTestFile } from './format';
import { sourceOf as basicSource } from '../basic';
import { describeFormatError, type TestEvent } from './runner';

const PATTERN = '**/*.c64test';
const EXCLUDE = '**/node_modules/**';
const CLI = path.join(__dirname, 'cli.js');
const MAX_PROCESSES = Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2)));

interface RunResult { passed: string[]; failed: Map<string, string> }
const finished = new vscode.EventEmitter<RunResult>();
/** For tests of the extension: VS Code does not hand out results. */
export const onDidFinishRun = finished.event;

/** What to watch for a program: the source if it is in BASIC, because the run builds it, otherwise the program. */
function sourceOf(program: string | undefined): string | undefined {
  const source = program && basicSource(program);
  return source && fs.existsSync(source) ? source : program;
}

export function registerTests(context: vscode.ExtensionContext): void {
  const controller = vscode.tests.createTestController('retroEmulator.c64', 'Retro Emulator');
  const programs = new Map<string, string>(); // test file -> program, for continuous runs

  function update(uri: vscode.Uri, text: string): void {
    const id = uri.toString();
    const file = controller.items.get(id) ?? controller.createTestItem(id, path.basename(uri.path), uri);
    const parsed = parseTestFile(text);
    file.children.replace(parsed.tests.map((test) => {
      const item = controller.createTestItem(`${id}#${test.name}`, test.name, uri);
      item.range = new vscode.Range(test.line - 1, 0, test.line - 1, 1000);
      item.sortText = String(test.line).padStart(6, '0');
      return item;
    }));
    file.error = parsed.errors.length ? parsed.errors.map((e) => `${e.line}: ${describeFormatError(e)}`).join('\n') : undefined;
    if (parsed.program) programs.set(id, path.resolve(path.dirname(uri.fsPath), parsed.program)); else programs.delete(id);
    controller.items.add(file);
  }

  async function read(uri: vscode.Uri): Promise<void> {
    try {
      update(uri, new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)));
    } catch {
      controller.items.delete(uri.toString());
    }
  }

  async function findAll(): Promise<void> {
    await Promise.all((await vscode.workspace.findFiles(PATTERN, EXCLUDE)).map(read));
  }
  let found: Promise<void> | undefined;

  const isTest = (d: vscode.TextDocument) => d.uri.scheme === 'file' && d.uri.path.endsWith('.c64test');
  const fromEditor = (d: vscode.TextDocument) => { if (isTest(d)) update(d.uri, d.getText()); };

  controller.resolveHandler = async (item) => { if (!item) await (found ??= findAll()); };
  controller.refreshHandler = async () => {
    controller.items.replace([]);
    await (found = findAll());
  };

  /** An old program would be tested otherwise. */
  async function built(run: vscode.TestRun, file: vscode.TestItem, tests: vscode.TestItem[], result: RunResult): Promise<boolean> {
    const program = programs.get(file.id);
    if (!program || await ensureBuilt(program)) return true;
    const text = t('The program could not be built.');
    for (const item of tests.length ? tests : [file]) { result.failed.set(item.label, text); run.errored(item, new vscode.TestMessage(text)); }
    return false;
  }

  async function run(request: vscode.TestRunRequest, token: vscode.CancellationToken): Promise<void> {
    // "Run all tests" also works before the test view was ever open.
    if (!request.include) await (found ??= findAll());
    const run = controller.createTestRun(request);
    const excluded = new Set(request.exclude?.map((i) => i.id));
    const wanted = new Map<vscode.TestItem, vscode.TestItem[]>();
    const all = request.include ?? [...controller.items].map(([, i]) => i);
    for (const item of all) {
      const file = item.parent ?? item;
      const tests = (item.parent ? [item] : [...item.children].map(([, i]) => i)).filter((i) => !excluded.has(i.id) && !excluded.has(file.id));
      wanted.set(file, [...new Set([...(wanted.get(file) ?? []), ...tests])]);
    }
    const result: RunResult = { passed: [], failed: new Map() };
    const queue = [...wanted];
    for (const [file, tests] of queue) for (const i of tests.length ? tests : [file]) run.enqueued(i);
    await Promise.all(Array.from({ length: MAX_PROCESSES }, async () => {
      for (let next = queue.shift(); next && !token.isCancellationRequested; next = queue.shift()) if (await built(run, next[0], next[1], result)) await runFile(run, next[0], next[1], token, result);
    }));
    run.end();
    finished.fire(result);
  }

  controller.createRunProfile(t('Debug tests'), vscode.TestRunProfileKind.Debug, async (request, token) => {
    if (!request.include) await (found ??= findAll());
    const run = controller.createTestRun(request);
    const excluded = new Set(request.exclude?.map((i) => i.id));
    const items = (request.include ?? [...controller.items].map(([, i]) => i)).flatMap((i) => (i.parent ? [i] : [...i.children].map(([, c]) => c)));
    const tests = [...new Set(items)].filter((i) => !excluded.has(i.id) && !excluded.has(i.parent!.id));
    for (const i of tests) run.enqueued(i);
    const result: RunResult = { passed: [], failed: new Map() };
    for (const i of tests) { // there is only one emulator tab
      if (token.isCancellationRequested) break;
      if (await built(run, i.parent!, [i], result) && !await debugTest(run, i, token, result)) break;
    }
    run.end();
    finished.fire(result);
  }, true);

  const profile = controller.createRunProfile(t('Run tests'), vscode.TestRunProfileKind.Run, async (request, token) => {
    if (!request.continuous) return run(request, token);
    // Continuous: again whenever a test file or its program changes, that is after every build.
    const pending = new Set<vscode.TestItem>();
    let timer: NodeJS.Timeout | undefined;
    const changed = (uri: vscode.Uri) => {
      for (const [id, file] of controller.items) {
        if (uri.toString() !== id && uri.fsPath !== sourceOf(programs.get(id))) continue;
        const items = request.include?.filter((i) => i.id === id || i.parent?.id === id) ?? [file];
        for (const i of items) pending.add(i);
      }
      clearTimeout(timer);
      timer = setTimeout(() => { // assemblers write in several steps
        if (!pending.size) return;
        const include = [...pending].map((i) => controller.items.get(i.id) ?? controller.items.get(i.parent?.id ?? '')?.children.get(i.id)).filter((i) => i !== undefined);
        pending.clear();
        void run(new vscode.TestRunRequest(include, request.exclude, profile, true), token);
      }, 300);
    };
    const watcher = vscode.workspace.createFileSystemWatcher('**/*.{c64test,bas,prg,d64,t64,tap,crt,p00,adf,xex,atr,a26,a52,a78,sav,tzx,z80,sna}');
    watcher.onDidChange(changed);
    watcher.onDidCreate(changed);
    token.onCancellationRequested(() => { clearTimeout(timer); watcher.dispose(); });
  }, true, undefined, true);

  const watcher = vscode.workspace.createFileSystemWatcher(PATTERN);
  watcher.onDidCreate(read);
  watcher.onDidChange(read);
  watcher.onDidDelete((uri) => { controller.items.delete(uri.toString()); programs.delete(uri.toString()); });
  vscode.workspace.textDocuments.forEach(fromEditor);
  context.subscriptions.push(controller, watcher, vscode.workspace.onDidOpenTextDocument(fromEditor), vscode.workspace.onDidChangeTextDocument((e) => fromEditor(e.document)));
}

function failureMessage(e: Extract<TestEvent, { event: 'failed' }>, uri: vscode.Uri): vscode.TestMessage {
  const text = `${e.configuration === undefined ? '' : `[${e.configuration}] `}${e.message}${e.state ? `\n${e.state}` : ''}`;
  const message = e.expected !== undefined ? vscode.TestMessage.diff(text, e.expected, e.actual!) : new vscode.TestMessage(text);
  message.location = new vscode.Location(uri, new vscode.Position(e.line - 1, 0));
  return message;
}

/** One test in the emulator tab. False if the user ended it before there was a result. */
function debugTest(run: vscode.TestRun, item: vscode.TestItem, token: vscode.CancellationToken, result: RunResult): Promise<boolean> {
  const uri = item.uri!;
  const config = { type: 'c64', request: 'launch', name: item.label, test: { file: uri.fsPath, name: item.label }, configuration: EmulatorPanel.choiceFor(uri.fsPath) };
  return new Promise((resolve) => {
    let session: vscode.DebugSession | undefined;
    let known = false;
    const mine = (s: vscode.DebugSession) => s.configuration.test?.file === uri.fsPath && s.configuration.test?.name === item.label;
    const end = () => {
      for (const s of subscriptions) s.dispose();
      if (!known) run.skipped(item);
      resolve(known);
    };
    const subscriptions = [
      vscode.debug.onDidStartDebugSession((s) => { if (mine(s)) session = s; }),
      vscode.debug.onDidReceiveDebugSessionCustomEvent(({ session: s, event, body }) => {
        if (!mine(s) || event !== TEST_EVENT) return;
        const e = body as TestEvent;
        // After a restart the last result counts.
        known = true;
        result.passed = result.passed.filter((n) => n !== item.label);
        result.failed.delete(item.label);
        if (e.event === 'passed') { result.passed.push(item.label); run.passed(item, e.ms); }
        if (e.event === 'failed') { result.failed.set(item.label, e.message); run.failed(item, failureMessage(e, uri), e.ms); }
      }),
      vscode.debug.onDidTerminateDebugSession((s) => { if (mine(s)) end(); }),
      token.onCancellationRequested(() => { if (session) void vscode.debug.stopDebugging(session); }),
    ];
    run.started(item);
    void vscode.debug.startDebugging(vscode.workspace.getWorkspaceFolder(uri), config, { testRun: run }).then((ok) => { if (!ok) end(); }, end);
  });
}

function runFile(run: vscode.TestRun, file: vscode.TestItem, tests: vscode.TestItem[], token: vscode.CancellationToken, result: RunResult): Promise<void> {
  const uri = file.uri!;
  const byName = new Map(tests.map((i) => [i.label, i]));
  const open = new Set(tests);
  const times = new Map<vscode.TestItem, number>();
  const output = (text: string) => run.appendOutput(text.replace(/\r?\n/g, '\r\n') + '\r\n');
  const at = (line: number) => new vscode.Location(uri, new vscode.Position(line - 1, 0));
  const fail = (item: vscode.TestItem, message: vscode.TestMessage, ms?: number) => {
    open.delete(item);
    result.failed.set(item.label, String(message.message));
    run.failed(item, message, ms);
  };
  /** The whole file does not run: every test that is still open, or the file itself. */
  const error = (text: string, line?: number) => {
    const message = new vscode.TestMessage(text);
    if (line) message.location = at(line);
    output(text);
    for (const item of open.size ? [...open] : [file]) { result.failed.set(item.label, text); run.errored(item, message); }
    open.clear();
  };

  function handle(e: TestEvent): void {
    if (e.event === 'note') { output(e.message); return; }
    if (e.event === 'error') { error(e.message, e.line); return; }
    const item = byName.get(e.name);
    if (!item) return;
    const variant = 'configuration' in e && e.configuration !== undefined ? ` [${e.configuration}]` : '';
    if (e.event === 'started') run.started(item);
    else if (e.event === 'passed') {
      output(`✓ ${e.name}${variant} (${e.ms} ms)`);
      // It has to pass in all variants of the retro.json; one failure decides.
      times.set(item, (times.get(item) ?? 0) + e.ms);
      if (!e.last || !open.has(item)) return;
      open.delete(item);
      result.passed.push(item.label);
      run.passed(item, times.get(item));
    } else {
      const message = failureMessage(e, uri);
      output(`✗ ${e.name}${variant}\n${String(message.message)}`);
      if (open.has(item)) fail(item, message, e.ms);
    }
  }

  return new Promise((resolve) => {
    // All tests of the file: without names, so that the call stays short.
    const some = tests.length && tests.length < file.children.size ? tests.flatMap((i) => ['--name', i.label]) : [];
    const child = spawn(process.execPath, [CLI, '--json', ...some, uri.fsPath], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...(vscode.l10n.uri && { RETRO_EMULATOR_L10N: vscode.l10n.uri.fsPath }), ...kickstartEnvironment() },
    });
    const cancel = token.onCancellationRequested(() => child.kill());
    let problems = '';
    child.stderr.setEncoding('utf8').on('data', (d) => { problems = (problems + d).slice(-4000); });
    const lines = readline.createInterface({ input: child.stdout });
    lines.on('line', (l) => handle(JSON.parse(l) as TestEvent));
    child.on('error', (e) => { error(e.message); cancel.dispose(); resolve(); });
    const ended = new Promise<void>((r) => lines.on('close', r));
    child.on('exit', (code) => void ended.then(() => {
      cancel.dispose();
      if (token.isCancellationRequested) for (const i of open) run.skipped(i);
      else if (open.size) error(`${t('The test process ended early (exit code {0}).', String(code))}\n${problems}`);
      resolve();
    }));
  });
}
