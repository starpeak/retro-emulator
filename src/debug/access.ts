// Text for a stop at a data breakpoint, for the debug adapter and the MCP server.
import type { MemoryAccess } from '../core/EmulatorCore';
import { t } from '../l10n';
import { sized } from './cpu';
import type { SymbolTable } from './symbols';

export function describeAccess(a: MemoryAccess, symbols: SymbolTable): string {
  const label = symbols.labelAt(a.addr);
  const at = symbols.cpu.address(a.addr);
  const what = label ? `${label} (${at})` : at;
  const [old, value] = [sized(a.old, a.size), sized(a.value, a.size)];
  switch (a.by) {
    case 'disk': return t('{0} written: {1} → {2} by the disk', what, old, value);
    case 'copper': return t('{0} written: {1} → {2} by the blitter, started by the copper at {3}', what, old, value, symbols.cpu.address(a.pc));
    case 'blitter': return t('{0} written: {1} → {2} by the blitter, started by {3}', what, old, value, symbols.place(a.pc));
  }
  return a.write
    ? t('{0} written: {1} → {2} by {3}', what, old, value, symbols.place(a.pc))
    : t('{0} read: {1} by {2}', what, value, symbols.place(a.pc));
}
