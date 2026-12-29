import { statfs } from 'node:fs/promises';

import type { DiskSpace } from '../../core/health/FreeDiskReadinessCheck.js';

export function freeDiskSpace(paths: readonly string[]): Promise<DiskSpace[]> {
  return Promise.all(
    paths.map(async (path) => {
      const stats = await statfs(path);
      return { path, freeBytes: stats.bavail * stats.bsize };
    }),
  );
}
