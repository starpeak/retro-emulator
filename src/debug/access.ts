// Text for a stop at a data breakpoint, for the debug adapter and the MCP server.
import type { MemoryAccess } from '../core/EmulatorCore';
import { t } from '../l10n';
import { sized } from './cpu';
import type { SymbolTable } from './symbols';

export function describeAccess(a: MemoryAccess, symbols: SymbolTable): string {
  const label = symbols.labelAt(a.addr);
  const at = symbols.cpu.address(a.addr);
  const what = label ? `${label} (${at})` : at;
  return a.write
    ? t('{0} written: {1} → {2} by {3}', what, sized(a.old, a.size), sized(a.value, a.size), symbols.place(a.pc))
    : t('{0} read: {1} by {2}', what, sized(a.value, a.size), symbols.place(a.pc));
}
