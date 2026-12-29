import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkerInterruptedError } from '../../src/change-requests/core/domain/cancellation.js';
import {
  registerCompletionWorkspaceFactory,
  resetCompletionWorkspaceFactory,
} from '../../src/change-requests/core/ports/CompletionWorkspaceFactory.port.js';
import {
  registerRunInterventions,
  resetRunInterventions,
} from '../../src/change-requests/core/ports/RunInterventions.port.js';
import {
  registerStepIns,
  resetStepIns,
} from '../../src/change-requests/core/ports/StepIns.port.js';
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
  CODE_REVIEW,
  type CodeReviewScript,
  callTool,
  DEVELOPER,
  DeveloperFlowWorld,
  endsTurn,
  PHASE,
  REVIEW_STEP,
  SUBMIT_CODE_REVIEW,
} from '../_helpers/developer-flow-world.js';
import { CHECK_OUTPUT, DeveloperGate } from '../_helpers/developer-gate.js';
import { heartbeatTimeout, PERSON, SOL } from '../_helpers/doer-flow-executor.js';
import { TestRunInterventions } from '../_helpers/store-interventions.js';
import { TestStepIns } from '../_helpers/store-records.js';

let world: DeveloperFlowWorld;

beforeEach(async () => {
  world = await DeveloperFlowWorld.open();
});

afterEach(() => {
  resetVerificationRunner();
  resetCompletionWorkspaceFactory();
  resetStepIns();
  resetRunInterventions();
  world.close();
});

const submitFix = (run: Parameters<CodeReviewScript>[0]) =>
  callTool(run, SUBMIT_CODE_REVIEW, { revision: { summary: ['Fixed the related route too.'] } });

const fix: CodeReviewScript = async (run) => {
  await world.edit();
  await submitFix(run);
  return {};
};

const fixTo =
  (version: number): CodeReviewScript =>
  async (run) => {
    await world.edit(`export const fixed = ${String(version)};\n`);
    await submitFix(run);
    return {};
  };

const approve = async (run: Parameters<CodeReviewScript>[0]) => {
  await callTool(run, SUBMIT_CODE_REVIEW, { approval: { summary: ['The work is sound.'] } });
  return {};
};

const VERDICT = { findings: [], summary: ['Reviewed the phase.'] };

const sendBack: CodeReviewScript = async (run) => {
  await callTool(run, SUBMIT_CODE_REVIEW, {
    ...VERDICT,
    verdict: 'revise',
    findings: [
      {
        id: 'f1',
        file: 'src/change.ts',
        line: 1,
        quote: 'export const change = 1;',
        finding: ['The related route is not handled.'],
        category: 'design_fit',
        severity: 'blocking',
        verification: 'static_confirmed',
        toHold: 'The related route is handled.',
      },
    ],
  });
  return {};
};

const QUESTION = {
  kind: 'question',
  id: 'q1',
  question: 'Which formatter?',
  why: 'The code uses two.',
  affects: ['src/change.ts'],
  context: 'The design names none.',
  options: [
    { id: 'a', label: 'Shared', detail: '', recommended: true, reason: 'One format' },
    { id: 'b', label: 'Own', detail: '' },
  ],
};

const repoCheck =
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

const REVIEWERS = 'the reviewer’s agent';
const DEVELOPERS = 'the developer’s agent';
const checkedAt = (cycle: number) => `check @${String(cycle)}`;
const reviewedAt = (cycle: number, by = REVIEWERS) =>
  `code_review_l1 review @${String(cycle)} by ${by}`;
const publishedAt = (cycle: number, by = REVIEWERS) =>
  `developer publish @${String(cycle)} by ${by}`;
const developedAt = (cycle: number) => `developer handoff @${String(cycle)} by ${DEVELOPERS}`;

const opened = async () => new DeveloperGate(world, await world.developed());

