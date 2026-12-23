// The cycle brief (design-review-convergence 8.7): from round 2 on, a fresh run of a gate's doer
// or reviewer carries the rounds before it as one compact section — list state, decisions and, for
// a reviewer, only what changed since its own last verdict — read from the change request's
// records through the real contracts. No threads, no replies and no round count in its heading
// since the review threads went (obligation-list-review-and-scoped-revision 5.4). Round 1 gets nothing, but for a reviewer
// whose doer named weakest points: those, numbered (8.2). In the prompt it
// replaces the flat Review Comments list for the reviewers it carries; a contract without the
// protocol keeps the flat list.

import { beforeAll, describe, expect, it } from 'vitest';

import type { AgentContext } from '../../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { registerActivityContracts } from '../../../../src/change-requests/core/activities/index.js';
import {
  CYCLE_BRIEF_LIMITS,
  renderCycleBrief,
} from '../../../../src/change-requests/core/review-protocol/cycle-brief.js';
import { findingOrigin } from '../../../../src/change-requests/core/review-protocol/finding-projection.js';
import { protocolRunState } from '../../../../src/change-requests/core/review-protocol/history.js';
import { protocolContractLookup } from '../../../../src/change-requests/core/structured-contract/protocol-lookup.js';
import { userMessageSections } from '../../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import { ledgerDigestOf } from '../../../../src/governance/core/obligation-ledger/ledger.js';

import {
  ARCHITECT_TYPE,
  briefFor,
  CR,
  DOER_KEY,
  designOutput,
  Gate,
  L2,
  L2_KEY,
  OPS,
  obligation,
  reviewOutput,
  SECTION,
} from '../../../_helpers/review-gate.js';
import { must } from './_entries.js';

beforeAll(() => {
  registerActivityContracts();
});

// One stored attestation row of a reviewer's payload, on the named producer's list.
function attestationRow(activityType: string, obligationId: string, assessment: string) {
  return {
    documentId: obligationId.split('#')[0],
    obligationId,
    activityType,
    assessment,
    ...(assessment === 'disputed' && { reason: 'Not by a key.' }),
  };
}

// ── the brief ───────────────────────────────────────────────────────────────

