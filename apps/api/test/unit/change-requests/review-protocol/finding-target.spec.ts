// verified-review-cycle 5.2 — a blocking finding names the one part or claim of the reviewed
// delivery it targets, resolved through the doer adapter's `partsAt` against that delivery: its
// `target`, else its anchor. Refused without one (`blocking_finding_without_target`) and when the
// target names no part of the reviewed payload or several (`blocking_finding_target_unknown`).
// Bound only for a reviewer that declares `findingTargets` and is given the delivery it reviews;
// the final review, a reviewer with no reviewed delivery and a doer that cannot name its parts keep
// today's rule. The resolved target rides on the reviewer's failed entry, and `concernKey` reads
// obligation + target.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Claim } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';

import { codeReviewProtocol } from '../../../../src/change-requests/core/activities/code-review/review-protocol.js';
import { crReviewProtocol } from '../../../../src/change-requests/core/activities/cr-reviewer/review-protocol.js';
import { designReviewProtocol } from '../../../../src/change-requests/core/activities/design-review/review-protocol.js';
import { detailedDesignProtocol } from '../../../../src/change-requests/core/activities/detailed-design/review-protocol.js';
import { developerProtocol } from '../../../../src/change-requests/core/activities/developer/review-protocol.js';
import { registerActivityContracts } from '../../../../src/change-requests/core/activities/index.js';
import { planReviewProtocol } from '../../../../src/change-requests/core/activities/plan-review/review-protocol.js';
import { releasePlanProtocol } from '../../../../src/change-requests/core/activities/release-plan/review-protocol.js';
import type { ActivityRecordRow } from '../../../../src/change-requests/core/domain/activity-record.js';
import type {
  ReviewedDelivery,
  ReviewProtocolGateContext,
} from '../../../../src/change-requests/core/review-protocol/adapter.js';
import {
  concernKey,
  concernKeyOfEntry,
} from '../../../../src/change-requests/core/review-protocol/concern-key.js';
import {
  type FailedEntry,
  failedListOfRound,
  reviewerFailedEntries,
} from '../../../../src/change-requests/core/review-protocol/failed-list.js';
import {
  cannedTargetOf,
  findingTargetOf,
  findingTargetsOf,
  partsNamedBy,
  targetsBind,
} from '../../../../src/change-requests/core/review-protocol/finding-target.js';
import { protocolRunState } from '../../../../src/change-requests/core/review-protocol/history.js';
import {
  protocolGateFindings,
  renderReviewProtocolFinding,
  reviewProtocolRule,
} from '../../../../src/change-requests/core/review-protocol/rule.js';
import { protocolContractLookup } from '../../../../src/change-requests/core/structured-contract/protocol-lookup.js';

import { finding } from './_entries.js';

const K1: Claim = {
  id: 'k1',
  kind: 'exists',
  statement: '`recordAgentTrace` is declared in the trace module.',
  subject: { path: 'src/trace.ts', symbol: 'recordAgentTrace' },
  locators: [],
  expected: true,
};
const K2: Claim = { ...K1, id: 'k2', subject: { path: 'src/other.ts' } };

// A detailed design as its adapter reads it: two fields, two narrative sub-parts, two files, two
// claims.
const DETAIL = {
  summary: ['Retry the write under one key.'],
  narrative: '### Side effects\nThe write is retried.\n\n### Observability\nOne log line.\n',
  files: [
    { path: 'src/a.ts', change: 'modify' },
    { path: 'src/b.ts', change: 'add' },
  ],
  claims: [K1, K2],
  verification: ['A spec retries the write.'],
};

const REVIEWED: ReviewedDelivery = {
  recordId: 'dd-1',
  activityType: 'detailed_design',
  payload: DETAIL,
  adapter: detailedDesignProtocol,
};

const L2 = 'detailed_design_review_l2';

// The gate context; a field set to undefined is left out (`reviewed: undefined`: none given).
function gate(
  over: { [K in keyof ReviewProtocolGateContext]?: ReviewProtocolGateContext[K] | undefined } = {},
): ReviewProtocolGateContext {
  const merged: Record<string, unknown> = {
    submittedBy: 'agent',
    run: { activityType: L2, memberKey: null },
    round: 1,
    reviewed: REVIEWED,
    ...over,
  };
  return Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  ) as unknown as ReviewProtocolGateContext;
}

