// SPDX-License-Identifier: MIT
// Test files (*.c64test): text to steps. No dependencies and no GPL code, so that
// retro-tools can take it over (ADR-EMU-0010).
//
//   program demo.prg                      // relative to this file; "symbols file" if not next to it
//   setup                                 // steps before every test, optional
//     set [lives] = 3
//   test "a hit costs a life"
//     call hit x=2
//     expect [lives] == 2

export type Step = { line: number } & (
  | { do: 'run'; frames: number }
  | { do: 'runTo'; at: string; frames: number }
  | { do: 'runUntil'; condition: string; frames: number }
  | { do: 'call'; at: string; registers: [string, string][]; frames: number }
  | { do: 'setRegister'; name: string; value: string }
  /** variable of BASIC */
  | { do: 'setVariable'; name: string; value: string }
  | { do: 'setMemory'; at: string; /** bytes */ size: 1 | 2 | 4; value: string }
  | { do: 'setBytes'; at: string; bytes: number[] }
  | { do: 'type'; text: string }
  | { do: 'joystick'; /** omitted: the usual one of the computer */ port?: 1 | 2; directions: string[]; frames: number }
  | { do: 'expect'; condition: string }
  | { do: 'expectBytes'; at: string; bytes: number[] }
  | { do: 'expectScreen'; text: string; present: boolean }
);

export interface TestCase { name: string; /** 1-based */ line: number; steps: Step[] }
/** The code names the problem, detail the piece of text; wording is up to the user interface. */
export interface FormatError { line: number; code: 'step' | 'number' | 'text' | 'outside' | 'duplicate' | 'program' | 'name'; detail: string }
export interface TestFile { program?: string; symbols?: string; setup: Step[]; tests: TestCase[]; errors: FormatError[] }

/** Frames until "run to", "run until" and "call" give up: ten seconds. */
export const DEFAULT_LIMIT = 500;
const REGISTER = 'pc|a|x|y|sp|p|[ad][0-7]|sr|usp|ssp';

class Problem extends Error { constructor(readonly code: FormatError['code'], readonly detail: string) { super(code); } }

/** Cuts off a // comment, but not inside of quotes. */
function withoutComment(text: string): string {
  return /^(?:"(?:\\.|[^"\\])*"|(?!\/\/)[^])*/.exec(text)![0].trim();
}

function quoted(text: string): string {
  try {
    if (text.startsWith('"')) return JSON.parse(text) as string;
  } catch { /* below */ }
  throw new Problem('text', text);
}

function bytes(text: string): number[] {
  return text.trim().split(/[\s,]+/).map((s) => {
    const v = /^\$[0-9a-f]+$/i.test(s) ? parseInt(s.slice(1), 16) : /^%[01]+$/.test(s) ? parseInt(s.slice(1), 2) : /^\d+$/.test(s) ? Number(s) : NaN;
    if (!(v <= 255)) throw new Problem('number', s);
    return v;
  });
}

type StepBody = Step extends infer S ? (S extends Step ? Omit<S, 'line'> : never) : never;

function parseStep(text: string): StepBody {
  let m: RegExpExecArray | null;
  // "within 100 frames" at the end of run and call
  const limit = /^((?:run|call)\s.*?)\s+within\s+(\d+)(?:\s+frames?)?$/.exec(text);
  const body = limit ? limit[1] : text;
  const frames = limit ? Number(limit[2]) : DEFAULT_LIMIT;
  if ((m = /^run\s+(\d+)(?:\s+frames?)?$/.exec(text))) return { do: 'run', frames: Number(m[1]) };
  if ((m = /^run\s+to\s+(.+)$/.exec(body))) return { do: 'runTo', at: m[1], frames };
  if ((m = /^run\s+until\s+(.+)$/.exec(body))) return { do: 'runUntil', condition: m[1], frames };
  if ((m = new RegExp(`^call\\s+(line\\s+\\d+|\\S+)((?:\\s+(?:${REGISTER})=\\S+)*)$`, 'i').exec(body))) {
    const registers = m[2].trim().split(/\s+/).filter(Boolean).map((r): [string, string] => [r.slice(0, r.indexOf('=')).toLowerCase(), r.slice(r.indexOf('=') + 1)]);
    return { do: 'call', at: m[1], registers, frames };
  }
  if ((m = /^set\s+bytes\s+(.+?)\s*=\s*(.+)$/.exec(text))) return { do: 'setBytes', at: m[1], bytes: bytes(m[2]) };
  if ((m = new RegExp(`^set\\s+(${REGISTER})\\s*=(?!=)\\s*(.+)$`, 'i').exec(text))) return { do: 'setRegister', name: m[1].toLowerCase(), value: m[2] };
  if ((m = /^set\s+([a-z][a-z0-9]*[$%]?(?:\s*\(.+?\))?)\s*=(?!=)\s*(.+)$/i.exec(text))) return { do: 'setVariable', name: m[1], value: m[2] };
  if ((m = /^set\s+([wl]?)\[(.+?)\]\s*=(?!=)\s*(.+)$/i.exec(text))) return { do: 'setMemory', at: m[2], size: ({ '': 1, w: 2, l: 4 } as const)[m[1].toLowerCase() as '' | 'w' | 'l'], value: m[3] };
  if ((m = /^type\s+(.+)$/.exec(text))) return { do: 'type', text: quoted(m[1]) };
  if ((m = /^joystick(?:\s+([12]))?((?:\s+(?:up|down|left|right|fire2?))+)(?:\s+for\s+(\d+)(?:\s+frames?)?)?$/.exec(text))) {
    return { do: 'joystick', port: m[1] ? (Number(m[1]) as 1 | 2) : undefined, directions: m[2].trim().split(/\s+/), frames: Number(m[3] ?? 10) };
  }
  if ((m = /^expect\s+screen\s+(contains|lacks)\s+(.+)$/.exec(text))) return { do: 'expectScreen', text: quoted(m[2]), present: m[1] === 'contains' };
  if ((m = /^expect\s+bytes\s+(.+?)\s*==\s*(.+)$/.exec(text))) return { do: 'expectBytes', at: m[1], bytes: bytes(m[2]) };
  if ((m = /^expect\s+(.+)$/.exec(text))) return { do: 'expect', condition: m[1] };
  throw new Problem('step', text);
}

export function parseTestFile(source: string): TestFile {
  const file: TestFile = { setup: [], tests: [], errors: [] };
  let steps: Step[] | undefined;
  source.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    const text = withoutComment(raw);
    if (!text) return;
    try {
      let m: RegExpExecArray | null;
      if ((m = /^(program|symbols)\s+(.+)$/.exec(text))) {
        file[m[1] as 'program' | 'symbols'] = m[2].startsWith('"') ? quoted(m[2]) : m[2];
      } else if (text === 'setup') {
        steps = file.setup;
      } else if ((m = /^test\b\s*(.*)$/.exec(text))) {
        steps = []; // also collect after a wrong name, otherwise every step would be an error
        const name = quoted(m[1]);
        if (!name.trim()) throw new Problem('name', '');
        if (file.tests.some((t) => t.name === name)) throw new Problem('duplicate', name);
        file.tests.push({ name, line, steps });
      } else {
        const step = parseStep(text);
        if (!steps) throw new Problem('outside', text);
        steps.push({ line, ...step } as Step);
      }
    } catch (e) {
      if (!(e instanceof Problem)) throw e;
      file.errors.push({ line, code: e.code, detail: e.detail });
    }
  });
  if (!file.program) file.errors.unshift({ line: 1, code: 'program', detail: '' });
  return file;
}
