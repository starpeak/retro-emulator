// Resolves labels and source lines in the steps of a test.
import { parseExpression, type Expr } from '../debug/expression';
import { BasicTable, fromBasic } from '../debug/basicProgram';
import type { SymbolTable } from '../debug/symbols';
import { t } from '../l10n';
import { DIRECTIONS } from '../input/joystick';
import { parseKeys } from '../input/typing';
import type { Step } from './format';
import type { ScriptFailure, ScriptStep } from './script';

export class StepError extends Error {
  constructor(readonly line: number, message: string) { super(message); }
  get failure(): ScriptFailure { return { line: this.line, message: this.message }; }
}

export function compileSteps(steps: readonly Step[], symbols: SymbolTable): ScriptStep[] {
  const compile = symbols instanceof BasicTable ? forBasic(symbols) : forAssembler(symbols);
  return steps.map((s) => {
    try {
      return compile(s);
    } catch (e) { throw new StepError(s.line, (e as Error).message); }
  });
}

/** What is the same in both. */
function common(s: Step, parse: (text: string) => Expr): ScriptStep {
  switch (s.do) {
    case 'run': case 'expectScreen': return s;
    case 'runUntil': case 'expect': return { ...s, condition: parse(s.condition), text: s.condition };
    case 'setMemory': return { ...s, at: parse(s.at), value: parse(s.value), text: s.value };
    case 'setBytes': return { ...s, at: parse(s.at) };
    case 'expectBytes': return { ...s, at: parse(s.at), text: s.at };
    case 'type': return { line: s.line, do: 'type', keys: parseKeys(s.text) };
    case 'joystick': return { line: s.line, do: 'joystick', port: s.port, frames: s.frames, bits: s.directions.reduce((b, d) => b | DIRECTIONS[d], 0) };
    default: throw new Error(t('Unknown step: {0}', s.do));
  }
}

function forAssembler(symbols: SymbolTable): (s: Step) => ScriptStep {
  const parse = (text: string) => parseExpression(text, symbols, ['cycles']);
  /** A source line can have several addresses. */
  const places = (text: string): Expr[] => symbols.sourceLine(text)?.map((v) => ({ t: 'num', v })) ?? [parse(text)];
  const place = (text: string) => places(text)[0];
  return (s) => {
    switch (s.do) {
      case 'runTo': return { ...s, at: places(s.at), text: s.at };
      case 'call': return { ...s, at: place(s.at), text: s.at, registers: s.registers.map(([name, v]) => [name, parse(v), v]) };
      case 'setRegister': return { ...s, value: s.name === 'pc' ? place(s.value) : parse(s.value), text: s.value };
      case 'setVariable': throw new Error(t('Unknown: {0}', s.name));
      default: return common(s, parse);
    }
  };
}

/** Names are variables here, also a and x; places are lines of the program or, as $c000, machine code. */
function forBasic(symbols: BasicTable): (s: Step) => ScriptStep {
  const parse = (text: string): Expr => {
    const values = new Map<string, Expr>();
    const { labels, cpu } = symbols;
    return parseExpression(fromBasic(text, values, symbols.interpreter, ['cycles']), { labels, cpu, values }, ['cycles']);
  };
  const lines = (text: string): number[] | undefined => {
    const line = symbols.addressOf(text);
    return line === undefined ? symbols.sourceLine(text) : [line];
  };
  const variable = (text: string): { name: string; indices?: Expr[] } => {
    const [, name, indices] = /^([a-z][a-z0-9]*[$%]?)\s*(?:\((.*)\))?$/i.exec(text.trim())!;
    return { name, indices: indices?.split(',').map(parse) };
  };
  return (s) => {
    switch (s.do) {
      case 'runTo': {
        const found = lines(s.at);
        return { ...s, at: found?.map((v) => ({ t: 'num', v })) ?? [parse(s.at)], text: s.at, ...(found && { basic: true }) };
      }
      case 'call': {
        const found = lines(s.at);
        if (found && s.registers.length) throw new Error(t('A GOSUB has no registers; set the variables before it.'));
        return { ...s, at: found ? { t: 'num', v: found[0] } : parse(s.at), text: s.at, registers: s.registers.map(([name, v]) => [name, parse(v), v]), ...(found && { basic: true }) };
      }
      case 'setRegister': case 'setVariable':
        if (s.name.includes('$')) throw new Error(t('{0} cannot be changed.', s.name));
        return { line: s.line, do: 'setVariable', ...variable(s.name), value: parse(s.value), text: s.name };
      case 'expect': {
        const m = /^([a-z][a-z0-9]*\$(?:\s*\(.*\))?)\s*(==?|<>|!=)\s*"([^"]*)"$/i.exec(s.condition);
        if (m) return { line: s.line, do: 'expectText', ...variable(m[1]), value: m[3], equal: m[2].startsWith('='), text: s.condition };
        return common(s, parse);
      }
      default: return common(s, parse);
    }
  };
}
