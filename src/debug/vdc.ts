// Registers of the VDC (80 columns, C128) made readable, for the variables view and the MCP server.
import { t } from '../l10n';
import { hex } from './disasm6502';
import type { HardwareValue } from './vic';

/** RGB plus brightness. */
const color = (v: number) => `${v & 15} ${[
  t('Black'), t('Dark grey'), t('Dark blue'), t('Light blue'), t('Dark green'), t('Light green'), t('Dark cyan'), t('Light cyan'),
  t('Dark red'), t('Light red'), t('Dark purple'), t('Light purple'), t('Brown'), t('Yellow'), t('Light grey'), t('White'),
][v & 15]}`;

export interface VdcState {
  general: HardwareValue[];
  /** Addresses are those in the memory of the VDC, which the CPU does not see. */
  screen: number;
  attributes: number;
  columns: number;
  rows: number;
}

export function describeVdc(r: Uint8Array): VdcState {
  const word = (reg: number) => (r[reg] << 8) | r[reg + 1];
  const address = (reg: number) => `$${hex(word(reg), 4)}`;
  const bitmap = Boolean(r[25] & 0x80);
  const colored = Boolean(r[25] & 0x40);
  const mode = [bitmap ? t('Bitmap') : t('Text'), colored && t('with attributes'), r[25] & 0x10 && t('double width'), r[24] & 0x40 && t('reversed')].filter(Boolean).join(', ');
  const at = (name: string, value: string, reg: number): HardwareValue => ({ name, value, register: `R${reg}` });
  return {
    general: [
      at(t('Mode'), mode, 25),
      at(t('Size'), t('{0} columns, {1} rows', r[1], r[6]), 1),
      at(t('Background'), color(r[26]), 26),
      // Without attributes one colour applies to everything.
      ...(colored ? [] : [at(t('Text colour'), color(r[26] >> 4), 26)]),
      at(bitmap ? t('Bitmap') : t('Screen'), address(12), 12),
      ...(colored ? [at(t('Attributes'), address(20), 20)] : []),
      ...(bitmap ? [] : [at(t('Character set'), `$${hex((r[28] & 0xe0) << 8, 4)}`, 28)]),
      at(t('Cursor'), (r[10] & 0x60) === 0x20 ? t('off') : address(14), 14),
      at(t('Fine scroll'), `x ${r[25] & 15}, y ${r[24] & 31}`, 25),
      at(t('Access address'), address(18), 18),
      at(t('Block copy'), r[24] & 0x80 ? t('copies from {0}', address(32)) : t('fills with {0}', `$${hex(r[31], 2)}`), 24),
      at(t('Memory'), r[28] & 0x10 ? '64 KB' : '16 KB', 28),
    ],
    screen: word(12), attributes: word(20), columns: r[1], rows: r[6],
  };
}