describe('renderCycleBrief', () => {
  it('cycle 1 → nothing, for the doer and the reviewer', () => {
    const opening = new Gate().add(
      'r1',
      ARCHITECT_TYPE,
      'default-cr-2--solution_architect/cycle-1',
      designOutput(),
    );
    expect(briefFor(opening, L2, 'default-cr-3--design_review_l2/cycle-1', 'reviewer').brief).toBe(
      null,
    );
    expect(briefFor(new Gate(), ARCHITECT_TYPE, DOER_KEY, 'doer').brief).toBeNull();
  });

  it('the doer in cycle 2: list state and its decisions — no threads and no "what changed"', () => {
    const { brief } = briefFor(Gate.roundOne(), ARCHITECT_TYPE, DOER_KEY, 'doer');
    const text = must(brief ?? undefined).text;
    expect(text).toMatchInlineSnapshot(`
      "## Cycle brief

      What the rounds before this one settled and what is still open, read from every delivery and verdict of this gate. This run is fresh: this brief is your memory of those rounds.

      ### The list

      You answered 4 obligations in the round-1 delivery (3 owed an answer, 1 guideline): 2 holds, 1 not_followed.
      Round-1 attestations (design_review_l2, design_review_ops): 2 confirmed, 1 disputed, 0 not attested.

      Not settled:

      - \`check.side-effects#2\` [must] holds — disputed by design_review_l2 — confirmed by design_review_ops

      ### Your decisions (round-1 delivery)

      Keep each unless what failed moves you; a decision you change, say why.

      - The Invoice record gains an optional payments array of { id, amount, paidAt, note? }; balance stays off the record and is computed on every read by invoiceBala… — rejected: Leave manual Mark paid alone; Payments as a top-level collection in the db; Store the balance on the invoice — because Leave manual Mark paid alone: R1 to R3 ask for a payment list, a derived balance and a form; nothing here delivers them. The absence of a payment record is the defect, not a cost this design was tryi…
      - invoiceBalance() lives beside invoiceTotal() in server/amounts/: Add server/amounts/balance.ts exporting paymentTotal(inv) and invoiceBalance(inv) = Math.round… — because Triage question qd1: four readers need one number — the detail read, the payment endpoint's guard and 201 body, the dashboard's outstanding sum (server/dashboard/routes.ts:16 sums invoiceTotal today)…"
    `);
    expect(text).not.toContain('What changed');
    expect(text).not.toMatch(/thread|round 2/iu);
    expect(brief?.carries).toEqual([L2, OPS]);
  });

  // in-session-doer-validation 9.2: the doer's list is read under its own producer — another
  // producer's obligation of the same id (a code review attests the design's #9 beside the
  // developer's #9) is never read as the doer's.
  it("the doer's list state ignores another producer's obligation of the same id", () => {
    const gate = new Gate()
      .add('r1', ARCHITECT_TYPE, 'default-cr-2--solution_architect/cycle-1', designOutput())
      .add(
        'r2',
        L2,
        'default-cr-3--design_review_l2/cycle-1',
        reviewOutput({
          verdict: 'approve',
          upstreamConformance: [
            attestationRow(ARCHITECT_TYPE, 'arch.layering#1', 'confirmed'),
            attestationRow(ARCHITECT_TYPE, 'arch.layering#2', 'confirmed'),
            attestationRow(ARCHITECT_TYPE, 'check.side-effects#2', 'confirmed'),
            attestationRow('release_planner', 'check.side-effects#2', 'disputed'),
          ],
        }),
      );
    const text = must(briefFor(gate, ARCHITECT_TYPE, DOER_KEY, 'doer').brief ?? undefined).text;
    expect(text).toContain(
      'Round-1 attestations (design_review_l2): 3 confirmed, 0 disputed, 0 not attested.',
    );
    expect(text).toContain('Every obligation is answered and none is disputed.');
    expect(text).not.toContain('disputed by');
  });

  it('a reviewer in cycle 2: only what changed since ITS last verdict — no replies, no threads', () => {
    const gate = Gate.roundOne().withRevision();
    const { brief } = briefFor(gate, L2, L2_KEY, 'reviewer');
    const text = must(brief ?? undefined).text;
    expect(text.split('\n')[0]).toBe('## Cycle brief');
    expect(text).toContain('solution_architect answered 4 obligations in the round-2 delivery');
    expect(text).toContain("### The doer's decisions (round-2 delivery)");
    expect(text).toContain(
      '### What changed since your last verdict (round 1)\n\nThe round-2 delivery differs from the one you judged in 1 part',
    );
    // The risk register changed; a past delivery's `replies` is no change to the work, and no
    // reply is listed (5.4).
    // The parts are named, with their values, in the checkpoint brief beside it
    // (verified-review-cycle 5.5) — the cycle brief points there.
    const changed = text.split('### What changed')[1] ?? '';
    expect(changed).toContain('"Checkpoint review" below has each one before and after');
    expect(changed.match(/^- `/gm)).toBeNull();
    const checkpoint = must(brief?.checkpointBrief).text;
    const open = checkpoint.split('### Open for review')[1]?.split('###')[0] ?? '';
    expect(open.match(/^- `/gm)).toHaveLength(1);
    expect(open).toContain('- `risks` — changed');
    expect(text).not.toMatch(/Replies since|T1|thread/u);
  });

  it('a reviewer that never judged this gate is told to review the whole delivery', () => {
    const gate = Gate.roundOne().withRevision();
    const { brief } = briefFor(
      gate,
      'design_review_l3',
      'default-cr-3--design_review_l3/cycle-2',
      'reviewer',
    );
    expect(brief?.text).toContain(
      '### What changed\n\nYou have not judged this doer at this gate before: review the whole delivery.',
    );
  });

  // 8.2's doer → reviewer message: the doer's weakest points reach every reviewer, from round 1,
  // numbered for `coverage.weakestPointResponses`; and the reviewers' coverage reaches the doer.
  it("a reviewer in cycle 1 gets only the doer's weakest points and assumptions, numbered", () => {
    const opening = new Gate().add(
      'r1',
      ARCHITECT_TYPE,
      'default-cr-2--solution_architect/cycle-1',
      designOutput({
        weakestPoints: [
          { text: 'The retry key is the payment id.', obligationIds: ['check.side-effects#2'] },
          { text: 'The backfill runs online.' },
        ],
      }),
    );
    const { brief } = briefFor(opening, L2, 'default-cr-3--design_review_l2/cycle-1', 'reviewer');
    expect(brief?.carries).toEqual([]);
    expect(brief?.text).toBe(
      [
        '## Review brief',
        '',
        "### The doer's weakest points (round-1 delivery)",
        '',
        'Where the doer is least sure — look here first, and answer each in `coverage.weakestPointResponses` by its number.',
        '',
        '1. The retry key is the payment id. (`check.side-effects#2`)',
        '2. The backfill runs online.',
      ].join('\n'),
    );
  });

  it('the doer in cycle 2 reads what the reviewers did not check and their answers to its weakest points', () => {
    const gate = new Gate()
      .add(
        'r1',
        ARCHITECT_TYPE,
        'default-cr-2--solution_architect/cycle-1',
        designOutput({ weakestPoints: [{ text: 'The retry key is the payment id.' }] }),
      )
      .add(
        'r2',
        OPS,
        'default-cr-3--design_review_ops/cycle-1',
        reviewOutput({
          verdict: 'approve',
          coverage: {
            checked: ['Every writing operation.'],
            notChecked: ['The cost of the backfill.'],
            weakestPointResponses: [{ index: 1, text: 'The payment id holds as the key.' }],
          },
        }),
      );
    const text = must(briefFor(gate, ARCHITECT_TYPE, DOER_KEY, 'doer').brief ?? undefined).text;
    expect(text).toContain(
      [
        '### What the reviewers covered (round 1)',
        '',
        'What they did not check is not cleared: hold it to the same standard. Their answers to your weakest points are not findings.',
        '',
        `- ${OPS} did not check: The cost of the backfill.`,
        `- ${OPS} on your weakest point 1: The payment id holds as the key.`,
      ].join('\n'),
    );
    // Its own weakest points are the doer's — not repeated back to it.
    expect(text).not.toContain("### The doer's weakest points");
  });

  it("a reviewer in cycle 2 gets the latest delivery's weakest points after what changed", () => {
    const gate = Gate.roundOne();
    gate.add(
      'r4',
      ARCHITECT_TYPE,
      'default-cr-3--solution_architect/cycle-2',
      designOutput({
        replies: [{ threadId: 'T1', kind: 'fixed', anchor: SECTION }],
        weakestPoints: [{ text: 'The key survives a crash between record and send.' }],
      }),
    );
    const text = must(briefFor(gate, L2, L2_KEY, 'reviewer').brief ?? undefined).text;
    const after = text.split('### What changed since your last verdict')[1] ?? '';
    expect(after).toContain(
      "### The doer's weakest points (round-2 delivery)\n\nWhere the doer is least sure",
    );
    expect(after).toContain('1. The key survives a crash between record and send.');
  });

  it('bounded: long lists are capped and say what they left out', () => {
    const many = Array.from({ length: 30 }, (_, i) => obligation('rule.many', i + 1, 'must'));
    const gate = new Gate()
      .add('r1', ARCHITECT_TYPE, 'default-cr-2--solution_architect/cycle-1', {
        ...designOutput(),
        obligationLedger: { digest: ledgerDigestOf(many), obligations: many },
        documentConformance: [],
      })
      .add('r2', L2, 'default-cr-3--design_review_l2/cycle-1', reviewOutput({}));
    const text = must(briefFor(gate, ARCHITECT_TYPE, DOER_KEY, 'doer').brief?.text);
    const listed = text.match(/^- `rule\.many#\d+`/gm) ?? [];
    expect(listed).toHaveLength(CYCLE_BRIEF_LIMITS.unsettled);
    expect(text).toContain(`\n… and ${String(30 - CYCLE_BRIEF_LIMITS.unsettled)} more\n`);
    expect(text.split('\n').length).toBeLessThanOrEqual(CYCLE_BRIEF_LIMITS.lines);
    for (const line of text.split('\n')) expect(line.length).toBeLessThan(700);
  });
});

