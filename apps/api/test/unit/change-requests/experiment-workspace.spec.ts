import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FakeExperimentCheckouts } from '../../../src/change-requests/core/ports/__fakes__/FakeExperimentCheckouts.js';
import {
  registerExperimentCheckouts,
  resetExperimentCheckouts,
} from '../../../src/change-requests/core/ports/ExperimentCheckouts.port.js';
import type { VerificationResult } from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import type { CheckRequestSources } from '../../../src/change-requests/core/verification/check-requests.js';
import {
  type CheckWorkspace,
  createRunChecks,
  RunCheckLedger,
} from '../../../src/change-requests/core/verification/check-runs.js';
import { ExperimentLog } from '../../../src/change-requests/core/verification/experiment-log.js';
import { ExperimentWorkspace } from '../../../src/change-requests/core/verification/experiment-workspace.js';
import { stubCheckSources } from '../../_helpers/run-tools.js';

const PIN = { repositoryId: 'repo', sha: 'a'.repeat(40) };
const PLACE = { owner: 'cr-1', seat: 'main', folder: 'repository' };
const SETTINGS = {
  verification: { prepare: ['npm run build'], fileCommands: { spec: 'npx vitest run' } },
};

let checkouts: FakeExperimentCheckouts;

beforeEach(() => {
  checkouts = new FakeExperimentCheckouts();
  checkouts.addCommit(PIN, { 'src/card.ts': 'one\n', 'src/old.spec.ts': 'old\n' });
  registerExperimentCheckouts(checkouts);
});
afterEach(() => {
  resetExperimentCheckouts();
});

type Verify = Parameters<Parameters<typeof createRunChecks>[0]['runner']['verify']>;

function setup(over: { result?: () => VerificationResult; settings?: object } = {}) {
  const ledger = new RunCheckLedger();
  const saved: Record<string, unknown>[] = [];
  const log = new ExperimentLog({
    save: (patch) => {
      saved.push(patch);
      return Promise.resolve();
    },
  });
  const sources: CheckRequestSources = stubCheckSources({
    settings: () => Promise.resolve({ ...(over.settings ?? SETTINGS) }),
    pathKind: (file) =>
      Promise.resolve(checkouts.fileAt(PLACE, file) === null ? null : ('file' as const)),
  });
  const workspace = new ExperimentWorkspace({
    checkouts,
    place: PLACE,
    pin: () => Promise.resolve(PIN),
    sources,
    log,
    heldBy: () => ledger.heldBy(),
  });
  const calls: Verify[] = [];
  const checks = createRunChecks({
    ledger,
    runner: {
      verify: (...call) => {
        calls.push(call);
        const named = call[1]?.invocations ?? [];
        return Promise.resolve(
          over.result?.() ?? {
            packageManager: 'npm',
            checks: named.map(({ name }) => ({
              name,
              command: name,
              exitCode: 0,
              ok: true,
              outputTail: `${name} ok`,
            })),
          },
        );
      },
    },
    sources,
    worktreePath: workspace.path,
    changeRequestId: 'cr-1',
    workspace: workspace satisfies CheckWorkspace,
    undoWrites: true,
    fingerprint: () => Promise.reject(new Error('a workspace takes no fingerprint')),
    kept: () => Promise.reject(new Error('nothing kept is read')),
    keep: () => Promise.reject(new Error('nothing is kept')),
  });
  const names = () => calls.map((call) => call[1]?.invocations?.map((entry) => entry.name));
  return { workspace, checks, calls, names, log, saved };
}

