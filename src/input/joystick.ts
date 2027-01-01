// Joystick from cursor keys and gamepads, without DOM. The result is bits from JOY (LibretroCore.ts).

import { JOY } from '../core/libretro/LibretroCore';
import { MACHINES, type Computer } from '../core/libretro/machines';
import { t } from '../l10n';

const KEYS: Record<string, number> = {
  ArrowUp: JOY.UP, ArrowDown: JOY.DOWN, ArrowLeft: JOY.LEFT, ArrowRight: JOY.RIGHT,
  AltLeft: JOY.B, AltRight: JOY.B, // B is the fire button in libretro
};

/** Shift is the second fire button, where there is one. */
export const joystickKey = (code: string, buttons = 1): number | undefined => (buttons > 1 && /^Shift/.test(code) ? JOY.A : KEYS[code]);

export interface PadState {
  buttons: readonly { pressed: boolean }[];
  axes: readonly number[];
}

/** Standard mapping of the Gamepad API: d-pad 12–15, left stick, buttons 0 and 2 = fire, 1 and 3 = the second one. */
export function gamepadState(pad: PadState): number {
  const on = (i: number) => pad.buttons[i]?.pressed ?? false;
  const [x = 0, y = 0] = pad.axes;
  let s = 0;
  if (on(12) || y < -0.5) s |= JOY.UP;
  if (on(13) || y > 0.5) s |= JOY.DOWN;
  if (on(14) || x < -0.5) s |= JOY.LEFT;
  if (on(15) || x > 0.5) s |= JOY.RIGHT;
  if (on(0) || on(2)) s |= JOY.B;
  if (on(1) || on(3)) s |= JOY.A;
  return s;
}

/** Names for tests and the MCP server. */
export const DIRECTIONS: Record<string, number> = { up: JOY.UP, down: JOY.DOWN, left: JOY.LEFT, right: JOY.RIGHT, fire: JOY.B, fire2: JOY.A };

/** Fails if the controllers of this computer have no second button. */
export function checkButtons({ machine }: Computer, bits: number): void {
  if (bits & JOY.A && !MACHINES[machine].fireButtons) throw new Error(t('The {0} has only one fire button.', MACHINES[machine].name));
}
