// Settings for the VICE cores, shared by tab and headless.

import type { LibretroOptions } from './LibretroCore';
import type { Emulation, MachineKind } from './machines';

/** File names with _j1. or (j1). tell VICE that the game uses port 1; otherwise port 2. */
export function preferredPort(name?: string, emulation?: Emulation): 1 | 2 {
  if (emulation?.joystick) return emulation.joystick;
  return name && /(_j1|\(j1\))\./i.test(name) ? 1 : 2;
}

/** Options have different names per machine. */
const MODEL = { c64: ['vice_c64_model', 'C64'], c128: ['vice_c128_model', 'C128'] };
const REU = { c64: 'vice_ram_expansion_unit', c128: 'vice_c128_ram_expansion_unit' };

export function viceOptions(contentName?: string, machine: MachineKind = 'c64', emulation: Emulation = {}): Pick<LibretroOptions, 'options' | 'joystickPorts'> {
  return {
    options: {
      // VICE's own hotkeys (F12, right Ctrl) off: they would change our choice of port.
      vice_mapper_statusbar: '---',
      vice_mapper_joyport_switch: '---',
      ...(emulation.video && { [MODEL[machine][0]]: `${MODEL[machine][1]} ${emulation.video.toUpperCase()}` }),
      ...(emulation.sid && { vice_sid_model: emulation.sid }),
      ...(emulation.ramExpansion && { [REU[machine]]: `${emulation.ramExpansion}kB` }),
    },
    // VICE connects the first libretro port to the preferred port, the second to the other one.
    joystickPorts: preferredPort(contentName, emulation) === 1 ? [1, 2] : [2, 1],
  };
}
