/* eslint-disable security/detect-non-literal-fs-filename -- temp dirs the test itself creates */

import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { interpretVerification } from '../../../src/change-requests/core/domain/verification-policy.js';
import { gatherFailureEvidence } from '../../../src/change-requests/core/verification/failure-evidence.js';
import { ChildProcessVerificationRunner } from '../../../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import { FakeGitAuthProvider } from '../../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { SimpleGitService } from '../../../src/shared/infrastructure/git/SimpleGitService.js';
import {
  type GitBaseCheckoutHarness,
  gitBaseCheckoutContract,
} from '../../port-contracts/GitBaseCheckout.contract.js';

const REPO_ID = 'repo-base-run';
const CR_ID = 'cr-1';
const BRANCH = 'feature/cr-1-base-run';
const COMMAND = 'pnpm run test';
const TEST_SCRIPT =
  "node -e \"const s=require('fs').readFileSync('state.txt','utf8').trim();if(s!=='green'){console.log(' FAIL  src/state.test.js > state > is green');process.exit(1)}\"";

const exists = async (file: string): Promise<boolean> =>
  stat(file).then(
    () => true,
    () => false,
  );

interface Rig extends GitBaseCheckoutHarness {
  svc: SimpleGitService;
}

async function rig(): Promise<Rig> {
  const sourceRoot = await mkdtemp(path.join(tmpdir(), 'rogo-base-run-source-'));
  const seed = await mkdtemp(path.join(tmpdir(), 'rogo-base-run-seed-'));
  const originDir = await mkdtemp(path.join(tmpdir(), 'rogo-base-run-origin-'));
  const originBare = path.join(originDir, 'origin.git');
  const g = simpleGit(seed);
  await g.init(['-b', 'develop']);
  await g.addConfig('user.email', 'rogo-bot@example.com');
  await g.addConfig('user.name', 'Rogo Bot');
  await writeFile(
    path.join(seed, 'package.json'),
    `${JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, scripts: { test: TEST_SCRIPT } })}\n`,
  );
  await writeFile(
    path.join(seed, 'pnpm-lock.yaml'),
    "lockfileVersion: '9.0'\n\nimporters:\n\n  .: {}\n",
  );
  await writeFile(path.join(seed, '.gitignore'), 'node_modules/\n');
  await writeFile(path.join(seed, 'state.txt'), 'green\n');
  await g.add('.');
  await g.commit('init');
  const baseSha = (await g.revparse(['HEAD'])).trim();
  await writeFile(path.join(seed, 'README.md'), '# later\n');
  await g.add('.');
  await g.commit('later');
  const laterSha = (await g.revparse(['HEAD'])).trim();
  await simpleGit().clone(seed, originBare, ['--bare']);
  const svc = new SimpleGitService(
    sourceRoot,
    new FakeGitAuthProvider(),
    (id) => Promise.resolve(path.posix.join('repos', id)),
    () => Promise.resolve('cr-1-base-run'),
  );
  await svc.ensureBareClone(REPO_ID, originBare);
  const worktree = await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop');
  return {
    svc,
    git: svc,
    repoId: REPO_ID,
    crId: CR_ID,
    branch: BRANCH,
    worktreePath: worktree.path,
    baseSha,
    laterSha,
    unknownSha: 'f'.repeat(40),
    present: exists,
    close: async () => {
      await Promise.all(
        [sourceRoot, seed, originDir].map((dir) => rm(dir, { recursive: true, force: true })),
      );
    },
  };
}

gitBaseCheckoutContract('SimpleGitService on a real clone', rig);

