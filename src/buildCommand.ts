// Builds before a program starts, if we know how and a source is newer.
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { needsBuild, planFor, problemsIn, SOURCES, type Plan, type Problem } from './build';
import { t } from './l10n';
import { installedBin, KICKASS, STORAGE } from './toolchain';

const BUILT = 'built';
const SEVERITY: Record<Problem['severity'], vscode.DiagnosticSeverity> = { error: 0, warning: 1, note: 2 };

let context: vscode.ExtensionContext | undefined;
let output: vscode.OutputChannel | undefined;
let problems: vscode.DiagnosticCollection | undefined;
/** files saved in this window */
const edited = new Set<string>();
const running = new Map<string, Promise<boolean>>();

export function registerBuild(c: vscode.ExtensionContext): void {
  context = c;
  output = vscode.window.createOutputChannel('Retro Emulator');
  problems = vscode.languages.createDiagnosticCollection('retro-emulator');
  c.subscriptions.push(output, problems, vscode.workspace.onDidSaveTextDocument((d) => edited.add(d.uri.fsPath)));
}

/** The command comes from a file, so only one in a trusted workspace may run, not one next to any program that is opened. */
const isTrusted = (file: string) => vscode.workspace.isTrusted && vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file)) !== undefined;

/** file: a program or a retro.json. Returns false if it should not start. */
export async function ensureBuilt(file: string, configuration?: string): Promise<boolean> {
  const plan = context && planFor(file, configuration);
  if (!plan) return true;
  if (!plan.dialect && !isTrusted(file)) {
    if (fs.existsSync(plan.program)) return true;
    void vscode.window.showErrorMessage(t('{0} is not built yet. That only happens in an open folder that you trust, because a build can run commands.', path.basename(plan.program)));
    return false;
  }
  const { folder, program } = plan;
  // From the emulator tab VS Code does not save the source.
  for (const doc of vscode.workspace.textDocuments) if (doc.isDirty && SOURCES.test(doc.uri.fsPath) && doc.uri.scheme === 'file' && !path.relative(folder, doc.uri.fsPath).startsWith('..')) await doc.save();
  if (!needsBuild(plan, lastBuilds()[program], edited)) return true;
  let job = running.get(program); // F5 twice: one build
  if (!job) {
    job = buildNow(plan).finally(() => running.delete(program));
    running.set(program, job);
  }
  return job;
}

const lastBuilds = () => context!.workspaceState.get<Record<string, string>>(BUILT, {});

async function buildNow({ command = '', assembler, folder, program, key, run }: Plan): Promise<boolean> {
  const name = path.basename(program);
  output!.clear();
  output!.appendLine(`${folder}\n> ${command || (assembler ?? 'BASIC')}\n`);
  const { code, output: text } = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: t('Building {0}', name), cancellable: true }, (_, token) => {
    const abort = new AbortController();
    token.onCancellationRequested(() => abort.abort());
    return run(installedBin(STORAGE), abort.signal, (s) => output!.append(s));
  });
  if (code === undefined) return false;
  const found = problemsIn(text, folder);
  showProblems(found);
  const exists = fs.existsSync(program);
  if (code === 0 && exists) {
    await context!.workspaceState.update(BUILT, { ...lastBuilds(), [program]: key });
    return true;
  }
  const first = found.find((p) => p.severity === 'error');
  const noTools = !installedBin(STORAGE) && /\b(?:vasmm68k_mot|m68k-amigaos-\w+)\b/.test(command);
  const noKickAss = command.includes('KICKASS') && !fs.existsSync(process.env.KICKASS ?? KICKASS);
  const detail = noKickAss ? t('KickAssembler is missing: {0}', process.env.KICKASS ?? KICKASS) : code === 0 ? t('The command has ended without writing {0}.', name)
    : first ? `${path.basename(first.file)}:${first.line}: ${first.message}` : text.trim().split('\n').slice(-3).join('\n');
  const [show, anyway, install] = [t('Show Output'), t('Start Old Program'), noKickAss ? t('Install KickAssembler') : t('Install Amiga Tools')];
  const answer = await vscode.window.showErrorMessage(t('Building {0} failed.', name), { modal: true, detail }, ...(noTools || noKickAss ? [install] : [show]), ...(exists ? [anyway] : []));
  if (answer === install) void vscode.commands.executeCommand(noKickAss ? 'retroEmulator.installKickAssembler' : 'retroEmulator.installAmigaTools');
  if (answer === show) {
    if (first) await vscode.window.showTextDocument(vscode.Uri.file(first.file), { selection: rangeOf(first) }).then(undefined, () => {});
    output!.show(true);
  }
  return answer === anyway;
}

const rangeOf = ({ line, column }: Problem) => new vscode.Range(line - 1, (column ?? 1) - 1, line - 1, column === undefined ? 1000 : column);

function showProblems(found: Problem[]): void {
  problems!.clear();
  const byFile = new Map<string, vscode.Diagnostic[]>();
  for (const p of found) {
    const list = byFile.get(p.file) ?? [];
    list.push(new vscode.Diagnostic(rangeOf(p), p.message, SEVERITY[p.severity]));
    byFile.set(p.file, list);
  }
  for (const [file, list] of byFile) problems!.set(vscode.Uri.file(file), list);
}
