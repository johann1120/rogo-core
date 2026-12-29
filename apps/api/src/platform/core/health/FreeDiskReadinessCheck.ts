import type { ReadinessOutcome } from '../domain/system-status.js';
import type { IReadinessCheck } from '../ports/ReadinessCheck.port.js';

const GB = 1024 ** 3;

export const DISK_LOW_GB = 60;
export const DISK_FULL_GB = 20;

export interface DiskSpace {
  readonly path: string;
  readonly freeBytes: number;
}

export interface FreeDiskLimit {
  readonly id: 'disk.low' | 'disk.full';
  readonly title: string;
  readonly blocking: boolean;
  readonly minFreeGb: number;
}

export class FreeDiskReadinessCheck implements IReadinessCheck {
  readonly id: FreeDiskLimit['id'];
  readonly title: string;
  readonly blocking: boolean;
  private readonly minFreeGb: number;

  constructor(
    limit: FreeDiskLimit,
    private readonly read: () => Promise<DiskSpace[]>,
  ) {
    this.id = limit.id;
    this.title = limit.title;
    this.blocking = limit.blocking;
    this.minFreeGb = limit.minFreeGb;
  }

  async run(): Promise<ReadinessOutcome> {
    const disks = await this.read();
    const short = disks.filter((disk) => disk.freeBytes < this.minFreeGb * GB);
    if (short.length === 0) return { passed: true };
    const named = short
      .map((disk) => `${String(Math.floor(disk.freeBytes / GB))} GB free at ${disk.path}`)
      .join(', ');
    return { passed: false, detail: `${named}; at least ${String(this.minFreeGb)} GB is needed.` };
  }
}
