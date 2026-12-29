import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import type { BackupReport } from '../../core/health/BackupReadinessCheck.js';

const reportSchema = z.object({ ok: z.boolean(), at: z.coerce.date(), message: z.string() });

export async function readBackupReport(dataDir: string): Promise<BackupReport | null> {
  let raw: string;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a fixed name under DATA_DIR.
    raw = await readFile(path.join(dataDir, 'backup', 'status.json'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  return reportSchema.parse(JSON.parse(raw));
}
