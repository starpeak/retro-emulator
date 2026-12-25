// Debug target without a tab: core in Node, runs as fast as possible. For tests.
import * as fs from 'fs/promises';
import * as path from 'path';
import { LibretroCore } from '../core/libretro/LibretroCore';
import { machineFor, type Cores } from '../core/libretro/machines';
import { viceOptions } from '../core/libretro/viceOptions';
import { DebugController } from './DebugController';
import { resolveProgram } from '../manifest';
import type { DebugEvent, DebugRequest, DebugTarget } from './protocol';

export class HeadlessTarget implements DebugTarget {
  private readonly listeners: ((e: DebugEvent) => void)[] = [];
  private readonly controller = new DebugController((e) => this.listeners.forEach((l) => l(e)));
  private disposed = false;
  core: LibretroCore | null = null;

  constructor(private readonly cores: Cores) {}

  async load(file: string): Promise<void> {
    const { program, manifest } = resolveProgram(file);
    const name = path.basename(program);
    const first = !this.core;
    const data = await fs.readFile(program);
    const kind = machineFor(name, data, manifest);
    this.core = await LibretroCore.create(await this.cores(kind), { ...viceOptions(name, kind, manifest), content: { name, data } });
    if (manifest?.columns) this.core.columns(manifest.columns);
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
