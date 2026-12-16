/* eslint-disable security/detect-non-literal-fs-filename -- test-owned temporary repositories and reports. */
// The owned browser report on a real repository: touched files read by git, the report's file
// boundaries. The bounded browser facts in result prose and gate history are browser-report.spec.ts,
// in the gate.
import { mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type OwnedBrowserReport,
  prepareBrowserReport,
  readBrowserReport,
  touchedBrowserFiles,
} from '../../../src/change-requests/infrastructure/git/browser-report.js';

let root: string;
let repository: string;
let base: string;
const processOptions = () => ({ cwd: repository, env: process.env, timeoutMs: 10_000 });
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'rogo-browser-evidence-')));
  repository = path.join(root, 'repo');
  await mkdir(repository);
  const git = simpleGit(repository);
  await git.init();
  await git.addConfig('user.name', 'Evidence fixture');
  await git.addConfig('user.email', 'evidence@example.test');
  await writeFile(path.join(repository, 'committed.spec.ts'), 'base');
  await writeFile(path.join(repository, 'staged.spec.ts'), 'base');
  await writeFile(path.join(repository, 'worktree.spec.ts'), 'base');
  await writeFile(path.join(repository, 'deleted.spec.ts'), 'base');
  await git.add('.');
  await git.commit('base');
  base = await git.revparse(['HEAD']);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function report() {
  return {
    config: {
      rootDir: repository,
      projects: [{ id: '', name: '', testDir: repository, testMatch: ['**/*.spec.ts'] }],
    },
    errors: [],
    stats: {
      startTime: new Date().toISOString(),
      duration: 1,
      expected: 1,
      unexpected: 0,
      flaky: 0,
      skipped: 0,
    },
    suites: [
      {
        title: '',
        specs: [
          {
            file: 'committed.spec.ts',
            title: 'case',
            id: 'test',
            tests: [
              {
                projectId: '',
                projectName: '',
                expectedStatus: 'passed',
                status: 'expected',
                results: [{ status: 'passed', workerIndex: 0, retry: 0 }],
              },
            ],
          },
        ],
      },
    ],
  };
}
async function owned(): Promise<OwnedBrowserReport> {
  const state = path.join(root, 'state');
  await mkdir(state);
  return prepareBrowserReport(state, repository, 'run-1', base, processOptions());
}
describe('trusted touched files and owned browser report boundaries', () => {
  it('unions committed, cached, worktree and NUL-delimited untracked paths including staged reversal, excluding deleted specs', async () => {
    const git = simpleGit(repository);
    await writeFile(path.join(repository, 'committed.spec.ts'), 'committed');
    await git.add('.');
    await git.commit('change');
    await writeFile(path.join(repository, 'committed.spec.ts'), 'base');
    await writeFile(path.join(repository, 'staged.spec.ts'), 'staged');
    await git.add('.');
    await writeFile(path.join(repository, 'worktree.spec.ts'), 'working');
    await writeFile(path.join(repository, 'new\nname.spec.ts'), 'untracked');
    await rm(path.join(repository, 'deleted.spec.ts'));
    const touched = await touchedBrowserFiles(repository, base, processOptions());
    expect(touched?.toSorted()).toEqual([
      'committed.spec.ts',
      'new\nname.spec.ts',
      'staged.spec.ts',
      'worktree.spec.ts',
    ]);
  });
  it('refuses absent and unknown base objects', async () => {
    expect(await touchedBrowserFiles(repository, null, processOptions())).toBeNull();
    expect(await touchedBrowserFiles(repository, 'f'.repeat(40), processOptions())).toBeNull();
  });
  it('loads and compacts only the fresh owned report, retaining secret-masked global errors', async () => {
    const run = await owned();
    const input = report();
    const withError = { ...input, errors: [{ message: 'A secret-token global failure' }] };
    await writeFile(run.file, JSON.stringify(withError));
    expect(await readBrowserReport(run, ['secret-token'])).toMatchObject({
      status: 'available',
      runId: 'run-1',
      specs: [{ executed: 1 }],
      errors: ['A *** global failure'],
    });
  });
  it('refuses oversized files before reading or parsing', async () => {
    const run = await owned();
    await writeFile(run.file, ' '.repeat(32 * 1024 * 1024 + 1));
    expect(await readBrowserReport(run)).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('size budget'),
    });
  });
  it('refuses stale report stats even with a freshly written file', async () => {
    const run = await owned();
    const input = report();
    input.stats.startTime = new Date(0).toISOString();
    await writeFile(run.file, JSON.stringify(input));
    expect(await readBrowserReport(run)).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('outside current run'),
    });
  });
  it('refuses a symlink report directory and a stale filesystem timestamp', async () => {
    const run = await owned();
    await writeFile(run.file, JSON.stringify(report()));
    await utimes(run.file, new Date(0), new Date(0));
    expect(await readBrowserReport(run)).toMatchObject({ status: 'unavailable' });
    await rm(run.directory, { recursive: true });
    const foreign = path.join(root, 'foreign');
    await mkdir(foreign);
    await symlink(foreign, run.directory);
    expect(await readBrowserReport(run)).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('ownership'),
    });
  });
  it('bounds pathological serialized regex CPU in the worker', async () => {
    const run = await owned();
    run.touched = [`${'a'.repeat(100)}!.spec.ts`];
    const input = report();
    const project = input.config.projects[0];
    if (project === undefined) throw new Error('Missing fixture project');
    project.testMatch = ['/(a+)+$/'];
    await writeFile(run.file, JSON.stringify(input));
    expect(await readBrowserReport(run)).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('time budget'),
    });
  }, 10_000);
});
