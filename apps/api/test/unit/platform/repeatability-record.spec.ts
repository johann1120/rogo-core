// `repeat:test --record` (_plans/design-review-rework/verified-review-cycle.md, 0.4) — the pure
// parts: the input a recorded record is re-run with, the input hash and its refusal, the
// stand-in refusal, the rebuilt input against the recorded round, and the per-obligation
// comparison of review runs.

import { describe, expect, it } from 'vitest';

import {
  agreementOf,
  contextDigestOf,
  differingPaths,
  fidelityChecks,
  figure,
  fingerprintOf,
  inputDigestOf,
  inputRefusal,
  movedComponents,
  plainData,
  type RebuiltRound,
  type RecordedRecord,
  type RecordedRound,
  recordedExecutionInput,
  reviewAgreementOf,
  reviewReadingOf,
  standInReason,
  unacceptedDrift,
  workflowStepIdOf,
} from '../../../scripts/repeat-record.js';

const RECORD: RecordedRecord = {
  id: 'c9fbec18-ee5b-45f5-84f6-20c2c0da15d4',
  changeRequestId: 'cr-15',
  activityType: 'detailed_design_review_l3',
  phaseId: null,
  attemptNumber: 1,
  headAtStart: '96f39d91',
  inputData: {
    activityType: 'detailed_design_review_l3',
    changeRequestId: 'cr-15',
    phaseId: null,
    stepKey: 'default-cr-5--detailed_design_review_l3/cycle-4',
    parameters: { cycle: 4, assuranceLevel: 3 },
    execution: {
      agentId: 'a1',
      harness: 'claude_code',
      mode: 'headless',
      model: 'opus',
      effort: 'xhigh',
    },
  },
  trigger: { cycle: 4, priorCommentCount: 0, stepId: 'default-cr-5--detailed_design_review_l3' },
};

// The reasons a record changed by `patch` and `input` is refused for; none when it rebuilds.
function refused(patch: Partial<RecordedRecord>, input: Record<string, unknown> = {}): string[] {
  const rebuilt = recordedExecutionInput(
    { ...RECORD, ...patch, inputData: { ...(RECORD.inputData as object), ...input } },
    'c',
  );
  return rebuilt.ok ? [] : rebuilt.reasons;
}

// A context sitting in the sandbox `root`.
function contextIn(root: string): Record<string, unknown> {
  return { worktreePath: `${root}/src/wt`, crDocsDir: `${root}/src/wt/_rogo/x` };
}

// A runtime handle: a class instance that is no plain data.
class Handle {
  readonly kind = 'handle';
}

// A review run's output: its verdict and its obligation rows, hoisted by the gate or in the payload.
function reviewOutput(
  verdict: string,
  rows: [string, string][],
  where: 'hoisted' | 'payload' = 'hoisted',
): unknown {
  const upstreamConformance = rows.map(([obligationId, assessment]) => ({
    obligationId,
    assessment,
    activityType: 'detailed_design',
  }));
  return {
    decision: verdict === 'approve' ? 'approved' : 'revise',
    payload: { verdict, ...(where === 'payload' && { upstreamConformance }) },
    ...(where === 'hoisted' && { upstreamConformance }),
  };
}

