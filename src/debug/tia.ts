// TIA and RIOT of the Atari 2600 made readable, and the sound of the TIA, which the 7800 has, too. The CPU cannot read most of the
// registers, so the core passes what was written last (wasm/frontend/stella_debug.cxx).
import { t } from '../l10n';
import { hex } from './disasm6502';
import type { HardwareValue } from './vic';
import type { VideoState } from './video';

const POSITIONS = 64, PORTS = 72, PAL = 76, BANK = 77;
export const color = (v: number): string => `$${hex(v, 2)}, ${t('hue')} ${v >> 4}, ${t('brightness')} ${v & 14}`;
const at = (name: string, value: string, addr: number): HardwareValue => ({ name, value, addr });

/** How many periods of its divider a waveform lasts; the others are noise. */
const PERIODS: Record<number, number> = { 1: 15, 4: 2, 5: 2, 6: 31, 7: 31, 9: 31, 10: 31, 12: 6, 13: 6, 14: 93, 15: 93 };

/** regs: in the order of the registers of the TIA. lineRate: lines of the picture per second. */
export function tiaVoices(regs: Uint8Array, pal: boolean): HardwareValue[] {
  const clock = (pal ? 15600 : 15720) * 2; // the sound has two steps in each line
  return [0, 1].map((n) => {
    const [control, divider, volume] = [0x15, 0x17, 0x19].map((r) => regs[r + n]);
    const c = control & 15;
    const period = PERIODS[c];
    const sound = period ? t('on, {0} Hz', Math.round(clock / period / ((divider & 31) + 1))) : t('Noise');
    return at(t('Voice {0}', n + 1), !(volume & 15) || c === 0 || c === 11 ? t('off') : `${sound}, ${t('Volume')} ${volume & 15}`, 0x15 + n);
  });
}

const COPIES = ['1', '2', '2', '3', '2', '1', '3', '1'];
/** Dots between copies, from the left edge of one to that of the next. */
const DISTANCES = [0, 16, 32, 16, 64, 0, 32, 0];

/** Motion for HMOVE: the upper four bits with a sign, to the left. */
const motion = (v: number): string => { const m = (v << 24) >> 28; return String(-m || 0); };

/** regs: the bank chipregs. */
export function describeTia(regs: Uint8Array): VideoState {
  const r = (n: number) => regs[n];
  const bits = (v: number) => v.toString(2).padStart(8, '0').replace(/0/g, '.').replace(/1/g, '#');
  const x = (n: number) => `x ${r(POSITIONS + n)}`;
  const player = (n: number) => {
    const size = r(4 + n) & 7;
    const wide = size === 5 ? t('double') : size === 7 ? t('four times') : DISTANCES[size] ? `${COPIES[size]} × (+${DISTANCES[size]})` : t('normal');
    const more = [r(0x0b + n) & 8 && t('mirrored'), r(0x25 + n) && t('delayed'), r(0x20 + n) >> 4 && `HMOVE ${motion(r(0x20 + n))}`].filter(Boolean);
    return at(t('Player {0}', n), [`${x(n)}, ${bits(r(0x1b + n))}, ${wide}`, ...more, color(r(6 + n))].join(', '), 0x1b + n);
  };
  const small = (name: string, position: number, on: unknown, width: number, hm: number, register: number) =>
    at(name, on ? [`${x(position)}, ${t('{0} wide', width)}`, ...(r(hm) >> 4 ? [`HMOVE ${motion(r(hm))}`] : [])].join(', ') : t('off'), register);
  const missile = (n: number) => small(t('Missile {0}', n), 2 + n, r(0x1d + n) & 2 && !(r(0x28 + n) & 2), 1 << ((r(4 + n) >> 4) & 3), 0x22 + n, 0x1d + n);
  const reversed = (v: number) => [...bits(v)].reverse().join('');
  const stick = (v: number) => ['→', '←', '↓', '↑'].filter((_, i) => !(v & (8 >> i))).join('') || '–';
  const [swcha, swchb] = [r(PORTS), r(PORTS + 1)];
  return {
    general: [
      at(t('Background'), color(r(9)), 9),
      at(t('Playfield'), `${reversed(r(0x0d)).slice(4)}${bits(r(0x0e))}${reversed(r(0x0f))}, ${r(0x0a) & 1 ? t('mirrored') : t('repeated')}`, 0x0d),
      at(t('Playfield colour'), r(0x0a) & 2 ? t('left and right like the players') : color(r(8)), 8),
      at(t('Priority'), r(0x0a) & 4 ? t('playfield in front') : t('players in front'), 0x0a),
      at(t('Picture'), r(0) & 2 ? 'VSYNC' : r(1) & 2 ? 'VBLANK' : t('visible'), 1),
      ...tiaVoices(regs, r(PAL) === 1),
      at(t('Joysticks'), `1 ${stick(swcha >> 4)}, 2 ${stick(swcha & 15)}`, 0x280),
      at(t('Switches'), [swchb & 1 ? '' : 'RESET', swchb & 2 ? '' : 'SELECT', swchb & 8 ? t('colour') : t('black and white'), `${t('left')} ${swchb & 0x40 ? 'A' : 'B'}`, `${t('right')} ${swchb & 0x80 ? 'A' : 'B'}`].filter(Boolean).join(', '), 0x282),
      at(t('Timer'), `$${hex(r(PORTS + 2), 2)}`, 0x284),
      ...(r(BANK + 1) > 1 ? [at(t('Bank'), t('{0} of {1}', r(BANK), r(BANK + 1)), 0x1000)] : []),
    ],
    sprites: [player(0), player(1), missile(0), missile(1), small(t('Ball'), 4, r(0x1f) & 2, 1 << ((r(0x0a) >> 4) & 3), 0x24, 0x1f)],
    spritesOn: 5,
    bitmap: false, screen: 0, columns: 0, rows: 0, lower: false,
  };
}
