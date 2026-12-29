import { formatDuration } from '@rogo/api-schemas/primitives';

import type { ReadinessOutcome } from '../domain/system-status.js';
import type { IReadinessCheck } from '../ports/ReadinessCheck.port.js';

export const BACKUP_REPORT_LATE_MS = 3 * 60 * 60 * 1000;

export interface BackupReport {
  readonly ok: boolean;
  readonly at: Date;
  readonly message: string;
}

export class BackupReadinessCheck implements IReadinessCheck {
  readonly id = 'backup';
  readonly title = 'Database backup on the storage drive';
  readonly blocking = false;

  constructor(
    private readonly read: () => Promise<BackupReport | null>,
    private readonly now: () => number = Date.now,
  ) {}

  async run(): Promise<ReadinessOutcome> {
    const report = await this.read();
    if (report === null) return { passed: true };
    if (!report.ok) return { passed: false, detail: `BACKUP FAILED: ${report.message}` };
    const age = this.now() - report.at.getTime();
    if (age <= BACKUP_REPORT_LATE_MS) return { passed: true };
    return {
      passed: false,
      detail: `BACKUP NOT RUNNING: the backup job last reported ${formatDuration(age, { style: 'secondsThenMinutes' })} ago.`,
    };
  }
}
