// Settings for the VICE cores, shared by tab and headless.

import type { LibretroOptions } from './LibretroCore';

/** File names with _j1. or (j1). tell VICE that the game uses port 1; otherwise port 2. */
export function preferredPort(name?: string): 1 | 2 {
  return name && /(_j1|\(j1\))\./i.test(name) ? 1 : 2;
}

export function viceOptions(contentName?: string): Pick<LibretroOptions, 'options' | 'joystickPorts'> {
  return {
    options: {
      // VICE's own hotkeys (F12, right Ctrl) off: they would change our choice of port.
      vice_mapper_statusbar: '---',
      vice_mapper_joyport_switch: '---',
    },
    // VICE connects the first libretro port to the preferred port, the second to the other one.
    joystickPorts: preferredPort(contentName) === 1 ? [1, 2] : [2, 1],
  };
}