describe('review and fix at the developer gate, through the executor', () => {
  it('a reviewer’s fix is a revision, published as the developer’s next delivery with no model, and reviewed by the review step’s agent', async () => {
    const v0 = await world.developed();
    world.scripts.push(fix);
    const first = await world.execute(world.review(1, v0));
    expect(first.result.status, first.result.errorMessage).toBe('success');
    expect(isReviewRevision(first.result.outputData)).toBe(true);
    expect(world.calls.map((made) => made.agentId)).toEqual([SOL]);
    expect(world.calls[0]?.context.revisionDocuments?.rowsOwed).toBe(true);
    expect(world.calls[0]?.context.documents?.rowsOwed).toBe(false);
    const tools = world.calls[0]?.params.tools ?? [];
    expect(tools).toEqual(expect.arrayContaining(['Read', 'Edit', 'Write', 'Bash']));

    const published = await world.execute(world.publish(1, first.activityRecordId));
    expect(published.result.status, published.result.errorMessage).toBe('success');
    expect(world.calls).toHaveLength(1);
    const v1 = published.activityRecordId;
    expect(world.harness.store.activityRecords.get(v1)?.agentId).toBe(SOL);
    expect(world.payloadOf(v1)['summary']).toEqual(['Fixed the related route too.']);
    expect(world.payloadOf(v1)['steps']).toEqual(world.payloadOf(v0)['steps']);

    world.scripts.push(async (run) => {
      await callTool(run, SUBMIT_CODE_REVIEW, { approval: { summary: ['The work is sound.'] } });
      return {};
    });
    const second = await world.execute(world.review(2, v1));
    expect(second.result.status, second.result.errorMessage).toBe('success');
    expect(isReviewRevision(second.result.outputData)).toBe(false);
    expect(world.calls.map((made) => made.agentId)).toEqual([SOL, SOL]);
  });

  it('a reviewer that changed the tree cannot approve it, and the tree is put back', async () => {
    const v0 = await world.developed();
    world.scripts.push(async (run) => {
      await world.edit();
      await callTool(run, SUBMIT_CODE_REVIEW, { approval: { summary: ['The work is sound.'] } });
      return {};
    });
    const ran = await world.execute(world.review(1, v0));
    expect(ran.result.status).not.toBe('success');
    expect(await world.fixedFile()).toBeNull();
  });

  it('a fixing session that dies after an edit leaves the delivered tree, and the next attempt fixes from it', async () => {
    const v0 = await world.developed();
    world.scripts.push(async () => {
      await world.edit('export const half = true;\n');
      throw new Error('session died');
    });
    const died = await world.execute(world.review(1, v0)).then(
      (ran) => ran.result.status,
      () => 'threw',
    );
    expect(died).not.toBe('success');
    expect(await world.fixedFile()).toBeNull();

    world.scripts.push(fix);
    const again = await world.execute(world.review(1, v0));
    expect(again.result.status, again.result.errorMessage).toBe('success');
    expect(isReviewRevision(again.result.outputData)).toBe(true);
  });
});

