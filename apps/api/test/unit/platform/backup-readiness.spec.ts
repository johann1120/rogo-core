/* eslint-disable security/detect-non-literal-fs-filename -- test-owned folder. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BackupReadinessCheck } from '../../../src/platform/core/health/BackupReadinessCheck.js';
import { readBackupReport } from '../../../src/platform/infrastructure/disk/backup-report.js';

const NOW = Date.parse('2026-12-29T15:00:00Z');
let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'backup-readiness-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function outcome(status?: object) {
  if (status !== undefined) {
    mkdirSync(path.join(root, 'backup'));
    writeFileSync(path.join(root, 'backup', 'status.json'), JSON.stringify(status));
  }
  return new BackupReadinessCheck(
    () => readBackupReport(root),
    () => NOW,
  ).run();
}

describe('BackupReadinessCheck', () => {
  it('passes where no backup job reports, and after a good run', async () => {
    expect(await outcome()).toEqual({ passed: true });
    expect(await outcome({ ok: true, at: '2026-12-29T14:10:00Z', message: 'saved' })).toEqual({
      passed: true,
    });
  });

  it('says that the backup failed, and why', async () => {
    const message = 'the storage drive is not available at /Volumes/rogo';
    expect(await outcome({ ok: false, at: '2026-12-29T14:10:00Z', message })).toEqual({
      passed: false,
      detail: `BACKUP FAILED: ${message}`,
    });
  });

  it('says when the job stopped reporting', async () => {
    const late = await outcome({ ok: true, at: '2026-12-29T09:00:00Z', message: 'saved' });
    expect(late.passed).toBe(false);
    expect(late.detail).toContain('BACKUP NOT RUNNING');
  });
});
