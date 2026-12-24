// `base_verification` in a real worktree (_plans/early-lint-and-lint-limits.md 3.7, 3.9): the base
// run's install, lint and typecheck leave `node_modules`, the eslint cache under
// `.check-all/lint-cache/` and TypeScript's build info in the worktree; the developer's check that
// follows installs nothing; and a redo's reset (`resetWorktree` with `clean: true`) keeps all
// three, because git ignores them. Since _plans/base-verification-runs-the-developer-gate-checks.md
// (1.1, 1.5) it runs the developer's checks, tests included, and puts back what they leave that git
// can see — a file created removed, a tracked file restored from HEAD — outside the CR docs folder,
// where a design file written while the checks run survives. Its subject is the real runner, real pnpm and real git — a
// real-process spec (`real-process-specs.ts`), run after the develop deploy, not in `pnpm check`.
//
// The repository's lint and typecheck scripts stand in for eslint and tsc by writing the same
// files at the same paths (`scripts/lint.sh`'s cache location, the typecheck's `--tsBuildInfoFile`
// under `dist/`, a package's build info beside its tsconfig): what is under test is that the run
// leaves them and the reset keeps them, not eslint's or tsc's own output.
/* eslint-disable security/detect-non-literal-fs-filename -- temp dirs the test itself creates */

import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { crDocsDirRel } from '../../../src/change-requests/core/deliverables/layout.js';
import {
  baseRunChecksOf,
  baseVerification,
} from '../../../src/change-requests/core/verification/base-verification.js';
import { ChildProcessVerificationRunner } from '../../../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import { FakeChangeRequestService } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeCrStore } from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { FakeGitAuthProvider } from '../../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { SimpleGitService } from '../../../src/shared/infrastructure/git/SimpleGitService.js';

const REPO_ID = 'repo-base';
const BRANCH = 'feature/cr-1-base-checks';
const write = (file: string) =>
  `node -e "const fs=require('fs'),p=require('path');fs.mkdirSync(p.dirname('${file}'),{recursive:true});fs.writeFileSync('${file}','{}')"`;
// The CR the spec creates (`FakeChangeRequestService`: number 1, its slug from the title): the
// design file its test script writes stands for a design step writing into the CR docs folder while
// the base run's checks run.
const DESIGN_FILE = '_rogo/change-requests/CR-1-base-checks/design/solution.md';
const SCRIPTS = {
  lint: write('.check-all/lint-cache/api-src.cache'),
  typecheck: `${write('apps/api/dist/.tsbuildinfo.typecheck')} && ${write('packages/shared/tsconfig.tsbuildinfo')}`,
  // A test run's leftovers git can see — a new file, a tracked one changed — and the design file.
  test: `${write('test-ran.marker')} && ${write('README.md')} && ${write(DESIGN_FILE)}`,
};

const exists = async (file: string): Promise<boolean> =>
  stat(file).then(
    () => true,
    () => false,
  );