describe('the developer gate, through the real gate and executor', () => {
  it('a clean delivery is approved in one review: the check, then the reviewer', async () => {
    const gate = await opened();
    world.scripts.push(approve);

    const result = await gate.run();

    expect(result.status, result.errorMessage).toBe('success');
    expect(gate.trace()).toEqual([checkedAt(1), reviewedAt(1)]);
    expect(await world.fixedFile()).toBeNull();
  });

  it('a fix is published with no model, checked, and reviewed fresh by the review step’s agent', async () => {
    const gate = await opened();
    world.scripts.push(fix, approve);

    const result = await gate.run();

    expect(result.status, result.errorMessage).toBe('success');
    expect(gate.trace()).toEqual([
      checkedAt(1),
      reviewedAt(1),
      publishedAt(2),
      checkedAt(2),
      reviewedAt(2),
    ]);
    expect(world.calls.map((made) => [made.agentId, made.params.resume])).toEqual([
      [SOL, undefined],
      [SOL, undefined],
    ]);
    expect(world.calls[1]?.context.reviewed?.recordId).toBe(gate.delivered);
    expect(world.payloadOf(gate.delivered)['summary']).toEqual(['Fixed the related route too.']);
    expect(await world.fixedFile()).toBe('export const fixed = true;\n');
  });

  it('a red check inside the fixing session is fixed there, before anything is published', async () => {
    const gate = await opened();
    const runner = new FakeVerificationRunner(repoCheck(false));
    registerVerificationRunner(runner);
    registerCompletionWorkspaceFactory(new CompletionWorkspaceFactory());
    const prompts: string[] = [];
    world.scripts.push(async (run, params) => {
      await world.edit('export const lint = "red";\n');
      await submitFix(run);
      for (;;) {
        const prompt = await endsTurn(params);
        if (prompt === null) return {};
        prompts.push(prompt);
        if (!prompt.includes('lint failed')) continue;
        runner.setHandler(repoCheck(true));
        await world.edit('export const lint = "clean";\n');
        await submitFix(run);
      }
    }, approve);

    const result = await gate.run();

    expect(result.status, result.errorMessage).toBe('success');
    expect(prompts.filter((prompt) => prompt.includes('lint failed'))).toHaveLength(1);
    expect(gate.trace()).toEqual([
      checkedAt(1),
      reviewedAt(1),
      publishedAt(2),
      checkedAt(2),
      reviewedAt(2),
    ]);
    expect(await world.fixedFile()).toBe('export const lint = "clean";\n');
  });

  it('a red check after a publish goes to the developer, whose work the reviewer’s agent then reviews', async () => {
    const gate = await opened();
    world.scripts.push(fix, approve);

    const result = await gate.run({ checks: [true, false, true] });

    expect(result.status, result.errorMessage).toBe('success');
    expect(gate.trace()).toEqual([
      checkedAt(1),
      reviewedAt(1),
      publishedAt(2),
      checkedAt(2),
      developedAt(3),
      checkedAt(3),
      reviewedAt(3),
    ]);
    const sentBack = gate.calls.at(4)?.input;
    expect(sentBack?.flowTurn).toBeUndefined();
    expect(sentBack?.failedList).toEqual([
      expect.objectContaining({ source: 'verifier', output: CHECK_OUTPUT }),
    ]);
    expect(await world.fixedFile()).toBe('export const fixed = true;\n');
  });

  it('an approval after an edit is refused, the tree is put back, and nothing is published', async () => {
    const gate = await opened();
    world.scripts.push(async (run) => {
      await world.edit();
      return approve(run);
    });

    const result = await gate.run();

    expect(result.status).not.toBe('success');
    expect(gate.trace()).toEqual([checkedAt(1), reviewedAt(1)]);
    expect(await world.fixedFile()).toBeNull();
  });

  it('the round limit leaves the latest tree as the last reviewer fixed it', async () => {
    const gate = await opened();
    world.scripts.push(fixTo(1), fixTo(2));

    const result = await gate.run({ maxCycles: 2 });

    expect(result).toMatchObject({
      status: 'blocked',
      parkOutcome: { kind: 'review_verdict', reason: 'exhausted' },
    });
    expect(gate.trace()).toEqual([
      checkedAt(1),
      reviewedAt(1),
      publishedAt(2),
      checkedAt(2),
      reviewedAt(2),
    ]);
    expect(await world.fixedFile()).toBe('export const fixed = 2;\n');
  });

  it('a person who develops keeps the handoff: the reviewer cannot write, and its finding goes back to them', async () => {
    world.assign(DEVELOPER, PERSON);
    const gate = await opened();
    expect((await gate.step()).config.doerFlow).toBeUndefined();
    world.scripts.push(sendBack, async (run) => {
      await callTool(run, SUBMIT_CODE_REVIEW, { ...VERDICT, verdict: 'approve' });
      return {};
    });

    const result = await gate.run();

    expect(result.status, result.errorMessage).toBe('success');
    expect(gate.trace()).toEqual([
      checkedAt(1),
      'code_review_l1 handoff @1 by the reviewer’s agent',
      'developer handoff @2 by a person',
      checkedAt(2),
      'code_review_l1 handoff @2 by the reviewer’s agent',
    ]);
    for (const made of world.calls)
      expect(made.params.tools).not.toEqual(expect.arrayContaining(['Edit']));
  });

  it('the canned `fix` scenario runs the whole path with no model', async () => {
    const gate = await opened();
    world.cannedReviewer('fix');

    const result = await gate.run();

    expect(result.status, result.errorMessage).toBe('success');
    expect(gate.trace()).toEqual([
      checkedAt(1),
      reviewedAt(1),
      publishedAt(2),
      checkedAt(2),
      reviewedAt(2),
    ]);
    expect(world.calls).toHaveLength(0);
  });
});

