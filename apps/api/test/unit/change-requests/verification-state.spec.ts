/* eslint-disable security/detect-non-literal-fs-filename -- tests use private temporary directories */
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { VerificationRunLease } from '../../../src/change-requests/core/ports/VerificationRunLease.port.js';
import { removeVerificationState } from '../../../src/change-requests/infrastructure/docker/verification-state.js';

const RUN = '11111111-1111-4111-8111-111111111111';
const LEASE: VerificationRunLease = {
  repositoryId: 'repo',
  changeRequestId: 'cr',
  activityRecordId: 'attempt',
  runId: RUN,
  project: `rogo-v-${RUN.replaceAll('-', '')}`,
  portBase: 28_000,
  leaseContainerId: 'claim',
};
const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'rogo-verification-state-'));
  roots.push(root);
  const state = path.join(root, 'runs');
  const run = path.join(state, RUN);
  await mkdir(run, { recursive: true, mode: 0o700 });
  return { root, state, run };
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
it('removes the abandoned run including copied values, preserving other runs', async () => {
  const t = await fixture();
  await writeFile(path.join(t.run, 'checks.env'), 'PRIVATE=value', { mode: 0o600 });
  const other = path.join(t.state, 'other-run');
  await mkdir(other);
  await removeVerificationState(t.state, LEASE);
  await expect(lstat(t.run)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await lstat(other)).isDirectory()).toBe(true);
});
it('is idempotent for an absent run or state root', async () => {
  const t = await fixture();
  await removeVerificationState(t.state, LEASE);
  await expect(removeVerificationState(t.state, LEASE)).resolves.toBeUndefined();
  await expect(
    removeVerificationState(path.join(t.root, 'absent'), LEASE),
  ).resolves.toBeUndefined();
});
it.each(['run', 'root'])('refuses a symlink at the %s without following it', async (part) => {
  const t = await fixture();
  const outside = path.join(t.root, 'outside');
  await mkdir(outside);
  await writeFile(path.join(outside, 'keep'), 'keep');
  const link = part === 'run' ? t.run : t.state;
  await rm(link, { recursive: true });
  await symlink(outside, link);
  await expect(removeVerificationState(t.state, LEASE)).rejects.toThrow('owned directory');
  expect(await readFile(path.join(outside, 'keep'), 'utf8')).toBe('keep');
});
it('does not follow a nested symlink while deleting the owned directory', async () => {
  const t = await fixture();
  const outside = path.join(t.root, 'keep');
  await writeFile(outside, 'keep');
  await symlink(outside, path.join(t.run, 'link'));
  await removeVerificationState(t.state, LEASE);
  expect(await readFile(outside, 'utf8')).toBe('keep');
});
it.each([
  { ...LEASE, runId: '../outside' },
  { ...LEASE, project: 'foreign-project' },
])('refuses an invalid run identity before touching state', async (lease) => {
  const t = await fixture();
  await expect(removeVerificationState(t.state, lease)).rejects.toThrow('Invalid');
  expect((await lstat(t.run)).isDirectory()).toBe(true);
});
