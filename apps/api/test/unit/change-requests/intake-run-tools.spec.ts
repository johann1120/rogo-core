import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { SessionToolDefinition } from '../../../src/agent-execution/core/ports/session-tools.js';
import { crIntakeContract } from '../../../src/change-requests/core/cr-intake/contract.js';
import { featureOwner } from '../../../src/change-requests/core/domain/run-owner.js';
import { FakeExperimentCheckouts } from '../../../src/change-requests/core/ports/__fakes__/FakeExperimentCheckouts.js';
import {
  registerExperimentCheckouts,
  resetExperimentCheckouts,
} from '../../../src/change-requests/core/ports/ExperimentCheckouts.port.js';
import {
  registerVerificationRunner,
  resetVerificationRunner,
  type VerifyOptions,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import type { CrRunFacts } from '../../../src/change-requests/core/run-tools/run-facts.js';
import { IntakeExperiments } from '../../../src/change-requests/core/scope/feature-experiments.js';
import { experimentsOf } from '../../../src/change-requests/core/verification/experiment-log.js';
import { runToolTable } from '../../../src/infrastructure/run-tools.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';
import {
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';

const VISUALS = { repositoryId: 'repo-v', name: 'visuals', sha: 'a'.repeat(40) };
const PIPELINE = { repositoryId: 'repo-p', name: 'pipeline', sha: 'b'.repeat(40) };
const INTAKE = 'intake-run-tools';
const FILES = ['visuals/src/card.ts', 'visuals/src/card.test.ts', 'pipeline/src/clear.ts'];

const experiments = new IntakeExperiments();

let checkouts: FakeExperimentCheckouts;
let draft: Record<string, unknown>;
let ran: { root: string; options: VerifyOptions | undefined }[];
let gitCalls: unknown[][];
let screened: Set<string>;

beforeEach(() => {
  draft = {};
  ran = [];
  gitCalls = [];
  screened = new Set();
  checkouts = new FakeExperimentCheckouts();
  checkouts.addCommit(VISUALS, { 'src/card.ts': 'one\n', 'src/card.test.ts': 'old\n' });
  checkouts.addCommit(PIPELINE, { 'src/clear.ts': 'clear\n' });
  registerExperimentCheckouts(checkouts);
  registerRepositoryService({
    findById: (id: string) =>
      Promise.resolve({
        id,
        settings: {
          verification: {
            fileCommands: { spec: `run-${id}` },
            ...(screened.has(id) && { screenCommand: 'shoot' }),
          },
        },
      }),
  } as never);
  registerVerificationRunner({
    verify: (root, options) => {
      ran.push({ root, options });
      return Promise.resolve({
        packageManager: 'npm',
        checks: [{ name: 'spec', command: 'spec', exitCode: 0, ok: true, outputTail: 'three' }],
      });
    },
  });
  const note =
    <T>(name: string, answer: T) =>
    (...call: unknown[]) => {
      gitCalls.push([name, ...call]);
      return Promise.resolve(answer);
    };
  registerGitService({
    readFileAtSha: note('readFileAtSha', 'old text\n'),
    logRange: note('logRange', { count: 1, commits: [{ sha: 'c1', subject: 'Add the card' }] }),
    commitParent: (repositoryId: string) =>
      Promise.resolve(repositoryId === PIPELINE.repositoryId ? 'p0' : null),
    changedFiles: note('changedFiles', [
      { path: 'src/clear.ts', op: 'M', additions: 1, deletions: 0 },
    ]),
    fileDiff: note('fileDiff', { diff: '+x', truncated: false }),
  } as never);
});

afterEach(async () => {
  await experiments.remove(INTAKE);
  resetGitService();
  resetVerificationRunner();
  resetRepositoryService();
  resetExperimentCheckouts();
});

async function toolsOf(repositories = [VISUALS, PIPELINE]) {
  const facts: CrRunFacts = {
    owner: featureOwner('cr_intake', INTAKE, 'customer-1'),
    activityType: 'cr_intake',
    responseLimit: { serializedResultChars: 20_000 },
    readWorking: () => Promise.resolve('export const card = 1;\n'),
    listWorking: () => Promise.resolve(FILES),
    obligations: () => Promise.resolve({ obligations: [] }),
    codeMap: { repositories: [], crAreas: () => Promise.resolve(null) },
    checkSubmission: () => Promise.resolve({}),
    ...(await experiments.open(
      INTAKE,
      {
        writeArtifact: () => Promise.reject(new Error('no documents')),
        readDraft: () => Promise.resolve(draft),
        mergeDraft: (patch) => {
          draft = { ...draft, ...patch };
          return Promise.resolve();
        },
      },
      repositories,
    )),
  } as never;
  const bound = runToolTable().bind(crIntakeContract.stepTools ?? [], facts);
  const named = new Map(bound.map((tool): [string, SessionToolDefinition] => [tool.name, tool]));
  return async (name: string, input: Record<string, unknown> = {}) => {
    const tool = named.get(name);
    if (tool === undefined) throw new Error(`${name} is not mounted`);
    return await tool.handler(input, {} as never);
  };
}

describe('intake’s run tools, with no change request', () => {
  it('bind every tool on its list', async () => {
    await expect(toolsOf()).resolves.toBeTypeOf('function');
    expect(crIntakeContract.stepTools).toEqual(
      expect.arrayContaining(['spec_files', 'file_at', 'history', 'run_check', 'write_experiment']),
    );
  });

  it('read the tests of a file and how it got that way, by the repository’s folder', async () => {
    const call = await toolsOf();
    await expect(call('spec_files', { path: 'visuals/src/card.ts' })).resolves.toMatchObject({
      specs: [{ path: 'visuals/src/card.test.ts' }],
    });
    await expect(call('file_at', { path: 'pipeline/src/clear.ts' })).resolves.toMatchObject({
      content: '1: old text',
    });
    expect(gitCalls.at(-1)).toEqual(['readFileAtSha', 'repo-p', PIPELINE.sha, 'src/clear.ts']);
    await expect(call('history')).resolves.toMatchObject({
      count: 2,
      commits: [{ subject: 'visuals: Add the card' }, { subject: 'pipeline: Add the card' }],
    });
    await expect(call('history', { sha: 'c1c1' })).resolves.toMatchObject({
      files: [{ path: 'pipeline/src/clear.ts' }],
    });
    expect(gitCalls.at(-1)).toEqual(['changedFiles', 'repo-p', null, 'p0', 'c1c1']);
  });

  it('write a test, run it in its own repository and keep both', async () => {
    const call = await toolsOf();
    await call('write_experiment', { path: 'visuals/src/clear.test.ts', content: 'try' });
    await expect(call('run_check', { check: 'test', package: 'visuals' })).resolves.toMatchObject({
      state: 'passed',
      output: 'three',
    });

    const place = { owner: `intake-${INTAKE}`, seat: 'main', folder: 'visuals' };
    expect(ran).toHaveLength(1);
    expect(ran[0]?.root).toBe(checkouts.pathOf(place));
    expect(ran[0]?.options).toMatchObject({ repositoryId: 'repo-v', undoWrites: true });
    expect(ran[0]?.options).not.toHaveProperty('changeRequestId');
    expect(experimentsOf(draft)).toMatchObject([
      { path: 'visuals/src/clear.test.ts', results: [{ state: 'passed', output: 'three' }] },
    ]);

    await call('reset_experiment');
    expect(checkouts.fileAt(place, 'src/clear.test.ts')).toBeNull();
  });

  it('keep what an earlier run of the same intake tried', async () => {
    const first = await toolsOf();
    await first('write_experiment', { path: 'pipeline/src/a.test.ts', content: 'a' });
    const second = await toolsOf();
    await second('write_experiment', { path: 'pipeline/src/b.test.ts', content: 'b' });
    expect(experimentsOf(draft).map(({ path }) => path)).toEqual([
      'pipeline/src/a.test.ts',
      'pipeline/src/b.test.ts',
    ]);
  });

  it('say which repository is missing, and take one alone as meant', async () => {
    const call = await toolsOf();
    await expect(call('run_check', { check: 'test' })).rejects.toThrow('visuals/, pipeline/');
    await expect(
      call('run_check', {
        check: 'spec',
        files: ['visuals/src/card.test.ts', 'pipeline/src/x.ts'],
      }),
    ).rejects.toThrow('one repository');
    await expect(
      call('run_check', { check: 'spec', files: ['pipeline/src/gone.test.ts'] }),
    ).rejects.toThrow('src/gone.test.ts is not a file');
    await expect(call('write_experiment', { path: 'src/x.ts', content: '' })).rejects.toThrow(
      'in no repository',
    );
    const alone = await toolsOf([VISUALS]);
    await expect(alone('run_check', { check: 'test' })).resolves.toMatchObject({ state: 'passed' });
  });

  it('show a screen of the repository that has them, and none where none does', async () => {
    const without = await toolsOf();
    await expect(without('view_screen', { screen: 'Compare' })).rejects.toThrow('not mounted');
    screened.add('repo-v');
    const call = await toolsOf();
    await expect(call('view_screen', { screen: 'Compare' })).resolves.toMatchObject({
      check: 'screen Compare',
      state: 'passed',
      pictures: [],
    });
    expect(ran.at(-1)?.options?.repositoryId).toBe('repo-v');
    screened.add('repo-p');
    const both = await toolsOf();
    await expect(both('view_screen', { screen: 'Compare' })).rejects.toThrow('visuals/, pipeline/');
    await both('view_screen', { screen: 'Compare', repository: 'pipeline' });
    expect(ran.at(-1)?.options?.repositoryId).toBe('repo-p');
  });

  it('go with the intake, and a sweep takes only those of intakes no longer open', async () => {
    const call = await toolsOf();
    await call('write_experiment', { path: 'visuals/src/x.test.ts', content: 'x' });
    await checkouts.open({ owner: 'cr-1', seat: 'main', folder: 'repository' }, VISUALS);

    await expect(experiments.sweep([INTAKE])).resolves.toBe(0);
    await expect(experiments.sweep([])).resolves.toBe(1);
    await expect(checkouts.owners()).resolves.toEqual(['cr-1']);
  });
});
