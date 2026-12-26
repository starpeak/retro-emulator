// What the symbols say about a halted computer: lines and variables of BASIC, functions and variables of C. The same for the
// computer without a window and for the one in the tab.
import { BasicTable } from './basicProgram';
import { BasicVariables } from './basicVariables';
import type { Cpu } from './cpu';
import { find, isScalar, load, numberOf, show, type Cell } from './ctypes';
import type { Expr, Scope } from './expression';
import type { Level } from './frames';
import type { BreakpointSpec, DataBreakpointSpec, DebugRequest, DebugState } from './protocol';
import { SymbolTable, type LineRange } from './symbols';

export interface Breakpoints { list: BreakpointSpec[]; data: DataBreakpointSpec[]; copper: BreakpointSpec[] }

export abstract class Inspector {
  symbols = new SymbolTable();
  abstract readonly cpu: Cpu;
  abstract readonly halted: boolean;
  /** Of the debugger next to the core. */
  abstract request(r: DebugRequest): unknown;
  abstract state(): DebugState | Promise<DebugState>;

  // --- Programs in BASIC

  /** undefined: no program in BASIC with its source */
  get basic(): BasicVariables | undefined {
    return this.symbols instanceof BasicTable ? new BasicVariables(this.symbols, (r) => this.request(r)) : undefined;
  }

  /** The current line and the GOSUBs that led there; undefined: no program in BASIC is running. */
  async basicLines(): Promise<{ name: string; line?: LineRange }[] | undefined> {
    const { symbols } = this;
    return symbols instanceof BasicTable && this.halted ? (await this.state()).basic?.map((p) => ({ name: symbols.nameOf(p), line: symbols.lineOf(p) })) : undefined;
  }

  // --- Programs in C

  private readonly read = async (addr: number, len: number): Promise<Uint8Array> =>
    (len <= 0 || addr + len > this.cpu.memory ? new Uint8Array(Math.max(0, len)) : this.request({ op: 'read', addr, len })) as Promise<Uint8Array>;

  /** The call list as the source has it; undefined: no program in C. */
  async levels(): Promise<{ addr: number; level?: Level }[] | undefined> {
    const { program } = this.symbols;
    if (!program || !this.halted) return undefined;
    const { registers, calls } = await this.state();
    return (await program.walk(registers, calls, this.read)).flatMap(({ addr, frame }): { addr: number; level?: Level }[] =>
      (frame ? program.levels(frame, this.symbols.lineAt(addr)).map((level) => ({ addr, level })) : [{ addr }]));
  }

  locals({ variables, frame }: Level): Promise<{ name: string; type: string; value: string }[]> {
    return Promise.all(variables.map(async (v) => ({ name: v.name, type: v.type.name, value: await show(await this.symbols.program!.locate(v, frame, this.read), this.read) })));
  }

  private readonly named = (level: Level | undefined) => async (name: string): Promise<Cell | undefined> => {
    const { program } = this.symbols;
    const local = level?.variables.find((v) => v.name === name);
    const global = program?.globals.get(name);
    return local ? program!.locate(local, level!.frame, this.read) : global && { type: global.type, at: global.addr };
  };

  /** A variable or a part of one; undefined: the text is something else. */
  async cValue(text: string): Promise<{ type: string; value: string } | undefined> {
    const levels = await this.levels();
    const cell = levels && !/^\s*\d/.test(text) ? await find(text, this.named(levels[0].level), this.read) : undefined;
    return cell && { type: cell.type.name, value: await show(cell, this.read) };
  }

  /** Values of the names of C in an expression. */
  async cNumbers(text: string): Promise<Map<string, Expr>> {
    const out = new Map<string, Expr>();
    const levels = await this.levels();
    if (!levels) return out;
    const name = this.named(levels[0].level);
    for (const [word] of text.matchAll(/(?<![\w$.])[a-z_]\w*/gi)) {
      const cell = await name(word);
      const bytes = cell && isScalar(cell.type) && cell.type.kind !== 'float' ? await load(cell, this.read) : undefined;
      if (bytes) out.set(word, { t: 'num', v: numberOf(cell!.type, bytes) });
    }
    return out;
  }

  /** What an expression can use at an address. */
  protected scopeAt(addr: number): Scope {
    const { labels, constants, cpu, program } = this.symbols;
    return { labels, constants, cpu, values: program?.formulas(addr) };
  }
}
