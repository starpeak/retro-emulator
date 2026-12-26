// Finds the emulator tab of VS Code from another process.
import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';
import * as readline from 'readline';
import { decode, encode } from './codec';
import type { LiveCall, Registration } from './protocol';
import { TABS } from './server';

const CLOSED = 'The connection to VS Code has ended. Call tab with action attach again, or start for a computer of your own.';

export class TabLink {
  private readonly calls = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  private next = 1;
  closed = false;

  private constructor(private readonly socket: net.Socket, readonly folders: readonly string[]) {
    readline.createInterface({ input: socket }).on('line', (line) => {
      const { id, result, error } = decode(line);
      const call = this.calls.get(id);
      this.calls.delete(id);
      if (error === undefined) call?.resolve(result); else call?.reject(new Error(error));
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      this.closed = true;
      for (const c of this.calls.values()) c.reject(new Error(CLOSED));
      this.calls.clear();
    });
  }

  call<T>(c: LiveCall): Promise<T> {
    if (this.closed) return Promise.reject(new Error(CLOSED));
    return new Promise<T>((resolve, reject) => {
      const id = this.next++;
      this.calls.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.socket.write(encode({ id, ...c }) + '\n');
    });
  }

  close(): void { this.socket.destroy(); }

  /** The window with this folder, otherwise any. */
  static async find(cwd: string, tabs = TABS): Promise<TabLink> {
    const inside = (folder: string) => { const r = path.relative(folder, cwd); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
    const fit = (r: Registration) => Math.max(0, ...r.folders.filter(inside).map((f) => f.length));
    const found = (fs.existsSync(tabs) ? fs.readdirSync(tabs) : []).filter((f) => f.endsWith('.json')).flatMap((f) => {
      const file = path.join(tabs, f);
      try { return [{ file, at: fs.statSync(file).mtimeMs, r: JSON.parse(fs.readFileSync(file, 'utf8')) as Registration }]; } catch { return []; }
    }).sort((a, b) => fit(b.r) - fit(a.r) || b.at - a.at);
    for (const { file, r } of found) {
      const socket = await new Promise<net.Socket | undefined>((resolve) => {
        const s = net.connect(r.address, () => resolve(s));
        s.once('error', () => resolve(undefined));
      });
      if (socket) {
        socket.write(`${r.token}\n`);
        return new TabLink(socket, r.folders);
      }
      if (!alive(r.pid)) fs.rmSync(file, { force: true }); // VS Code has crashed
    }
    throw new Error('No emulator tab found. In VS Code, open it with the command "Retro Emulator: Open"; the setting retroEmulator.mcpAccess must be on.');
  }
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}
