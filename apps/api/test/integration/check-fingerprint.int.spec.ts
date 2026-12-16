// developer-loop-speed-and-judge-convergence Phase 2 — repo checks run once per tree, against REAL
// git in temp dirs and the REAL verification runner running a repository's own scripts (npm, no
// install: no lockfile). The scripts append their name to a log outside the worktree, so a run is
// seen in the log and a reused result is not.
//
// The fingerprint (2.1, 2.2): a passed run is kept and the same tree reuses it; any source change, a
// settings change, an env-file change, a declared ignored input's change and a recreated worktree
// each run the checks again. (A skipped, failed or timed-out run is never kept, and the Node version
// and OS/arch are parts of the key: `test/unit/change-requests/check-fingerprint.spec.ts`.)
//
// 2.7: a developer round passes its checks, the developer's delivery writes its documents (the real
// renderer, the real persister: `implementation/changes.md`, the step copy, `output.md`), and
// `local_verification` reports the quick commands from the kept run without running them; an edit
// to a source file after the delivery runs them all.
/* eslint-disable security/detect-non-literal-fs-filename */

import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { PrismaClient } from '@prisma/client';
import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import { renderFileChangesDocs } from '../../src/change-requests/core/activities/developer/renderers.js';
import { crDocsDirRel } from '../../src/change-requests/core/deliverables/layout.js';
import { CrDocumentRetention } from '../../src/change-requests/core/deliverables/retention.js';
import {
  registerCrDocumentRetention,
  resetCrDocumentRetention,
} from '../../src/change-requests/core/ports/CrDocumentRetention.port.js';
import {
  InMemoryKeptChecksStore,
  registerKeptChecksStore,
  resetKeptChecksStore,
} from '../../src/change-requests/core/ports/KeptChecksStore.port.js';
import {
  registerVerificationRunner,
  resetVerificationRunner,
} from '../../src/change-requests/core/ports/VerificationRunner.port.js';
import { completionWorkspaceFor } from '../../src/change-requests/infrastructure/agents/execution/completion-workspace.js';
import { verifyHandler } from '../../src/change-requests/infrastructure/agents/system/verify.js';
import { PrismaArtifactPersister } from '../../src/change-requests/infrastructure/data/prisma/PrismaArtifactPersister.js';
import { ChildProcessVerificationRunner } from '../../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import { GitWorkspace } from '../../src/change-requests/infrastructure/git/worktree-docs/GitWorkspace.js';
import {
  type IRepositoryService,
  registerRepositoryService,
  resetRepositoryService,
} from '../../src/organization/core/ports/RepositoryService.port.js';
import { FakeGitAuthProvider } from '../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { FakeProducedDocumentRepository } from '../../src/shared/core/ports/__fakes__/FakeProducedDocumentRepository.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import {
  registerGitService,
  resetGitService,
} from '../../src/shared/core/ports/GitService.port.js';
import { SimpleGitService } from '../../src/shared/infrastructure/git/SimpleGitService.js';
import { folderExportOver } from '../_helpers/folder-export.js';

const REPO_ID = 'repo-1';
const CR_ID = '00000000-0000-4000-8000-000000000012';
const CR_NUMBER = 12;
const CR_SLUG = 'snap';
const BRANCH = 'feature/cr-12-snap';
const STEP = 'phase-1--developer/cycle-1';
const TIMEOUT_MS = 60_000;

