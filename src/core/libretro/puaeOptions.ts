// Settings for PUAE, the Amiga core.

import { diskWith, isExecutable } from './amigaDisk';
import type { LibretroOptions } from './LibretroCore';
import { modelOf, type Computer } from './machines';

/** Names of the core for our models: as sold, without extra memory where there is a choice. */
const MODELS: Record<string, string> = { A500: 'A500', 'A500+': 'A500PLUS', A600: 'A600OG', A1200: 'A1200OG', A2000: 'A2000OG', A4000: 'A4040' };

/** The core's own hotkeys on the keyboard, among them F12 for its status line. */
const HOTKEYS_OFF = Object.fromEntries(['vkbd', 'statusbar', 'mouse_toggle', 'turbo_fire_toggle', 'save_disk_toggle', 'crop_toggle', 'aspect_ratio_toggle', 'reset'].map((k) => [`puae_mapper_${k}`, '---']));

/** Multiples of 3.55 MHz, by MHz */
const CLOCKS: Record<number, string> = { 7: '2', 14: '4', 28: '8', 35: '10', 43: '12', 57: '16' };
/** The core counts slow memory in steps of 256 KB and has names for the sizes. */
const SLOW: Record<number, string> = { 0: '0', 512: '2', 1024: '4', 1536: '6', 1792: '7' };
const megabytes = (kb?: number) => (kb === undefined ? undefined : String(kb / 1024));

/** system: the Kickstart ROM under any name (src/kickstart.ts). Without it the free replacement AROS starts, which is part of the core. */
export function puaeOptions(computer: Computer, content?: { name: string; data: Uint8Array }, system: Record<string, Uint8Array> = {}): LibretroOptions {
  const [rom] = Object.keys(system);
  const program = content !== undefined && isExecutable(content.data);
  const { cpu, fpu, cpuClock, chipRam, slowRam, zorro3Ram, ramExpansion, video } = computer;
  const model = modelOf(computer)!;
  // Cycle-exact is only known for the slow ones; the others run as fast as the host allows.
  const fast = /^680[346]0$/.test(cpu ?? (model === 'A4000' ? '68040' : ''));
  const options: Record<string, string | undefined> = {
    ...HOTKEYS_OFF,
    puae_model: MODELS[model],
    puae_kickstart: rom ?? 'aros',
    puae_video_standard: video ? video.toUpperCase() : 'PAL auto',
    puae_cpu_compatibility: fast ? 'normal' : 'exact',
    puae_cpu_model: cpu,
    puae_fpu_model: fpu && ({ none: '0', internal: 'cpu' }[fpu as string] ?? fpu),
    puae_cpu_multiplier: cpuClock === undefined ? undefined : CLOCKS[cpuClock],
    puae_chipmem_size: chipRam === undefined ? undefined : String(chipRam / 512),
    puae_bogomem_size: slowRam === undefined ? undefined : SLOW[slowRam],
    // WHDLoad keeps the whole game in memory; next to AROS there is little room for a program on an A500.
    puae_fastmem_size: megabytes(ramExpansion) ?? ((content && /\.lha$/i.test(content.name)) || (program && !rom) ? '8' : undefined),
    puae_z3mem_size: megabytes(zorro3Ram),
  };
  return {
    computer,
    content: program ? { name: 'program.adf', data: diskWith(content.data) } : content,
    system,
    options: Object.fromEntries(Object.entries(options).filter((o): o is [string, string] => o[1] !== undefined)),
    // The first libretro port is the joystick port of the Amiga, the second one the mouse port.
    joystickPorts: [2, 1],
  };
}