describe('recordedExecutionInput', () => {
  it('rebuilds the executor input from what the record wrote', () => {
    const rebuilt = recordedExecutionInput(RECORD, 'corr-1');
    expect(rebuilt).toEqual({
      ok: true,
      value: {
        correlationId: 'corr-1',
        activityType: 'detailed_design_review_l3',
        changeRequestId: 'cr-15',
        stepId: 'default-cr-5',
        cycle: 4,
        recordId: RECORD.id,
        attempt: 1,
        parameters: { cycle: 4, assuranceLevel: 3 },
      },
    });
  });

  it('hands back the failed list and the reviewed deliveries the record carried', () => {
    const failedList = [{ obligationId: 'check.side-effects#3', reason: 'r' }];
    const reviewedDeliveries = [
      {
        stepKey: 'k',
        activityType: 'detailed_design',
        recordId: 'r1',
        payloadDigest: 'p',
        ledgerDigest: null,
      },
    ];
    const rebuilt = recordedExecutionInput(
      { ...RECORD, inputData: { ...(RECORD.inputData as object), failedList, reviewedDeliveries } },
      'c',
    );
    expect(rebuilt.ok && rebuilt.value.failedList).toEqual(failedList);
    expect(rebuilt.ok && rebuilt.value.reviewedDeliveries).toEqual(reviewedDeliveries);
  });

  it('hands back the upstream ids and the reviewed producer the record carried', () => {
    const upstream = [{ level: 'architect', recordId: 'a1' }];
    const reviewed = { level: 'planner', recordId: 'p1' };
    const rebuilt = recordedExecutionInput(
      { ...RECORD, inputData: { ...(RECORD.inputData as object), upstream, reviewed } },
      'c',
    );
    expect(rebuilt.ok && rebuilt.value.upstream).toEqual(upstream);
    expect(rebuilt.ok && rebuilt.value.reviewed).toEqual(reviewed);
  });

  it('takes the phase prefix off a phase step', () => {
    expect(
      workflowStepIdOf('phase-2--default-phase-2--code_review_l3/cycle-1', 'code_review_l3', 'p1'),
    ).toBe('default-phase-2');
    expect(workflowStepIdOf('default-cr-5--other/cycle-1', 'detailed_design_review_l3', null)).toBe(
      null,
    );
  });

  it('refuses what it cannot hand back, never approximating it', () => {
    expect(refused({}, { panel: { role: 'member', key: 'm1' } })[0]).toMatch(/panel/);
    expect(refused({}, { answerTo: 'ask-1' })[0]).toMatch(/answers/);
    expect(refused({ trigger: { priorCommentCount: 3 } })[0]).toMatch(/3 gate comment/);
    expect(refused({ headAtStart: null })[0]).toMatch(/head_at_start/);
    expect(refused({}, { stepKey: 'not-a-key' })[0]).toMatch(/does not name a workflow step/);
  });
});

describe('the input hash', () => {
  it('is the same for the same parts, whatever their order', () => {
    const a = fingerprintOf({ systemPrompt: 's', userMessage: 'u', worktree: 'w' });
    const b = fingerprintOf({ worktree: 'w', userMessage: 'u', systemPrompt: 's' });
    expect(a.hash).toBe(b.hash);
  });

  it('leaves out of the context what differs per run by construction', () => {
    const context = {
      activityType: 'detailed_design_review_l3',
      priorOutputs: { detailed_design: { ledger: [1, 2] } },
      correlationId: 'one',
      signal: new AbortController().signal,
      onEvent: Symbol.for,
    };
    expect(contextDigestOf(context)).toBe(
      contextDigestOf({ ...context, correlationId: 'two', signal: undefined }),
    );
    expect(contextDigestOf(context)).not.toBe(
      contextDigestOf({ ...context, priorOutputs: { detailed_design: { ledger: [1, 3] } } }),
    );
  });

  it('says the same for the same round in any sandbox', () => {
    expect(contextDigestOf(contextIn('/d/repeat/aaa'), '/d/repeat/aaa')).toBe(
      contextDigestOf(contextIn('/d/repeat/bbb'), '/d/repeat/bbb'),
    );
    expect(contextDigestOf(contextIn('/d/repeat/aaa'))).not.toBe(
      contextDigestOf(contextIn('/d/repeat/bbb')),
    );
  });

  it('leaves the minted correlation id out of the executor input', () => {
    const input = { correlationId: 'a', activityType: 't', changeRequestId: 'c', cycle: 2 };
    expect(inputDigestOf(input)).toBe(inputDigestOf({ ...input, correlationId: 'b' }));
    expect(inputDigestOf(input)).not.toBe(inputDigestOf({ ...input, cycle: 3 }));
  });

  it('reduces any value to data: maps, sets, dates, class instances, cycles', () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic['self'] = cyclic;
    expect(
      plainData({
        m: new Map([['k', 1]]),
        s: new Set([1, 2]),
        d: new Date('2026-11-04T00:00:00.000Z'),
        h: new Handle(),
        f: () => 1,
        cyclic,
      }),
    ).toEqual({
      m: { k: 1 },
      s: [1, 2],
      d: '2026-11-04T00:00:00.000Z',
      h: '[Handle]',
      f: undefined,
      cyclic: { a: 1, self: '[circular]' },
    });
  });
});

