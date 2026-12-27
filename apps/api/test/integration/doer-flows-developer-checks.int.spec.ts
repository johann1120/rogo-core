import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  registerCompletionWorkspaceFactory,
  resetCompletionWorkspaceFactory,
} from '../../src/change-requests/core/ports/CompletionWorkspaceFactory.port.js';
import {
  registerVerificationRunner,
  resetVerificationRunner,
} from '../../src/change-requests/core/ports/VerificationRunner.port.js';
import { isReviewRevision } from '../../src/change-requests/core/structured-contract/review-revision.js';
import { CompletionWorkspaceFactory } from '../../src/change-requests/infrastructure/agents/execution/CompletionWorkspaceFactory.js';
import {
  FakeVerificationRunner,
  type FakeVerifyHandler,
} from '../../src/shared/core/ports/__fakes__/FakeVerificationRunner.js';
import {
  type CodeReviewScript,
  callTool,
  DeveloperFlowWorld,
  endsTurn,
  SUBMIT_CODE_REVIEW,
} from '../_helpers/developer-flow-world.js';

type Run = Parameters<CodeReviewScript>[0];

const SELF_REVIEW = 'Review your changes critically';
const CHECKS = 'The repository checks have unresolved evidence';
const CHANGED = 'The work changed after your';

const result =
  (ok: boolean): FakeVerifyHandler =>
  () => ({
    packageManager: 'pnpm',
    checks: [
      {
        name: 'check:quick',
        command: 'pnpm check:quick',
        exitCode: ok ? 0 : 1,
        ok,
        outputTail: ok ? 'passed' : 'src/fixed-by-reviewer.ts: lint failed',
      },
    ],
  });
const green = result(true);
const red = result(false);
const broken: FakeVerifyHandler = () => {
  throw new Error('the sandbox did not start');
};

let world: DeveloperFlowWorld;
let v0: string;
let runner: FakeVerificationRunner;
let prompts: string[];

beforeEach(async () => {
  world = await DeveloperFlowWorld.open();
  v0 = await world.developed();
  runner = new FakeVerificationRunner(green);
  prompts = [];
  registerVerificationRunner(runner);
  registerCompletionWorkspaceFactory(new CompletionWorkspaceFactory());
});

afterEach(() => {
  resetVerificationRunner();
  resetCompletionWorkspaceFactory();
  world.close();
});

const FIXED = { summary: ['Fixed.'] };

const submits = (run: Run, revision: object = FIXED) =>
  callTool(run, SUBMIT_CODE_REVIEW, { revision });

function fixes(
  answer: (prompt: string, run: Run) => Promise<unknown> = () => Promise.resolve(),
  revision?: object,
): CodeReviewScript {
  return async (run, params) => {
    await world.edit();
    await submits(run, revision);
    for (;;) {
      const prompt = await endsTurn(params);
      if (prompt === null) return {};
      prompts.push(prompt);
      await answer(prompt, run);
    }
  };
}

async function reviewed(script: CodeReviewScript) {
  world.scripts.push(script);
  const ran = await world.execute(world.review(1, v0));
  expect(ran.result.status, ran.result.errorMessage).toBe('success');
  expect(isReviewRevision(ran.result.outputData)).toBe(true);
  return ran;
}

interface Recorded {
  repoChecks?: { outcome: string }[];
  completionUnavailable?: { checkId: string }[];
}

function deliveryOf(recordId: string): Record<string, unknown> {
  const delivered = world.harness.store.activityRecords.get(recordId)?.outputData;
  if (!delivered) throw new Error(`nothing delivered on ${recordId}`);
  return delivered;
}

const recordedOf = (recordId: string) => deliveryOf(recordId)['validationRecord'] as Recorded;

const publishes = (revisionId: string) =>
  world.execute({
    ...world.publish(1, revisionId),
    upstream: [],
    completionPolicy: { revision: 'completion-v1', sources: ['verification'] },
    completionGeneration: 0,
  });

