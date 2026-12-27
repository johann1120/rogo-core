/* eslint-disable security/detect-non-literal-fs-filename */
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  registerExperimentCheckouts,
  resetExperimentCheckouts,
} from '../../src/change-requests/core/ports/ExperimentCheckouts.port.js';
import {
  registerVerificationRunner,
  resetVerificationRunner,
} from '../../src/change-requests/core/ports/VerificationRunner.port.js';
import { experimentRunOf } from '../../src/change-requests/core/scope/experiment-run.js';
import { closeRunChecks } from '../../src/change-requests/core/verification/check-runs.js';
import { ExperimentLog } from '../../src/change-requests/core/verification/experiment-log.js';
import { ChildProcessVerificationRunner } from '../../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import { GitExperimentCheckouts } from '../../src/change-requests/infrastructure/git/GitExperimentCheckouts.js';
import type { Repository } from '../../src/shared/core/domain/types.js';
import { FakeGitAuthProvider } from '../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { processGitExecution } from '../../src/shared/infrastructure/git/GitExecution.js';
import { SimpleGitService } from '../../src/shared/infrastructure/git/SimpleGitService.js';
import { stubCheckSources } from '../_helpers/run-tools.js';
import { describeExperimentCheckoutsContract } from '../port-contracts/ExperimentCheckouts.contract.js';

async function makeWorld() {
  const root = await mkdtemp(path.join(tmpdir(), 'rogo-experiments-'));
  const seed = path.join(root, 'seed');
  const origin = path.join(root, 'origin.git');
  const sourceRoot = path.join(root, 'source');
  const dataDir = path.join(root, 'data');
  await mkdir(path.join(seed, 'src'), { recursive: true });
  const manifest = { name: 'demo', version: '1.0.0' };
  const files = {
    '.gitignore': 'node_modules\nbuilt.txt\n',
    'src/a.ts': 'one\n',
    'src/a.txt': 'one\n',
    'package.json': JSON.stringify({
      ...manifest,
      scripts: { build: 'cp src/a.txt built.txt', test: 'node --test' },
    }),
    'package-lock.json': JSON.stringify({
      ...manifest,
      lockfileVersion: 3,
      requires: true,
      packages: { '': manifest },
    }),
  };
  for (const [file, text] of Object.entries(files)) await writeFile(path.join(seed, file), text);
  const git = simpleGit(seed);
  await git.init(['-b', 'main']);
  await git.addConfig('user.email', 'seed@example.com');
  await git.addConfig('user.name', 'Seed');
  await git.add('.');
  await git.commit('init');
  const sha = (await git.raw(['rev-parse', 'HEAD'])).trim();
  await simpleGit().clone(seed, origin, ['--bare']);
  const id = randomUUID();
  const repository = { id, name: 'demo', repoUrl: origin, defaultBranch: 'main' } as Repository;
  const resolveRepoRoot = (repo: string) => Promise.resolve(path.posix.join('repos', repo));
  const service = new SimpleGitService(sourceRoot, new FakeGitAuthProvider(), resolveRepoRoot, () =>
    Promise.resolve('unused'),
  );
  const checkouts = new GitExperimentCheckouts({
    execution: processGitExecution,
    dataDir,
    sourceRoot,
    resolveRepoRoot,
    git: service,
    repositories: { findById: () => Promise.resolve(repository) },
  });
  return {
    checkouts,
    pin: { repositoryId: id, sha },
    bare: path.join(sourceRoot, 'repos', `${id}.git`),
    outside: path.join(root, 'outside'),
    teardown: () => rm(root, { recursive: true, force: true }),
  };
}

const read = (checkout: string, file: string) =>
  readFile(path.join(checkout, file), 'utf8').catch(() => null);

describeExperimentCheckoutsContract('GitExperimentCheckouts', async () => {
  const world = await makeWorld();
  return {
    port: world.checkouts,
    commit: () => Promise.resolve(world.pin),
    read,
    teardown: world.teardown,
  };
});