describe('a repetition on another input', () => {
  const expected = fingerprintOf({ systemPrompt: 's', userMessage: 'u', worktree: 'w' });

  it('passes when its hash is the expected one', () => {
    expect(inputRefusal(expected, fingerprintOf({ ...expected.components }))).toBeNull();
  });

  it('is refused, naming what moved', () => {
    const moved = fingerprintOf({ ...expected.components, userMessage: 'u2', worktree: 'w2' });
    expect(movedComponents(expected, moved)).toEqual(['userMessage', 'worktree']);
    expect(inputRefusal(expected, moved)).toMatch(/moved: userMessage, worktree/);
  });
});

describe('a stand-in is no measurement', () => {
  const model = { harness: 'claude_code', mode: 'headless', model: 'claude-opus-5-5' };

  it('accepts a headless model run', () => {
    expect(standInReason(model, {})).toBeNull();
  });

  it('refuses the Null agent', () => {
    expect(standInReason({ harness: 'none', mode: null, model: null }, {})).toMatch(/Null agent/);
    expect(standInReason({ harness: null, mode: null, model: null }, {})).toMatch(/runs no model/);
  });

  it('refuses a run a person would answer, and a run that names no model', () => {
    expect(standInReason({ ...model, mode: 'auto_session' }, {})).toMatch(/not headless/);
    expect(standInReason({ ...model, model: ' ' }, {})).toMatch(/no model/);
  });

  it('refuses a replayed, scripted or fault-injected process', () => {
    expect(standInReason(model, { CLAUDE_RUN_REPLAY_DIR: '/x' })).toMatch(/CLAUDE_RUN_REPLAY_DIR/);
    expect(standInReason(model, { AGENT_SESSION_SCRIPTED: 'true' })).toMatch(/SCRIPTED/);
    expect(standInReason(model, { AGENT_SESSION_SCRIPTED: 'false' })).toBeNull();
    expect(standInReason(model, { PORT_FAULT_INJECTION: 'git:0.5' })).toMatch(/PORT_FAULT/);
  });
});

describe('the rebuilt input against the recorded round', () => {
  const recorded: RecordedRound = {
    headAtStart: 'h',
    inputData: { stepKey: 'k', parameters: { cycle: 1 } },
    caps: { maxTurns: 1000, budget: { tokens: 8 } },
    session: {
      promptHash: 'sha256:aaa',
      templateSha: 't',
      promptBytes: { userMessage: 10, systemPrompt: 5, sections: { history: 4, documents: 6 } },
    },
  };
  const rebuilt: RebuiltRound = {
    headAtStart: 'h',
    inputData: { stepKey: 'k', parameters: { cycle: 1 } },
    caps: { maxTurns: 1000, budget: null },
    promptHash: 'sha256:aaa',
    templateSha: 't',
    promptBytes: { userMessage: 10, systemPrompt: 5, sections: { history: 4, documents: 6 } },
  };

  it('agrees when every recorded fact is rebuilt — the spent budget is an outcome, not an input', () => {
    expect(fidelityChecks(recorded, rebuilt).filter((c) => !c.ok)).toEqual([]);
  });

  it('names each fact that differs, down to the section and the path', () => {
    const failed = fidelityChecks(recorded, {
      ...rebuilt,
      inputData: { stepKey: 'k', parameters: { cycle: 2 } },
      promptBytes: { userMessage: 10, systemPrompt: 5, sections: { history: 9, documents: 6 } },
    }).filter((c) => !c.ok);
    expect(failed.map((c) => c.name)).toEqual(['inputData', 'section:history']);
    expect(failed[0]?.differs).toEqual(['parameters.cycle']);
  });

  it('refuses unless each difference is accepted by name', () => {
    const checks = fidelityChecks(recorded, {
      ...rebuilt,
      promptHash: 'sha256:bbb',
      promptBytes: { ...rebuilt.promptBytes, sections: { history: 9, documents: 7 } },
    });
    expect(unacceptedDrift(checks, []).map((c) => c.name)).toEqual([
      'systemPrompt.hash',
      'section:documents',
      'section:history',
    ]);
    expect(unacceptedDrift(checks, ['systemPrompt.hash', 'sections'])).toEqual([]);
  });

  it('lists the paths two values differ at', () => {
    expect(differingPaths({ a: [1, { b: 2 }], c: 1 }, { a: [1, { b: 3 }], c: 1 })).toEqual([
      'a[1].b',
    ]);
  });
});

