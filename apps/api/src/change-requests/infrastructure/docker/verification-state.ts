// Called only after the lease adapter has inspected the run's ownership labels.
// State includes copied checks values, so it must disappear before the port claim.
import { lstat, rm } from 'node:fs/promises';
import path from 'node:path';
import type { VerificationRunLease } from '../../core/ports/VerificationRunLease.port.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function removeVerificationState(
  stateRoot: string,
  lease: VerificationRunLease,
): Promise<void> {
  if (!UUID.test(lease.runId) || lease.project !== `rogo-v-${lease.runId.replaceAll('-', '')}`)
    throw new Error('Invalid verification state owner');
  const root = path.resolve(stateRoot);
  const target = path.join(root, lease.runId);
  for (const directory of [root, target]) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- trusted configured root plus a validated run UUID
    const info = await lstat(directory).catch((error: unknown) => {
      if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
        return null;
      throw error;
    });
    if (info === null) return;
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error('Verification state path is not an owned directory');
  }
  // rm does not follow symlinks inside this private run directory.
  await rm(target, { recursive: true, force: true });
}
