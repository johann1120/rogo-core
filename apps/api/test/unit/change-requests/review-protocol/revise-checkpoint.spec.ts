// A revise run gets checkpoint N and its findings, nothing else (verified-review-cycle 5.3): the
// delivery the last round judged — its parts, the claims it states with their standing verdicts —
// and the failed list, each finding with its target and `toHold`; the gate's round-by-round
// history and the earlier rounds' review comments give way (`reviseRunHistory`), as the context
// gatherer puts them on a revise's context.

import type { Claim, ClaimVerdict } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import type { AgentContext } from '../../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { detailedDesignProtocol } from '../../../../src/change-requests/core/activities/detailed-design/review-protocol.js';
import type { DoerProtocolAdapter } from '../../../../src/change-requests/core/review-protocol/adapter.js';
import type { FailedEntry } from '../../../../src/change-requests/core/review-protocol/failed-list.js';
import { failedEntryId } from '../../../../src/change-requests/core/review-protocol/failed-list.js';
import type { ReviseBase } from '../../../../src/change-requests/core/review-protocol/revise-base.js';
import {
  REVISE_HISTORY_TEXT,
  renderReviseBrief,
  reviseRunHistory,
} from '../../../../src/change-requests/core/review-protocol/revise-run.js';
import {
  emptyValidationRecord,
  withClaimVerdict,
} from '../../../../src/change-requests/core/structured-contract/validation-record.js';
import { userMessageSections } from '../../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import {
  claimDigest,
  claimInputsDigest,
} from '../../../../src/shared/core/domain/citation/index.js';

import { detail, K1, K2, SUBJECT } from './_checkpoints.js';

const adapter = detailedDesignProtocol as unknown as DoerProtocolAdapter<unknown, unknown>;

// A third claim no verdict stands on.
const K3: Claim = { ...K1, id: 'k3', statement: '`recordCost` runs last.' };

function verdict(claim: Claim, value: ClaimVerdict['verdict'], over: Partial<ClaimVerdict> = {}) {
  return {
    claimId: claim.id,
    verdict: value,
    evidence: [],
    method: 'reading' as const,
    verifier: { agent: 'verifier', model: 'dsh/qwen', promptVersion: 'v1' },
    inputsDigest: claimInputsDigest({ claim, reads: [] }),
    claimDigest: claimDigest(claim),
    reads: [],
    ...over,
    round: 1,
    at: '2026-11-04T10:00:00.000Z',
  };
}

// The base's validation record: k1 holds, k2 was refuted with its evidence, k3 has no verdict.
const VALIDATION = withClaimVerdict(
  withClaimVerdict(emptyValidationRecord('dd-1'), verdict(K1, 'holds')),
  verdict(K2, 'refuted', {
    reason: '`recordCost` is called first.',
    evidence: [
      { path: SUBJECT, line: 14, found: 'recordCost(run) is the first call' },
      { path: SUBJECT, line: 20, text: 'recordTurns(run);' },
      { path: SUBJECT, line: 30, found: 'a third span, not shown' },
    ],
  }),
);

const TARGETED: FailedEntry = {
  source: 'reviewer',
  reviewer: 'detailed_design_review_l2',
  producer: 'detailed_design',
  obligationId: 'check.side-effects#3',
  ledgerDigest: 'd1',
  deliveryRecordId: 'dd-1',
  reason: 'The order of the trace writes is wrong.',
  toHold: 'State the order the code runs in.',
  anchor: 'detailed-design#claims',
  findingId: 'f1',
  target: 'claim k2',
};

function revise(): ReviseBase {
  return {
    baseRecordId: 'dd-1',
    baseDigest: 'digest-1',
    basePayload: detail({ claims: [K1, K2, K3] }),
    failedList: [TARGETED],
    baseValidationRecord: VALIDATION,
  };
}

function brief(): string {
  return renderReviseBrief({
    revise: revise(),
    adapter,
    submitTool: 'submit_detailed_design',
    documents: ['_rogo/change-requests/CR-1-x/design/detailed-design.md'],
  });
}