// A detailed design review's comment, `must_fix` unless said otherwise.
function comment(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    doc: 'design/detailed-design.md',
    sectionId: 'detailed-design#files',
    comment: ['The retry writes the row twice.'],
    kind: 'must_fix',
    obligationId: 'check.side-effects#2',
    toHold: 'Name the idempotency key in `src/a.ts`.',
    confidence: 'high',
    ...over,
  };
}

function judged(comments: Record<string, unknown>[], ctx = gate()) {
  return protocolGateFindings(
    designReviewProtocol,
    { comments } as never,
    {
      reviewProtocol: ctx,
    } as never,
  );
}

const codes = (found: { code: string }[]) => found.map((entry) => entry.code);

describe('resolving a target against the reviewed delivery', () => {
  it('a part by its name, its key, or an anchor or locator `partsAt` reads', () => {
    expect(partsNamedBy('file src/a.ts', REVIEWED)).toEqual(['file src/a.ts']);
    expect(partsNamedBy('claim k1', REVIEWED)).toEqual(['claim k1']);
    expect(partsNamedBy('claim:k1', REVIEWED)).toEqual(['claim k1']);
    expect(partsNamedBy('claim:detailed_design/k2', REVIEWED)).toEqual(['claim k2']);
    expect(partsNamedBy('detailed-design#summary', REVIEWED)).toEqual(['summary']);
    expect(partsNamedBy('detailed-design#side-effects', REVIEWED)).toEqual([
      'narrative side-effects',
    ]);
    // A part's key alone, where one part has it.
    expect(partsNamedBy('src/b.ts', REVIEWED)).toEqual(['file src/b.ts']);
    expect(partsNamedBy('k2', REVIEWED)).toEqual(['claim k2']);
  });

  it('a section that renders several names them all; a would-be part names none', () => {
    expect(partsNamedBy('detailed-design#files', REVIEWED)).toEqual([
      'file src/a.ts',
      'file src/b.ts',
    ]);
    // A claim the delivery does not state, another producer's claim, a heading no sub-part holds.
    expect(partsNamedBy('claim:k9', REVIEWED)).toEqual([]);
    expect(partsNamedBy('claim:solution_architect/k1', REVIEWED)).toEqual([]);
    expect(partsNamedBy('detailed-design#rollback', REVIEWED)).toEqual([]);
    expect(partsNamedBy('  ', REVIEWED)).toEqual([]);
  });

  it('the target first, then the anchor', () => {
    expect(
      findingTargetOf({ target: 'claim:k1', anchor: 'detailed-design#files' }, REVIEWED),
    ).toEqual({ part: 'claim k1', from: 'target' });
    expect(findingTargetOf({ anchor: 'detailed-design#summary' }, REVIEWED)).toEqual({
      part: 'summary',
      from: 'anchor',
    });
    expect(findingTargetOf({ anchor: 'detailed-design#files' }, REVIEWED)).toEqual({
      missing: true,
      anchor: 'detailed-design#files',
      parts: ['file src/a.ts', 'file src/b.ts'],
    });
    expect(findingTargetOf({ target: 'file src/z.ts', anchor: null }, REVIEWED)).toEqual({
      unknown: true,
      target: 'file src/z.ts',
      parts: [],
    });
  });

  it('binds only a doer that names its parts', () => {
    expect(targetsBind(REVIEWED)).toBe(true);
    expect(targetsBind()).toBe(false);
    const whole = { ...REVIEWED, adapter: { side: 'doer' as const } };
    expect(targetsBind(whole)).toBe(false);
    expect(partsNamedBy('summary', whole)).toEqual([]);
  });
});

