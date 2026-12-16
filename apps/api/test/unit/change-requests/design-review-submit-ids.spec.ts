// The ids a design review's submit must quote (pipeline-efficiency #1a, #1f):
// the section anchors and the must-answer question ids. Two halves, both
// taken from refused submits on CR-2/CR-3:
//
// - `normalise` repairs what converts without a guess — an anchor spelled
//   with its file's `.md` or as a heading title, the triage's own `PR1` for
//   `tq-PR1`, a `note` — and leaves anything else for the gate to refuse.
// - The reviewer's message lists the valid ids, from the same derivation the
//   gate context uses, so the model is told the set it is judged against.

import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import { designReviewContract } from '../../../src/change-requests/core/activities/design-review/contract.js';
import type { DesignReviewGateContext } from '../../../src/change-requests/core/activities/design-review/gate.js';
import { normaliseDesignReviewVerdict } from '../../../src/change-requests/core/activities/design-review/normalise.js';
import { renderDesignReviewBrief } from '../../../src/change-requests/core/activities/design-review/roster.js';
import {
  designReviewTargets,
  renderDesignReviewTargets,
} from '../../../src/change-requests/core/activities/design-review/targets.js';
import { DESIGN_REVIEW_CONTRACT_ID } from '../../../src/change-requests/core/activities/design-review/tools.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { normaliseAnchor } from '../../../src/change-requests/core/design-review/redline.js';
import { normaliseQuestionId } from '../../../src/change-requests/core/design-review/review-state.js';
import { gateSubmit } from '../../../src/change-requests/core/structured-contract/index.js';
import { userMessageSections } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';

beforeAll(() => {
  registerActivityContracts();
});

// The design set as `renderedDocuments` carries it: keyed by file name, `## `
// headings the solution-design renderers write. `Coverage` sits in two
// documents on purpose — a bare `coverage` names neither.
const RENDERED = {
  'design.md': [
    '## Context',
    '- The ledger has no balance floor.',
    '## Approach',
    '- Reject a debit that would go below zero.',
    '## Components',
    '- LedgerService',
    '## Interface changes',
    'None.',
    '## Data model changes',
    'None.',
    '## Coverage',
    '| R1 | LedgerService |',
  ].join('\n\n'),
  'decisions.md': '## One-way doors\n\nNone.\n\n## Two-way doors\n\nNone.',
  'risks.md': [
    '## Risk register',
    'None.',
    '## Threat model (STRIDE)',
    'None.',
    '## Failure matrix',
    'None.',
    '## Capacity math',
    'None.',
  ].join('\n\n'),
  'traceability.md': '## Coverage\n\n| R1 | LedgerService |\n\n## Not addressed\n\nNone.',
};

const PRIOR_OUTPUTS = {
  solution_architect: {
    payload: {
      openQuestions: [
        { question: 'Is the floor zero or configurable?', blocking: true, owner: 'requester' },
      ],
    },
    renderedDocuments: RENDERED,
  },
  design_triage: {
    payload: {
      questions: {
        forRequester: [
          { id: 'PR1', question: 'Who may override\nthe floor?' },
          { id: 'PR2', question: 'What does a refused debit return?' },
        ],
      },
    },
  },
};

const TARGETS = designReviewTargets(PRIOR_OUTPUTS);
const KNOWN = TARGETS.sections.map((section) => section.id);

function gateCtx(over: Partial<DesignReviewGateContext> = {}): DesignReviewGateContext {
  return {
    revisionId: 1,
    knownSections: KNOWN,
    mustAnswerQuestionIds: TARGETS.mustAnswer.map((question) => question.id),
    adoptedQuestionIds: TARGETS.adopted.map((entry) => entry.questionId),
    assuranceLevel: 1,
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    attestation: { producers: [], pathExists: null },
    ...over,
  };
}

