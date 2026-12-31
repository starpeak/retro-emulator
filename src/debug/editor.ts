// Values in the source while debugging: at the end of the line and on hover. Also decides which .asm is for the 68000 or the Z80.
import * as path from 'path';
import * as vscode from 'vscode';
import { variablesInLine } from '../basic';
import { dialectFor } from '../build';
import { readManifest } from '../manifest';
import { z80Program } from '../z80';

const LANGUAGE_68000 = 'asm68k';
const LANGUAGE_Z80 = 'asmz80';
const LANGUAGES = ['asm6502', LANGUAGE_68000, LANGUAGE_Z80, 'kickassembler', 'kickass', 'ca65', 'acme', 'asm', 'assembly'];
const JUMPS = /^\s*(?:[\w!]*:\s*)?(?:jmp|jsr|b(?:cc|cs|eq|mi|ne|pl|vc|vs))\b/i;
/** Instruction with a label as operand, after an optional label. */
const OPERAND = /^\s*(?:[\w!]*:\s*)?([a-z]{3})\s+\(?([a-z_]\w*)/i;

/** Size of an instruction, then what it accesses: name(a5), name(pc) or name. */
const INSTRUCTION_68000 = /^\s*(?:\.?\w+:?)?\s+([a-z]+)(?:\.([bwl]))?\s+(.*)$/i;
const JUMPS_68000 = /^(?:b(?!tst|chg|clr|set)\w+|db\w+|jmp|jsr|lea|pea|dc|ds|dcb|section|equ)$/i;
const OPERANDS_68000 = /(?<![\w#.$(+*/-])([a-z_][\w.]*)(?:\((a[0-7]|pc)\))?(?=\s*(?:,|$))/gi;
/** By convention these stay the same for the whole program, the others only mean something in the current line. */
const STEADY = /^(?:a[56]|pc)$/i;
const REGISTER_68000 = /^(?:[ad][0-7]|sp|sr|ccr|usp|pc)$/i;
const DISPLACEMENT_68000 = /[\w.]+\((?:a[0-7]|sp)\)/i;

/** What the Z80 loads from or stores at a label: name in brackets, and the register that says how much. */
const ACCESS_Z80 = /^\s*(?:[\w.]+:?\s+)??ld\s+(?:\(([a-z_]\w*)\)\s*,\s*(\w+)|(\w+)\s*,\s*\(([a-z_]\w*)\))\s*$/i;
const PAIR_Z80 = /^(?:bc|de|hl|ix|iy|sp)$/i;

const code = (line: string) => line.replace(/\/\/.*$|;.*$/, '');

/** What to show at the end of a line: the text for the user and the expression with its value. */
export function valuesIn(text: string, language: string, current: boolean): { name: string; expression: string }[] {
  if (language === LANGUAGE_Z80) {
    const m = ACCESS_Z80.exec(text);
    const name = m?.[1] ?? m?.[4];
    return !m || !name || PAIR_Z80.test(name) ? [] : [{ name, expression: `${PAIR_Z80.test(m[2] ?? m[3]) ? 'w' : ''}[${name}]` }];
  }
  if (language !== LANGUAGE_68000) {
    const m = OPERAND.exec(text);
    return m && !JUMPS.test(text) ? [{ name: m[2], expression: `[${m[2]}]` }] : [];
  }
  const m = INSTRUCTION_68000.exec(text);
  if (!m || JUMPS_68000.test(m[1])) return [];
  const size = { b: '', w: 'w', l: 'l' }[(m[2] ?? (/^(?:b(?:tst|chg|clr|set)|s\w\w?|tas)$/i.test(m[1]) ? 'b' : 'w')).toLowerCase() as 'b' | 'w' | 'l'];
  return [...m[3].matchAll(OPERANDS_68000)].flatMap(([, name, register]) => {
    if (REGISTER_68000.test(name) || (register && !current && !STEADY.test(register))) return [];
    const place = register && !/^pc$/i.test(register) ? `${name}(${register})` : name;
    return [{ name: place, expression: `${size}[${place}]` }];
  });
}

const KEYWORDS_C = /^(?:if|else|for|while|do|switch|case|default|return|break|continue|sizeof|struct|union|enum|const|static|volatile|unsigned|signed|int|long|short|char|void|float|double|goto)$/;
/** Names of variables in a line of C, without fields, calls, text and comments. */
export function namesInC(text: string): string[] {
  const plain = text.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""').replace(/\/\*.*?(?:\*\/|$)|\/\/.*$/g, '').replace(/^\s*\*.*$|^.*?\*\/|^\s*#.*$/, '');
  return [...new Set([...plain.matchAll(/(?<![\w.]|->)[a-z_]\w*(?!\w|\s*\()/gi)].map((m) => m[0]).filter((n) => !KEYWORDS_C.test(n)))];
}

/** Values of C at the end of the lines, from the beginning of the function to the current line. */
const cValues: vscode.InlineValuesProvider = {
  async provideInlineValues(document, viewPort, context) {
    const here = context.stoppedLocation.start.line;
    const lines = Array.from({ length: Math.max(0, here - viewPort.start.line + 1) }, (_, i) => viewPort.start.line + i).map((n) => ({ n, names: namesInC(document.lineAt(n).text) }));
    const answer = (await vscode.debug.activeDebugSession?.customRequest('cValues', { frameId: context.frameId, names: [...new Set(lines.flatMap((l) => l.names))] }).then((v) => v, () => undefined)) as { from?: number; values: Record<string, string> } | undefined;
    if (!answer?.from) return [];
    return lines.filter(({ n }) => n >= answer.from! - 1).flatMap(({ n, names }) => {
      const known = names.filter((name) => answer.values[name] !== undefined);
      const end = document.lineAt(n).range.end;
      return known.length ? [new vscode.InlineValueText(new vscode.Range(end, end), known.map((name) => `${name} = ${answer.values[name]}`).join(', '))] : [];
    });
  },
};

/** VS Code counts .bas to Visual Basic. */
const BASIC = { language: 'vb', pattern: '**/*.{bas,BAS}' };

const namesInBasic = (document: vscode.TextDocument, line: number) => {
  const dialect = dialectFor(document.uri.fsPath);
  return dialect ? variablesInLine(document.lineAt(line).text, dialect.version) : [];
};

const basicValues: vscode.InlineValuesProvider = {
  async provideInlineValues(document, viewPort) {
    const lines = Array.from({ length: Math.min(viewPort.end.line, document.lineCount - 1) - viewPort.start.line + 1 }, (_, i) => viewPort.start.line + i)
      .map((n) => ({ n, names: [...new Set(namesInBasic(document, n).filter((v) => !v.array).map((v) => v.name))] }));
    const values = (await vscode.debug.activeDebugSession?.customRequest('basicValues', { names: [...new Set(lines.flatMap((l) => l.names))] }).then((v) => v, () => undefined)) as Record<string, string> | undefined;
    if (!values) return [];
    return lines.flatMap(({ n, names }) => {
      const known = names.filter((name) => values[name] !== undefined);
      const end = document.lineAt(n).range.end;
      return known.length ? [new vscode.InlineValueText(new vscode.Range(end, end), known.map((name) => `${name} = ${values[name]}`).join(', '))] : [];
    });
  },
};

const basicHover: vscode.EvaluatableExpressionProvider = {
  provideEvaluatableExpression(document, position) {
    const { text } = document.lineAt(position);
    const found = namesInBasic(document, position.line).find((v) => position.character >= v.at && position.character < v.at + v.name.length);
    if (!found) return undefined;
    // An element with simple indices as a whole: a(i,3)
    const indices = /^\([a-z0-9%, ]*\)/i.exec(text.slice(found.at + found.name.length))?.[0] ?? '';
    return new vscode.EvaluatableExpression(new vscode.Range(position.line, found.at, position.line, found.at + found.name.length + indices.length));
  },
};

/** The extension .asm belongs to the 6502, unless the retro.json next to the file says Amiga, or the source is for a Z80. */
function chooseLanguage(document: vscode.TextDocument): void {
  if (document.uri.scheme !== 'file' || !LANGUAGES.includes(document.languageId) || [LANGUAGE_68000, LANGUAGE_Z80].includes(document.languageId)) return;
  try {
    const manifest = readManifest(path.dirname(document.uri.fsPath));
    const language = manifest?.machine === 'amiga' ? LANGUAGE_68000 : z80Program(document.uri.fsPath, manifest) ? LANGUAGE_Z80 : undefined;
    if (language) void vscode.languages.setTextDocumentLanguage(document, language);
  } catch { /* a mistake in the retro.json is reported when the program starts */ }
}

/** For the button to debug a C file: most of them have nothing to do with us. */
function lookForProgram(editor: vscode.TextEditor | undefined): void {
  if (!editor) return; // the emulator tab has the focus, for example
  let program: string | undefined;
  try {
    if (editor.document.uri.scheme === 'file') program = readManifest(path.dirname(editor.document.uri.fsPath))?.program;
  } catch { /* see above */ }
  void vscode.commands.executeCommand('setContext', 'retroEmulator.hasProgram', program !== undefined);
}

export function registerEditorSupport(type: string): vscode.Disposable[] {
  vscode.workspace.textDocuments.forEach(chooseLanguage);
  lookForProgram(vscode.window.activeTextEditor);
  // Only during our own sessions: other debuggers of C and Visual Basic have their own values.
  let own: vscode.Disposable | undefined;
  const update = (session: vscode.DebugSession | undefined) => {
    if (session?.type === type) {
      own ??= vscode.Disposable.from(
        vscode.languages.registerInlineValuesProvider(['c', 'cpp'], cValues),
        vscode.languages.registerInlineValuesProvider(BASIC, basicValues), vscode.languages.registerEvaluatableExpressionProvider(BASIC, basicHover)
      );
    } else { own?.dispose(); own = undefined; }
  };
  return [
    vscode.debug.onDidChangeActiveDebugSession(update),
    { dispose: () => update(undefined) },
    vscode.window.onDidChangeActiveTextEditor(lookForProgram),
    vscode.workspace.onDidOpenTextDocument(chooseLanguage),
    vscode.languages.registerInlineValuesProvider(LANGUAGES, {
      async provideInlineValues(document, viewPort, context) {
        const session = vscode.debug.activeDebugSession;
        if (session?.type !== type) return [];
        const found: { line: number; name: string; expression: string }[] = [];
        const here = context.stoppedLocation.start.line;
        for (let n = viewPort.start.line; n <= Math.min(viewPort.end.line, document.lineCount - 1); n++) {
          found.push(...valuesIn(code(document.lineAt(n).text), document.languageId, n === here).map((v) => ({ line: n, ...v })));
        }
        const answer = (await session.customRequest('inlineValues', { expressions: [...new Set(found.map((f) => f.expression))] }).then((v) => v, () => undefined)) as { registers: string; values: Record<string, string> } | undefined;
        if (!answer) return []; // already running again
        const end = (line: number) => new vscode.Range(line, document.lineAt(line).text.length, line, document.lineAt(line).text.length);
        const out: vscode.InlineValue[] = found
          .filter((f) => answer.values[f.expression] !== undefined)
          .map((f) => new vscode.InlineValueText(end(f.line), `${f.name} = ${answer.values[f.expression]}`));
        out.push(new vscode.InlineValueText(end(here), answer.registers));
        return out;
      },
    }),
    vscode.languages.registerEvaluatableExpressionProvider(LANGUAGES, {
      provideEvaluatableExpression(document, position) {
        const text = document.lineAt(position).text;
        if (document.languageId === LANGUAGE_68000) {
          const whole = document.getWordRangeAtPosition(position, DISPLACEMENT_68000) ?? document.getWordRangeAtPosition(position, /#?(?:\$[0-9a-f]+|%[01]+)|[a-z_][\w.]*/i);
          if (!whole || whole.start.character >= code(text).length) return undefined;
          const m = INSTRUCTION_68000.exec(text);
          const operands = m ? text.length - m[3].length : 0;
          return whole.start.character < operands && whole.start.character > 0 ? undefined : new vscode.EvaluatableExpression(whole);
        }
        const range = document.getWordRangeAtPosition(position, /#?(?:\$[0-9a-f]+|%[01]+)|[a-z_]\w*/i);
        if (!range || range.start.character >= code(text).length) return undefined; // inside a comment
        const word = document.getText(range);
        // Do not evaluate instructions.
        return /^[a-z]{3}$/i.test(word) && /^\s*(?:[\w!]*:\s*)?$/.test(text.slice(0, range.start.character)) ? undefined : new vscode.EvaluatableExpression(range, word);
      },
    }),
  ];
}