// ── a past question round (obligation-list-review-and-scoped-revision 5.3) ──
//
// The question round is gone; a past CR's records still hold one: a reviewer that asked, the
// doer's answer run, and the asker's re-run handed the answers (`reviewAnswers`) naming the verdict
// it superseded. The history keeps the re-run and drops the superseded verdict and the answer run,
// and the brief carries no answers section any more. The records go through the real history
// (`protocolRunState`).

const SECURITY = 'design_review_security';
const L3 = 'design_review_l3';
const QUESTION = 'Is the retry key verified against the store line by line?';
const ADMISSION =
  'Not verified line by line: the design names the payment id as the key but no test or code line shows the store writes under it.';

function keyOf(type: string, cycle: number): string {
  return `default-cr-3--${type}/cycle-${String(cycle)}`;
}

// Round 1 at level 3 of a past CR: L3 delivers first; security asks, the doer answers, security
// re-runs on the answer; ops approves without asking. Then the doer's round-2 revision.
function askedInRoundOne(): Gate {
  const gate = new Gate()
    .add('r1', ARCHITECT_TYPE, 'default-cr-2--solution_architect/cycle-1', designOutput())
    .add('r2', L3, keyOf(L3, 1), reviewOutput({ verdict: 'approve' }))
    .add(
      'r3',
      SECURITY,
      keyOf(SECURITY, 1),
      reviewOutput({ questions: [{ id: 'q1', text: QUESTION }] }),
    )
    .add('r4', 'answer_review_questions', keyOf('answer_review_questions', 1), {
      shape: 'structured',
      contractId: 'answer_review_questions@1',
      payload: { answers: [{ questionId: 'Q1', text: ADMISSION }] },
    })
    .add('r5', SECURITY, keyOf(SECURITY, 1), reviewOutput({ verdict: 'approve' }));
  const rerun = must(gate.records.at(-1));
  rerun.inputData = {
    stepKey: keyOf(SECURITY, 1),
    parameters: {
      assuranceLevel: 3,
      reviewAnswers: [{ questionId: 'q1', question: QUESTION, text: ADMISSION }],
      supersedesRecordId: 'r3',
    },
  };
  gate.add('r6', OPS, keyOf(OPS, 1), reviewOutput({ verdict: 'approve' }));
  return gate.add('r7', ARCHITECT_TYPE, keyOf(ARCHITECT_TYPE, 2), designOutput());
}

