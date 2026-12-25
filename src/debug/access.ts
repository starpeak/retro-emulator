// Text for a stop at a data breakpoint, for the debug adapter and the MCP server.
import type { MemoryAccess } from '../core/EmulatorCore';
import { t } from '../l10n';
import { hex } from './disasm6502';
import type { SymbolTable } from './symbols';

export function describeAccess(a: MemoryAccess, symbols: SymbolTable): string {
  const label = symbols.labelAt(a.addr);
  const what = label ? `${label} ($${hex(a.addr, 4)})` : `$${hex(a.addr, 4)}`;
  return a.write
    ? t('{0} written: {1} → {2} by {3}', what, `$${hex(a.old, 2)}`, `$${hex(a.value, 2)}`, symbols.place(a.pc))
    : t('{0} read: {1} by {2}', what, `$${hex(a.value, 2)}`, symbols.place(a.pc));
}