describe('a fixing session that stops half way, through the real gate', () => {
  const HALF = 'export const half = true;\n';
  const finished = () => {
    expect(world.calls[1]?.params.resume).toBe('session-1');
    expect(world.calls[1]?.fixedAtStart).toBe(HALF);
    expect(world.calls[2]?.params.resume).toBeUndefined();
    expect(world.calls[2]?.agentId).toBe(SOL);
  };

  function stopsHalfWay(shutdown: AbortController): CodeReviewScript {
    return async () => {
      await world.edit(HALF);
      shutdown.abort(new WorkerInterruptedError());
      throw new WorkerInterruptedError();
    };
  }

  it('a worker shutdown: the next attempt resumes the session on its edits, and the gate goes on', async () => {
    const gate = await opened();
    const shutdown = new AbortController();
    world.scripts.push(stopsHalfWay(shutdown), fix, approve);

    const result = await gate.run({
      around: (input, execute) =>
        shutdown.signal.aborted
          ? execute(input)
          : execute(input, { signal: shutdown.signal }).catch((error: unknown) => {
              expect(error).toBeInstanceOf(WorkerInterruptedError);
              return execute(input);
            }),
    });

    expect(result.status, result.errorMessage).toBe('success');
    finished();
  });

  async function diesHalfWay(gate: DeveloperGate): Promise<void> {
    const shutdown = new AbortController();
    world.scripts.push(stopsHalfWay(shutdown), fix, approve);
    const died = await gate.run({
      around: (input, execute) =>
        execute(input, { signal: shutdown.signal }).catch(() => {
          throw heartbeatTimeout();
        }),
    });
    expect(died.interrupted?.cause).toBe('heartbeat');
    expect(await world.fixedFile()).toBe(HALF);
  }

  it('a hard death: the gate is interrupted, and its re-entry resumes the session on its edits', async () => {
    const gate = await opened();
    await diesHalfWay(gate);
    for (const row of world.sessions.rows.values()) row.endReason = null;

    const result = await gate.run();

    expect(result.status, result.errorMessage).toBe('success');
    finished();
  });

  it.each([
    [
      'a session the harness no longer has',
      () => {
        world.runner.forget('session-1');
      },
    ],
    [
      'a fresh executor with no session to resume',
      () => {
        world.sessions.rows.clear();
        world.executor = world.freshExecutor();
      },
    ],
  ])('%s: the re-entry starts fresh, on the delivered tree', async (_name, lose) => {
    const gate = await opened();
    await diesHalfWay(gate);
    lose();

    const result = await gate.run();

    expect(result.status, result.errorMessage).toBe('success');
    expect(world.calls.map((made) => [made.agentId, made.params.resume])).toEqual([
      [SOL, undefined],
      [SOL, undefined],
      [SOL, undefined],
    ]);
    expect(world.calls[1]?.fixedAtStart).toBeNull();
  });

  it('a person steps in and carries it on: the gate stops there, and goes on from the edits', async () => {
    const gate = await opened();
    const stepIns = new TestStepIns();
    const interventions = new TestRunInterventions();
    registerStepIns(stepIns);
    registerRunInterventions(interventions);
    const slot = `phase-1--${REVIEW_STEP}--${CODE_REVIEW}/cycle-1`;
    const steer = await stepIns.create({
      changeRequestId: world.crId,
      activityRecordId: gate.delivered,
      stepKey: slot,
      phaseId: PHASE,
      mode: 'steer',
      requestedBy: 'ann',
      conversationId: null,
      outcome: 'pending',
    });
    await interventions.request(world.crId, slot, { stepInId: steer.id, by: 'ann', at: 'now' });
    world.scripts.push(
      async () => {
        await world.edit(HALF);
        return { stopReason: 'stepped_in' };
      },
      fix,
      approve,
    );

    const stopped = await gate.run();
    expect(stopped.steppedIn).toMatchObject({ by: 'ann' });
    expect(await world.fixedFile()).toBe(HALF);
    await stepIns.transition(steer.id, ['stopped'], 'carried_on', {
      carryOnMessage: 'Finish it.',
      carriedOnBy: 'Ann',
      carriedOnAt: new Date('2026-01-02T00:00:00.000Z'),
    });
    const result = await gate.run();

    expect(result.status, result.errorMessage).toBe('success');
    finished();
  });

  it('a question to the person: the answer resumes the same turn on its edits', async () => {
    const asks = world.enableAsking();
    const gate = await opened();
    world.scripts.push(
      async (run) => {
        await world.edit(HALF);
        await callTool(run, 'ask_person', { items: [QUESTION] });
        return {};
      },
      fix,
      approve,
    );
    const awaitAnswer = vi.fn(async (_stepKey: string, id: string) => {
      await asks.storeAnswers(
        id,
        [{ itemId: 'q1', answer: { optionId: 'a' } }],
        'ann',
        new Date('2026-01-02T00:00:00.000Z'),
      );
    });

    const result = await gate.run({ human: { awaitAnswer } });

    expect(result.status, result.errorMessage).toBe('success');
    expect(awaitAnswer).toHaveBeenCalledTimes(1);
    finished();
  });
});

describe('the second phase, through the real gate', () => {
  it('its review reads its own delivery, and its restore leaves the first phase’s commit alone', async () => {
    const first = await opened();
    world.scripts.push(fix, approve);
    expect((await first.run()).status).toBe('success');
    const committed = await world.nextPhase();

    const second = await opened();
    const own = second.delivered;
    expect(own).not.toBe(first.delivered);
    world.scripts.push(async (run) => {
      await world.edit('export const second = "changed, then approved";\n');
      return approve(run);
    });
    expect((await second.run()).status).not.toBe('success');
    expect(world.calls.at(-1)?.context.reviewed?.recordId).toBe(own);
    expect(world.head()).toBe(committed);
    expect(await world.fixedFile()).toBe('export const fixed = true;\n');

    const again = new DeveloperGate(world, own);
    world.scripts.push(fixTo(2), approve);
    const result = await again.run();

    expect(result.status, result.errorMessage).toBe('success');
    expect(world.head()).toBe(committed);
    expect(await world.fixedFile()).toBe('export const fixed = 2;\n');
    expect(world.payloadOf(first.delivered)['summary']).toEqual(['Fixed the related route too.']);
  });
});
