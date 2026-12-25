// Runs the tests of one file, each from the same state: program loaded, stopped at its first instruction.
import { basicInMemory, CHECKOUT } from '../build';
import * as fs from 'fs';
import * as path from 'path';
import type { Cores } from '../core/libretro/machines';
import { BasicTable } from '../debug/basicProgram';
import type { DebugState } from '../debug/protocol';
import type { SymbolTable } from '../debug/symbols';
import { Machine } from '../headless/Machine';
import { t } from '../l10n';
import { configurationsOf } from '../manifest';
import { compileSteps, StepError } from './compile';
import { parseTestFile, type FormatError, type TestFile } from './format';
import type { ScriptFailure } from './script';

export type TestEvent =
  /** Something about the whole file: a remark, or an error that keeps the tests from running. */
  | { event: 'note'; message: string }
  | { event: 'error'; line?: number; message: string }
  | { event: 'started'; name: string }
  /** configuration: variant of the retro.json; last: the test does not run in another one after this. */
  | { event: 'passed'; name: string; ms: number; configuration?: string; last: boolean }
  | { event: 'failed'; name: string; ms: number; configuration?: string; line: number; message: string; expected?: string; actual?: string; state: string };

export function describeFormatError(e: FormatError): string {
  switch (e.code) {
    case 'step': return t('Unknown step: {0}', e.detail);
    case 'number': return t('Not a byte: {0} (allowed: $FF, %1010, 255)', e.detail);
    case 'text': return t('Text in quotes expected: {0}', e.detail);
    case 'outside': return t('Step outside of a test: {0}', e.detail);
    case 'duplicate': return t('There is already a test named "{0}".', e.detail);
    case 'name': return t('The test has no name.');
    case 'program': return t('The line "program file.prg" is missing.');
  }
}

/** Runs the tests in every variant of the retro.json next to the program. names: only these tests, wanted: only this variant; events arrive while the tests run. */
export async function runTestFile(cores: Cores, file: string, names: readonly string[] | undefined, emit: (e: TestEvent) => void, wanted?: string): Promise<void> {
  try {
    const parsed = parseTestFile(fs.readFileSync(file, 'utf8'));
    for (const e of parsed.errors) emit({ event: 'error', line: e.line, message: describeFormatError(e) });
    if (parsed.errors.length) return;
    const program = path.resolve(path.dirname(file), parsed.program!);
    const all = configurationsOf(path.dirname(program));
    const variants = wanted !== undefined ? [wanted] : all.length ? all : [undefined];
    for (const [i, configuration] of variants.entries()) await runIn(cores, file, parsed, program, configuration, i === variants.length - 1, names, emit);
  } catch (e) {
    emit({ event: 'error', message: (e as Error).message });
  }
}

async function runIn(cores: Cores, file: string, parsed: TestFile, program: string, configuration: string | undefined, last: boolean, names: readonly string[] | undefined, emit: (e: TestEvent) => void): Promise<void> {
  const variant = configuration === undefined ? {} : { configuration };
  let machine: Machine;
  try {
    const basic = basicInMemory(program, configuration);
    if (!basic && !fs.existsSync(program)) throw new Error(t('Program not found: {0}', program));
    const started = await Machine.start(cores, { program, data: basic?.data, configuration, symbols: parsed.symbols && path.resolve(path.dirname(file), parsed.symbols), entry: 'try' });
    machine = started.machine;
    for (const message of started.result.log) emit({ event: 'note', message });
    const built = basic ? Infinity : fs.statSync(program).mtimeMs;
    const newer = [...new Set(machine.symbols.ranges.map((r) => r.file))].filter((f) => fs.existsSync(f) && fs.statSync(f).mtimeMs > built + CHECKOUT);
    if (newer.length) emit({ event: 'note', message: t('{0} is newer than {1}: the tests run the old program until it is assembled again.', newer.map((f) => path.basename(f)).join(', '), path.basename(program)) });
    machine.saveSnapshot('start');
  } catch (e) {
    emit({ event: 'error', message: `${configuration === undefined ? '' : `${configuration}: `}${(e as Error).message}` });
    return;
  }
  for (const test of parsed.tests) {
    if (names && !names.includes(test.name)) continue;
    emit({ event: 'started', name: test.name });
    const from = performance.now();
    const ms = () => Math.round(performance.now() - from);
    let failure: ScriptFailure | undefined;
    try {
      machine.loadSnapshot('start');
      failure = machine.runScript(compileSteps([...parsed.setup, ...test.steps], machine.symbols));
    } catch (e) {
      failure = e instanceof StepError ? e.failure : { line: test.line, message: (e as Error).message };
    }
    emit(failure ? { event: 'failed', name: test.name, ms: ms(), ...variant, ...failure, state: machine.core.canDebug ? describeState(machine.state(), machine.symbols) : '' } : { event: 'passed', name: test.name, ms: ms(), ...variant, last });
  }
}

/** Where the computer is, for a failed test. */
export function describeState({ registers: r, basic }: DebugState, symbols: SymbolTable): string {
  if (symbols instanceof BasicTable && basic) return basic.map((p) => symbols.nameOf(p)).join(' < ');
  return `PC ${symbols.place(r.pc)}  ${symbols.cpu.line(r)}`;
}