describe('a past question round, read', () => {
  it('the re-run is the delivery: the superseded verdict and the answer run are not', () => {
    const state = protocolRunState({
      changeRequestId: CR,
      stepKey: keyOf(L3, 2),
      activityType: L3,
      activityRecordId: 'record-run',
      side: 'reviewer',
      submittedBy: 'agent',
      records: askedInRoundOne().records,
      lookup: protocolContractLookup,
    });
    expect(state.deliveries.map((d) => d.record.id)).toEqual(['r1', 'r2', 'r5', 'r6', 'r7']);
    const text = must(
      renderCycleBrief({
        side: 'reviewer',
        run: state.gate.run,
        round: state.gate.round,
        deliveries: state.deliveries,
      }) ?? undefined,
    ).text;
    expect(text).not.toContain("### The doer's answers to review questions");
    expect(text).not.toContain(ADMISSION);
  });
});

// ── the prompt ──────────────────────────────────────────────────────────────

function promptContext(over: Partial<AgentContext>): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: ARCHITECT_TYPE,
    activityRecordId: 'rec-1',
    changeRequestId: CR,
    changeRequestNumber: 3,
    changeRequestTitle: 'Payments',
    changeRequestSlug: 'payments',
    changeRequestBranch: 'feature/cr-3-payments',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/nonexistent',
    crDocsDir: '/nonexistent/_rogo/change-requests/CR-3-payments',
    activityRole: 'producer',
    activityOutputShape: 'structured',
    structuredContract: 'solution_design@1',
    stepKey: DOER_KEY,
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [
      `[cycle 1][${L2}] [${SECTION}] must_fix: The retry writes the row twice.`,
      '[cycle 1][human] Please also cover the refund path.',
    ],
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

