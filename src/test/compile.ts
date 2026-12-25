// Resolves labels and source lines in the steps of a test.
import { parseExpression, type Expr } from '../debug/expression';
import type { SymbolTable } from '../debug/symbols';
import { DIRECTIONS } from '../input/joystick';
import { parseKeys } from '../input/typing';
import type { Step } from './format';
import type { ScriptFailure, ScriptStep } from './script';

export class StepError extends Error {
  constructor(readonly line: number, message: string) { super(message); }
  get failure(): ScriptFailure { return { line: this.line, message: this.message }; }
}

export function compileSteps(steps: readonly Step[], symbols: SymbolTable): ScriptStep[] {
  const parse = (text: string) => parseExpression(text, symbols.labels, ['cycles']);
  /** A source line can have several addresses. */
  const places = (text: string): Expr[] => symbols.sourceLine(text)?.map((v) => ({ t: 'num', v })) ?? [parse(text)];
  const place = (text: string) => places(text)[0];
  const compile = (s: Step): ScriptStep => {
    switch (s.do) {
      case 'run': case 'expectScreen': return s;
      case 'runTo': return { ...s, at: places(s.at), text: s.at };
      case 'runUntil': case 'expect': return { ...s, condition: parse(s.condition), text: s.condition };
      case 'call': return { ...s, at: place(s.at), text: s.at, registers: s.registers.map(([name, v]) => [name, parse(v), v]) };
      case 'setRegister': return { ...s, value: s.name === 'pc' ? place(s.value) : parse(s.value), text: s.value };
      case 'setMemory': return { ...s, at: parse(s.at), value: parse(s.value), text: s.value };
      case 'setBytes': return { ...s, at: parse(s.at) };
      case 'expectBytes': return { ...s, at: parse(s.at), text: s.at };
      case 'type': return { line: s.line, do: 'type', keys: parseKeys(s.text) };
      case 'joystick': return { line: s.line, do: 'joystick', port: s.port, frames: s.frames, bits: s.directions.reduce((b, d) => b | DIRECTIONS[d], 0) };
    }
  };
  return steps.map((s) => {
    try {
      return compile(s);
    } catch (e) { throw new StepError(s.line, (e as Error).message); }
  });
}
