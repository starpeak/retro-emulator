// "Own ROMs …" in the settings of the tab: asks which ROM and which file, and writes it into the retro.json.
import * as path from 'path';
import * as vscode from 'vscode';
import { machineName, type Computer } from '../core/libretro/machines';
import { romRoles } from '../core/libretro/romRoles';
import { checkRom } from '../customRoms';
import { t } from '../l10n';
import { saveRom } from '../manifest';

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
    case 'kickstart': return 'Kickstart';
    default: return role.startsWith('drive') ? t('Drive {0}', role.slice(5)) : 'BASIC';
  }
}

/** Returns whether the retro.json has changed. */
export async function chooseOwnRom(program: string, computer: Computer, configuration: string | undefined): Promise<boolean> {
  const folder = path.dirname(program);
  const own = computer.roms ?? {};
  const picked = await vscode.window.showQuickPick(Object.entries(romRoles(computer)).map(([role, { sizes }]) => ({
    role, label: describe(role), description: own[role] ? path.basename(own[role]) : undefined, detail: `${role}, ${sizes.map((s) => s / 1024).join(' / ')} KB`,
  })), { title: t('Which ROM of the {0} do you want to replace for this program?', machineName(computer)) });
  if (!picked) return false;
  const { role } = picked;
  const [choose, original] = [t('Choose file …'), t('Use the original again')];
  const what = own[role] ? await vscode.window.showQuickPick([choose, original], { title: `${picked.label}: ${path.basename(own[role])}` }) : choose;
  if (!what) return false;
  let rom: string | undefined;
  if (what === choose) {
    const files = await vscode.window.showOpenDialog({ canSelectFiles: true, title: picked.label, openLabel: t('Use this ROM'), defaultUri: vscode.Uri.file(folder) });
    if (!files) return false;
    rom = files[0].fsPath;
    checkRom(computer, role, rom);
  }
  saveRom(folder, role, rom, { configuration, machine: computer.machine, program: path.basename(program) });
  return true;
}
