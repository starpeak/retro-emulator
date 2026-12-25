// Runs the tests of one file, each from the same state: program loaded, stopped at its first instruction.
import * as fs from 'fs';
import * as path from 'path';
import type { CoreFactory } from '../core/libretro/LibretroCore';
import { flags } from '../debug/DebugSession';
import { hex } from '../debug/disasm6502';
import type { Expr } from '../debug/expression';
import { DIRECTIONS, Machine } from '../headless/Machine';
import { t } from '../l10n';
import { parseTestFile, type FormatError, type Step, type TestFile } from './format';

export type TestEvent =
  /** Something about the whole file: a remark, or an error that keeps the tests from running. */
  | { event: 'note'; message: string }
  | { event: 'error'; line?: number; message: string }
  | { event: 'started'; name: string }
  | { event: 'passed'; name: string; ms: number }
  | { event: 'failed'; name: string; ms: number; line: number; message: string; expected?: string; actual?: string; state: string };

/** A fresh checkout writes sources and programs in any order within a few seconds. */
const CHECKOUT = 10_000;

class Failure extends Error {
  constructor(message: string, readonly expected?: string, readonly actual?: string) { super(message); }
}

const show = (v: number) => (v < 0 ? String(v) : `$${hex(v, v > 0xff ? 4 : 2)} (${v})`);
const showBytes = (b: ArrayLike<number>) => Array.from(b, (v) => `$${hex(v, 2)}`).join(' ');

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

/** names: only these tests; events arrive while the tests run. */
export async function runTestFile(factory: CoreFactory, file: string, names: readonly string[] | undefined, emit: (e: TestEvent) => void): Promise<void> {
  let parsed: TestFile;
  let machine: Machine;
  try {
    parsed = parseTestFile(fs.readFileSync(file, 'utf8'));
    for (const e of parsed.errors) emit({ event: 'error', line: e.line, message: describeFormatError(e) });
    if (parsed.errors.length) return;
    const near = (f: string) => path.resolve(path.dirname(file), f);
    const program = near(parsed.program!);
    if (!fs.existsSync(program)) throw new Error(t('Program not found: {0}', program));
    const started = await Machine.start(factory, { program, symbols: parsed.symbols && near(parsed.symbols), entry: 'try' });
    machine = started.machine;
    for (const message of started.result.log) emit({ event: 'note', message });
    const built = fs.statSync(program).mtimeMs;
    const newer = [...new Set(machine.symbols.ranges.map((r) => r.file))].filter((f) => fs.existsSync(f) && fs.statSync(f).mtimeMs > built + CHECKOUT);
    if (newer.length) emit({ event: 'note', message: t('{0} is newer than {1}: the tests run the old program until it is assembled again.', newer.map((f) => path.basename(f)).join(', '), path.basename(program)) });
    machine.saveSnapshot('start');
  } catch (e) {
    emit({ event: 'error', message: (e as Error).message });
    return;
  }
  for (const test of parsed.tests) {
    if (names && !names.includes(test.name)) continue;
    emit({ event: 'started', name: test.name });
    const from = performance.now();
    const ms = () => Math.round(performance.now() - from);
    let line = test.line;
    try {
      machine.loadSnapshot('start');
      const run = new TestRun(machine);
      for (const step of [...parsed.setup, ...test.steps]) {
        line = step.line;
        run.step(step);
      }
      emit({ event: 'passed', name: test.name, ms: ms() });
    } catch (e) {
      const f = e as Failure;
      emit({ event: 'failed', name: test.name, ms: ms(), line, message: f.message, expected: f.expected, actual: f.actual, state: describeState(machine) });
    }
    for (const port of [1, 2] as const) machine.joystick(port, 0);
  }
}

function describeState(m: Machine): string {
  const { registers: r } = m.state();
  return `PC ${m.place(r.pc)}  A $${hex(r.a, 2)}  X $${hex(r.x, 2)}  Y $${hex(r.y, 2)}  SP $${hex(r.sp, 2)}  ${flags(r.p)}`;
}

class TestRun {
  /** CPU cycles of the last run or call */
  private cycles = 0;

  constructor(private readonly m: Machine) {}

