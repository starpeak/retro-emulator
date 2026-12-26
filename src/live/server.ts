// Offers the emulator tab to the MCP server, which is a process of its own: a socket that only this user can find and open.
import { randomBytes, timingSafeEqual } from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';
import type { DebugRequest } from '../debug/protocol';
import { STORAGE } from '../toolchain';
import { decode, encode } from './codec';
import type { LiveCall, LiveInfo, LiveRequest, LiveStart, Registration } from './protocol';

export const TABS = path.join(STORAGE, 'tabs');

export interface LiveHost {
  info(): Promise<LiveInfo>;
  start(what: LiveStart): Promise<void>;
  debug(r: DebugRequest): Promise<unknown>;
  live(r: LiveRequest): Promise<unknown>;
  /** The first client has come, the last one has gone. */
  connected(on: boolean): void;
}

const TOKEN_LIMIT = 5000; // ms until a client has to have said who it is

/** folders: those of the workspace. The returned function ends everything. */
export async function serveTab(host: LiveHost, folders: string[], tabs = TABS): Promise<() => void> {
  const token = randomBytes(32).toString('hex');
  const clients = new Set<net.Socket>();
  // mkdtemp makes a folder for this user alone. On Windows a pipe has no folder: there the token protects it.
  const folder = process.platform === 'win32' ? undefined : fs.mkdtempSync(path.join(os.tmpdir(), 're-tab-'));
  const address = folder ? path.join(folder, 'tab') : `\\\\.\\pipe\\retro-emulator-${randomBytes(16).toString('hex')}`;

  const call = (c: LiveCall): Promise<unknown> | Promise<void> => {
    switch (c.method) {
      case 'info': return host.info();
      case 'start': return host.start(c.params);
      case 'debug': return host.debug(c.params);
      case 'live': return host.live(c.params);
      default: throw new Error('Unknown call');
    }
  };

  const server = net.createServer((socket) => {
    let known = false;
    const timer = setTimeout(() => socket.destroy(), TOKEN_LIMIT);
    socket.on('error', () => {});
    socket.on('close', () => {
      clearTimeout(timer);
      if (clients.delete(socket) && !clients.size) host.connected(false);
    });
    readline.createInterface({ input: socket }).on('line', (line) => {
      if (!known) {
        const given = Buffer.from(line), wanted = Buffer.from(token);
        if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) { socket.destroy(); return; }
        known = true;
        clearTimeout(timer);
        clients.add(socket);
        if (clients.size === 1) host.connected(true);
        return;
      }
      void (async () => {
        let id: unknown;
        try {
          const c = decode(line) as LiveCall & { id: number };
          id = c.id;
          socket.write(encode({ id, result: await call(c) }) + '\n');
        } catch (e) {
          socket.write(encode({ id, error: (e as Error).message }) + '\n');
        }
      })();
    });
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(address, resolve));
  fs.mkdirSync(tabs, { recursive: true, mode: 0o700 });
  const file = path.join(tabs, `${process.pid}-${randomBytes(4).toString('hex')}.json`);
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, address, token, folders } satisfies Registration), { mode: 0o600 });
  return () => {
    fs.rmSync(file, { force: true });
    server.close();
    for (const c of clients) c.destroy();
    if (folder) fs.rmSync(folder, { recursive: true, force: true });
  };
}