describe('the protocol rule (a detailed design review)', () => {
  it('a blocking finding whose anchor names several parts and no target is refused', () => {
    const found = judged([comment('c1')]);
    expect(codes(found)).toEqual(['blocking_finding_without_target']);
    expect(found[0]?.reason).toContain(
      '`detailed-design#files` names `file src/a.ts`, `file src/b.ts`',
    );
  });

  it('a target naming no part of the reviewed payload is refused', () => {
    const found = judged([comment('c1', { target: 'claim:k9' })]);
    expect(codes(found)).toEqual(['blocking_finding_target_unknown']);
    expect(found[0]?.reason).toContain('c1 (`claim:k9` names no part of the work)');
  });

  it('a target naming several parts is refused as unknown, naming them', () => {
    const found = judged([comment('c1', { target: 'detailed-design#files' })]);
    expect(codes(found)).toEqual(['blocking_finding_target_unknown']);
    expect(found[0]?.reason).toContain('names `file src/a.ts`, `file src/b.ts`');
  });

  it('one target passes — a part, a claim, or an anchor naming one part', () => {
    expect(
      judged([
        comment('c1', { target: 'file src/a.ts' }),
        comment('c2', { target: 'claim:k1' }),
        comment('c3', { sectionId: 'detailed-design#summary' }),
      ]),
    ).toEqual([]);
  });

  it('a non-blocking comment owes no target, and toHold stays required', () => {
    expect(
      judged([comment('c1', { kind: 'suggestion', outOfScope: true, sectionId: 'x#y' })]),
    ).toEqual([]);
    expect(codes(judged([comment('c1', { target: 'summary', toHold: undefined })]))).toEqual([
      'blocking_finding_without_to_hold',
    ]);
  });

  it('every finding of one denial, each refused once', () => {
    const found = reviewProtocolRule({
      context: gate(),
      reviewer: {
        reviewed: REVIEWED,
        findings: [
          finding('c1', { anchor: 'detailed-design#files' }),
          finding('c2', { anchor: null }),
          finding('c3', { target: 'claim:k9' }),
          finding('c4', { target: 'summary' }),
        ],
      },
    });
    // Every part the work has (model-step-tools 2.6): what the refusal lists as a target to name.
    const known = [
      'summary',
      'verification',
      'narrative side-effects',
      'narrative observability',
      'file src/a.ts',
      'file src/b.ts',
      'claim k1',
      'claim k2',
    ];
    expect(found).toEqual([
      {
        rule: 'blocking_finding_without_target',
        findings: [
          { id: 'c1', anchor: 'detailed-design#files', parts: ['file src/a.ts', 'file src/b.ts'] },
          { id: 'c2', anchor: null, parts: [] },
        ],
        known,
      },
      {
        rule: 'blocking_finding_target_unknown',
        findings: [{ id: 'c3', target: 'claim:k9', parts: [] }],
        known,
      },
    ]);
    expect(renderReviewProtocolFinding(found[0] ?? never())).toContain('c2 (no anchor)');
    // The refusal names the parts it may be, never "one of those listed" without a list.
    const unknownReason = renderReviewProtocolFinding(found[1] ?? never());
    expect(unknownReason).toContain('one of `summary`, `verification`');
    expect(unknownReason).toContain('`claim k2`');
    expect(unknownReason).not.toContain('those listed');
  });

  it('keeps today’s rule where nothing is bound: no reviewed delivery, a person, a whole doer', () => {
    expect(judged([comment('c1')], gate({ reviewed: undefined }))).toEqual([]);
    expect(judged([comment('c1')], gate({ submittedBy: 'person' }))).toEqual([]);
    const whole = { ...REVIEWED, adapter: { side: 'doer' as const } };
    expect(judged([comment('c1')], gate({ reviewed: whole }))).toEqual([]);
  });
});

