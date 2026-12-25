// Settings for the VICE cores, shared by tab and headless.

import type { LibretroOptions } from './LibretroCore';
import { DEFAULT_PET, loadAddress, MACHINES, type Computer } from './machines';

/** File names with _j1. or (j1). tell VICE that the game uses port 1; otherwise port 2 where there is one. */
export function preferredPort(name: string | undefined, { machine, joystick }: Computer): 1 | 2 {
  if (MACHINES[machine].ports.length === 1) return MACHINES[machine].ports[0];
  if (joystick) return joystick;
  return name && /(_j1|\(j1\))\./i.test(name) ? 1 : 2;
}

/** The BASIC start of the VIC-20 depends on its expansion, so a program tells which one it needs. */
const VIC20_EXPANSION: Partial<Record<number, number>> = { 0x0401: 3, 0x1201: 8 };

/** Options have different names per machine. */
function machineOptions({ machine, video, ramExpansion, model }: Computer, start?: number): Record<string, string | undefined> {
  const tv = (video ?? 'pal').toUpperCase();
  switch (machine) {
    case 'c64':
      return { vice_c64_model: video && `C64 ${tv}`, vice_ram_expansion_unit: ramExpansion ? `${ramExpansion}kB` : undefined };
    case 'c128':
      return { vice_c128_model: video && `C128 ${tv}`, vice_c128_ram_expansion_unit: ramExpansion ? `${ramExpansion}kB` : undefined };
    case 'vic20': {
      const ram = ramExpansion ?? VIC20_EXPANSION[start ?? 0];
      return { vice_vic20_model: `VIC20 ${tv}`, vice_vic20_memory_expansions: ram ? `${ram}kB` : 'none' };
    }
    case 'plus4': return { vice_plus4_model: `PLUS4 ${tv}` };
    case 'c16': case 'c116': return { vice_plus4_model: `C16 ${tv}` }; // inside, the C116 is a C16
    case 'pet': return { vice_pet_model: model ?? DEFAULT_PET };
  }
}

/** VICE's own hotkeys: End would reset, F12 show a status line, right Ctrl change our choice of port. */
const HOTKEYS_OFF = Object.fromEntries(['statusbar', 'joyport_switch', 'reset'].map((k) => [`vice_mapper_${k}`, '---']));

export function viceOptions(computer: Computer, content?: { name: string; data: Uint8Array }): Pick<LibretroOptions, 'options' | 'joystickPorts' | 'computer' | 'content'> {
  const port = preferredPort(content?.name, computer);
  const options = {
    ...HOTKEYS_OFF,
    vice_joyport: String(port),
    vice_sid_model: computer.sid,
    ...machineOptions(computer, loadAddress(content?.name, content?.data)),
  };
  return {
    computer,
    content,
    options: Object.fromEntries(Object.entries(options).filter((o): o is [string, string] => o[1] !== undefined)),
    // VICE connects the first libretro port to the preferred port, the second to the other one.
    joystickPorts: port === 1 ? [1, 2] : [2, 1],
  };
}
