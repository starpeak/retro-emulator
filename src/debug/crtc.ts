// Registers of the CRTC and the VIA (PET) made readable.
import { t } from '../l10n';
import { hex } from './disasm6502';
import type { HardwareValue } from './vic';
import type { VideoState } from './video';

/** Not a register: characters per cycle, 2 in the PETs with 80 columns (wasm/frontend/vice_debug.c). */
const CHARS_PER_CYCLE = 32;

/** The first PETs have no CRTC; VICE describes their fixed picture with the same registers. */
export function describeCrtc(r: Uint8Array, io: Uint8Array): VideoState {
  const wide = r[CHARS_PER_CYCLE] || 1;
  const columns = r[1] * wide;
  const screen = 0x8000 + (((r[12] << 8) | r[13]) & 0x3ff) * wide;
  const lower = Boolean(io[0xe84c] & 2);
  const at = (name: string, value: string, reg: number): HardwareValue => ({ name, value, register: `R${reg}` });
  const via = (name: string, value: string, addr: number): HardwareValue => ({ name, value, addr });
  // The shift register, clocked by timer 2, drives the speaker at CB2.
  const sound = (io[0xe84b] & 0x1c) === 0x10 && ![0, 0xff].includes(io[0xe84a]);
  return {
    general: [
      at(t('Screen'), `$${hex(screen, 4)}`, 12),
      at(t('Size'), t('{0} columns, {1} rows', columns, r[6]), 1),
      at(t('Character height'), String((r[9] & 31) + 1), 9),
      via(t('Character set'), lower ? t('Lower case') : t('Graphics characters'), 0xe84c),
      via(t('Sound'), sound ? t('on, pattern {0}', `$${hex(io[0xe84a], 2)}`) : t('off'), 0xe84a),
    ],
    bitmap: false, screen, columns, rows: r[6], lower,
  };
}
