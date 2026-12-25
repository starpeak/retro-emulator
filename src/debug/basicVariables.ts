// The variables of a BASIC program while it is halted: read, change, evaluate. For the debug adapter and the MCP server.
import { t } from '../l10n';
import { fromBasic, type BasicTable } from './basicProgram';
import { hex } from './disasm6502';
import { parseExpression, parseNumber, type Expr } from './expression';
import { areaOf, elementOf, floatBytes, floatFrom, indexText, integerFrom, shortName, SIZE, variablesIn, type Variable } from './interpreter';
import type { DebugRequest } from './protocol';

const MEMORY = 0x10000;

const fromPetscii = (bytes: Uint8Array) => Array.from(bytes, (b) => (b >= 0x41 && b <= 0x5a ? String.fromCharCode(b + 0x20) : b >= 0xc1 && b <= 0xda ? String.fromCharCode(b - 0x80) : b >= 0x20 && b <= 0x5f ? String.fromCharCode(b) : b === 0xff ? '~' : `{$${hex(b, 2).toLowerCase()}}`)).join('');
const asText = (value: number) => String(Number(value.toPrecision(9))); // what the ROM shows at most

export class BasicVariables {
  constructor(private readonly table: BasicTable, private readonly request: (r: DebugRequest) => unknown) {}

  private read = async (addr: number, len: number): Promise<Uint8Array> => (await this.request({ op: 'read', addr, len, bank: this.table.interpreter.bank })) as Uint8Array;

  async all(): Promise<Variable[]> {
    const { variables } = this.table.interpreter;
    const area = areaOf((await this.request({ op: 'read', addr: variables, len: 6 })) as Uint8Array);
    const len = area.end - area.start;
    return len > 0 && area.end <= MEMORY ? variablesIn(await this.read(area.start, len), area) : [];
  }

  async value({ kind, at }: Pick<Variable, 'kind' | 'at'>): Promise<string> {
    const bytes = await this.read(at, SIZE[kind]);
    if (kind === 'integer') return String(integerFrom(bytes));
    if (kind === 'number') return asText(floatFrom(bytes));
    const addr = bytes[1] | (bytes[2] << 8);
    return `"${fromPetscii(bytes[0] ? await this.read(addr, Math.min(bytes[0], MEMORY - addr)) : new Uint8Array())}"`;
  }

  /** The elements of an array with their values. */
  elements(v: Variable, start = 0, count = v.array!.count): Promise<{ name: string; value: string }[]> {
    return Promise.all(Array.from({ length: Math.min(count, v.array!.count - start) }, async (_, n) => ({
      name: v.name + indexText(v.array!.sizes, start + n), value: await this.value({ kind: v.kind, at: v.at + (start + n) * SIZE[v.kind] }),
    })));
  }

  /** A variable or an element such as a(i,3); undefined: something else. */
  async find(text: string): Promise<Variable | undefined> {
    const [, name, indices] = /^([a-z][a-z0-9]*[$%]?)\s*(?:\((.*)\))?$/i.exec(text.trim()) ?? [];
    if (!name) return undefined;
    const found = (await this.all()).find((v) => v.name === shortName(name) && (v.array !== undefined) === (indices !== undefined));
    if (!found) throw new Error(t('The variable {0} does not exist yet.', name));
    if (indices === undefined) return found;
    const at = elementOf(found, (await this.compute(indices.split(','))).map(Math.floor));
    if (at === undefined) throw new Error(t('There is no element {0}.', text.trim()));
    return { name: text.trim(), kind: found.kind, at };
  }

  private async compute(list: string[]): Promise<number[]> {
    const values = new Map<string, Expr>();
    const { labels, constants, cpu } = this.table;
    return (await this.request({ op: 'evaluate', list: list.map((e) => { const text = fromBasic(e, values); return parseExpression(text, { labels, constants, cpu, values }); }) })) as number[];
  }

  async evaluate(text: string): Promise<string> {
    const v = parseNumber(text) === undefined ? await this.find(text) : undefined;
    return v ? this.value(v) : asText((await this.compute([text]))[0]);
  }

  async change(v: Variable, text: string): Promise<string> {
    const value = parseNumber(text) ?? (text.trim() ? Number(text) : NaN);
    if (v.kind === 'text' || v.array) throw new Error(t('{0} cannot be changed.', v.name));
    if (Number.isNaN(value)) throw new Error(t('Not a number: {0}', text));
    const fits = v.kind === 'number' || (Number.isInteger(value) && value >= -32768 && value <= 32767);
    const data = !fits ? undefined : v.kind === 'number' ? floatBytes(value) : Uint8Array.of((value >> 8) & 255, value & 255);
    if (!data) throw new Error(t('{0} does not fit into {1}.', text, v.name));
    await this.request({ op: 'write', addr: v.at, data, bank: this.table.interpreter.bank });
    return this.value(v);
  }
}

/** The name of an array with its largest indices, a(3,2). */
export const arrayName = (v: Variable): string => `${v.name}(${v.array!.sizes.map((n) => n - 1).join(',')})`;