describe('the targets — one derivation for the gate and the prompt', () => {
  it('has one anchor per rendered heading, named the way the redline names it', () => {
    expect(KNOWN).toEqual([
      'design#context',
      'design#approach',
      'design#components',
      'design#interface-changes',
      'design#data-model-changes',
      'design#coverage',
      'decisions#one-way-doors',
      'decisions#two-way-doors',
      'risks#risk-register',
      'risks#threat-model-stride',
      'risks#failure-matrix',
      'risks#capacity-math',
      'traceability#coverage',
      'traceability#not-addressed',
    ]);
  });

  it('selects the must-answer questions the surface shows: blocking design ones first', () => {
    expect(TARGETS.mustAnswer.map((question) => question.id)).toEqual(['dq-1', 'tq-PR1', 'tq-PR2']);
  });
});

describe('normaliseAnchor — through the rule that built the ids', () => {
  it.each([
    // CR-3: every refused anchor named a heading that exists, with `.md`.
    ['design.md#components', 'design#components'],
    ['design.md#interface-changes', 'design#interface-changes'],
    ['decisions.md#two-way-doors', 'decisions#two-way-doors'],
    ['risks.md#failure-matrix', 'risks#failure-matrix'],
    ['risks.md#risk-register', 'risks#risk-register'],
    ['design.md#approach', 'design#approach'],
    // A heading title, a path, any case: the same id once `sectionId` slugs it.
    ['design.md#Data model changes', 'design#data-model-changes'],
    ['design/design.md#Approach', 'design#approach'],
    ['Risks.md#Threat model (STRIDE)', 'risks#threat-model-stride'],
  ])('%s → %s', (sent, canonical) => {
    expect(normaliseAnchor(sent, KNOWN)).toBe(canonical);
  });

  it.each([
    // CR-2: no document, as slugs and as heading titles.
    ['approach', 'design#approach'],
    ['threat-model-stride', 'risks#threat-model-stride'],
    ['Approach', 'design#approach'],
    ['Threat model (STRIDE)', 'risks#threat-model-stride'],
    // CR-2's other two exist too — in design.md and risks.md.
    ['data-model-changes', 'design#data-model-changes'],
    ['capacity-math', 'risks#capacity-math'],
  ])('bare %s resolves when one document renders it → %s', (sent, canonical) => {
    expect(normaliseAnchor(sent, KNOWN)).toBe(canonical);
  });

  it('leaves a bare heading two documents render — which one is a guess', () => {
    expect(normaliseAnchor('coverage', KNOWN)).toBe('coverage');
    expect(normaliseAnchor('Coverage', KNOWN)).toBe('Coverage');
  });

  it('leaves an anchor at a section nobody wrote exactly as sent', () => {
    expect(normaliseAnchor('design.md#rollout', KNOWN)).toBe('design.md#rollout');
    expect(normaliseAnchor('rollout-plan', KNOWN)).toBe('rollout-plan');
  });

  it('leaves a known id as it is', () => {
    expect(normaliseAnchor('traceability#coverage', KNOWN)).toBe('traceability#coverage');
  });
});

describe('normaliseQuestionId — the stamped prefix, and nothing else', () => {
  const ids = ['dq-1', 'tq-PR1', 'tq-PR2'];

  it.each([
    ['PR1', 'tq-PR1'],
    ['pr2', 'tq-PR2'],
    ['TQ-PR1', 'tq-PR1'],
  ])('%s → %s', (sent, canonical) => {
    expect(normaliseQuestionId(sent, ids)).toBe(canonical);
  });

  it('leaves an id with no letter in it — a list position is not an id', () => {
    expect(normaliseQuestionId('1', ids)).toBe('1');
    expect(normaliseQuestionId('2', ['dq-2', 'tq-PR1'])).toBe('2');
  });

  it('leaves an id two must-answer questions share once the prefix is dropped', () => {
    expect(normaliseQuestionId('a1', ['dq-a1', 'tq-a1'])).toBe('a1');
  });

  it('leaves an id the reviewer made up', () => {
    expect(normaliseQuestionId('oq-r2-zero-balance-response', ids)).toBe(
      'oq-r2-zero-balance-response',
    );
    // A prefix swap is not a dropped prefix: `dq-PR1` names no question.
    expect(normaliseQuestionId('dq-PR1', ids)).toBe('dq-PR1');
  });
});