describe('the developer’s own checks in a fixing session, through the executor', () => {
  it('a failed check is the session’s next prompt, and the fix submitted after it is the revision', async () => {
    runner.setHandler(red);
    const ran = await reviewed(
      fixes(async (prompt, run) => {
        if (!prompt.includes(CHECKS)) return;
        runner.setHandler(green);
        await world.edit('export const lint = "clean";\n');
        await submits(run, { summary: ['Fixed, with lint clean.'] });
      }),
    );
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain(SELF_REVIEW);
    expect(prompts[1]).toContain('src/fixed-by-reviewer.ts: lint failed');
    expect(prompts[1]).toContain(SUBMIT_CODE_REVIEW);
    expect(world.calls).toHaveLength(1);
    expect(world.payloadOf(ran.activityRecordId)['summary']).toEqual(['Fixed, with lint clean.']);
    expect(recordedOf(ran.activityRecordId).repoChecks?.map((check) => check.outcome)).toEqual([
      'failed',
      'passed',
    ]);
  });

  it('a check that could not run is recorded as that, never as a pass', async () => {
    runner.setHandler(broken);
    const ran = await reviewed(fixes());
    const recorded = recordedOf(ran.activityRecordId);
    expect(recorded.repoChecks?.map((check) => check.outcome)).toEqual(['unavailable']);
    expect(recorded.completionUnavailable).toEqual([
      expect.objectContaining({
        checkId: 'developer.repo-checks-pass',
        reason: 'the sandbox did not start',
      }),
    ]);
  });

  it('an approval runs none of the developer’s checks', async () => {
    world.scripts.push(async (run, params) => {
      await callTool(run, SUBMIT_CODE_REVIEW, { approval: { summary: ['The work is sound.'] } });
      expect(await endsTurn(params)).toBeNull();
      return {};
    });
    const ran = await world.execute(world.review(1, v0));
    expect(ran.result.status, ran.result.errorMessage).toBe('success');
    expect(runner.calls).toHaveLength(0);
  });

  it('a file changed after the accepted fix is asked to be reported again', async () => {
    const ran = await reviewed(
      fixes(async (prompt, run) => {
        if (prompt.includes(SELF_REVIEW)) await world.edit('export const later = true;\n');
        if (prompt.includes(CHANGED)) await submits(run, { summary: ['Fixed, and later too.'] });
      }),
    );
    expect(prompts.some((prompt) => prompt.includes(CHANGED))).toBe(true);
    expect(world.payloadOf(ran.activityRecordId)['summary']).toEqual(['Fixed, and later too.']);
  });

  it('a fix whose tree changed after it was accepted, and was not reported again, is no revision', async () => {
    world.scripts.push(async (run) => {
      await world.edit();
      await submits(run);
      await world.edit('export const later = true;\n');
      return {};
    });
    const ran = await world.execute(world.review(1, v0));
    expect(ran.result.status).not.toBe('success');
    expect(ran.result.errorMessage).toContain(CHANGED);
  });

  it('a fix settles what the developer left open, and the plan’s steps with it', async () => {
    const left = deliveryOf(v0)['payload'] as Record<string, unknown>;
    left['steps'] = [
      { step: 'S1', status: 'done' },
      { step: 'S2', status: 'blocked', note: 'The related route is unknown.' },
    ];
    left['unresolved'] = ['The related route is not handled.'];
    const ran = await reviewed(
      fixes(undefined, {
        summary: ['Handled the related route.'],
        steps: [
          { step: 'S1', status: 'done' },
          { step: 'S2', status: 'done' },
        ],
        unresolved: [],
      }),
    );
    const published = await publishes(ran.activityRecordId);
    expect(published.result.status, published.result.errorMessage).toBe('success');
    const payload = world.payloadOf(published.activityRecordId);
    expect(payload['unresolved']).toEqual([]);
    expect(payload['steps']).toEqual([
      { step: 'S1', status: 'done' },
      { step: 'S2', status: 'done' },
    ]);
    expect(await world.planSteps()).toEqual({ S1: 'done', S2: 'done' });
  });

  it('a publish whose checks no longer pass is delivered with its unfinished handoff', async () => {
    const ran = await reviewed(fixes());
    runner.setHandler(red);
    const published = await publishes(ran.activityRecordId);
    expect(published.result.status, published.result.errorMessage).toBe('success');
    expect(world.calls).toHaveLength(1);
    expect(deliveryOf(published.activityRecordId)).toMatchObject({
      completion: {
        handoff: {
          kind: 'handoff_incomplete',
          assessment: { targetAttempt: published.activityRecordId, eligible: false },
        },
      },
      run: { validationRecord: { repoChecks: [{ outcome: 'failed' }] } },
    });
  });

  it('a publish the developer’s contract refuses fails, and names what it was refused on', async () => {
    const ran = await reviewed(fixes());
    const revision = deliveryOf(ran.activityRecordId)['payload'] as Record<string, unknown>;
    revision['steps'] = [{ step: 'S1', status: 'done' }];
    const published = await world.execute(world.publish(1, ran.activityRecordId));
    expect(published.result.status).toBe('failed');
    expect(published.result.errorMessage).toContain(
      'Step(s) S2 of this phase have not been reported',
    );
  });
});