describe('the experiment workspace', () => {
  it('is made at the first use, once, away from the change request’s worktree', async () => {
    const { workspace, checks, calls } = setup();
    expect(checkouts.opened).toEqual([]);

    await workspace.write('src/card.spec.ts', 'test');
    await checks.run({ check: 'spec', files: ['src/card.spec.ts'] }, 1000);

    expect(checkouts.opened).toEqual([{ place: PLACE, pin: PIN }]);
    expect(calls[0]?.[0]).toBe(checkouts.pathOf(PLACE));
    expect(calls[0]?.[1]).toMatchObject({ changeRequestId: 'cr-1', undoWrites: true });
  });

  it('is tried again after a checkout that failed', async () => {
    const { workspace } = setup();
    const open = checkouts.open.bind(checkouts);
    checkouts.open = () => Promise.reject(new Error('no clone'));
    await expect(workspace.write('src/x.spec.ts', 'x')).rejects.toThrow('no clone');
    checkouts.open = open;
    await expect(workspace.write('src/x.spec.ts', 'x')).resolves.toMatchObject({
      written: 'new file',
    });
  });

  it('installs and prepares before the first check, and again only after code changed', async () => {
    const { workspace, checks, calls, names } = setup();
    const spec = { check: 'spec', files: ['src/old.spec.ts'] } as const;

    await checks.run(spec, 1000);
    await checks.run(spec, 1000);
    await workspace.write('src/new.spec.ts', 'a test needs no build');
    await checks.run(spec, 1000);
    await workspace.write('src/card.ts', 'two\n');
    await checks.run(spec, 1000);
    await workspace.reset();
    await checks.run(spec, 1000);

    expect(names()).toEqual([
      ['prepare', 'spec'],
      ['spec'],
      ['spec'],
      ['prepare', 'spec'],
      ['prepare', 'spec'],
    ]);
    expect(calls.map((call) => call[1]?.install)).toEqual([true, false, false, true, true]);
  });

  it('prepares again after an install or a preparation that failed', async () => {
    const { checks, names } = setup({
      result: () => ({
        packageManager: 'npm',
        checks: [{ name: 'install', command: 'npm ci', exitCode: 1, ok: false, outputTail: 'x' }],
      }),
    });
    const spec = { check: 'spec', files: ['src/old.spec.ts'] } as const;
    expect((await checks.run(spec, 1000)).state).toBe('failed');
    await checks.run(spec, 1000);
    expect(names()).toEqual([
      ['prepare', 'spec'],
      ['prepare', 'spec'],
    ]);
  });

  it('does not take a check that prepares nothing for a preparation', async () => {
    const { checks, names } = setup({
      result: () => ({
        packageManager: 'npm',
        checks: [{ name: 'test', command: 'npm test', exitCode: 0, ok: true, outputTail: '' }],
      }),
    });
    await checks.run({ check: 'completion' }, 1000);
    await checks.run({ check: 'spec', files: ['src/old.spec.ts'] }, 1000);
    expect(names().at(-1)).toEqual(['prepare', 'spec']);
  });

  it('answers what a passed check printed, and says it kept nothing for the submit', async () => {
    const { checks } = setup();
    const answer = await checks.run({ check: 'completion' }, 1000);
    expect(answer.kept).toBeUndefined();
    const spec = await checks.run({ check: 'spec', files: ['src/old.spec.ts'] }, 1000);
    expect(spec.output).toBe('spec ok');
  });
});

describe('the experiment log', () => {
  it('starts from what earlier runs kept, and a check adds nothing to those', async () => {
    const saved: Record<string, unknown>[] = [];
    const earlier = [{ path: 'src/a.spec.ts', content: 'a', at: 'then', results: [] }];
    const log = new ExperimentLog({
      earlier,
      now: () => new Date('2026-01-01T00:00:00Z'),
      save: (patch) => {
        saved.push(patch);
        return Promise.resolve();
      },
    });
    await log.checked({ check: 'test', state: 'passed', output: null, files: [] });
    expect(saved).toEqual([]);
    await log.written({ path: 'src/a.spec.ts', content: 'b', diff: null, spec: true });
    expect(log.list()).toEqual([
      ...earlier,
      { path: 'src/a.spec.ts', content: 'b', at: '2026-01-01T00:00:00.000Z', results: [] },
    ]);
  });
});