describe('the prompt carries the brief in place of the flat review comments', () => {
  it('a contract with the protocol: `cycle_brief`, no `review_threads`; carried lines leave the flat list', () => {
    const { brief } = briefFor(Gate.roundOne(), ARCHITECT_TYPE, DOER_KEY, 'doer');
    const sections = userMessageSections(promptContext({ cycleBrief: must(brief ?? undefined) }));
    const names = sections.map((section) => section.name);
    expect(names).toContain('cycle_brief');
    expect(names).not.toContain('review_threads');
    // L2's line is in the brief; the person's line no reviewer verdict carries stays.
    const comments = sections.find((section) => section.name === 'review_comments');
    expect(comments?.text).toBe(
      '## Review Comments (address every one)\n\n[cycle 1][human] Please also cover the refund path.',
    );
  });

  // verified-review-cycle 5.5: a reviewer's checkpoint brief is a section of its own, right after
  // the cycle brief — outside the brief's line bound.
  it("a reviewer's checkpoint brief: `checkpoint_review`, right after `cycle_brief`", () => {
    const names = userMessageSections(
      promptContext({
        cycleBrief: {
          text: '## Cycle brief',
          carries: [],
          checkpoint: '## Checkpoint review (round 2)',
        },
      }),
    ).map((section) => section.name);
    expect(names.indexOf('checkpoint_review')).toBe(names.indexOf('cycle_brief') + 1);
  });

  it('every line carried → no flat list at all', () => {
    const { brief } = briefFor(Gate.roundOne(), ARCHITECT_TYPE, DOER_KEY, 'doer');
    const names = userMessageSections(
      promptContext({
        cycleBrief: must(brief ?? undefined),
        reviewComments: [`[cycle 1][${L2}] [${SECTION}] must_fix: The retry writes the row twice.`],
      }),
    ).map((section) => section.name);
    expect(names).toContain('cycle_brief');
    expect(names).not.toContain('review_comments');
  });

  it('a contract without the protocol: no brief, the flat list whole', () => {
    const sections = userMessageSections(
      promptContext({ activityType: 'design_triage', structuredContract: 'design_triage@1' }),
    );
    const names = sections.map((section) => section.name);
    expect(names).not.toContain('cycle_brief');
    expect(sections.find((section) => section.name === 'review_comments')?.text).toBe(
      `## Review Comments (address every one)\n\n[cycle 1][${L2}] [${SECTION}] must_fix: The retry writes the row twice.\n[cycle 1][human] Please also cover the refund path.`,
    );
  });

  it('a contract without the protocol gets no brief from its history either', () => {
    expect(protocolContractLookup('design_triage@1')).toBeNull();
  });
});

it('shows a pinned revise as one actionable list with context, not competing historical comments', () => {
  const state = protocolRunState({
    changeRequestId: CR,
    stepKey: DOER_KEY,
    activityType: ARCHITECT_TYPE,
    activityRecordId: 'record-run',
    side: 'doer',
    submittedBy: 'agent',
    records: Gate.roundOne().records,
    lookup: protocolContractLookup,
  });
  const brief = renderCycleBrief({
    side: 'doer',
    run: state.gate.run,
    round: 2,
    deliveries: state.deliveries,
    findingProtocol: 2,
  });
  const sections = userMessageSections(
    promptContext({
      stepParameters: { findingProtocol: 2 },
      cycleBrief: must(brief ?? undefined),
      failedList: [
        {
          source: 'reviewer',
          reviewer: L2,
          producer: ARCHITECT_TYPE,
          obligationId: 'one#1',
          ledgerDigest: null,
          deliveryRecordId: 'd1',
          reason: 'The retry writes the row twice.',
          toHold: 'Insert the row once.',
          anchor: 'design#goals',
          findingId: 'c1',
          origin: findingOrigin('rv1', 'c1'),
        },
        {
          source: 'person',
          reviewer: 'human',
          recordId: null,
          anchor: null,
          toHold: null,
          comment: 'Please also cover the refund path.',
        },
      ],
    }),
  );
  const text = sections.map((section) => section.text).join('\n');
  expect(text).toContain('Earlier rounds (context only)');
  expect(text).not.toContain('Review Comments (address every one)');
  expect(text.match(/The retry writes the row twice\./gu)).toHaveLength(1);
  expect(text.match(/Please also cover the refund path\./gu)).toHaveLength(1);
  expect(text).not.toContain('### The list');
});
