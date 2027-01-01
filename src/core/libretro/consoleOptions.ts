// Settings for Stella 2014 and ProSystem, the cores for the Atari 2600 and 7800.
import { JOY, type LibretroOptions, type Toggle } from './LibretroCore';
import type { Computer } from './machines';

/** Keys of the host for the switches of the consoles, as the layout in Keyboard.ts has them: RETROK_F2 and so on. */
export const SWITCHES = { pause: 283, select: 284, reset: 286, colour: 287, left: 288, right: 289 };
// Further buttons of a joypad, which the cores use for switches.
const [L, R, L2, R2, L3, R3] = [10, 11, 12, 13, 14, 15].map((n) => 1 << n);

/** Stella takes a position of a switch as a button; until the first press the cartridge decides. */
const TOGGLES_2600: Record<number, Toggle> = { [SWITCHES.colour]: { on: R3, off: L3 }, [SWITCHES.left]: { on: L, off: L2 }, [SWITCHES.right]: { on: R, off: R2 } };
/** Here a held button is the position B. At first as on the console in most games: left B, right A. */
const TOGGLES_7800: Record<number, Toggle> = { [SWITCHES.left]: { on: 0, off: L, at: false }, [SWITCHES.right]: { on: 0, off: R, at: true } };

export function consoleOptions(computer: Computer, content?: { name: string; data: Uint8Array }, system?: Record<string, Uint8Array>): LibretroOptions {
  const stella = computer.machine === 'atari2600';
  return {
    computer,
    content,
    system,
    options: {
      [stella ? 'stella2014_color_depth' : 'prosystem_color_depth']: '24bit',
      ...(computer.video && { frontend_video: computer.video.toUpperCase() }), // our own, see the patches
    },
    joystickPorts: [1, 2],
    buttons: { [SWITCHES.select]: JOY.SELECT, [SWITCHES.reset]: stella ? JOY.START : JOY.X, ...(!stella && { [SWITCHES.pause]: JOY.START }) },
    toggles: stella ? TOGGLES_2600 : TOGGLES_7800,
  };
}