describe('the other adopters', () => {
  const DEVELOPER: ReviewedDelivery = {
    recordId: 'dev-1',
    activityType: 'developer',
    payload: { fileChanges: [{ filePath: 'src/a.ts', changeType: 'modify' }] },
    adapter: developerProtocol,
  };

  function codeJudged(findings: Record<string, unknown>[]) {
    return protocolGateFindings(
      codeReviewProtocol,
      { findings } as never,
      {
        reviewProtocol: gate({
          reviewed: DEVELOPER,
          run: { activityType: 'code_review_l1', memberKey: null },
        }),
      } as never,
    );
  }

  it('code review: a `file:line` in the report is its target; another file needs one', () => {
    expect(codeJudged([codeFinding('src/a.ts')])).toEqual([]);
    expect(codes(codeJudged([codeFinding('src/z.ts')]))).toEqual([
      'blocking_finding_without_target',
    ]);
    expect(codeJudged([codeFinding('src/z.ts', { target: 'src/a.ts' })])).toEqual([]);
    expect(codes(codeJudged([codeFinding('src/z.ts', { target: 'src/z.ts' })]))).toEqual([
      'blocking_finding_target_unknown',
    ]);
  });

  it('plan review: a phase or step comment names its part', () => {
    const plan: ReviewedDelivery = {
      recordId: 'plan-1',
      activityType: 'release_planner',
      payload: {
        summary: ['Two phases.'],
        phases: [
          { id: 'P1', steps: [{ id: 'S1' }, { id: 'S2' }] },
          { id: 'P2', steps: [{ id: 'S1' }] },
        ],
      },
      adapter: releasePlanProtocol,
    };
    const judge = (comments: Record<string, unknown>[]) =>
      protocolGateFindings(
        planReviewProtocol,
        { comments } as never,
        {
          reviewProtocol: gate({ reviewed: plan }),
        } as never,
      );
    const base = {
      comment: ['Missing rollback.'],
      kind: 'must_fix',
      obligationId: 'check.side-effects#2',
      toHold: 'A rollback step.',
    };
    expect(judge([{ ...base, id: 'c1', phaseId: 'P1' }])).toEqual([]);
    expect(judge([{ ...base, id: 'c2', phaseId: 'P1', stepId: 'S2' }])).toEqual([]);
    expect(codes(judge([{ ...base, id: 'c3', phaseId: 'P9' }]))).toEqual([
      'blocking_finding_without_target',
    ]);
  });

  it('the final review takes no target: its blockers are judged as today', () => {
    const issues = [
      {
        severity: 'blocker',
        description: ['The retry writes the row twice.'],
        obligationId: 'check.side-effects#2',
        toHold: 'Write under one key.',
        files: ['src/z.ts'],
      },
    ];
    expect(crReviewProtocol.findingTargets).toBeUndefined();
    expect(
      protocolGateFindings(
        crReviewProtocol,
        { issues } as never,
        {
          reviewProtocol: gate({
            reviewed: DEVELOPER,
            run: { activityType: 'cr_reviewer', memberKey: null },
          }),
        } as never,
      ),
    ).toEqual([]);
  });
});

describe('the reviewed delivery on the gate context', () => {
  const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures');
  const ARCHITECT = JSON.parse(
    readFileSync(path.join(FIXTURES, 'prior-outputs/cr-3/solution_architect.json'), 'utf8'),
  ) as Record<string, unknown>;

  beforeAll(() => {
    registerActivityContracts();
  });

  function row(id: string, activityType: string, stepKey: string, at: number): ActivityRecordRow {
    return {
      id,
      changeRequestId: 'cr-1',
      phaseId: null,
      activityType,
      agentId: 'agent-1',
      status: 'success',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: { stepKey },
      outputData: { contractId: 'solution_design@1', payload: ARCHITECT['payload'] },
      errorMessage: null,
      correlationId: null,
      startedAt: new Date(at),
      completedAt: new Date(at),
      createdAt: new Date(at),
      updatedAt: new Date(at),
    };
  }

  it('a reviewer is given its producer’s latest delivery; a doer, none', () => {
    const records = [
      row('a1', 'solution_architect', 'default-cr-2--solution_architect/cycle-1', 1),
      row('a2', 'solution_architect', 'default-cr-3--solution_architect/cycle-2', 2),
    ];
    const reviewed = stateOf('reviewer', records).gate.reviewed;
    expect(reviewed?.recordId).toBe('a2');
    expect(reviewed?.activityType).toBe('solution_architect');
    expect(targetsBind(reviewed)).toBe(true);
    expect(stateOf('doer', records).gate.reviewed).toBeUndefined();
    // No delivery of its producer: nothing to bind to.
    expect(stateOf('reviewer', []).gate).not.toHaveProperty('reviewed');
  });
});

