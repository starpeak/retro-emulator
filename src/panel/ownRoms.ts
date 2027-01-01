// "Own ROMs …" in the settings of the tab: asks which ROM and which file, and writes it into the retro.json of the program. Without a
// program it belongs to the computer, in the setting retroEmulator.ownRoms.
import * as path from 'path';
import * as vscode from 'vscode';
import { machineName, type Computer } from '../core/libretro/machines';
import { romRoles } from '../core/libretro/romRoles';
import { checkRom, withOwnRoms, type OwnRoms } from '../customRoms';
import { t } from '../l10n';
import { saveRom } from '../manifest';
import { setSetting } from './kickstart';

/** What the entries of the retro.json stand for. */
function describe(role: string): string {
  switch (role) {
    case 'kernal': return t('Operating system');
    case 'chargen': return t('Character set');
    case 'editor': return t('Screen editor');
    case 'basicLo': return t('BASIC, first half');
    case 'basicHi': return t('BASIC, second half');
    case 'kernal64': return t('Operating system in C64 mode');
    case 'basic64': return t('BASIC in C64 mode');
    case 'functionLo': return t('Built-in software, first half');
    case 'functionHi': return t('Built-in software, second half');
    case 'supercpu': return t('ROM of the SuperCPU');
    case 'os': return t('Operating system');
    case 'bios': return 'BIOS';
    case 'kickstart': return 'Kickstart';
    default: return role.startsWith('drive') ? t('Drive {0}', role.slice(5)) : 'BASIC';
  }
}

/** Asks for a ROM and its file; rom is undefined for the original. */
async function choose(computer: Computer, title: string, folder?: string): Promise<{ role: string; rom?: string } | undefined> {
  const own = computer.roms ?? {};
  const picked = await vscode.window.showQuickPick(Object.entries(romRoles(computer)).map(([role, { sizes }]) => ({
    role, label: describe(role), description: own[role] ? path.basename(own[role]) : undefined, detail: `${role}, ${sizes.map((s) => s / 1024).join(' / ')} KB`,
  })), { title });
  if (!picked) return undefined;
  const { role } = picked;
  const [other, original] = [t('Choose file …'), t('Use the original again')];
  const what = own[role] ? await vscode.window.showQuickPick([other, original], { title: `${picked.label}: ${path.basename(own[role])}` }) : other;
  if (!what) return undefined;
  if (what === original) return { role };
  const files = await vscode.window.showOpenDialog({ canSelectFiles: true, title: picked.label, openLabel: t('Use this ROM'), defaultUri: folder === undefined ? undefined : vscode.Uri.file(folder) });
  if (!files) return undefined;
  const rom = files[0].fsPath;
  checkRom(computer, role, rom);
  return { role, rom };
}

/** Returns whether the retro.json has changed. */
export async function chooseForProgram(program: string, computer: Computer, configuration: string | undefined): Promise<boolean> {
  const folder = path.dirname(program);
  const chosen = await choose(computer, t('Which ROM of the {0} do you want to replace for this program?', machineName(computer)), folder);
  if (chosen) saveRom(folder, chosen.role, chosen.rom, { configuration, machine: computer.machine, program: path.basename(program) });
  return chosen !== undefined;
}

// --- Without a program

const setting = (): OwnRoms => vscode.workspace.getConfiguration('retroEmulator').get<OwnRoms>('ownRoms') || {};

/** The computer with the ROMs of the setting. */
export const withRomsOfSetting = (computer: Computer): Computer => withOwnRoms(computer, setting());

/** Returns whether the setting has changed. */
export async function chooseForComputer(computer: Computer): Promise<boolean> {
  const name = machineName(computer);
  const now = withRomsOfSetting(computer);
  const last = Object.values(now.roms ?? {}).at(-1);
  const chosen = await choose(now, t('Which ROM of the {0} do you want to replace when it starts without a program?', name), last && path.dirname(last));
  if (!chosen) return false;
  const all = setting();
  const { [chosen.role]: _, ...roms } = all[name] ?? {};
  if (chosen.rom !== undefined) roms[chosen.role] = chosen.rom;
  const { [name]: _old, ...others } = all;
  const next = Object.keys(roms).length ? { ...others, [name]: roms } : others;
  await setSetting('ownRoms', Object.keys(next).length ? next : undefined);
  return true;
}