describe('the revise brief: checkpoint N (5.3)', () => {
  it('names the checkpoint, its parts and every claim with its standing verdict', () => {
    const text = brief();
    expect(text).toContain('record `dd-1`, the checkpoint the last review round judged');
    expect(text).toMatch(/Parts of your previous work: .*`claim k1`.*`claim k2`/);
    expect(text).toContain('### The claims of your previous work, with their verdicts');
    expect(text).toContain(
      `- \`k1\` (order, \`${SUBJECT}\` \`recordAgentTrace\`): **holds** — \`recordRequests\` runs before \`recordTurns\`.`,
    );
    expect(text).toContain(
      `- \`k2\` (order, \`${SUBJECT}\` \`recordAgentTrace\`): **refuted** — \`recordCost\` is called first. — \`recordTurns\` runs before \`recordCost\`.`,
    );
    // A refutation shows the evidence it rests on, bounded.
    expect(text).toContain(`  - \`${SUBJECT}:14\`: recordCost(run) is the first call`);
    expect(text).toContain(`  - \`${SUBJECT}:20\`: recordTurns(run);`);
    expect(text).not.toContain('a third span');
    // A claim no verdict stands on is not settled.
    expect(text).toMatch(/- `k3` .*\*\*undeterminable\*\* — not_verified/);
  });

  it('puts the target part in bounds and asks a fixes row for every changed part (5.4)', () => {
    const text = brief();
    expect(text).toMatch(/Parts the failed entries name \(in bounds\): `claim k2`/);
    expect(text).toContain('one row for EVERY part you change, in bounds or not');
    expect(text).toContain(
      `Failed entry ids, in the list's order: \`${failedEntryId(TARGETED, 0)}\``,
    );
  });

  it('shows no claims block for a doer that states none', () => {
    const none = renderReviseBrief({
      revise: { ...revise(), basePayload: detail({ claims: [] }) },
      adapter,
      submitTool: 'submit_detailed_design',
      documents: [],
    });
    expect(none).not.toContain('with their verdicts');
  });
});

describe('what a revise is told of the rounds before (5.3)', () => {
  const COMMENTS = [
    '[cycle 1][detailed_design_review_l2] round one: the summary is vague',
    '[cycle 2][detailed_design_review_l2] round two: the trace order is wrong',
    'an untagged line',
  ];

  it('keeps the latest round’s comments and gives the gate history way', () => {
    expect(reviseRunHistory(COMMENTS)).toEqual({
      history: REVISE_HISTORY_TEXT,
      reviewCommentsFromCycle: 2,
    });
    expect(reviseRunHistory(['untagged'])).toEqual({
      history: REVISE_HISTORY_TEXT,
      reviewCommentsFromCycle: null,
    });
  });

  it('keeps the gate history’s "Now" block — checkpoint N’s tree — after the note', () => {
    const now =
      '### Now — uncommitted in this phase (from git, not from any report)\n  M src/a.ts  +1 −0';
    expect(reviseRunHistory(COMMENTS, now).history).toBe(`${REVISE_HISTORY_TEXT}\n\n${now}`);
    expect(reviseRunHistory(COMMENTS, '  ').history).toBe(REVISE_HISTORY_TEXT);
  });

  it('the revise prompt carries checkpoint N and its findings, and nothing of the earlier rounds', () => {
    const sections = userMessageSections(
      context({
        // What the gate history would have said, overridden as the gatherer overrides it.
        ...reviseRunHistory(COMMENTS),
        reviewComments: COMMENTS,
        failedList: [TARGETED],
        reviseBrief: brief(),
      }),
    );
    const text = (name: string) => sections.find((section) => section.name === name)?.text ?? '';
    expect(text('history')).toBe(REVISE_HISTORY_TEXT);
    expect(text('history')).not.toContain('Cycle 1');
    // The findings, each with its target and toHold.
    expect(text('failed_list')).toContain('   Target: `claim k2`');
    expect(text('failed_list')).toContain('   To hold: State the order the code runs in.');
    // Checkpoint N, its claims with their verdicts.
    expect(text('revise_brief')).toContain('**refuted**');
    // Of the review comments, the latest round's only (and an untagged one).
    expect(text('review_comments')).toContain('round two');
    expect(text('review_comments')).not.toContain('round one');
    expect(sections.map((section) => section.text).join('\n')).not.toContain('round one');
  });
});

function context(over: Partial<AgentContext>): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'detailed_design',
    activityRecordId: 'rec-2',
    changeRequestId: 'cr-1',
    changeRequestNumber: 1,
    changeRequestTitle: 'Title',
    changeRequestSlug: 'x',
    changeRequestBranch: 'feature/cr-1-x',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-1-x',
    activityRole: 'designer',
    activityOutputShape: 'document',
    structuredContract: null,
    stepKey: 'default-cr-3--detailed_design/cycle-3',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: agentConfigFromProfile('headless-dsh-qwen3-8', {
      id: 'a',
      name: 'a',
      type: 'model',
    }),
    ...over,
  };
}