describe('repo checks run once per tree (real git, real runner)', () => {
  let scratch: string[];
  let svc: SimpleGitService;
  let wt: string;
  let log: string;
  let envFile: string;
  let settings: Record<string, unknown>;
  let store: InMemoryKeptChecksStore;
  let runner: ChildProcessVerificationRunner;

  beforeEach(async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'rogo-fingerprint-'));
    scratch = [root];
    const seed = path.join(root, 'seed');
    log = path.join(root, 'runs.log');
    envFile = path.join(root, 'env', '.env');
    await mkdir(path.join(seed, 'src'), { recursive: true });
    await mkdir(path.join(seed, 'checks'), { recursive: true });
    await mkdir(path.dirname(envFile), { recursive: true });
    await writeFile(envFile, 'TOKEN=one\n');
    await writeFile(log, '');
    const g = simpleGit(seed);
    await g.init(['-b', 'develop']);
    await g.addConfig('user.email', 'rogo-bot@example.com');
    await g.addConfig('user.name', 'Rogo Bot');
    await writeFile(
      path.join(seed, 'package.json'),
      JSON.stringify({
        name: 'fixture',
        private: true,
        scripts: {
          lint: 'node checks/run.js lint',
          test: 'node checks/run.js test',
          slow: 'node checks/run.js slow 3000',
        },
      }),
    );
    await writeFile(
      path.join(seed, 'checks', 'run.js'),
      [
        "const { appendFileSync } = require('node:fs');",
        String.raw`appendFileSync(${JSON.stringify(log)}, process.argv[2] + '\n');`,
        'const wait = Number(process.argv[3] ?? 0);',
        'if (wait > 0) setTimeout(() => {}, wait);',
      ].join('\n'),
    );
    await writeFile(path.join(seed, '.gitignore'), 'node_modules/\n.env\ngenerated/\n');
    await writeFile(path.join(seed, 'src', 'a.ts'), 'export const a = 1;\n');
    await g.add('.');
    await g.commit('init');
    const origin = path.join(root, 'origin.git');
    await simpleGit().clone(seed, origin, ['--bare']);
    svc = new SimpleGitService(
      path.join(root, 'source'),
      new FakeGitAuthProvider(),
      (id) => Promise.resolve(path.posix.join('repos', id)),
      () => Promise.resolve(CR_SLUG),
    );
    await svc.ensureBareClone(REPO_ID, origin);
    wt = (await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop')).path;

    settings = {};
    store = new InMemoryKeptChecksStore();
    runner = new ChildProcessVerificationRunner(() =>
      Promise.resolve({ file: envFile, envPath: '.env', maskKeys: [] }),
    );
    registerGitService(svc);
    registerVerificationRunner(runner);
    registerKeptChecksStore(store);
    registerRepositoryService({
      findById: () => Promise.resolve({ id: REPO_ID, settings }),
    } as unknown as IRepositoryService);
  });

  afterEach(async () => {
    resetGitService();
    resetVerificationRunner();
    resetKeptChecksStore();
    resetRepositoryService();
    resetCrDocumentRetention();
    await Promise.all(scratch.map((d) => rm(d, { recursive: true, force: true })));
  });

  const crDocsDir = () => path.join(wt, crDocsDirRel(CR_NUMBER, CR_SLUG));
  const workspace = () =>
    completionWorkspaceFor({
      repositoryId: REPO_ID,
      changeRequestId: CR_ID,
      worktreePath: wt,
      crDocsDir: crDocsDir(),
    });
  const runs = async () => (await readFile(log, 'utf8')).split('\n').filter(Boolean);
  const edit = (rel: string, body: string) => writeFile(path.join(wt, rel), body);

  // One developer round's repository checks, run to a pass and kept.
  async function passedRound(): Promise<void> {
    const result = await workspace().verification(TIMEOUT_MS);
    expect(result.reused).toBeUndefined();
    expect(result.checks.map((c) => [c.name, c.ok])).toStrictEqual([
      ['lint', true],
      ['test', true],
    ]);
    expect(store.kept.get(CR_ID)?.checks.map((c) => c.command)).toStrictEqual([
      'npm run lint',
      'npm run test',
    ]);
  }

  // What the engine writes for an accepted developer submit: the rendered `changes.md` and its
  // step copy (`writeArtifact`), then the step's `output.md` (`persistStepOutput`).
  async function deliver(): Promise<void> {
    const memory = createInMemoryStore();
    const documents = new FakeProducedDocumentRepository(memory);
    registerCrDocumentRetention(
      new CrDocumentRetention({
        git: svc,
        folder: folderExportOver({ memory, documents, workspace: new GitWorkspace(svc), git: svc }),
        documents,
        changeRequests: { findById: () => Promise.resolve(null) },
      }),
    );
    const persister = new PrismaArtifactPersister({} as PrismaClient);
    const target = { changeRequestId: CR_ID, worktreePath: wt, crDocsDir: crDocsDir() };
    const artifacts = renderFileChangesDocs({
      crNumber: CR_NUMBER,
      crSlug: CR_SLUG,
      crTitle: 'Snap',
      payload: {
        summary: ['Changed a.'],
        fileChanges: [
          { filePath: 'src/a.ts', operation: 'modify', isTest: false, summary: ['Set a.'] },
        ],
      },
    });
    for (const artifact of artifacts) {
      await persister.writeArtifact('developer-record', STEP, null, target, artifact);
    }
    await persister.persistStepOutput('developer-record', STEP, 'developer', target, {
      status: 'success',
      outputData: { shape: 'system_result', summary: 'delivered' },
      artifacts,
    });
    await appendFile(path.join(crDocsDir(), 'steps', STEP, 'trace.ndjson'), '{}\n');
  }

  const context = () =>
    ({
      repositoryId: REPO_ID,
      changeRequestId: CR_ID,
      activityRecordId: 'verification-record',
      worktreePath: wt,
      crDocsDir: crDocsDir(),
      phase: null,
    }) as unknown as AgentContext;

  async function localVerification() {
    const result = await verifyHandler(context(), runner);
    expect(result.status).toBe('success');
    return result.outputData as unknown as Record<string, unknown> & {
      checks: { command: string; ok: boolean; reusedFrom?: string }[];
    };
  }

  describe('the fingerprint (2.1, 2.2)', () => {
    it('match: a passed run is kept, and the same tree is answered from it without running', async () => {
      await passedRound();
      expect(await runs()).toStrictEqual(['lint', 'test']);

      expect(await workspace().checksReused?.()).toBe(true);
      const again = await workspace().verification(TIMEOUT_MS);
      expect(again.reused?.key).toBe(store.kept.get(CR_ID)?.key);
      expect(again.checks.every((c) => c.ok && c.reusedFrom !== undefined)).toBe(true);
      expect(await runs()).toStrictEqual(['lint', 'test']);
    });

    it('a change to a file git ignores and nobody declared is not an input', async () => {
      await passedRound();
      await mkdir(path.join(wt, 'generated'), { recursive: true });
      await edit('generated/out.txt', 'built\n');
      expect(await workspace().checksReused?.()).toBe(true);
    });

    it.each([
      ['a source change (a comment)', () => edit('src/a.ts', 'export const a = 1; // why\n')],
      ['a new untracked file', () => edit('src/b.ts', 'export const b = 2;\n')],
      [
        'a settings change',
        () => {
          settings = { verification: { maskKeys: ['TOKEN'] } };
          return Promise.resolve();
        },
      ],
      ['an env-file change', () => writeFile(envFile, 'TOKEN=two\n')],
    ] as const)('%s runs the checks again', async (_label, change) => {
      await passedRound();
      await change();
      expect(await workspace().checksReused?.()).toBe(false);
      const result = await workspace().verification(TIMEOUT_MS);
      expect(result.reused).toBeUndefined();
      expect(await runs()).toStrictEqual(['lint', 'test', 'lint', 'test']);
    });

    it('a declared ignored input (settings.verification.fingerprintInputs) is part of the key', async () => {
      settings = { verification: { fingerprintInputs: ['generated/**'] } };
      await mkdir(path.join(wt, 'generated'), { recursive: true });
      await edit('generated/out.txt', 'built\n');
      await passedRound();
      expect(await workspace().checksReused?.()).toBe(true);
      await edit('generated/out.txt', 'built again\n');
      expect(await workspace().checksReused?.()).toBe(false);
    });

    it('a recreated worktree never matches, though its files are the same', async () => {
      await passedRound();
      await svc.removeWorktree(REPO_ID, CR_ID, BRANCH);
      wt = (await svc.createWorktree(REPO_ID, CR_ID, BRANCH, 'develop')).path;
      expect(await workspace().checksReused?.()).toBe(false);
    });
  });

  describe('a real developer delivery into local_verification (2.7)', () => {
    it('the delivered tree, artifacts and all, is the tree the developer passed: the quick commands are reported from the kept run', async () => {
      await edit('src/a.ts', 'export const a = 2;\n');
      await passedRound();
      await deliver();
      await expect(
        readFile(path.join(crDocsDir(), 'implementation', 'changes.md'), 'utf8'),
      ).resolves.toContain('src/a.ts');

      const output = await localVerification();
      expect(output['decision']).toBe('approved');
      expect(output['reused']).toStrictEqual({
        key: store.kept.get(CR_ID)?.key,
        at: store.kept.get(CR_ID)?.at,
      });
      expect(output.checks.map((c) => [c.command, c.ok, c.reusedFrom !== undefined])).toStrictEqual(
        [
          ['npm run lint', true, true],
          ['npm run test', true, true],
        ],
      );
      expect(output['comments']).toContain('Not run again: npm run lint, npm run test');
      expect(await runs()).toStrictEqual(['lint', 'test']);
    });

    it('a source file edited after the delivery runs every quick command', async () => {
      await edit('src/a.ts', 'export const a = 2;\n');
      await passedRound();
      await deliver();
      await edit('src/a.ts', 'export const a = 3;\n');

      const output = await localVerification();
      expect(output['decision']).toBe('approved');
      expect(output['reused']).toBeUndefined();
      expect(output.checks.map((c) => [c.command, c.ok, c.reusedFrom])).toStrictEqual([
        ['npm run lint', true, undefined],
        ['npm run test', true, undefined],
      ]);
      expect(await runs()).toStrictEqual(['lint', 'test', 'lint', 'test']);
    });

    it('the required scripts still run on a match', async () => {
      settings = {
        verification: {
          scripts: { smoke: { command: 'npm run slow' } },
          requiredScripts: ['smoke'],
        },
      };
      await passedRound();
      await deliver();
      const result = await verifyHandler(context(), runner);
      // No managed lease here: the required script is attempted and reports itself unavailable,
      // which parks the step — beside the quick commands reported from the kept run.
      expect(result.status).toBe('blocked');
      const checks = (
        result.outputData as unknown as { checks: { name: string; reusedFrom?: string }[] }
      ).checks;
      expect(checks.map((c) => [c.name, c.reusedFrom !== undefined])).toStrictEqual([
        ['lint', true],
        ['test', true],
        ['smoke', false],
      ]);
      expect(await runs()).toStrictEqual(['lint', 'test']);
    });
  });
});
