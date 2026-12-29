import { describe, expect, it } from 'vitest';

import { aggregateSystemStatus } from '../../../src/platform/core/domain/system-status.js';
import {
  DISK_FULL_GB,
  DISK_LOW_GB,
  FreeDiskReadinessCheck,
} from '../../../src/platform/core/health/FreeDiskReadinessCheck.js';

const GB = 1024 ** 3;

async function statusAt(freeGb: number) {
  const read = () =>
    Promise.resolve([
      { path: '/tmp', freeBytes: freeGb * GB },
      { path: '/data', freeBytes: 500 * GB },
    ]);
  const checks = [
    new FreeDiskReadinessCheck(
      { id: 'disk.full', title: 'full', blocking: true, minFreeGb: DISK_FULL_GB },
      read,
    ),
    new FreeDiskReadinessCheck(
      { id: 'disk.low', title: 'low', blocking: false, minFreeGb: DISK_LOW_GB },
      read,
    ),
  ];
  const results = await Promise.all(
    checks.map(async (check) => ({ blocking: check.blocking, ...(await check.run()) })),
  );
  return { status: aggregateSystemStatus(results), details: results.map((r) => r.detail) };
}

describe('FreeDiskReadinessCheck', () => {
  it('passes with room to spare', async () => {
    expect((await statusAt(DISK_LOW_GB)).status).toBe('operational');
  });

  it('warns below the low limit and names the disk', async () => {
    const { status, details } = await statusAt(48);
    expect(status).toBe('degraded');
    expect(details).toEqual([undefined, '48 GB free at /tmp; at least 60 GB is needed.']);
  });

  it('refuses new work below the full limit', async () => {
    expect((await statusAt(DISK_FULL_GB - 1)).status).toBe('down');
  });
});
