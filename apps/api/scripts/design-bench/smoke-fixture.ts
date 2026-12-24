import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import type { PrismaClient } from '@prisma/client';

import { processGitExecution } from '../../src/shared/infrastructure/git/GitExecution.js';

const exec = promisify(execFile);

export async function smokeFixture(
  dataDir: string,
  sourceRoot: string,
  prisma: Pick<PrismaClient, 'intake'>,
) {
  const dir = await mkdtemp(path.join(dataDir, 'cr-smoke-'));
  let source: string | undefined;
  const bare = path.join(dir, 'fixtures/sample-repo.git');
  const git = async (...args: string[]) => {
    const { stdout } = await processGitExecution.execFile(args, {
      cwd: bare,
      signal: AbortSignal.timeout(5000),
    });
    return stdout.trim();
  };
  const dispose = async () => {
    await rm(dir, { recursive: true, force: true });
    if (source) await rm(source, { recursive: true, force: true });
  };
  try {
    source = await mkdtemp(path.join(sourceRoot, 'cr-smoke-'));
    const name = path.basename(source);
    await exec('bash', ['scripts/make-fixture-repo.sh'], {
      env: { ...process.env, DATA_DIR: dir },
      timeout: 10_000,
    });
    const base = await git('rev-parse', 'develop');
    return {
      name,
      url: pathToFileURL(bare).href,
      clonePath: `${name}/sample/_repos/sample-repo`,
      dispose,
      async removeIntake(id: string, customerId: string, workItemId: string) {
        const result = await prisma.intake.deleteMany({
          where: {
            id,
            customerId,
            workItemId,
            status: { in: ['approved', 'closed', 'cancelled', 'failed'] },
          },
        });
        if (result.count !== 1) throw new Error('Smoke intake was not removed');
      },
      async verify(crNumber: number) {
        const tip = await git('rev-parse', 'develop');
        const subject = await git('show', '-s', '--format=%s', tip);
        if (
          (await git('show', '-s', '--format=%P', tip)) !== base ||
          !subject.startsWith(`[CR-${String(crNumber)}] `) ||
          (await git('for-each-ref', '--format=%(refname:short)', 'refs/heads')) !== 'develop'
        )
          throw new Error('Expected one squash commit and no feature branch');
        const changed = await git('diff', '--name-only', base, tip);
        if (!changed.includes('null-change') || changed.includes('_rogo/change-requests/'))
          throw new Error(`Unexpected change set ${changed}`);
        return tip;
      },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