  step(s: Step): void {
    const { m } = this;
    switch (s.do) {
      case 'run': this.timed(() => m.run(s.frames)); return;
      case 'runTo': {
        const addrs = m.address(s.at);
        if (!this.timed(() => m.runTo(addrs, s.frames)).stop) throw new Failure(t('{0} was not reached within {1} frames.', s.at, s.frames));
        return;
      }
      case 'runUntil': {
        const e = this.parse(s.condition);
        const from = m.state().cycles;
        for (let n = 0; !this.value(e); n++) {
          if (n >= s.frames) throw new Failure(t('Not true within {0} frames: {1}', s.frames, s.condition));
          m.run(1);
        }
        this.cycles = m.state().cycles - from;
        return;
      }
      case 'call': {
        const [addr] = m.address(s.at);
        const registers = s.registers.map(([name, v]): [string, number] => [name, this.byte(v)]);
        if (!this.timed(() => m.call(addr, registers, s.frames)).stop) throw new Failure(t('{0} did not return within {1} frames.', s.at, s.frames));
        return;
      }
      case 'setRegister': m.core.writeRegister(s.name, s.name === 'pc' ? m.address(s.value)[0] : this.byte(s.value)); return;
      case 'setMemory': {
        const v = this.value(this.parse(s.value));
        if (v < 0 || v > (s.word ? 0xffff : 0xff)) throw new Error(s.word ? t('{0} does not fit into a word.', s.value) : t('{0} does not fit into a byte.', s.value));
        m.core.writeMemory(m.address(s.at)[0], Uint8Array.from(s.word ? [v & 0xff, v >> 8] : [v]), 'cpu');
        return;
      }
      case 'setBytes': m.core.writeMemory(m.address(s.at)[0], Uint8Array.from(s.bytes), 'cpu'); return;
      case 'type': m.type(s.text); return;
      case 'joystick':
        m.joystick(s.port, s.directions.reduce((bits, d) => bits | DIRECTIONS[d], 0));
        this.timed(() => m.run(s.frames));
        m.joystick(s.port, 0);
        m.run(1); // the core reads the joystick once per frame
        return;
      case 'expect': {
        const e = this.parse(s.condition);
        if (this.value(e)) return;
        // For a comparison the actual value says more than "false".
        if (e.t === 'bin' && e.op === '==') {
          const [actual, expected] = [show(this.value(e.a)), show(this.value(e.b))];
          throw new Failure(t('{0}: is {1}', s.condition, actual), expected, actual);
        }
        const sides = e.t === 'bin' && /^([<>]=?|!=)$/.test(e.op) ? `${show(this.value(e.a))} ${e.op} ${show(this.value(e.b))}` : show(this.value(e));
        throw new Failure(t('{0}: is {1}', s.condition, sides));
      }
      case 'expectBytes': {
        const start = m.address(s.at)[0];
        const [expected, actual] = [showBytes(s.bytes), showBytes(m.core.readMemory(start, Math.min(s.bytes.length, 0x10000 - start)))];
        if (expected !== actual) throw new Failure(t('{0}: is {1}', s.at, actual), expected, actual);
        return;
      }
      case 'expectScreen': {
        const rows = m.screenRows().map((r) => r.trimEnd());
        // The C64 starts with upper case only, so case does not count.
        const found = rows.some((r) => r.toLowerCase().includes(s.text.toLowerCase()));
        if (found === s.present) return;
        throw new Failure(`${s.present ? t('Not on the screen: {0}', s.text) : t('On the screen: {0}', s.text)}\n${rows.join('\n').replace(/\n+$/, '')}`);
      }
    }
  }

  private timed<T>(run: () => T): T {
    const from = this.m.state().cycles;
    const result = run();
    this.cycles = this.m.state().cycles - from;
    return result;
  }

  private parse(text: string): Expr { return this.m.parse(text, { cycles: 0 }); }
  private value(e: Expr): number { return this.m.value(e, { cycles: this.cycles }); }

  private byte(text: string): number {
    const v = this.value(this.parse(text));
    if (v < 0 || v > 0xff) throw new Error(t('{0} does not fit into a byte.', text));
    return v;
  }
}