describe('base_verification in a real worktree', () => {
  let scratch: string[];
  let svc: SimpleGitService;
  let worktree: string;
  let baseSha: string;

  beforeEach(async () => {
    const sourceRoot = await mkdtemp(path.join(tmpdir(), 'rogo-base-source-'));
    const seed = await mkdtemp(path.join(tmpdir(), 'rogo-base-seed-'));
    const originDir = await mkdtemp(path.join(tmpdir(), 'rogo-base-origin-'));
    const originBare = path.join(originDir, 'origin.git');
    scratch = [sourceRoot, seed, originDir];
    const g = simpleGit(seed);
    await g.init(['-b', 'develop']);
    await g.addConfig('user.email', 'rogo-bot@example.com');
    await g.addConfig('user.name', 'Rogo Bot');
    await writeFile(
      path.join(seed, 'package.json'),
      `${JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, scripts: SCRIPTS })}\n`,
    );
    await writeFile(
      path.join(seed, 'pnpm-lock.yaml'),
      "lockfileVersion: '9.0'\n\nimporters:\n\n  .: {}\n",
    );
    await writeFile(
      path.join(seed, '.gitignore'),
      'node_modules/\n.check-all/\ndist/\n*.tsbuildinfo\n',
    );
    await writeFile(path.join(seed, 'README.md'), '# fixture\n');
    await g.add('.');
    await g.commit('init');
    baseSha = (await g.revparse(['HEAD'])).trim();
    await simpleGit().clone(seed, originBare, ['--bare']);
    svc = new SimpleGitService(
      sourceRoot,
      new FakeGitAuthProvider(),
      (id) => Promise.resolve(path.posix.join('repos', id)),
      () => Promise.resolve('cr-1-base-checks'),
    );
    await svc.ensureBareClone(REPO_ID, originBare);
    worktree = (await svc.createWorktree(REPO_ID, 'cr-1', BRANCH, 'develop')).path;
  });

  afterEach(async () => {
    await Promise.all(scratch.map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('runs the tests, puts back what they leave outside the CR docs folder, keeps the ignored outputs and the design file, and survives a reset', async () => {
    const store = createInMemoryStore();
    const crs = new FakeChangeRequestService(store);
    const now = new Date();
    store.repositories.set(REPO_ID, {
      id: REPO_ID,
      projectId: 'project-1',
      name: 'fixture',
      description: null,
      repoUrl: 'file:///fixture.git',
      defaultBranch: 'develop',
      clonePath: null,
      settings: {},
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
    const cr = await crs.create({ repositoryId: REPO_ID, title: 'base checks', requirements: 'r' });
    const row = store.changeRequests.get(cr.id);
    if (row === undefined) throw new Error('no row');
    store.changeRequests.set(cr.id, { ...row, worktreePath: worktree, baseSha });
    const runner = new ChildProcessVerificationRunner();
    expect(`${crDocsDirRel(cr.crNumber, cr.slug)}/design/solution.md`).toBe(DESIGN_FILE);

    const outcome = await baseVerification(
      { changeRequestId: cr.id, checks: baseRunChecksOf({}) },
      { runner, store: new FakeCrStore(store), changeRequests: crs },
    );
    // A pass gives no reason; anything else says why here.
    expect(outcome.kind === 'recorded' ? outcome.fact.reason : null).toBeNull();
    expect(outcome).toMatchObject({
      kind: 'recorded',
      fact: { outcome: 'passed', ran: ['install', 'lint', 'typecheck', 'test'] },
    });
    const left = [
      'node_modules',
      '.check-all/lint-cache/api-src.cache',
      'apps/api/dist/.tsbuildinfo.typecheck',
      'packages/shared/tsconfig.tsbuildinfo',
    ];
    for (const file of left) expect(await exists(path.join(worktree, file)), file).toBe(true);
    // What the tests left that git can see is put back: the new file removed, README restored.
    expect(await exists(path.join(worktree, 'test-ran.marker'))).toBe(false);
    expect(await readFile(path.join(worktree, 'README.md'), 'utf8')).toBe('# fixture\n');
    // The design file, written into the CR docs folder while the checks ran, survives; nothing
    // else is changed: the base run writes nothing to the branch.
    expect(await exists(path.join(worktree, DESIGN_FILE))).toBe(true);
    const status = await simpleGit(worktree).status();
    expect(status.files).toEqual([]);
    expect(await simpleGit(worktree).checkIgnore([DESIGN_FILE])).toEqual([DESIGN_FILE]);

    // The developer's check that follows: no install, its node_modules already there.
    const developer = await runner.verify(worktree, { scripts: ['lint', 'typecheck'] });
    expect(developer.checks.map((check) => check.name)).toEqual(['lint', 'typecheck']);

    // A redo's reset to the base, untracked files cleaned: the ignored outputs stay.
    await svc.resetWorktree(REPO_ID, 'cr-1', baseSha, { clean: true });
    for (const file of left) expect(await exists(path.join(worktree, file)), file).toBe(true);
  }, 120_000);
});
