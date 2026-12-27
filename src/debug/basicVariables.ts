// The variables of a BASIC program while it is halted: read, change, evaluate. For the debug adapter and the MCP server.
import { t } from '../l10n';
import { fromBasic, type BasicTable } from './basicProgram';
import { parseExpression, parseNumber, type Expr } from './expression';
import { digits, elementOf, indexText, memoryOf, named, numberBytes, numberFrom, pointersOf, romOf, textFrom, textPlace, variablesIn, withRom, type Interpreter, type Variable } from './interpreter';
import type { DebugRequest } from './protocol';

const MEMORY = 0x10000;

export class BasicVariables {
  interpreter: Interpreter;

  constructor(private readonly table: BasicTable, private readonly request: (r: DebugRequest) => unknown) { this.interpreter = table.interpreter; }

  private read = async (addr: number, len: number): Promise<Uint8Array> => (await this.request({ op: 'read', addr, len, bank: this.interpreter.bank })) as Uint8Array;

  async all(): Promise<Variable[]> {
    const pointers = (await this.request({ op: 'read', ...pointersOf(this.interpreter) })) as Uint8Array;
    const { addr, len } = memoryOf(this.interpreter, pointers);
    if (len <= 0 || addr + len > MEMORY) return [];
    const memory = await this.read(addr, len);
    const found = variablesIn(this.interpreter, memory, pointers);
    const rom = romOf(this.interpreter, found);
    if (!rom) return found;
    this.interpreter = withRom(this.interpreter, (await this.request({ op: 'read', ...rom })) as Uint8Array);
    return variablesIn(this.interpreter, memory, pointers);
  }

  async value(v: Variable): Promise<string> {
    const bytes = await this.read(v.at, v.size);
    if (v.kind !== 'text') return digits(this.interpreter, numberFrom(this.interpreter, v.kind, bytes));
    const { at, length } = textPlace(v, bytes);
    return `"${textFrom(this.interpreter, length ? await this.read(at, Math.min(length, MEMORY - at)) : new Uint8Array())}"`;
  }

  /** The elements of an array with their values. */
  elements(v: Variable, start = 0, count = v.array!.count): Promise<{ name: string; value: string }[]> {
    return Promise.all(Array.from({ length: Math.min(count, v.array!.count - start) }, async (_, n) => ({
      name: v.name + indexText(v.array!, start + n), value: await this.value({ ...v, at: v.at + (start + n) * v.size }),
    })));
  }

  /** A variable or an element such as a(i,3); undefined: something else. */
  async find(text: string): Promise<Variable | undefined> {
    const [, name, indices] = /^([a-z][a-z0-9]*[$%]?)\s*(?:\((.*)\))?$/i.exec(text.trim()) ?? [];
    if (!name) return undefined;
    const found = named(this.interpreter, await this.all(), name, indices !== undefined);
    if (!found) throw new Error(t('The variable {0} does not exist yet.', name));
    if (indices === undefined) return found;
    const element = elementOf(found, await this.compute(indices.split(',')));
    if (!element) throw new Error(t('There is no element {0}.', text.trim()));
    return { ...element, name: text.trim() };
  }

  private async compute(list: string[]): Promise<number[]> {
    const values = new Map<string, Expr>();
    const { labels, constants, cpu } = this.table;
    return (await this.request({ op: 'evaluate', list: list.map((e) => { const text = fromBasic(e, values, this.interpreter); return parseExpression(text, { labels, constants, cpu, values }); }) })) as number[];
  }

  async evaluate(text: string): Promise<string> {
    const v = parseNumber(text) === undefined ? await this.find(text) : undefined;
    return v ? this.value(v) : digits(this.interpreter, (await this.compute([text]))[0]);
  }

  async change(v: Variable, text: string): Promise<string> {
    const value = parseNumber(text) ?? (text.trim() ? Number(text) : NaN);
    if (v.kind === 'text' || v.array) throw new Error(t('{0} cannot be changed.', v.name));
    if (Number.isNaN(value)) throw new Error(t('Not a number: {0}', text));
    const data = numberBytes(this.interpreter, v.kind, value);
    if (!data) throw new Error(t('{0} does not fit into {1}.', text, v.name));
    await this.request({ op: 'write', addr: v.at, data, bank: this.interpreter.bank });
    return this.value(v);
  }
}

/** The name of an array with its largest indices, a(3,2). */
export const arrayName = (v: Variable): string => `${v.name}(${v.array!.sizes.map((n) => n - 1).join(',')})`;
