import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ToolCallRefusedError } from '../../../src/agent-execution/core/ports/session-tools.js';
import {
  bindEntry,
  RunToolTable,
} from '../../../src/agent-execution/core/run-tools/RunTools.port.js';
import { codeReviewContract } from '../../../src/change-requests/core/activities/code-review/contract.js';
import { crReviewContract } from '../../../src/change-requests/core/activities/cr-reviewer/contract.js';
import {
  designReviewContract,
  detailedDesignReviewContract,
} from '../../../src/change-requests/core/activities/design-review/contract.js';
import { renderExperiments } from '../../../src/change-requests/core/activities/experiments-document.js';
import { planReviewContract } from '../../../src/change-requests/core/activities/plan-review/contract.js';
import { solutionDesignContract } from '../../../src/change-requests/core/activities/solution-design/contract.js';
import { crIntakeContract } from '../../../src/change-requests/core/cr-intake/contract.js';
import { FakeExperimentCheckouts } from '../../../src/change-requests/core/ports/__fakes__/FakeExperimentCheckouts.js';
import {
  registerExperimentCheckouts,
  resetExperimentCheckouts,
} from '../../../src/change-requests/core/ports/ExperimentCheckouts.port.js';
import {
  registerVerificationRunner,
  resetVerificationRunner,
  type VerificationResult,
  type VerifyOptions,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import type { CrRunFacts } from '../../../src/change-requests/core/run-tools/run-facts.js';
import {
  experimentRunOf,
  screensOf,
} from '../../../src/change-requests/core/scope/experiment-run.js';
import type { StructuredContract } from '../../../src/change-requests/core/structured-contract/contract.js';
import { withReviewExperiments } from '../../../src/change-requests/core/structured-contract/review-experiments.js';
import { closeRunChecks } from '../../../src/change-requests/core/verification/check-runs.js';
import {
  ExperimentLog,
  experimentsOf,
} from '../../../src/change-requests/core/verification/experiment-log.js';
import {
  resetExperimentTool,
  viewScreenTool,
  writeExperimentTool,
} from '../../../src/change-requests/features/agent-tools/experiments.js';
import { stubCheckSources } from '../../_helpers/run-tools.js';

const PIN = { repositoryId: 'repo', sha: 'b'.repeat(40) };
const PLACE = { owner: 'cr-2', seat: 'main', folder: 'repository' };
const RUN = 'experiment-tools-run';

let checkouts: FakeExperimentCheckouts;
let release: ((result: VerificationResult) => void) | null;
let asked: VerifyOptions | undefined;

beforeEach(() => {
  checkouts = new FakeExperimentCheckouts();
  checkouts.addCommit(PIN, { 'src/card.ts': 'one\n' });
  registerExperimentCheckouts(checkouts);
  release = null;
  registerVerificationRunner({
    verify: (_root, options) =>
      new Promise((resolve) => {
        asked = options;
        release = resolve;
      }),
  });
});
afterEach(() => {
  closeRunChecks(RUN);
  resetVerificationRunner();
  resetExperimentCheckouts();
});

function result(ok: boolean, outputTail: string): VerificationResult {
  return {
    packageManager: 'npm',
    checks: [{ name: 'test', command: 'npm test', exitCode: ok ? 0 : 1, ok, outputTail }],
  };
}

function setup(settings: Record<string, unknown> = {}) {
  let record: Record<string, unknown> = {};
  const log = new ExperimentLog({
    now: () => new Date('2026-01-01T00:00:00Z'),
    save: (patch) => {
      record = { ...record, ...patch };
      return Promise.resolve();
    },
  });
  const sources = stubCheckSources({ settings: () => Promise.resolve(settings) });
  const { checks, workspace } = experimentRunOf({
    runId: RUN,
    changeRequestId: 'cr-2',
    place: PLACE,
    pin: () => Promise.resolve(PIN),
    settings: sources.settings,
    specPatterns: sources.specPatterns,
    gateStages: sources.gateStages,
    limits: sources.limits,
    log,
    baseChecks: () => Promise.reject(new Error('unread')),
  });
  const facts = { experiments: workspace };
  const run = async (ok: boolean, output: string) => {
    const started = await checks.run({ check: 'test' }, 0);
    await expect.poll(() => release).not.toBeNull();
    release?.(result(ok, output));
    release = null;
    return await checks.status(started.id, 1000);
  };
  return {
    checks,
    run,
    record: () => experimentsOf(record),
    write: (path: string, content: string) =>
      bindEntry(writeExperimentTool, facts).handler({ path, content }, {} as never),
    reset: (path?: string) =>
      bindEntry(resetExperimentTool, facts).handler(
        path === undefined ? {} : { path },
        {} as never,
      ),
  };
}

describe('write_experiment', () => {
  it.each([
    '../outside.ts',
    '/etc/passwd',
    '.git/config',
    'a/node_modules/b.js',
    '',
  ])('writes nothing outside the workspace: %s', async (path) => {
    const { write, record } = setup();
    await expect(write(path, 'x')).rejects.toBeInstanceOf(ToolCallRefusedError);
    expect(record()).toEqual([]);
  });

  it('says whether it is a new file or a trial change', async () => {
    const { write } = setup();
    expect(await write('src/card.spec.ts', 'test')).toMatchObject({
      path: 'src/card.spec.ts',
      written: 'new file',
    });
    expect(await write('src/card.ts', 'two\n')).toMatchObject({ written: 'trial change' });
    expect(checkouts.fileAt(PLACE, 'src/card.ts')).toBe('two\n');
  });

  it('waits while a check runs', async () => {
    const { write, reset, checks } = setup();
    const { id } = await checks.run({ check: 'test' }, 0);
    await expect(write('src/a.spec.ts', 'x')).rejects.toThrow(id);
    await expect(reset()).rejects.toThrow(id);
  });
});

describe('reset_experiment', () => {
  it('puts one file back, or everything', async () => {
    const { write, reset } = setup();
    await write('src/card.ts', 'two\n');
    await write('src/card.spec.ts', 'test');
    expect(await reset('src/card.ts')).toEqual({ reset: 'src/card.ts' });
    expect(checkouts.fileAt(PLACE, 'src/card.ts')).toBe('one\n');
    expect(checkouts.fileAt(PLACE, 'src/card.spec.ts')).toBe('test');
    expect(await reset()).toEqual({ reset: 'the whole workspace' });
    expect(checkouts.fileAt(PLACE, 'src/card.spec.ts')).toBeNull();
  });
});

async function screened(settings: Record<string, unknown>) {
  const { checks } = setup(settings);
  return { checks, screens: await screensOf(() => Promise.resolve(settings), checks) };
}

describe('view_screen', () => {
  const SETTINGS = { verification: { screenCommand: 'npm run tour -- --filter' } };

  it('is not there for a repository that names no screen command', async () => {
    const { screens } = await screened({});
    expect(screens).toBeNull();
    const { checks } = setup();
    await expect(screensOf(() => Promise.reject(new Error('no database')), checks)).resolves.toBe(
      null,
    );
    const table = new RunToolTable<CrRunFacts>([viewScreenTool]);
    expect(table.bind(['view_screen'], {})).toEqual([]);
  });

  it('runs that command with the name after it, and answers the pictures it took', async () => {
    const { screens, checks } = await screened(SETTINGS);
    if (screens === null) throw new Error('no screens');
    const [tool] = new RunToolTable<CrRunFacts>([viewScreenTool]).bind(['view_screen'], {
      screens,
    });
    const started = await checks.run({ check: 'screen', screen: 'Savings compare' }, 0);
    await expect.poll(() => release).not.toBeNull();
    expect(asked?.invocations?.at(-1)).toEqual({
      name: 'screen',
      command: 'npm run tour -- --filter',
      args: ['Savings compare'],
    });
    expect(asked).not.toHaveProperty('undoWrites');
    checkouts.takePicture(checkouts.pathOf(PLACE), 'old.png', 0);
    checkouts.takePicture(checkouts.pathOf(PLACE), 'shots/compare.png');
    release?.(result(true, 'took 1'));
    await expect(checks.status(started.id, 1000)).resolves.toMatchObject({
      state: 'passed',
      pictures: [`${checkouts.pathOf(PLACE)}/shots/compare.png`],
    });
    release = null;
    const none = tool?.handler({ screen: 'Nowhere' }, { callCeilingMs: 60_000 } as never);
    await expect.poll(() => release).not.toBeNull();
    checkouts.forgetPictures();
    (release as ((value: VerificationResult) => void) | null)?.(result(true, 'took 0'));
    await expect(none).resolves.toMatchObject({
      pictures: [],
      note: expect.stringContaining('took no picture'),
    });
  });

  it.each(['--help', 'a; rm -rf .', '$(id)', ' '])('takes no command: %s', async (screen) => {
    const { checks } = await screened(SETTINGS);
    await expect(checks.run({ check: 'screen', screen }, 0)).rejects.toThrow('Name one screen');
  });
});

describe('what was tried is kept', () => {
  it('each file with every result it had, and nothing more once it is put back', async () => {
    const { write, reset, run, record } = setup();
    await write('src/card.spec.ts', 'draft');
    await write('src/card.spec.ts', 'test one');
    await write('src/card.ts', 'two\n');
    await run(false, 'expected 1, got 2');
    await reset('src/card.ts');
    await run(true, 'all good');

    const kept = record();
    expect(kept.map(({ path, content }) => [path, content])).toEqual([
      ['src/card.spec.ts', 'test one'],
      ['src/card.ts', 'two\n'],
    ]);
    expect(kept[0]?.results.map(({ state, output }) => [state, output])).toEqual([
      ['failed', 'expected 1, got 2'],
      ['passed', 'all good'],
    ]);
    expect(kept[1]?.results.map(({ state }) => state)).toEqual(['failed']);
    expect(kept[1]?.diff).toContain('+two');
  });

  it('a file written again after it ran is a second experiment', async () => {
    const { write, run, record } = setup();
    await write('src/card.spec.ts', 'first');
    await run(true, 'ok');
    await write('src/card.spec.ts', 'second');
    expect(record().map(({ content, results }) => [content, results.length])).toEqual([
      ['first', 1],
      ['second', 0],
    ]);
  });

  it('is shown in the document: the file or its diff, and each result', async () => {
    const { write, run, record } = setup();
    await write('src/card.spec.ts', 'expect(cost()).toBe(1)');
    await write('src/card.ts', 'two\n');
    await run(false, 'expected 1, got 2');
    const text = renderExperiments('Experiments — CR-1 Card', record());
    expect(text).toContain('# Experiments — CR-1 Card');
    expect(text).toContain('## Experiment 1 — src/card.spec.ts');
    expect(text).toContain('expect(cost()).toBe(1)');
    expect(text).toContain('Trial change, 2026-01-01T00:00:00.000Z.');
    expect(text).toContain('**test: failed**');
    expect(text).toContain('expected 1, got 2');
  });
});

const OWN_WORKSPACE = ['write_experiment', 'reset_experiment', 'view_screen'];
const toolsOf = (contract: { stepTools?: readonly string[] }) => contract.stepTools ?? [];
const reviewToolsOf = <P, C>(contract: StructuredContract<P, C>) =>
  toolsOf(withReviewExperiments(contract));

describe('which role gets which experiment tools', () => {
  it('the architect and intake get their own workspace and never the throwaway check', () => {
    for (const contract of [solutionDesignContract, crIntakeContract]) {
      expect(toolsOf(contract)).toEqual(expect.arrayContaining(OWN_WORKSPACE));
      expect(toolsOf(contract)).not.toContain('run_experiment');
    }
  });

  it('a reviewer gets the throwaway check only', () => {
    const reviews = [
      [toolsOf(designReviewContract), reviewToolsOf(designReviewContract)],
      [toolsOf(detailedDesignReviewContract), reviewToolsOf(detailedDesignReviewContract)],
      [toolsOf(planReviewContract), reviewToolsOf(planReviewContract)],
      [toolsOf(codeReviewContract), reviewToolsOf(codeReviewContract)],
      [toolsOf(crReviewContract), reviewToolsOf(crReviewContract)],
    ] as const;
    for (const [plain, withExperiments] of reviews) {
      for (const own of OWN_WORKSPACE) {
        expect(plain).not.toContain(own);
        expect(withExperiments).not.toContain(own);
      }
      expect(withExperiments).toContain('run_experiment');
    }
  });
});
