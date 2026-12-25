// What is known about the functions of the Amiga system: prototype, registers and offset from the .sfd files of the NDK,
// which the Amiga tools bring along (toolchain.ts), and the description from autodocs, as far as there are any.
import * as fs from 'fs';
import * as path from 'path';

export interface SystemFunction {
  name: string;
  /** "graphics.library" */
  library: string;
  /** negative, from the base of the library */
  offset: number;
  result: string;
  /** without registers for the variants with any number of arguments */
  parameters: { text: string; name: string; register?: string }[];
}

/** SFD: "RESULT Name( TYPE a, TYPE b ) (A1,D0)", maybe over several lines, between directives that begin with "==". */
export function readSfd(text: string): SystemFunction[] {
  const out: SystemFunction[] = [];
  let library = '';
  let offset = 0;
  let step = 6;
  let pending = '';
  for (const line of text.split(/\r?\n/)) {
    const directive = /^==(\w+)\s*(.*)$/.exec(line);
    if (directive) {
      const [, name, value] = directive;
      if (name === 'libname') library = value.trim();
      else if (name === 'bias') offset = -Number(value);
      else if (name === 'reserve') offset -= 6 * Number(value);
      else if (name === 'varargs' || name === 'alias') step = 0; // the next one is another form of the one before
      else if (name === 'end') break;
      continue;
    }
    if (line.startsWith('*')) continue;
    pending = `${pending} ${line}`.trim();
    const m = /^(.*?)(\w+)\s*\(([^]*)\)\s*\(([^()]*)\)$/.exec(pending);
    if (!m) continue;
    pending = '';
    if (!step) offset += 6;
    const registers = m[4].split(/[,/-]/).map((r) => r.trim().toUpperCase()).filter(Boolean);
    const parameters = split(m[3]).map((p, i) => ({ text: p.replace(/\s+/g, ' '), name: /(\w+)\s*(?:\)\s*\(.*|\[.*\])?$/.exec(p)?.[1] ?? p, register: step ? registers[i] : undefined }));
    out.push({ name: m[2], library, offset, result: m[1].trim(), parameters });
    offset -= 6;
    step = 6;
  }
  return out;
}

/** At commas outside of brackets: a parameter may be a function. */
function split(list: string): string[] {
  const out = [''];
  let depth = 0;
  for (const c of list) {
    if (c === ',' && !depth) { out.push(''); continue; }
    if (c === '(') depth++;
    if (c === ')') depth--;
    out[out.length - 1] += c;
  }
  return out.map((p) => p.trim()).filter((p) => p && !/^void$/i.test(p));
}

/** Autodocs: one page per function, separated by form feeds, headed "library/Function      library/Function". By this heading. */
export function readAutodoc(text: string): Map<string, string> {
  const pages = new Map<string, string>();
  for (const page of text.split('\f').slice(1)) {
    const m = /^\s*(\S+\/\w+)[^\n]*\n([^]*)$/.exec(page.replace(/\r/g, ''));
    if (m) pages.set(m[1], m[2].replace(/^\n+|\s+$/g, ''));
  }
  return pages;
}

const listOf = (folder: string, ending: RegExp): string[] => {
  try {
    return fs.readdirSync(folder).filter((f) => ending.test(f)).map((f) => path.join(folder, f));
  } catch { // not installed
    return [];
  }
};

export class AmigaDocs {
  private readonly functions = new Map<string, SystemFunction>();
  /** name of the first function by library and offset */
  private readonly main = new Map<string, string>();
  /** by "library/function": other libraries use the same names */
  private readonly pages = new Map<string, string>();

  /** sfd: folder of the NDK; autodocs: earlier folders win. */
  constructor(sfd: string, autodocs: readonly string[]) {
    for (const file of listOf(sfd, /\.sfd$/i)) {
      for (const f of readSfd(fs.readFileSync(file, 'latin1'))) {
        if (!this.functions.has(f.name)) this.functions.set(f.name, f);
        const place = `${f.library}${f.offset}`;
        if (!this.main.has(place)) this.main.set(place, f.name);
      }
    }
    for (const file of autodocs.flatMap((folder) => listOf(folder, /\.doc$/i))) {
      for (const [name, page] of readAutodoc(fs.readFileSync(file, 'latin1'))) if (!this.pages.has(name)) this.pages.set(name, page);
    }
  }

  /** As Markdown; undefined if this is no function of the system. */
  describe(word: string): string | undefined {
    const name = word.replace(/^_LVO/, '');
    const f = this.functions.get(name);
    if (!f) return undefined;
    // The variants, such as those with any number of arguments, are described with the function they call.
    const page = this.pages.get(`${f.library}/${name}`) ?? this.pages.get(`${f.library}/${this.main.get(`${f.library}${f.offset}`)}`);
    const lines = ['```c', `${f.result}${/\*$/.test(f.result) ? '' : ' '}${f.name}(${f.parameters.map((p) => p.text).join(', ')})`, '```'];
    const registers = f.parameters.flatMap((p) => (p.register ? [`${p.register} = ${p.name}`] : []));
    lines.push(`${f.library}, \`${f.offset}(a6)\`${registers.length ? `: ${registers.join(', ')}` : ''}`);
    if (page) lines.push('', '```text', page.replace(/```/g, "'''"), '```');
    return lines.join('\n');
  }
}