describe('a command run on the base, in the git service’s base checkout', () => {
  let h: Rig;
  beforeEach(async () => {
    h = await rig();
  });
  afterEach(async () => {
    await h.close();
  });

  it('the checkout is the base commit, detached and clean, whatever the worktree holds', async () => {
    await writeFile(path.join(h.worktreePath, 'state.txt'), 'red\n');
    const checkout = await h.svc.openBaseCheckout(REPO_ID, CR_ID, h.baseSha);
    const git = simpleGit(checkout.path);
    expect((await git.revparse(['HEAD'])).trim()).toBe(h.baseSha);
    expect((await git.raw(['rev-parse', '--abbrev-ref', 'HEAD'])).trim()).toBe('HEAD');
    expect(await readFile(path.join(checkout.path, 'state.txt'), 'utf8')).toBe('green\n');
    expect(await exists(path.join(checkout.path, 'README.md'))).toBe(false);
    expect((await git.status()).files).toEqual([]);
    expect(await readFile(path.join(h.worktreePath, 'state.txt'), 'utf8')).toBe('red\n');
    await h.svc.removeBaseCheckout(REPO_ID, CR_ID);
    expect((await simpleGit(h.worktreePath).raw(['worktree', 'list'])).includes('.base')).toBe(
      false,
    );
  });

  it('a check the change broke fails twice on the tree and passes in the base checkout: the change’s', async () => {
    await writeFile(path.join(h.worktreePath, 'state.txt'), 'red\n');
    const runner = new ChildProcessVerificationRunner();
    const options = { commands: [COMMAND], install: false };
    const first = await runner.verify(h.worktreePath, options);
    expect(first.checks).toMatchObject([{ ok: false, exitCode: 1 }]);
    let opened = '';
    const result = await gatherFailureEvidence({
      result: first,
      runner,
      worktreePath: h.worktreePath,
      options,
      before: null,
      fingerprint: () => Promise.resolve(null),
      changedFiles: () => Promise.resolve(['state.txt']),
      want: {
        base: {
          baseSha: () => Promise.resolve(h.baseSha),
          recorded: () => Promise.resolve(null),
          open: async (sha) => {
            const checkout = await h.svc.openBaseCheckout(REPO_ID, CR_ID, sha);
            opened = checkout.path;
            return { path: checkout.path, remove: () => h.svc.removeBaseCheckout(REPO_ID, CR_ID) };
          },
        },
      },
    });
    expect(result.checks[0]?.evidence).toMatchObject({
      repeat: { ok: false, failingTests: ['src/state.test.js > state > is green'] },
      base: { state: 'passed', baseSha: h.baseSha, source: 'run' },
    });
    expect(interpretVerification(result).findings).toMatchObject([
      { kind: 'candidate', action: 'repair_here' },
    ]);
    expect(opened).not.toBe('');
    expect(await exists(opened)).toBe(false);
  }, 120_000);

  it('a check the base fails too is the base’s', async () => {
    const seedless = simpleGit(h.worktreePath);
    await writeFile(path.join(h.worktreePath, 'state.txt'), 'red\n');
    await seedless.raw([
      '-c',
      'user.email=rogo-bot@example.com',
      '-c',
      'user.name=Rogo Bot',
      'commit',
      '-am',
      'red base',
    ]);
    const redBase = (await seedless.revparse(['HEAD'])).trim();
    const runner = new ChildProcessVerificationRunner();
    const options = { commands: [COMMAND], install: false };
    const first = await runner.verify(h.worktreePath, options);
    const result = await gatherFailureEvidence({
      result: first,
      runner,
      worktreePath: h.worktreePath,
      options,
      before: null,
      fingerprint: () => Promise.resolve(null),
      changedFiles: () => Promise.resolve([]),
      want: {
        base: {
          baseSha: () => Promise.resolve(redBase),
          recorded: () => Promise.resolve(null),
          open: async (sha) => {
            const checkout = await h.svc.openBaseCheckout(REPO_ID, CR_ID, sha);
            return { path: checkout.path, remove: () => h.svc.removeBaseCheckout(REPO_ID, CR_ID) };
          },
        },
      },
    });
    expect(interpretVerification(result)).toMatchObject({
      outcome: 'unavailable',
      findings: [{ kind: 'baseline', reasonId: 'verification.baseline_failed' }],
    });
  }, 120_000);
});
