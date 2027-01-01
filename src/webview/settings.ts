// Settings in the emulator tab: the hardware of the computer and its ROMs. The host writes files and starts again.
import { choicesFor, fitting, type ChoiceKey } from '../core/libretro/choices';
import { romRoles } from '../core/libretro/romRoles';
import { ATARI_XL, familyOf, MACHINES, modelOf, type Computer, type MachineKind } from '../core/libretro/machines';
import { t } from '../l10n';
import type { KickstartInfo, WebviewMessage } from '../panel/messages';

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = byId<HTMLFormElement>('settings');
const fields = byId('fields');

const memory = (kb: number) => (kb === 0 ? t('None') : kb >= 1024 && kb % 1024 === 0 ? `${kb / 1024} MB` : `${kb} KB`);

function labelOf(key: ChoiceKey, machine: MachineKind): string {
  switch (key) {
    case 'machine': return t('Computer');
    case 'model': return t('Model');
    case 'video': return t('Video standard');
    case 'sid': return 'SID';
    case 'cpu': return 'CPU';
    case 'fpu': return 'FPU';
    case 'cpuClock': return t('CPU clock');
    case 'chipRam': return t('Chip memory');
    case 'slowRam': return t('Slow memory (trapdoor)');
    case 'ramExpansion': return machine === 'amiga' ? t('Fast memory (Zorro II)') : machine === 'c64' || machine === 'c128' ? 'REU' : t('Memory expansion');
    case 'zorro3Ram': return t('32 bit memory (Zorro III)');
  }
}

function textOf(key: ChoiceKey, value: string | number): string {
  if (key === 'machine') return MACHINES[value as MachineKind].name;
  if (key === 'video') return String(value).toUpperCase();
  if (key === 'cpuClock') return `${value} MHz`;
  if (key === 'fpu') return value === 'none' ? t('None') : value === 'internal' ? t('In the CPU') : String(value);
  return typeof value === 'number' ? memory(value) : value;
}

export class Settings {
  /** what runs, and what is chosen */
  private running: Computer = { machine: 'c64' };
  private draft: Computer = this.running;
  private withProgram = false;

  constructor(private readonly send: (msg: WebviewMessage) => void, private readonly closed: () => void) {
    form.addEventListener('submit', (e) => { e.preventDefault(); this.finish(); });
    byId('save').addEventListener('click', () => this.finish('here'));
    byId('saveAs').addEventListener('click', () => this.finish('as'));
    byId('romFolder').addEventListener('click', () => send({ type: 'kickstarts', use: 'folder' }));
    byId('romNone').addEventListener('click', () => send({ type: 'kickstarts', use: 'aros' }));
    byId('installAtariRoms').addEventListener('click', () => send({ type: 'installAtariRoms' }));
    byId('installCommodoreRoms').addEventListener('click', () => send({ type: 'installCommodoreRoms' }));
    byId('chooseOwnRom').addEventListener('click', () => send({ type: 'ownRoms' }));
    byId('openManifest').addEventListener('click', () => send({ type: 'open', what: 'manifest' }));
    byId('openSettings').addEventListener('click', () => send({ type: 'open', what: 'settings' }));
    form.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); this.toggle(); } });
  }

  /** Another computer runs. */
  update(computer: Computer, { program, remote, manifest, unsaved = false, kickstart, system = {} }: { program: boolean; /** a program without a folder for its retro.json */ remote: boolean; manifest: boolean; unsaved?: boolean; kickstart?: KickstartInfo; system?: Record<string, Uint8Array> }): void {
    this.running = this.draft = computer;
    this.withProgram = program;
    for (const id of ['save', 'saveAs']) byId(id).hidden = !program;
    byId('openManifest').hidden = !manifest;
    byId('unsaved').hidden = !unsaved;
    byId('kickstart').hidden = computer.machine !== 'amiga';
    byId('romNone').hidden = !kickstart?.folder;
    byId('rom').textContent = kickstart?.name ? t('Kickstart {0}', kickstart.name) : kickstart?.folder ? t('AROS, because the folder has no ROM for this model') : t('AROS, the free replacement for the Kickstart');
    byId('rom').title = kickstart?.folder ?? '';
    byId('commodoreRoms').hidden = familyOf(computer.machine) !== 'commodore';
    byId('ownRoms').hidden = remote || !Object.keys(romRoles(computer)).length;
    const own = Object.entries(computer.roms ?? {}).map(([role, file]) => `${role}: ${file.split(/[\\/]/).at(-1)}`);
    byId('ownRomNames').textContent = own.join(', ') || t('No ROMs of your own');
    byId('atariRoms').hidden = computer.machine !== 'atari';
    if (computer.machine === 'atari') {
      const has = (name: RegExp) => Object.keys(system).some((n) => name.test(n));
      const { os, basic } = computer.roms ?? {};
      byId('atariRomNames').textContent = `${os ? t('own OS') : has(ATARI_XL.test(modelOf(computer)!) ? /^xl-/ : /^(atari)?os/) ? 'Atari OS' : 'AltirraOS'}, ${basic ? t('own BASIC') : has(/^basic-/) ? 'Atari BASIC' : 'Altirra BASIC'}`;
    }
    this.draw();
  }

  toggle(): void {
    form.hidden = !form.hidden;
    if (form.hidden) { this.closed(); return; }
    this.draft = this.running;
    this.draw();
    fields.querySelector('select')?.focus();
  }

  private finish(save?: 'here' | 'as'): void {
    this.send({ type: 'emulate', emulation: this.draft, save });
    if (save === 'as') return; // the user may still cancel
    form.hidden = true;
    this.closed();
  }

  private draw(focus?: ChoiceKey): void {
    fields.replaceChildren(...choicesFor(this.draft, this.withProgram).map(({ key, values, required }) => {
      const label = document.createElement('label');
      const name = document.createElement('span');
      name.textContent = labelOf(key, this.draft.machine);
      const select = document.createElement('select');
      select.name = key;
      const current = this.draft[key];
      if (!required) select.add(new Option(t('Default'), '', false, current === undefined));
      values.forEach((v) => select.add(new Option(textOf(key, v), String(v), false, current === v)));
      select.classList.toggle('changed', current !== this.running[key]);
      select.addEventListener('change', () => {
        const chosen = values.find((v) => String(v) === select.value);
        const next = { ...this.draft, [key]: chosen } as Computer;
        if (chosen === undefined) delete next[key];
        if (key === 'machine') delete next.model;
        this.draft = fitting(next, this.withProgram);
        this.draw(key);
      });
      label.append(name, select);
      return label;
    }));
    if (focus) fields.querySelector<HTMLSelectElement>(`select[name=${focus}]`)?.focus();
  }
}