describe('an experiment on a real repository', () => {
  let world: Awaited<ReturnType<typeof makeWorld>>;
  const runId = 'experiment-process-run';

  beforeAll(async () => {
    world = await makeWorld();
    registerExperimentCheckouts(world.checkouts);
    registerVerificationRunner(new ChildProcessVerificationRunner());
  });
  afterEach(() => {
    closeRunChecks(runId);
  });
  afterAll(async () => {
    resetVerificationRunner();
    resetExperimentCheckouts();
    await world.teardown();
  });

  function experiment(owner: string) {
    const sources = stubCheckSources({
      settings: () =>
        Promise.resolve({
          verification: {
            prepare: ['npm run build'],
            fileCommands: { spec: 'node --test' },
            screenCommand: 'node shoot.mjs --only',
          },
        }),
      specPatterns: () => Promise.resolve(['**/*.test.mjs']),
    });
    const log = new ExperimentLog({ save: () => Promise.resolve() });
    const place = { owner, seat: 'main', folder: 'repository' };
    const run = experimentRunOf({
      runId,
      changeRequestId: 'cr-1',
      place,
      pin: () => Promise.resolve(world.pin),
      settings: sources.settings,
      specPatterns: sources.specPatterns,
      gateStages: sources.gateStages,
      limits: sources.limits,
      log,
      baseChecks: () => Promise.reject(new Error('unread')),
    });
    return { ...run, log, root: world.checkouts.pathOf(place) };
  }

  const TEST = [
    "import { readFileSync } from 'node:fs';",
    "import { equal } from 'node:assert/strict';",
    "import { test } from 'node:test';",
    String.raw`test('built', () => equal(readFileSync('built.txt', 'utf8'), 'two\n'));`,
    '',
  ].join('\n');

  it('checks out, installs, prepares and runs one test, before and after a trial change', async () => {
    const { workspace, checks, log } = experiment('cr-run');
    await workspace.write('src/a.test.mjs', TEST);

    const before = await checks.run({ check: 'spec', files: ['src/a.test.mjs'] }, 40_000);
    expect(before.state).toBe('failed');
    expect(before.results?.commands.map(({ name }) => name)).toEqual([
      'install',
      'prepare',
      'spec',
    ]);

    await workspace.write('src/a.txt', 'two\n');
    const after = await checks.run({ check: 'spec', files: ['src/a.test.mjs'] }, 40_000);
    expect(after.state).toBe('passed');
    expect(log.list().map(({ results }) => results.map(({ state }) => state))).toEqual([
      ['failed', 'passed'],
      ['passed'],
    ]);
  }, 90_000);

  it('takes a picture of a screen, which stays there to be read', async () => {
    const { workspace, checks, root } = experiment('cr-screen');
    await workspace.write(
      'shoot.mjs',
      [
        "import { mkdirSync, writeFileSync } from 'node:fs';",
        'const [, , flag, name] = process.argv;',
        "mkdirSync('shots', { recursive: true });",
        "if (flag === '--only' && name !== 'None') writeFileSync(`shots/${name}.png`, 'a picture');",
        '',
      ].join('\n'),
    );
    const seen = await checks.run({ check: 'screen', screen: 'Product list' }, 40_000);
    expect(seen).toMatchObject({
      check: 'screen Product list',
      state: 'passed',
      pictures: [path.join(root, 'shots', 'Product list.png')],
    });
    expect(await read(root, 'shots/Product list.png')).toBe('a picture');

    const none = await checks.run({ check: 'screen', screen: 'None' }, 40_000);
    expect(none.pictures?.filter((file) => file.includes('None'))).toEqual([]);
  }, 90_000);

  it('opened by a later run, is clean and keeps the install', async () => {
    const first = experiment('cr-again');
    await first.workspace.write('src/a.txt', 'two\n');
    await first.checks.run({ check: 'prepare' }, 40_000);
    closeRunChecks(runId);
    await mkdir(path.join(first.root, 'node_modules', 'dep'), { recursive: true });

    const second = experiment('cr-again');
    await second.checks.environment(1000);
    expect(await read(second.root, 'src/a.txt')).toBe('one\n');
    expect(await read(second.root, 'built.txt')).toBeNull();
    expect(await readdir(path.join(second.root, 'node_modules'))).toEqual(['dep']);
  }, 60_000);

  it('leaves the repository’s clone as it was, and follows no link out', async () => {
    const { workspace, checks, root } = experiment('cr-apart');
    const refs = () => simpleGit(world.bare).raw(['for-each-ref']);
    await checks.environment(1000);
    const before = await refs();
    await simpleGit(root).raw(['checkout', '--quiet', '-b', 'mine']);
    expect(await refs()).toBe(before);
    expect(await simpleGit(root).raw(['remote'])).toBe('');

    await mkdir(world.outside);
    await symlink(world.outside, path.join(root, 'link'));
    await expect(workspace.write('link/x.ts', 'x')).rejects.toThrow('symlink');
    expect(await readdir(world.outside)).toEqual([]);
  }, 30_000);
});
