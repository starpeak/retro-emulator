// Debug target without a tab: core in Node, runs as fast as possible. For tests.
import * as fs from 'fs/promises';
import * as path from 'path';
import { LibretroCore, type CoreFactory } from '../core/libretro/LibretroCore';
import { viceOptions } from '../core/libretro/viceOptions';
import { DebugController } from './DebugController';
import type { DebugEvent, DebugRequest, DebugTarget } from './protocol';

export class HeadlessTarget implements DebugTarget {
  private readonly listeners: ((e: DebugEvent) => void)[] = [];
  private readonly controller = new DebugController((e) => this.listeners.forEach((l) => l(e)));
  private disposed = false;
  core: LibretroCore | null = null;

  constructor(private readonly factory: CoreFactory) {}

  async load(program: string): Promise<void> {
    const name = path.basename(program);
    const first = !this.core;
    this.core = await LibretroCore.create(this.factory, { ...viceOptions(name), content: { name, data: await fs.readFile(program) } });
    this.controller.setCore(this.core);
    if (first) this.loop();
  }

  async request(req: DebugRequest): Promise<unknown> {
    return this.controller.handle(req);
  }

  onEvent(listener: (e: DebugEvent) => void): void { this.listeners.push(listener); }
  onEnd(): void { /* only ends with dispose */ }
  dispose(): void { this.disposed = true; }

  private loop(): void {
    if (this.disposed) return;
    if (!this.controller.stopped) this.controller.runFrame();
    this.core!.takeAudio();
    if (this.controller.stopped) setTimeout(() => this.loop(), 1); else setImmediate(() => this.loop());
  }
}