function comment(over: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 'c1',
    doc: 'design/design.md',
    sectionId: 'design#approach',
    comment: ['Name the floor.'],
    kind: 'must_fix',
    ...over,
  };
}

describe('normaliseDesignReviewVerdict', () => {
  // obligation-list-review 1.2: a suggestion is only a concern outside this change, so a remark
  // is no longer relabelled one — the schema refuses the word, naming the kinds there are.
  it.each([
    'note',
    'nit',
    'comment',
    'info',
    'Note',
  ])('leaves a %s as sent, for the schema to refuse', (kind) => {
    const out = normaliseDesignReviewVerdict({ comments: [comment({ kind })] }, gateCtx());
    expect(out['comments']).toEqual([comment({ kind })]);
    const parsed = designReviewContract.schema.safeParse({
      ...out,
      verdict: 'revise',
      revisionId: 1,
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.message).toMatch(/must_fix.*suggestion/s);
  });

  it('leaves any other kind for the schema to refuse', () => {
    const out = normaliseDesignReviewVerdict(
      { comments: [comment({ kind: 'blocker' })] },
      gateCtx(),
    );
    expect(out['comments']).toEqual([comment({ kind: 'blocker' })]);
    expect(
      designReviewContract.schema.safeParse({ ...out, verdict: 'revise', revisionId: 1 }).success,
    ).toBe(false);
  });

  it('leaves a shape it cannot read alone, and every other field untouched', () => {
    const raw = { verdict: 'approve', revisionId: 1, comments: 'c1', mustAnswer: [null, 3] };
    expect(normaliseDesignReviewVerdict(raw, gateCtx())).toEqual(raw);
  });
});

// What the model's call goes through: the composed gate, normalise first.
describe('through the submit gate', () => {
  const toolCtx: SessionToolContext = {
    callId: 'call-1',
    emitEvent: (): void => {
      // A submit emits nothing; the gate is what is under test.
    },
    awaitOwnerAnswer: () => Promise.reject(new Error('headless')),
  };

  function submit(sent: Record<string, unknown>): Promise<unknown> {
    const tool = gateSubmit(
      {
        name: 'submit_design_review',
        description: '',
        inputSchema: {},
        handler: (input) => Promise.resolve(input),
      },
      designReviewContract,
      gateCtx(),
      () => Promise.resolve(),
    );
    return tool.handler(sent, toolCtx);
  }

  it('accepts CR-3’s refused verdict and stores the canonical ids', async () => {
    const stored = (await submit({
      verdict: 'approve',
      revisionId: 1,
      comments: [
        {
          id: 'c1',
          doc: 'design/design.md',
          sectionId: 'design.md#components',
          comment: ['LedgerService owns the floor.'],
          kind: 'suggestion',
          outOfScope: true,
        },
        {
          id: 'c2',
          doc: 'design/risks.md',
          sectionId: 'Threat model (STRIDE)',
          comment: ['Spoofing is covered.'],
          kind: 'suggestion',
          outOfScope: true,
        },
      ],
      mustAnswer: [
        { questionId: 'dq-1', answer: ['Zero.'] },
        { questionId: 'PR1', answer: ['Finance only.'] },
        { questionId: 'PR2', answer: ['A 422.'] },
      ],
    })) as Record<string, unknown>;
    expect(stored['comments']).toMatchObject([
      { sectionId: 'design#components', kind: 'suggestion' },
      { sectionId: 'risks#threat-model-stride', kind: 'suggestion' },
    ]);
    expect(stored['mustAnswer']).toMatchObject([
      { questionId: 'dq-1' },
      { questionId: 'tq-PR1' },
      { questionId: 'tq-PR2' },
    ]);
  });

  it('refuses a remark kind it no longer relabels, and a question (obligation-list-review 1.2)', async () => {
    const base = { verdict: 'approve', revisionId: 1, mustAnswer: [] };
    for (const kind of ['note', 'question']) {
      await expect(
        submit({ ...base, comments: [comment({ kind, sectionId: 'design#components' })] }),
      ).rejects.toThrow(/comments\.0\.kind.*"must_fix"\|"suggestion"/);
    }
  });

  it('refuses what it cannot repair, and names every valid anchor', async () => {
    await expect(
      submit({
        verdict: 'revise',
        revisionId: 1,
        comments: [
          { id: 'c1', doc: 'design/design.md', sectionId: 'coverage', comment: ['Which one?'] },
        ],
      }),
    ).rejects.toThrow(/that do not exist: coverage\..*design#coverage, .*traceability#coverage/);
  });

  it('refuses an invented question id, and names the must-answer ids', async () => {
    await expect(
      submit({
        verdict: 'approve',
        revisionId: 1,
        mustAnswer: [{ questionId: 'oq-r2-zero-balance', answer: ['Zero.'] }],
      }),
    ).rejects.toThrow(
      /never asked: oq-r2-zero-balance\. The must-answer question ids are: dq-1, tq-PR1, tq-PR2\./,
    );
  });
});

describe('the reviewer is told the ids', () => {
  it('lists every anchor by document and every must-answer question with its text', () => {
    const brief = renderDesignReviewTargets(PRIOR_OUTPUTS) ?? '';
    expect(brief).toContain('## Anchors and must-answer questions');
    expect(brief).toContain(
      '- `design.md`: `design#context`, `design#approach`, `design#components`, `design#interface-changes`, `design#data-model-changes`, `design#coverage`',
    );
    expect(brief).toContain('- `risks.md`: `risks#risk-register`, `risks#threat-model-stride`');
    for (const id of KNOWN) expect(brief).toContain(`\`${id}\``);
    expect(brief).toContain('- `dq-1` — Is the floor zero or configurable?');
    // A question's own line break would read as two list items.
    expect(brief).toContain('- `tq-PR1` — Who may override the floor?');
    expect(brief).toContain('- `tq-PR2` — What does a refused debit return?');
  });

  it('says there is nothing to answer when the design left nothing open', () => {
    const brief = renderDesignReviewTargets({
      solution_architect: { payload: {}, renderedDocuments: RENDERED },
    });
    expect(brief).toContain('None — the design left no must-answer questions');
  });

  it('renders nothing when there is no design', () => {
    expect(renderDesignReviewTargets({})).toBeNull();
  });

  it('reaches the user message of a design review, and of no other contract', () => {
    // Each contract run as one of its own activity types: a plan review's brief reads its own
    // producer's record (`levelOfReviewer`), which these prior outputs do not hold.
    const names = (structuredContract: string | null, activityType?: string): string[] =>
      userMessageSections(messageContext(structuredContract, activityType)).map(
        (section) => section.name,
      );
    const review = userMessageSections(messageContext(DESIGN_REVIEW_CONTRACT_ID));
    // The ids, after the roster of who reviews this round (design-review-convergence 6.1).
    expect(review.find((section) => section.name === 'submit_ids')?.text).toBe(
      renderDesignReviewBrief(PRIOR_OUTPUTS, {
        activityType: 'design_review_l1',
        stepParameters: {},
      }),
    );
    expect(review.find((section) => section.name === 'submit_ids')?.text).toContain(
      renderDesignReviewTargets(PRIOR_OUTPUTS) ?? '',
    );
    // After the prior outputs it is derived from. A reviewer is shown none of
    // these two records' payloads (pipeline-efficiency #11), so there is no
    // prior-output block here at all — the ids still come from the whole record.
    expect(review.map((section) => section.name).at(-1)).toBe('submit_ids');
    expect(review.map((section) => section.name)).not.toContain('prior_output');
    expect(names('plan_review@1', 'plan_review_l1')).not.toContain('submit_ids');
    expect(names(null)).not.toContain('submit_ids');
  });
});

function messageContext(
  structuredContract: string | null,
  activityType = 'design_review_l1',
): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType,
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 3,
    changeRequestTitle: 'Balance floor',
    changeRequestSlug: 'balance-floor',
    changeRequestBranch: 'feature/cr-3-balance-floor',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-3-balance-floor',
    activityRole: 'reviewer',
    activityOutputShape: 'structured',
    structuredContract,
    stepKey: 'default-cr-3--design_review_l1/cycle-1',
    priorOutputs: PRIOR_OUTPUTS,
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
  };
}
