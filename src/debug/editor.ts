// Values in the source while debugging: at the end of the line and on hover.
import * as vscode from 'vscode';

const LANGUAGES = ['asm6502', 'kickassembler', 'kickass', 'ca65', 'acme', 'asm', 'assembly'];
const JUMPS = /^\s*(?:[\w!]*:\s*)?(?:jmp|jsr|b(?:cc|cs|eq|mi|ne|pl|vc|vs))\b/i;
/** Instruction with a label as operand, after an optional label. */
const OPERAND = /^\s*(?:[\w!]*:\s*)?([a-z]{3})\s+\(?([a-z_]\w*)/i;

const code = (line: string) => line.replace(/\/\/.*$|;.*$/, '');

export function registerEditorSupport(type: string): vscode.Disposable[] {
  return [
    vscode.languages.registerInlineValuesProvider(LANGUAGES, {
      async provideInlineValues(document, viewPort, context) {
        const session = vscode.debug.activeDebugSession;
        if (session?.type !== type) return [];
        const found: { line: number; label: string }[] = [];
        for (let n = viewPort.start.line; n <= Math.min(viewPort.end.line, document.lineCount - 1); n++) {
          const text = code(document.lineAt(n).text);
          const m = OPERAND.exec(text);
          if (m && !JUMPS.test(text)) found.push({ line: n, label: m[2] });
        }
        const values = (await session.customRequest('inlineValues', { labels: [...new Set(found.map((f) => f.label))] }).then((v) => v, () => undefined)) as { registers: string; labels: Record<string, string> } | undefined;
        if (!values) return []; // already running again
        const end = (line: number) => new vscode.Range(line, document.lineAt(line).text.length, line, document.lineAt(line).text.length);
        const out: vscode.InlineValue[] = found
          .filter((f) => values.labels[f.label] !== undefined)
          .map((f) => new vscode.InlineValueText(end(f.line), `${f.label} = ${values.labels[f.label]}`));
        out.push(new vscode.InlineValueText(end(context.stoppedLocation.start.line), values.registers));
        return out;
      },
    }),
    vscode.languages.registerEvaluatableExpressionProvider(LANGUAGES, {
      provideEvaluatableExpression(document, position) {
        const text = document.lineAt(position).text;
        const range = document.getWordRangeAtPosition(position, /#?(?:\$[0-9a-f]+|%[01]+)|[a-z_]\w*/i);
        if (!range || range.start.character >= code(text).length) return undefined; // inside a comment
        const word = document.getText(range);
        // Do not evaluate instructions.
        return /^[a-z]{3}$/i.test(word) && /^\s*(?:[\w!]*:\s*)?$/.test(text.slice(0, range.start.character)) ? undefined : new vscode.EvaluatableExpression(range, word);
      },
    }),
  ];
}