describe('comparing review runs', () => {
  it('reads the verdict and every nested obligation row, hoisted or in the payload', () => {
    const hoisted = reviewReadingOf(reviewOutput('approve', [['a#1', 'confirmed']]));
    expect(hoisted?.verdict).toBe('approve');
    expect(hoisted?.decision).toBe('approved');
    expect(Object.fromEntries(hoisted?.obligations ?? [])).toEqual({ 'a#1': 'confirmed' });
    const inPayload = reviewReadingOf(reviewOutput('revise', [['a#1', 'disputed']], 'payload'));
    expect(Object.fromEntries(inPayload?.obligations ?? [])).toEqual({ 'a#1': 'disputed' });
    expect(reviewReadingOf(null)).toBeNull();
  });

  it('tells apart one obligation id answered for two producers', () => {
    const reading = reviewReadingOf({
      payload: { verdict: 'approve' },
      upstreamConformance: [
        { obligationId: 'x#1', assessment: 'confirmed', activityType: 'solution_architect' },
        { obligationId: 'x#1', assessment: 'disputed', activityType: 'detailed_design' },
      ],
    });
    expect(Object.fromEntries(reading?.obligations ?? [])).toEqual({
      'solution_architect/x#1': 'confirmed',
      'detailed_design/x#1': 'disputed',
    });
  });

  it('gives each obligation its agreeing runs out of the runs, and the verdict the same', () => {
    const readings = [
      reviewReadingOf(
        reviewOutput('approve', [
          ['a#1', 'confirmed'],
          ['b#2', 'confirmed'],
        ]),
      ),
      reviewReadingOf(
        reviewOutput('approve', [
          ['a#1', 'confirmed'],
          ['b#2', 'disputed'],
        ]),
      ),
      reviewReadingOf(
        reviewOutput('revise', [
          ['a#1', 'confirmed'],
          ['b#2', 'disputed'],
        ]),
      ),
      reviewReadingOf(reviewOutput('approve', [['a#1', 'confirmed']])),
      null,
    ];
    const recorded = reviewReadingOf(
      reviewOutput('revise', [
        ['a#1', 'confirmed'],
        ['b#2', 'disputed'],
      ]),
    );
    const agreement = reviewAgreementOf(readings, recorded);
    expect(figure(agreement.verdict)).toBe('3/5');
    expect(agreement.verdict.modal).toBe('approve');
    expect(agreement.verdict.recorded).toBe('revise');
    expect(agreement.verdict.distribution).toEqual({ approve: 3, missing: 1, revise: 1 });
    const byId = new Map(agreement.obligations.map((o) => [o.obligationId, o]));
    // A run with no reading, and a run that left the row out, answered `missing`.
    expect(figure(byId.get('a#1') ?? agreementOf([]))).toBe('4/5');
    expect(byId.get('b#2')?.distribution).toEqual({ disputed: 2, confirmed: 1, missing: 2 });
    expect(byId.get('b#2')?.recorded).toBe('disputed');
    expect(agreement.unanimousObligations).toBe(0);
  });

  it('calls an obligation unanimous only when every run gave the same assessment', () => {
    const readings = [1, 2, 3].map(() =>
      reviewReadingOf(reviewOutput('approve', [['a#1', 'confirmed']])),
    );
    const agreement = reviewAgreementOf(readings, null);
    expect(agreement.unanimousObligations).toBe(1);
    expect(figure(agreement.verdict)).toBe('3/3');
  });
});