describe('the target on the failed entry, and the concern key', () => {
  it('the stamp: each blocking finding’s resolved target, by finding id', () => {
    const targets = findingTargetsOf(
      designReviewProtocol,
      {
        comments: [
          comment('c1', { target: 'claim:k1' }),
          comment('c2'),
          comment('c3', {
            kind: 'suggestion',
            outOfScope: true,
            sectionId: 'detailed-design#summary',
          }),
        ],
      } as never,
      { reviewProtocol: gate() } as never,
    );
    expect([...targets]).toEqual([['c1', 'claim k1']]);
    // Not bound: nothing to stamp.
    expect(
      findingTargetsOf(
        crReviewProtocol,
        { issues: [] } as never,
        {
          reviewProtocol: gate(),
        } as never,
      ).size,
    ).toBe(0);
  });

  it('rides on the reviewer entry and through the round’s list unchanged, its id unchanged', () => {
    const entries = reviewerFailedEntries({
      reviewer: L2,
      attestations: [
        {
          activityType: 'detailed_design',
          obligationId: 'check.side-effects#2',
          assessment: 'disputed',
          reason: 'The retry writes the row twice.',
        },
      ],
      findings: [
        {
          id: 'c1',
          blocking: true,
          obligationId: 'check.side-effects#2',
          toHold: 'Name the key.',
          anchor: 'detailed-design#files',
          target: 'file src/a.ts',
        },
      ],
      producers: [
        { producer: 'detailed_design', digest: 'd1', obligationIds: ['check.side-effects#2'] },
      ],
    });
    expect(entries).toMatchObject([{ target: 'file src/a.ts', findingId: 'c1' }]);
    const round = failedListOfRound([
      {
        validator: 'detailed_design_review_l3',
        recordId: 'r1',
        outputData: { failedList: entries },
      },
    ]);
    expect(round).toEqual([{ ...entries[0], reviewer: 'detailed_design_review_l3' }]);
    const [entry] = round as [FailedEntry];
    expect(concernKeyOfEntry(entry)).toBe(
      concernKey(
        { producer: 'detailed_design', obligationId: 'check.side-effects#2' },
        'file src/a.ts',
      ),
    );
  });

  it('a key per obligation and target; none keys the obligation alone; 8.1’s toHold appends', () => {
    const obligation = { producer: 'detailed_design', obligationId: 'check.side-effects#2' };
    expect(concernKey(obligation, 'file src/a.ts')).toBe(
      'detailed_design:check.side-effects%232@file%20src%2Fa.ts',
    );
    expect(concernKey(obligation, 'file src/a.ts')).not.toBe(concernKey(obligation, 'claim k1'));
    expect(concernKey(obligation, null)).toBe('detailed_design:check.side-effects%232@-');
    expect(concernKey(obligation, 'claim k1', 'name the key')).toBe(
      'detailed_design:check.side-effects%232@claim%20k1~name%20the%20key',
    );
    expect(
      concernKeyOfEntry({
        source: 'person',
        reviewer: L2,
        recordId: null,
        comment: 'x',
        anchor: null,
        toHold: null,
      }),
    ).toBeNull();
  });

  it('a canned dispute targets the first part its anchor names, else the first part', () => {
    expect(cannedTargetOf(gate(), 'detailed-design#files')).toEqual({ target: 'file src/a.ts' });
    expect(cannedTargetOf(gate(), 'nowhere#at-all')).toEqual({ target: 'summary' });
    expect(cannedTargetOf(gate({ reviewed: undefined }), 'detailed-design#files')).toEqual({});
    expect(cannedTargetOf(undefined, null)).toEqual({});
  });
});

function codeFinding(file: string, over: Record<string, unknown> = {}) {
  return {
    id: 'f1',
    file,
    line: 14,
    quote: 'await write(row);',
    finding: ['The retry writes the row twice.'],
    category: 'correctness',
    severity: 'blocking',
    verification: 'static_confirmed',
    obligationId: 'check.side-effects#2',
    toHold: 'Write under one key.',
    ...over,
  };
}

function stateOf(side: 'doer' | 'reviewer', records: ActivityRecordRow[]) {
  const activityType = side === 'doer' ? 'solution_architect' : 'design_review_l2';
  return protocolRunState({
    changeRequestId: 'cr-1',
    stepKey: `default-cr-3--${activityType}/cycle-1`,
    activityType,
    activityRecordId: null,
    side,
    submittedBy: 'agent',
    records,
    lookup: protocolContractLookup,
  });
}

function never(): never {
  throw new Error('expected a value');
}
